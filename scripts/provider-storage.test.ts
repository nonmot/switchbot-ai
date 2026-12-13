import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { providerStorage } from '../apps/worker/src/provider-storage.js';
import { MARKER_TTL } from '../apps/worker/src/security.js';
import { SqliteKV } from '../apps/worker/src/sqlite-kv.js';
import type {
  ProviderKV,
  SqlStorageLike,
  SqlValue,
} from '../apps/worker/src/sqlite-kv.js';

class NodeSql implements SqlStorageLike {
  readonly database = new DatabaseSync(':memory:');
  tokenDeletes = 0;
  failDeletesAfter = Infinity;
  exec<T extends Record<string, SqlValue>>(
    query: string,
    ...bindings: SqlValue[]
  ): { toArray(): T[] } {
    if (
      query === 'DELETE FROM oauth_kv WHERE key = ?' &&
      typeof bindings[0] === 'string' &&
      bindings[0].startsWith('token:')
    ) {
      if (this.tokenDeletes >= this.failDeletesAfter)
        throw new Error('injected token deletion failure');
      this.tokenDeletes++;
    }
    const values: SQLInputValue[] = bindings.map((value) =>
      value instanceof ArrayBuffer ? new Uint8Array(value) : value,
    );
    const rows = this.database.prepare(query).all(...values);
    return { toArray: () => rows as T[] };
  }
}
let sql: NodeSql;
let database: SqliteKV;
let storage: ProviderKV;
let now: number;
beforeEach(() => {
  now = Math.floor(Date.now() / 1000);
  sql = new NodeSql();
  database = new SqliteKV(sql, {
    maxTokenLifetimeSeconds: MARKER_TTL,
    now: () => now,
  });
  storage = providerStorage(database);
});
afterEach(() => sql.database.close());
const identity = { userId: 'owner', grantId: 'cli-grant', clientId: 'cli' };
const other = { userId: 'owner', grantId: 'ai-grant', clientId: 'ai' };
type Family = typeof identity;
const grantKey = (family: Family) => `grant:${family.userId}:${family.grantId}`;
const tokenKey = (family: Family, id: string) =>
  `token:${family.userId}:${family.grantId}:${id}`;
const prefix = (family: Family) => `token:${family.userId}:${family.grantId}:`;
async function family(family: Family, tokens = 2): Promise<string[]> {
  await storage.put(
    grantKey(family),
    JSON.stringify({
      id: family.grantId,
      userId: family.userId,
      clientId: family.clientId,
    }),
    { expirationTtl: 3600 },
  );
  const keys: string[] = [];
  for (let index = 0; index < tokens; index++) {
    const id = String(index).padStart(4, '0');
    const key = tokenKey(family, id);
    keys.push(key);
    await storage.put(
      key,
      JSON.stringify({
        id,
        userId: family.userId,
        grantId: family.grantId,
        grant: { clientId: family.clientId },
      }),
      { expirationTtl: 3600, metadata: { index } },
    );
  }
  return keys;
}
function physicalTokens(family: Family): number {
  return sql
    .exec<{ count: number }>(
      'SELECT count(*) AS count FROM oauth_kv WHERE user_id = ? AND grant_id = ? AND substr(key, 1, 6) = ?',
      family.userId,
      family.grantId,
      'token:',
    )
    .toArray()[0]!.count;
}

