/** Deliberately narrower than KVNamespace: Provider 1.4.2's string/JSON storage API only. */
export type SqlValue = string | number | ArrayBuffer | null;
export interface SqlStorageLike {
  exec<T extends Record<string, SqlValue> = Record<string, SqlValue>>(
    query: string,
    ...bindings: SqlValue[]
  ): { toArray(): T[] };
}
export interface KVPutOptions {
  expiration?: number;
  expirationTtl?: number;
  metadata?: unknown;
}
export interface KVListOptions {
  prefix?: string | null;
  cursor?: string | null;
  limit?: number;
}
export interface KVListKey {
  name: string;
  expiration?: number;
  metadata?: unknown;
}
export type KVListResult = { keys: KVListKey[]; cacheStatus: null } & (
  { list_complete: true } | { list_complete: false; cursor: string }
);
export type KVReadOptions<T extends 'text' | 'json'> =
  T | { type: T; cacheTtl?: number };
export interface ProviderKV {
  get(key: string, options?: KVReadOptions<'text'>): Promise<string | null>;
  get<T = unknown>(
    key: string,
    options: KVReadOptions<'json'>,
  ): Promise<T | null>;
  put(key: string, value: string, options?: KVPutOptions): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: KVListOptions): Promise<KVListResult>;
}
export type ConsumedRefreshIdentity = {
  userId: string;
  grantId: string;
  clientId: string;
};
function validRefreshIdentity(
  value: unknown,
): value is ConsumedRefreshIdentity {
  return (
    typeof value === 'object' &&
    value !== null &&
    'userId' in value &&
    identifier(value.userId) &&
    'grantId' in value &&
    identifier(value.grantId) &&
    'clientId' in value &&
    identifier(value.clientId)
  );
}
export interface SqliteKVOptions {
  /** Finite maximum age of every issued access/refresh token; never configure unlimited refresh TTL. */
  maxTokenLifetimeSeconds: number;
  /** Unix seconds, injectable for tests. */
  now?: () => number;
}
type StoredRow = {
  key: string;
  value: string;
  expires_at: number | null;
  metadata: string | null;
};
const visible = `(k.expires_at IS NULL OR k.expires_at > ?) AND NOT EXISTS (
  SELECT 1 FROM oauth_revoked_grants AS r WHERE r.user_id = k.user_id AND r.grant_id = k.grant_id
)`;
function integer(value: number, label: string, minimum = 0): number {
  if (!Number.isSafeInteger(value) || value < minimum)
    throw new TypeError(`Invalid ${label}`);
  return value;
}
function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024;
}
function validateKey(key: string): void {
  if (
    typeof key !== 'string' ||
    key.length === 0 ||
    key.includes('\0') ||
    new TextEncoder().encode(key).length > 512
  )
    throw new TypeError('Invalid KV key');
}
function encodeCursor(prefix: string, key: string): string {
  const bytes = new TextEncoder().encode(
    JSON.stringify({ v: 1, p: prefix, k: key }),
  );
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}
function decodeCursor(cursor: string, prefix: string): string {
  if (cursor.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(cursor))
    throw new TypeError('Invalid KV cursor');
  let parsed: unknown;
  try {
    const raw = atob(
      cursor
        .replaceAll('-', '+')
        .replaceAll('_', '/')
        .padEnd(Math.ceil(cursor.length / 4) * 4, '='),
    );
    parsed = JSON.parse(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
        Uint8Array.from(raw, (char) => char.charCodeAt(0)),
      ),
    );
  } catch {
    throw new TypeError('Invalid KV cursor');
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('v' in parsed) ||
    parsed.v !== 1 ||
    !('p' in parsed) ||
    parsed.p !== prefix ||
    !('k' in parsed) ||
    typeof parsed.k !== 'string' ||
    !parsed.k.startsWith(prefix)
  )
    throw new TypeError('Invalid KV cursor binding');
  validateKey(parsed.k);
  return parsed.k;
}

/**
 * Synchronous SQL statements provide atomic row updates. The caller must serialize whole
 * OAuth requests: this adapter alone does not make provider get/modify/put sequences atomic.
 */
