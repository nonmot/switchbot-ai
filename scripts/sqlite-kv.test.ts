import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { SqliteKV } from '../apps/worker/src/sqlite-kv.js';
import type { SqlStorageLike, SqlValue } from '../apps/worker/src/sqlite-kv.js';

/** Node SQLite executes the exact production SQL; only the cursor shape is adapted. */
class NodeSql implements SqlStorageLike {
  readonly database = new DatabaseSync(':memory:');
  fail = false;
  exec<T extends Record<string, SqlValue>>(
    query: string,
    ...bindings: SqlValue[]
  ): { toArray(): T[] } {
    if (this.fail) throw new Error('injected storage failure');
    const values: SQLInputValue[] = bindings.map((value) =>
      value instanceof ArrayBuffer ? new Uint8Array(value) : value,
    );
    const result = this.database.prepare(query).all(...values);
    return { toArray: () => result as T[] };
  }
}
let sql: NodeSql;
let kv: SqliteKV;
let now: number;
const hash = 'a'.repeat(64);
const otherHash = 'b'.repeat(64);
const identity = { userId: 'owner', grantId: 'grant', clientId: 'cli' };
const grant = (userId = 'owner', id = 'grant') =>
  JSON.stringify({ id, userId, clientId: 'cli' });
const token = (userId = 'owner', grantId = 'grant') =>
  JSON.stringify({ id: 'token', userId, grantId });
beforeEach(() => {
  now = 1_000;
  sql = new NodeSql();
  kv = new SqliteKV(sql, { maxTokenLifetimeSeconds: 3600, now: () => now });
});
afterEach(() => {
  sql.database.close();
});

