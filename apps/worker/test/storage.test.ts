import { env } from 'cloudflare:workers';
import {
  evictDurableObject,
  runInDurableObject,
  runDurableObjectAlarm,
  SELF,
} from 'cloudflare:test';
import { expect, it } from 'vitest';
import { SqliteKV } from '../src/sqlite-kv.js';
import { MARKER_TTL } from '../src/security.js';
import { ORIGIN, authorityStub } from './helpers.js';

it('honors TTL/list pagination and persists real Workers SQLite across eviction', async () => {
  const stub = env.AUTHORITY.get(env.AUTHORITY.idFromName(crypto.randomUUID()));
  const now = Math.floor(Date.now() / 1000);
  await runInDurableObject(stub, async (_, state) => {
    const kv = new SqliteKV(state.storage.sql, {
      maxTokenLifetimeSeconds: 600,
      now: () => now,
    });
    await kv.put('page:a', 'first', { expirationTtl: 60 });
    await kv.put('page:b', JSON.stringify({ safe: true }), {
      expirationTtl: 120,
      metadata: { synthetic: true },
    });
    const page = await kv.list({ prefix: 'page:', limit: 1 });
    expect(page.keys.map((key) => key.name)).toEqual(['page:a']);
    expect(page.list_complete).toBe(false);
    if (!page.list_complete)
      expect(
        (await kv.list({ prefix: 'page:', limit: 1, cursor: page.cursor }))
          .keys[0]?.name,
      ).toBe('page:b');
  });
  await evictDurableObject(stub);
  await runInDurableObject(stub, async (_, state) => {
    const kv = new SqliteKV(state.storage.sql, {
      maxTokenLifetimeSeconds: 600,
      now: () => now + 61,
    });
    expect(await kv.get('page:a')).toBeNull();
    expect(await kv.get('page:b', 'json')).toEqual({ safe: true });
    expect(
      (await kv.list({ prefix: 'page:' })).keys.map((key) => key.name),
    ).toEqual(['page:b']);
    kv.cleanup();
    expect(
      state.storage.sql
        .exec<{ count: number }>(
          "SELECT count(*) AS count FROM oauth_kv WHERE key = 'page:a'",
        )
        .toArray()[0]?.count,
    ).toBe(0);
  });
});
it('persists consumed identities and family tombstones in Workers SQLite', async () => {
  const stub = env.AUTHORITY.get(env.AUTHORITY.idFromName(crypto.randomUUID()));
  const hash = 'a'.repeat(64);
  const identity = { userId: 'owner', grantId: 'grant', clientId: 'client' };
  await runInDurableObject(stub, async (_, state) => {
    const kv = new SqliteKV(state.storage.sql, {
      maxTokenLifetimeSeconds: MARKER_TTL,
    });
    expect(kv.consumeRefresh(hash, MARKER_TTL, identity)).toBe(true);
    expect(
      kv.consumeRefresh(hash, MARKER_TTL, { ...identity, grantId: 'other' }),
    ).toBe(false);
    await kv.put(
      'token:owner:grant:x',
      JSON.stringify({ userId: 'owner', grantId: 'grant' }),
    );
    kv.revokeGrant('owner', 'grant', MARKER_TTL);
    expect(await kv.get('token:owner:grant:x', 'json')).toBeNull();
  });
  await evictDurableObject(stub);
  await runInDurableObject(stub, (_, state) => {
    const kv = new SqliteKV(state.storage.sql, {
      maxTokenLifetimeSeconds: MARKER_TTL,
    });
    expect(kv.consumedRefreshIdentity(hash)).toEqual(identity);
    expect(kv.isGrantRevoked('owner', 'grant')).toBe(true);
  });
});
it('runs durable maintenance alarm and physically deletes expired transactions', async () => {
  await SELF.fetch(`${ORIGIN}/health`);
  const stub = authorityStub();
  await runInDurableObject(stub, async (_, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO oauth_kv (key,value,expires_at) VALUES ('upstream:expired', 'sensitive-encrypted-state', ?)",
      Math.floor(Date.now() / 1000) - 1,
    );
    await state.storage.setAlarm(Date.now() + 60_000);
  });
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  await runInDurableObject(stub, (_, state) => {
    expect(
      state.storage.sql
        .exec<{ count: number }>(
          "SELECT count(*) AS count FROM oauth_kv WHERE key = 'upstream:expired'",
        )
        .toArray()[0]?.count,
    ).toBe(0);
  });
});