export class SqliteKV implements ProviderKV {
  private readonly clock: () => number;
  readonly maxTokenLifetimeSeconds: number;
  constructor(
    private readonly sql: SqlStorageLike,
    options: SqliteKVOptions,
  ) {
    this.maxTokenLifetimeSeconds = integer(
      options.maxTokenLifetimeSeconds,
      'maximum token lifetime',
      1,
    );
    this.clock = options.now ?? (() => Math.floor(Date.now() / 1000));
    this.sql.exec(`CREATE TABLE IF NOT EXISTS oauth_kv (
      key TEXT PRIMARY KEY COLLATE BINARY, value TEXT NOT NULL, expires_at INTEGER, metadata TEXT,
      user_id TEXT, grant_id TEXT, CHECK ((user_id IS NULL) = (grant_id IS NULL))
    )`);
    this.sql.exec(
      'CREATE INDEX IF NOT EXISTS oauth_kv_expiry ON oauth_kv(expires_at)',
    );
    this.sql.exec(
      'CREATE INDEX IF NOT EXISTS oauth_kv_grant ON oauth_kv(user_id, grant_id)',
    );
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS oauth_consumed_refresh (hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL,
        user_id TEXT NOT NULL, grant_id TEXT NOT NULL, client_id TEXT NOT NULL)`,
    );
    // Preserve old markers across upgrades. Legacy digests have no trusted family mapping.
    const refreshColumns = new Set(
      this.sql
        .exec<{ name: string }>('PRAGMA table_info(oauth_consumed_refresh)')
        .toArray()
        .map((column) => column.name),
    );
    for (const column of ['user_id', 'grant_id', 'client_id']) {
      if (!refreshColumns.has(column))
        this.sql.exec(
          `ALTER TABLE oauth_consumed_refresh ADD COLUMN ${column} TEXT`,
        );
    }
    this.sql.exec(`CREATE TABLE IF NOT EXISTS oauth_revoked_grants (
      user_id TEXT NOT NULL, grant_id TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY (user_id, grant_id)
    )`);
  }
  private now(): number {
    return integer(Math.floor(this.clock()), 'clock');
  }
  private retention(seconds = this.maxTokenLifetimeSeconds): number {
    integer(seconds, 'marker retention', this.maxTokenLifetimeSeconds);
    return integer(this.now() + seconds, 'marker expiration');
  }
  private hash(hash: string): void {
    if (!/^[0-9a-f]{64}$/.test(hash))
      throw new TypeError('Expected SHA-256 lowercase hex digest');
  }
  get(key: string, options?: KVReadOptions<'text'>): Promise<string | null>;
  get<T = unknown>(
    key: string,
    options: KVReadOptions<'json'>,
  ): Promise<T | null>;
  async get<T = unknown>(
    key: string,
    options: KVReadOptions<'text' | 'json'> = 'text',
  ): Promise<string | T | null> {
    validateKey(key);
    const type = typeof options === 'string' ? options : options.type;
    if (type !== 'text' && type !== 'json')
      throw new TypeError('Unsupported KV read type');
    const row = this.sql
      .exec<StoredRow>(
        `SELECT k.key, k.value, k.expires_at, k.metadata FROM oauth_kv AS k WHERE k.key = ? AND ${visible}`,
        key,
        this.now(),
      )
      .toArray()[0];
    return row
      ? type === 'json'
        ? (JSON.parse(row.value) as T)
        : row.value
      : null;
  }
  async put(
    key: string,
    value: string,
    options: KVPutOptions = {},
  ): Promise<void> {
    validateKey(key);
    if (typeof value !== 'string')
      throw new TypeError('Only string KV values are supported');
    if (options.expiration !== undefined && options.expirationTtl !== undefined)
      throw new TypeError('Specify expiration or expirationTtl');
    const now = this.now();
    let expiration =
      options.expiration !== undefined
        ? integer(options.expiration, 'expiration')
        : options.expirationTtl !== undefined
          ? integer(
              now + integer(options.expirationTtl, 'expirationTtl', 1),
              'expiration',
            )
          : null;
    let userId: string | null = null;
    let grantId: string | null = null;
    // Only the pinned Provider namespaces are classified; identifiers come solely from its JSON records.
    if (key.startsWith('token:') || key.startsWith('grant:')) {
      const record: unknown = JSON.parse(value);
      if (
        typeof record !== 'object' ||
        record === null ||
        !('userId' in record) ||
        !identifier(record.userId)
      )
        throw new TypeError('Invalid Provider identity record');
      const id = key.startsWith('token:')
        ? 'grantId' in record
          ? record.grantId
          : undefined
        : 'id' in record
          ? record.id
          : undefined;
      if (!identifier(id))
        throw new TypeError('Invalid Provider grant binding');
      userId = record.userId;
      grantId = id;
      // Even legacy grant records without an expiration cannot outlive replay/tombstone retention.
      expiration = Math.min(
        expiration ?? Infinity,
        integer(now + this.maxTokenLifetimeSeconds, 'record expiration'),
      );
      if ('expiresAt' in record && record.expiresAt !== undefined) {
        if (typeof record.expiresAt !== 'number')
          throw new TypeError('Invalid Provider record expiration');
        expiration = Math.min(
          expiration,
          integer(record.expiresAt, 'Provider record expiration'),
        );
      }
    }
    const metadata =
      options.metadata === undefined ? null : JSON.stringify(options.metadata);
    if (metadata === undefined) throw new TypeError('Invalid KV metadata');
    const rows = this.sql
      .exec<{ key: string }>(
        `INSERT INTO oauth_kv (key, value, expires_at, metadata, user_id, grant_id)
      SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (
        SELECT 1 FROM oauth_revoked_grants WHERE user_id = ? AND grant_id = ?
      ) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at,
        metadata = excluded.metadata, user_id = excluded.user_id, grant_id = excluded.grant_id RETURNING key`,
        key,
        value,
        expiration,
        metadata,
        userId,
        grantId,
        userId,
        grantId,
      )
      .toArray();
    if (!rows.length) throw new Error('Grant is revoked');
  }
  async delete(key: string): Promise<void> {
    validateKey(key);
    if (key.startsWith('grant:')) {
      // Provider's own revokeGrant helper deletes its grant record. Bind that deletion
      // to stored JSON identities too; a later write can never resurrect the grant.
      // Insert first so a subsequent deletion error still leaves reads fail-closed.
      this.sql.exec(
        `INSERT INTO oauth_revoked_grants(user_id, grant_id, expires_at)
        SELECT user_id, grant_id, ? FROM oauth_kv WHERE key = ? AND user_id IS NOT NULL
        ON CONFLICT(user_id, grant_id) DO UPDATE SET expires_at = max(oauth_revoked_grants.expires_at, excluded.expires_at)`,
        this.retention(),
        key,
      );
    }
    this.sql.exec('DELETE FROM oauth_kv WHERE key = ?', key);
  }
  async list(options: KVListOptions = {}): Promise<KVListResult> {
    const prefix = options.prefix ?? '';
    if (
      typeof prefix !== 'string' ||
      prefix.includes('\0') ||
      new TextEncoder().encode(prefix).length > 512
    )
      throw new TypeError('Invalid KV prefix');
    const limit = integer(options.limit ?? 1000, 'list limit', 1);
    if (limit > 1000) throw new TypeError('List limit exceeds 1000');
    const after = options.cursor ? decodeCursor(options.cursor, prefix) : '';
    // Literal substring matching avoids LIKE wildcard/escape ambiguity. Keyset cursors survive deletion.
    const rows = this.sql
      .exec<StoredRow>(
        `SELECT k.key, k.value, k.expires_at, k.metadata FROM oauth_kv AS k
      WHERE k.key > ? COLLATE BINARY AND substr(k.key, 1, length(?)) = ? AND ${visible}
      ORDER BY k.key COLLATE BINARY LIMIT ?`,
        after,
        prefix,
        prefix,
        this.now(),
        limit + 1,
      )
      .toArray();
    const page = rows.slice(0, limit);
    const keys = page.map((row) => ({
      name: row.key,
      ...(row.expires_at === null ? {} : { expiration: row.expires_at }),
      ...(row.metadata === null
        ? {}
        : { metadata: JSON.parse(row.metadata) as unknown }),
    }));
    return rows.length > limit
      ? {
          keys,
          list_complete: false,
          cursor: encodeCursor(prefix, page[page.length - 1]!.key),
          cacheStatus: null,
        }
      : { keys, list_complete: true, cacheStatus: null };
  }
  /** Returns false atomically for a previously consumed digest. No raw refresh token is accepted. */
  consumeRefresh(
    hash: string,
    retentionSeconds: number,
    identity: ConsumedRefreshIdentity,
  ): boolean {
    this.hash(hash);
    if (!validRefreshIdentity(identity))
      throw new TypeError('Validated refresh identity is required');
    const expiry = this.retention(retentionSeconds);
    return (
      this.sql
        .exec<{ hash: string }>(
          `INSERT INTO oauth_consumed_refresh(hash, expires_at, user_id, grant_id, client_id) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(hash) DO UPDATE SET expires_at = excluded.expires_at, user_id = excluded.user_id,
        grant_id = excluded.grant_id, client_id = excluded.client_id
      WHERE oauth_consumed_refresh.expires_at <= ? RETURNING hash`,
          hash,
          expiry,
          identity.userId,
          identity.grantId,
          identity.clientId,
          this.now(),
        )
        .toArray().length === 1
    );
  }
  consumedRefreshIdentity(hash: string): ConsumedRefreshIdentity | null {
    this.hash(hash);
    const row = this.sql
      .exec<{
        userId: string | null;
        grantId: string | null;
        clientId: string | null;
      }>(
        'SELECT user_id AS userId, grant_id AS grantId, client_id AS clientId FROM oauth_consumed_refresh WHERE hash = ? AND expires_at > ?',
        hash,
        this.now(),
      )
      .toArray()[0];
    return validRefreshIdentity(row) ? row : null;
  }
  isRefreshConsumed(hash: string): boolean {
    this.hash(hash);
    return (
      this.sql
        .exec<{ hash: string }>(
          'SELECT hash FROM oauth_consumed_refresh WHERE hash = ? AND expires_at > ?',
          hash,
          this.now(),
        )
        .toArray().length === 1
    );
  }
  revokeGrant(
    userId: string,
    grantId: string,
    retentionSeconds?: number,
  ): void {
    if (!identifier(userId) || !identifier(grantId))
      throw new TypeError('Invalid revoked grant identity');
    this.sql.exec(
      `INSERT INTO oauth_revoked_grants(user_id, grant_id, expires_at) VALUES (?, ?, ?)
      ON CONFLICT(user_id, grant_id) DO UPDATE SET expires_at = max(oauth_revoked_grants.expires_at, excluded.expires_at)`,
      userId,
      grantId,
      this.retention(retentionSeconds),
    );
  }
  isGrantRevoked(userId: string, grantId: string): boolean {
    if (!identifier(userId) || !identifier(grantId))
      throw new TypeError('Invalid revoked grant identity');
    // Tombstones fail closed until cleanup deletes associated records before expiring the marker.
    return (
      this.sql
        .exec<{ user_id: string }>(
          'SELECT user_id FROM oauth_revoked_grants WHERE user_id = ? AND grant_id = ?',
          userId,
          grantId,
        )
        .toArray().length === 1
    );
  }
  cleanup(): void {
    const now = this.now();
    // Ordering is deliberate: an interrupted cleanup cannot expose old token/grant records.
    this.sql.exec(
      `DELETE FROM oauth_kv WHERE (expires_at IS NOT NULL AND expires_at <= ?) OR EXISTS (
      SELECT 1 FROM oauth_revoked_grants AS r WHERE r.user_id = oauth_kv.user_id AND r.grant_id = oauth_kv.grant_id
    )`,
      now,
    );
    this.sql.exec(
      'DELETE FROM oauth_consumed_refresh WHERE expires_at <= ?',
      now,
    );
    this.sql.exec(
      'DELETE FROM oauth_revoked_grants WHERE expires_at <= ?',
      now,
    );
  }
}