describe('Provider KV subset on SQLite', () => {
  it('gets text and typed JSON, replaces metadata atomically, deletes idempotently', async () => {
    expect(await kv.get('missing')).toBeNull();
    await kv.put('client:cli', JSON.stringify({ clientId: 'cli' }), {
      metadata: { scope: 'read' },
    });
    expect(await kv.get('client:cli', 'text')).toBe('{"clientId":"cli"}');
    expect(
      await kv.get<{ clientId: string }>('client:cli', { type: 'json' }),
    ).toEqual({ clientId: 'cli' });
    expect((await kv.list()).keys).toEqual([
      { name: 'client:cli', metadata: { scope: 'read' } },
    ]);
    await kv.put('client:cli', 'replacement');
    expect((await kv.list()).keys).toEqual([{ name: 'client:cli' }]);
    await kv.delete('client:cli');
    await kv.delete('client:cli');
    expect(await kv.get('client:cli')).toBeNull();
    await kv.put('plain', 'not-json');
    await expect(kv.get('plain', 'json')).rejects.toThrow();
  });
  it('enforces absolute/relative expiry at the exact second on get and list before cleanup', async () => {
    await kv.put('a', 'ttl', { expirationTtl: 5 });
    await kv.put('b', 'absolute', { expiration: 1005, metadata: null });
    await kv.put('forever-client', 'persistent');
    now = 1004;
    expect(await kv.get('a')).toBe('ttl');
    expect((await kv.list()).keys).toContainEqual({
      name: 'b',
      expiration: 1005,
      metadata: null,
    });
    now = 1005;
    expect(await kv.get('a')).toBeNull();
    expect(await kv.get('b')).toBeNull();
    expect((await kv.list()).keys).toEqual([{ name: 'forever-client' }]);
    expect(
      sql
        .exec<{ count: number }>('SELECT COUNT(*) AS count FROM oauth_kv')
        .toArray()[0]!.count,
    ).toBe(3);
    kv.cleanup();
    expect(
      sql
        .exec<{ count: number }>('SELECT COUNT(*) AS count FROM oauth_kv')
        .toArray()[0]!.count,
    ).toBe(1);
  });
  it('caps Provider record lifetime and honors embedded expiry despite Provider KV TTL clamping', async () => {
    await kv.put('grant:owner:grant', grant());
    await kv.put(
      'token:owner:grant:short',
      JSON.stringify({ userId: 'owner', grantId: 'grant', expiresAt: 1010 }),
      { expirationTtl: 60 },
    );
    await kv.put('token:owner:grant:long', token(), { expirationTtl: 20_000 });
    now = 1010;
    expect(await kv.get('token:owner:grant:short', 'json')).toBeNull();
    now = 4600;
    expect(await kv.get('grant:owner:grant')).toBeNull();
    expect(await kv.get('token:owner:grant:long')).toBeNull();
  });
  it('matches percent/underscore/backslash prefixes literally, safely binds SQL, and round-trips Unicode cursors', async () => {
    for (const key of [
      'a%:1',
      'abc:1',
      'a_:1',
      'a\\:1',
      "a' OR 1=1--",
      '東京:一',
      '東京:二',
    ])
      await kv.put(key, key);
    expect(
      (await kv.list({ prefix: 'a%' })).keys.map((key) => key.name),
    ).toEqual(['a%:1']);
    expect(
      (await kv.list({ prefix: 'a_' })).keys.map((key) => key.name),
    ).toEqual(['a_:1']);
    expect(
      (await kv.list({ prefix: 'a\\' })).keys.map((key) => key.name),
    ).toEqual(['a\\:1']);
    expect(
      (await kv.list({ prefix: "a'" })).keys.map((key) => key.name),
    ).toEqual(["a' OR 1=1--"]);
    const page = await kv.list({ prefix: '東京:', limit: 1 });
    expect(page.list_complete).toBe(false);
    if (page.list_complete) throw new Error('Expected cursor');
    const next = await kv.list({
      prefix: '東京:',
      cursor: page.cursor,
      limit: 1,
    });
    expect(next.keys).toHaveLength(1);
    expect(next.keys[0]!.name).not.toBe(page.keys[0]!.name);
    await expect(
      kv.list({ prefix: 'different:', cursor: page.cursor }),
    ).rejects.toThrow('binding');
  });
  it('uses stable keyset pagination when previously listed keys are deleted', async () => {
    for (const key of ['token-a', 'token-b', 'token-c', 'token-d', 'token-e'])
      await kv.put(key, key);
    const page = await kv.list({ prefix: 'token-', limit: 2 });
    if (page.list_complete) throw new Error('Expected cursor');
    expect(page.keys.map((key) => key.name)).toEqual(['token-a', 'token-b']);
    await Promise.all(page.keys.map((key) => kv.delete(key.name)));
    await kv.delete('token-c');
    await kv.put('token-bb', 'inserted-after-cursor');
    const next = await kv.list({
      prefix: 'token-',
      limit: 2,
      cursor: page.cursor,
    });
    expect(next.keys.map((key) => key.name)).toEqual(['token-bb', 'token-d']);
    if (next.list_complete) throw new Error('Expected cursor');
    await Promise.all(next.keys.map((key) => kv.delete(key.name)));
    const last = await kv.list({
      prefix: 'token-',
      limit: 2,
      cursor: next.cursor,
    });
    expect(last).toMatchObject({
      list_complete: true,
      keys: [{ name: 'token-e' }],
    });
  });
  it('rejects invalid TTL/cursor/options and malformed Provider identity records', async () => {
    await expect(kv.put('a', 'a', { expirationTtl: 0 })).rejects.toThrow();
    await expect(kv.put('a', 'a', { expirationTtl: 1.5 })).rejects.toThrow();
    await expect(
      kv.put('a', 'a', { expiration: 1001, expirationTtl: 1 }),
    ).rejects.toThrow();
    await expect(kv.list({ cursor: 'not valid' })).rejects.toThrow();
    await expect(kv.list({ limit: 0 })).rejects.toThrow();
    await expect(kv.list({ limit: 1001 })).rejects.toThrow();
    await expect(kv.put('token:looks:valid:key', '{}')).rejects.toThrow(
      'identity',
    );
    await expect(
      kv.put(
        'grant:looks:valid',
        JSON.stringify({ userId: 'owner', grantId: 'wrong-field' }),
      ),
    ).rejects.toThrow('grant binding');
    await expect(
      kv.put(
        'token:x',
        JSON.stringify({
          userId: 'owner',
          grantId: 'grant',
          expiresAt: 'tomorrow',
        }),
      ),
    ).rejects.toThrow('expiration');
  });
});