// Structural copy of only the pinned library's public surface used in these Node tests.
interface NodeAuthority {
  fetch(
    request: Request,
    env: { OAUTH_KV: ProviderKV },
    context: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<Response>;
  getOAuthApi(env: { OAUTH_KV: ProviderKV }): {
    revokeGrant(grantId: string, userId: string): Promise<void>;
  };
}
interface ProviderModule {
  OAuthAuthorizationServer: new (
    options: Record<string, unknown>,
  ) => NodeAuthority;
}
let providerModule: Promise<ProviderModule> | undefined;
async function pinnedProvider(): Promise<ProviderModule> {
  return (providerModule ??= (async () => {
    const entry = import.meta.resolve('@cloudflare/workers-oauth-provider');
    const metadata = JSON.parse(
      await readFile(new URL('../package.json', entry), 'utf8'),
    ) as { version: string };
    expect(metadata.version).toBe('1.4.2');
    const result = await build({
      stdin: {
        contents: `export { OAuthAuthorizationServer } from ${JSON.stringify(entry)};`,
        resolveDir: process.cwd(),
        loader: 'js',
      },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'node',
      target: 'es2023',
      logLevel: 'silent',
      plugins: [
        {
          name: 'unused-worker-entrypoint-shim',
          setup(builder) {
            builder.onResolve({ filter: /^file:/ }, (args) => ({
              path: fileURLToPath(args.path),
            }));
            builder.onResolve({ filter: /^cloudflare:workers$/ }, () => ({
              path: 'cloudflare:workers',
              namespace: 'node-test',
            }));
            // OAuthAuthorizationServer is a plain class. This unused base is needed only to load
            // the package's entrypoint-class detection; its parser/ownership/revocation code is intact.
            builder.onLoad({ filter: /.*/, namespace: 'node-test' }, () => ({
              contents: 'export class WorkerEntrypoint {}',
              loader: 'js',
            }));
          },
        },
      ],
    });
    const url = `data:text/javascript;base64,${Buffer.from(result.outputFiles[0]!.text).toString('base64')}`;
    return (await import(/* @vite-ignore */ url)) as ProviderModule;
  })());
}
async function authority() {
  const { OAuthAuthorizationServer } = await pinnedProvider();
  const server = new OAuthAuthorizationServer({
    issuer: 'https://worker.example',
    resources: ['https://worker.example/mcp'],
    authorizeEndpoint: 'https://worker.example/authorize',
    tokenEndpoint: 'https://worker.example/oauth/token',
    clientRegistrationEndpoint: 'https://worker.example/oauth/register',
    clientIdMetadataDocumentEnabled: false,
    scopesSupported: ['devices:read', 'devices:control'],
    accessTokenTTL: 300,
    refreshTokenTTL: 3600,
  });
  const env = { OAUTH_KV: storage };
  const context = {
    waitUntil(promise: Promise<unknown>) {
      void promise.catch(() => undefined);
    },
  };
  async function register(): Promise<string> {
    const response = await server.fetch(
      new Request('https://worker.example/oauth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          redirect_uris: ['http://127.0.0.1:42813/callback'],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          scope: 'devices:read devices:control',
        }),
      }),
      env,
      context,
    );
    expect(response.status).toBe(201);
    return ((await response.json()) as { client_id: string }).client_id;
  }
  return {
    register,
    api: server.getOAuthApi(env),
    async revoke(
      token: string,
      clientId: string,
      hint: 'refresh_token' | 'access_token',
    ) {
      return server.fetch(
        new Request('https://worker.example/oauth/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            token,
            token_type_hint: hint,
            client_id: clientId,
          }),
        }),
        env,
        context,
      );
    },
  };
}

describe('Provider storage facade with real SQLite', () => {
  it('global and partial token enumeration do not create a family tombstone', async () => {
    const first = await family(identity);
    const second = await family(other);
    expect(
      (await storage.list({ prefix: 'token:' })).keys
        .map((key) => key.name)
        .sort(),
    ).toEqual([...first, ...second].sort());
    expect((await storage.list({ prefix: 'token:owner:' })).keys).toHaveLength(
      4,
    );
    expect(database.isGrantRevoked(identity.userId, identity.grantId)).toBe(
      false,
    );
    expect(database.isGrantRevoked(other.userId, other.grantId)).toBe(false);
    expect(await storage.get(first[0]!)).not.toBeNull();
  });
  it('returns the scoped snapshot before hiding all family records and preserves its metadata', async () => {
    const keys = await family(identity, 3);
    await family(other);
    const snapshot = await storage.list({ prefix: prefix(identity), limit: 2 });
    expect(snapshot.keys).toEqual(
      keys.slice(0, 2).map((name, index) => ({
        name,
        expiration: now + 3600,
        metadata: { index },
      })),
    );
    expect(snapshot.list_complete).toBe(false);
    expect(database.isGrantRevoked(identity.userId, identity.grantId)).toBe(
      true,
    );
    for (const key of keys) expect(await storage.get(key)).toBeNull();
    expect(await storage.get(grantKey(identity))).toBeNull();
    expect(physicalTokens(identity)).toBe(3);
    if (snapshot.list_complete) throw new Error('Expected cursor');
    expect(
      (
        await storage.list({
          prefix: prefix(identity),
          cursor: snapshot.cursor,
        })
      ).keys,
    ).toEqual([]);
    expect(await storage.get(grantKey(other))).not.toBeNull();
  });
  it('a deletion fault after the first delete leaves every remaining family token hidden', async () => {
    const keys = await family(identity, 3);
    const unaffected = await family(other, 1);
    const { api } = await authority();
    sql.failDeletesAfter = 1;
    await expect(
      api.revokeGrant(identity.grantId, identity.userId),
    ).rejects.toThrow('deletion failure');
    expect(sql.tokenDeletes).toBe(1);
    expect(physicalTokens(identity)).toBe(2);
    for (const key of keys) expect(await storage.get(key)).toBeNull();
    expect(await storage.get(grantKey(identity))).toBeNull();
    expect(await storage.get(unaffected[0]!)).not.toBeNull();
    database.cleanup();
    expect(physicalTokens(identity)).toBe(0);
    expect(physicalTokens(other)).toBe(1);
  });
  it('a grant with no token rows is tombstoned when the provider deletes its stored grant', async () => {
    await family(identity, 0);
    await family(other, 1);
    expect((await storage.list({ prefix: prefix(identity) })).keys).toEqual([]);
    expect(database.isGrantRevoked(identity.userId, identity.grantId)).toBe(
      false,
    );
    const { api } = await authority();
    await api.revokeGrant(identity.grantId, identity.userId);
    expect(database.isGrantRevoked(identity.userId, identity.grantId)).toBe(
      true,
    );
    expect(await storage.get(grantKey(other))).not.toBeNull();
  });
  it('access-token-only deletion has no family effect', async () => {
    const keys = await family(identity, 2);
    await family(other, 1);
    await storage.delete(keys[0]!);
    expect(await storage.get(keys[0]!)).toBeNull();
    expect(await storage.get(keys[1]!)).not.toBeNull();
    expect(await storage.get(grantKey(identity))).not.toBeNull();
    expect(database.isGrantRevoked(identity.userId, identity.grantId)).toBe(
      false,
    );
  });
  it('cleans physical rows beyond the first page while preserving unrelated clients', async () => {
    await family(identity, 1003);
    await family(other, 2);
    const { api } = await authority();
    await api.revokeGrant(identity.grantId, identity.userId);
    expect(database.isGrantRevoked(identity.userId, identity.grantId)).toBe(
      true,
    );
    expect(physicalTokens(identity)).toBe(3); // Hidden second-page rows await the authority cleanup sweep.
    expect((await storage.list({ prefix: 'token:' })).keys).toHaveLength(2);
    database.cleanup();
    expect(physicalTokens(identity)).toBe(0);
    expect(physicalTokens(other)).toBe(2);
    expect(database.isGrantRevoked(identity.userId, identity.grantId)).toBe(
      true,
    );
  });
});

describe('pinned Provider 1.4.2 token revocation over the facade', () => {
  it('refresh-token revocation tombstones only the authenticated client family', async () => {
    const server = await authority();
    const clientId = await server.register();
    const otherId = await server.register();
    const owned = { ...identity, clientId };
    const unrelated = { ...other, clientId: otherId };
    const keys = await family(owned, 3);
    const others = await family(unrelated, 2);
    const refresh = 'owner:cli-grant:refresh-secret';
    await storage.put(
      grantKey(owned),
      JSON.stringify({
        id: owned.grantId,
        userId: owned.userId,
        clientId,
        refreshTokenId: createHash('sha256').update(refresh).digest('hex'),
      }),
    );
    expect(
      (await server.revoke(refresh, clientId, 'refresh_token')).status,
    ).toBe(200);
    for (const key of keys) expect(await storage.get(key)).toBeNull();
    expect(database.isGrantRevoked(owned.userId, owned.grantId)).toBe(true);
    for (const key of others) expect(await storage.get(key)).not.toBeNull();
    expect(database.isGrantRevoked(unrelated.userId, unrelated.grantId)).toBe(
      false,
    );
  });
  it('another client cannot revoke a known refresh token belonging to the owner client', async () => {
    const server = await authority();
    const clientId = await server.register();
    const attackerId = await server.register();
    const owned = { ...identity, clientId };
    const keys = await family(owned, 1);
    const refresh = 'owner:cli-grant:refresh-secret';
    await storage.put(
      grantKey(owned),
      JSON.stringify({
        id: owned.grantId,
        userId: owned.userId,
        clientId,
        refreshTokenId: createHash('sha256').update(refresh).digest('hex'),
      }),
    );
    expect(
      (await server.revoke(refresh, attackerId, 'refresh_token')).status,
    ).toBe(200);
    expect(await storage.get(keys[0]!)).not.toBeNull();
    expect(database.isGrantRevoked(owned.userId, owned.grantId)).toBe(false);
  });
  it('access-only revocation removes the matching access token but leaves the grant and sibling token usable', async () => {
    const server = await authority();
    const clientId = await server.register();
    const owned = { ...identity, clientId };
    const siblings = await family(owned, 1);
    const access = 'owner:cli-grant:access-secret';
    const id = createHash('sha256').update(access).digest('hex');
    await storage.put(
      tokenKey(owned, id),
      JSON.stringify({
        id,
        userId: owned.userId,
        grantId: owned.grantId,
        grant: { clientId },
      }),
    );
    expect((await server.revoke(access, clientId, 'access_token')).status).toBe(
      200,
    );
    expect(await storage.get(tokenKey(owned, id))).toBeNull();
    expect(await storage.get(siblings[0]!)).not.toBeNull();
    expect(await storage.get(grantKey(owned))).not.toBeNull();
    expect(database.isGrantRevoked(owned.userId, owned.grantId)).toBe(false);
  });
});