describe('durable replay markers and grant tombstones', () => {
  it('atomically consumes a digest once across adapter instances and retains it for the full token lifetime', () => {
    const second = new SqliteKV(sql, {
      maxTokenLifetimeSeconds: 3600,
      now: () => now,
    });
    expect(kv.consumeRefresh(hash, 3600, identity)).toBe(true);
    expect(second.consumeRefresh(hash, 3600, identity)).toBe(false);
    expect(second.isRefreshConsumed(hash)).toBe(true);
    expect(kv.consumeRefresh(otherHash, 7200, identity)).toBe(true);
    now = 4599;
    expect(second.consumeRefresh(hash, 3600, identity)).toBe(false);
    now = 4600;
    expect(kv.isRefreshConsumed(hash)).toBe(false);
    expect(second.consumeRefresh(hash, 3600, identity)).toBe(true);
    expect(kv.isRefreshConsumed(otherHash)).toBe(true);
    expect(() => kv.consumeRefresh(hash, 10, identity)).toThrow('retention');
    expect(() =>
      kv.consumeRefresh('raw-token:owner:secret', 3600, identity),
    ).toThrow('SHA-256');
  });
  it('hides revoked token and grant reads/list immediately using JSON identities, never inferred key IDs', async () => {
    // Deliberately unrelated key IDs show that only validated embedded records determine ownership.
    await kv.put('grant:misleading:key', grant('owner:a', 'g:b'));
    await kv.put('token:misleading:key:hash', token('owner:a', 'g:b'));
    await kv.put('token:other:grant:hash', token('other', 'grant'));
    await kv.put('client:cli', 'unrelated-client');
    kv.revokeGrant('owner:a', 'g:b');
    expect(kv.isGrantRevoked('owner:a', 'g:b')).toBe(true);
    expect(await kv.get('grant:misleading:key', 'json')).toBeNull();
    expect(await kv.get('token:misleading:key:hash')).toBeNull();
    expect((await kv.list()).keys.map((key) => key.name)).toEqual([
      'client:cli',
      'token:other:grant:hash',
    ]);
    await expect(
      kv.put('token:new:key:hash', token('owner:a', 'g:b')),
    ).rejects.toThrow('revoked');
    await expect(
      kv.put('grant:misleading:key', grant('owner:a', 'g:b')),
    ).rejects.toThrow('revoked');
    kv.cleanup();
    expect(kv.isGrantRevoked('owner:a', 'g:b')).toBe(true);
    expect((await kv.list()).keys).toHaveLength(2);
  });
  it('extends repeated revocation retention and cleanup cannot resurrect expired or revoked records', async () => {
    await kv.put('grant:owner:grant', grant());
    await kv.put('token:owner:grant:token', token());
    kv.revokeGrant('owner', 'grant');
    kv.consumeRefresh(hash, 3600, identity);
    now = 2000;
    kv.revokeGrant('owner', 'grant', 7200);
    now = 5000;
    kv.cleanup();
    expect(kv.isGrantRevoked('owner', 'grant')).toBe(true);
    expect(kv.isRefreshConsumed(hash)).toBe(false);
    now = 9200;
    expect(kv.isGrantRevoked('owner', 'grant')).toBe(true); // fail closed until cleanup
    kv.cleanup();
    expect(kv.isGrantRevoked('owner', 'grant')).toBe(false);
    expect(await kv.get('token:owner:grant:token')).toBeNull();
    expect(await kv.get('grant:owner:grant')).toBeNull();
    await kv.put('grant:new:grant', grant('owner', 'grant')); // new issuance is allowed after all stale lifetimes elapsed
  });
  it('does not delete tombstones if cleanup storage operations fail', async () => {
    kv.revokeGrant('owner', 'grant');
    now = 10_000;
    sql.fail = true;
    expect(() => kv.cleanup()).toThrow('storage failure');
    sql.fail = false;
    expect(kv.isGrantRevoked('owner', 'grant')).toBe(true);
  });
});

it('propagates every storage failure instead of converting errors into missing records', async () => {
  sql.fail = true;
  await expect(kv.get('key')).rejects.toThrow('storage failure');
  await expect(kv.put('key', 'value')).rejects.toThrow('storage failure');
  await expect(kv.delete('key')).rejects.toThrow('storage failure');
  await expect(kv.list()).rejects.toThrow('storage failure');
  expect(() => kv.consumeRefresh(hash, 3600, identity)).toThrow(
    'storage failure',
  );
  expect(() => kv.isRefreshConsumed(hash)).toThrow('storage failure');
  expect(() => kv.consumedRefreshIdentity(hash)).toThrow('storage failure');
  expect(() => kv.revokeGrant('owner', 'grant')).toThrow('storage failure');
  expect(() => kv.isGrantRevoked('owner', 'grant')).toThrow('storage failure');
  expect(() => new SqliteKV(sql, { maxTokenLifetimeSeconds: 3600 })).toThrow(
    'storage failure',
  );
});

it('automatically tombstones Provider grant deletion using the stored JSON identity', async () => {
  await kv.put('grant:misleading:key', grant('real-user', 'real-grant'));
  await kv.put('token:real:key:hash', token('real-user', 'real-grant'));
  await kv.delete('grant:misleading:key');
  expect(kv.isGrantRevoked('real-user', 'real-grant')).toBe(true);
  expect(kv.isGrantRevoked('misleading', 'key')).toBe(false);
  expect(await kv.get('token:real:key:hash')).toBeNull();
  await expect(
    kv.put('grant:misleading:key', grant('real-user', 'real-grant')),
  ).rejects.toThrow('revoked');
  await kv.delete('grant:already:absent'); // Missing records never infer tombstone IDs from a key.
  expect(kv.isGrantRevoked('already', 'absent')).toBe(false);
});

it('retains refresh markers and tombstones after closing and reopening the SQLite database', async () => {
  const { mkdtemp, realpath, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = await mkdtemp(
    join(await realpath(tmpdir()), 'sb-sqlite-test-'),
  );
  const path = join(directory, 'oauth.sqlite');
  let database = new DatabaseSync(path);
  const persisted: SqlStorageLike = {
    exec<T extends Record<string, SqlValue>>(
      query: string,
      ...bindings: SqlValue[]
    ) {
      const values: SQLInputValue[] = bindings.map((value) =>
        value instanceof ArrayBuffer ? new Uint8Array(value) : value,
      );
      const rows = database.prepare(query).all(...values);
      return { toArray: () => rows as T[] };
    },
  };
  try {
    const first = new SqliteKV(persisted, {
      maxTokenLifetimeSeconds: 3600,
      now: () => now,
    });
    for (const generation of [hash, otherHash, 'c'.repeat(64)])
      expect(first.consumeRefresh(generation, 3600, identity)).toBe(true);
    await first.put('token:owner:grant:token', token());
    first.revokeGrant('owner', 'grant');
    database.close();
    database = new DatabaseSync(path);
    const reopened = new SqliteKV(persisted, {
      maxTokenLifetimeSeconds: 3600,
      now: () => now,
    });
    expect(reopened.consumeRefresh(hash, 3600, identity)).toBe(false);
    for (const generation of [hash, otherHash, 'c'.repeat(64)]) {
      expect(reopened.consumedRefreshIdentity(generation)).toEqual(identity);
      expect(reopened.consumeRefresh(generation, 3600, identity)).toBe(false);
    }
    expect(reopened.isGrantRevoked('owner', 'grant')).toBe(true);
    expect(await reopened.get('token:owner:grant:token')).toBeNull();
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('binds every consumed generation to its validated family and never replaces an active mapping', async () => {
  const generations = ['0', '1', '2'].map((character) => character.repeat(64));
  const another = {
    userId: 'owner',
    grantId: 'other-grant',
    clientId: 'ai-client',
  };
  await kv.put('grant:owner:grant', grant());
  await kv.put('token:owner:grant:latest', token());
  await kv.put('token:owner:other-grant:latest', token('owner', 'other-grant'));
  for (const digest of generations)
    expect(kv.consumeRefresh(digest, 3600, identity)).toBe(true);
  expect(kv.consumeRefresh(generations[0]!, 7200, another)).toBe(false);
  expect(kv.consumedRefreshIdentity(generations[0]!)).toEqual(identity);
  expect(kv.consumedRefreshIdentity('f'.repeat(64))).toBeNull();
  const replay = kv.consumedRefreshIdentity(generations[0]!);
  if (!replay) throw new Error('Missing trusted replay mapping');
  kv.revokeGrant(replay.userId, replay.grantId, 3600);
  expect(await kv.get('token:owner:grant:latest')).toBeNull();
  expect(await kv.get('token:owner:other-grant:latest')).not.toBeNull();
  now = 4600;
  expect(kv.consumedRefreshIdentity(generations[0]!)).toBeNull();
  expect(kv.consumeRefresh(generations[0]!, 3600, another)).toBe(true);
  expect(kv.consumedRefreshIdentity(generations[0]!)).toEqual(another);
});

it('migrates legacy consumed hashes without inventing trusted identities or losing replay protection', () => {
  const legacy = new NodeSql();
  try {
    legacy.exec(
      'CREATE TABLE oauth_consumed_refresh (hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)',
    );
    legacy.exec('INSERT INTO oauth_consumed_refresh VALUES (?, ?)', hash, 4600);
    const upgraded = new SqliteKV(legacy, {
      maxTokenLifetimeSeconds: 3600,
      now: () => now,
    });
    expect(upgraded.isRefreshConsumed(hash)).toBe(true);
    expect(upgraded.consumedRefreshIdentity(hash)).toBeNull();
    expect(upgraded.consumeRefresh(hash, 3600, identity)).toBe(false);
    expect(upgraded.consumeRefresh(otherHash, 3600, identity)).toBe(true);
    expect(upgraded.consumedRefreshIdentity(otherHash)).toEqual(identity);
  } finally {
    legacy.database.close();
  }
});

it('requires a complete validated identity before consuming any digest', () => {
  // Runtime check protects the JS boundary in addition to the required TypeScript argument.
  const invoke = kv.consumeRefresh.bind(kv) as (
    hash: string,
    seconds: number,
    identity?: unknown,
  ) => boolean;
  expect(() => invoke(hash, 3600)).toThrow('identity');
  expect(() =>
    invoke(hash, 3600, { userId: 'owner', grantId: 'grant' }),
  ).toThrow('identity');
  expect(kv.isRefreshConsumed(hash)).toBe(false);
});
