import {
  SELF,
  abortAllDurableObjects,
  runInDurableObject,
} from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  boundedRequest,
  externalJson,
  GOOGLE_JWKS,
  readBounded,
  secureResponse,
} from '../src/security.js';
import { SqliteKV } from '../src/sqlite-kv.js';
import { authorityStub, backend, ORIGIN, resetAuthority } from './helpers.js';
beforeEach(resetAuthority);
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each(['unsafe-url', 'same-origin', 'no-referrer'])(
  'overwrites an incoming %s referrer policy with the trusted option or private default',
  async (incomingPolicy) => {
    for (const referrerPolicy of [
      undefined,
      'no-referrer',
      'same-origin',
    ] as const) {
      const response = secureResponse(
        new Response('fixture', {
          status: 201,
          headers: {
            'Referrer-Policy': incomingPolicy,
            'Cache-Control': 'public',
          },
        }),
        referrerPolicy === undefined ? undefined : { referrerPolicy },
      );
      expect(response.headers.get('Referrer-Policy')).toBe(
        referrerPolicy ?? 'no-referrer',
      );
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.get('Pragma')).toBe('no-cache');
      expect(response.headers.get('Content-Security-Policy')).toContain(
        "form-action 'self'",
      );
      expect(response.headers.get('X-Frame-Options')).toBe('DENY');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(response.status).toBe(201);
      expect(await response.text()).toBe('fixture');
    }
  },
);

it('bounds oversized ingress and recovers the authority queue', async () => {
  const response = await SELF.fetch(`${ORIGIN}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'x'.repeat(16_385),
  });
  expect(response.status).toBe(413);
  expect(
    (await SELF.fetch(`${ORIGIN}/.well-known/oauth-authorization-server`))
      .status,
  ).toBe(200);
});
it('persists unauthenticated rate limits across DO restart without storing peer addresses', async () => {
  await runInDurableObject(authorityStub(), (_, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO request_limits (key,count,expires_at) VALUES ('global',1000,?)",
      Math.floor(Date.now() / 1000) + 60,
    );
    const keys = state.storage.sql
      .exec<{ key: string }>('SELECT key FROM request_limits')
      .toArray();
    expect(keys.every(({ key }) => !key.includes('127.0.0.1'))).toBe(true);
  });
  await abortAllDurableObjects();
  expect(
    (await SELF.fetch(`${ORIGIN}/.well-known/oauth-authorization-server`))
      .status,
  ).toBe(429);
});
it('rejects DCR assertion-key egress before remote key lookup', async () => {
  const mock = backend();
  const response = await SELF.fetch(`${ORIGIN}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      redirect_uris: ['https://client.invalid/callback'],
      token_endpoint_auth_method: 'private_key_jwt',
      jwks_uri: 'https://evil.invalid/keys',
    }),
  });
  expect(response.status).toBe(400);
  expect(mock.fetcher).not.toHaveBeenCalled();
});
it('fails closed on storage errors and never logs exception details', async () => {
  const mock = backend();
  const failure = vi
    .spyOn(SqliteKV.prototype, 'get')
    .mockRejectedValue(new Error('PRIVATE_STORAGE_DETAILS'));
  const warn = vi.spyOn(console, 'warn');
  const error = vi.spyOn(console, 'error');
  const response = await SELF.fetch(`${ORIGIN}/mcp`, {
    method: 'POST',
    headers: { Authorization: 'Bearer owner:grant:PRIVATE_TOKEN' },
  });
  expect(response.status).toBe(503);
  expect(await response.text()).not.toMatch(/PRIVATE_|owner|grant/);
  expect(warn).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
  expect(mock.fetcher).not.toHaveBeenCalled();
  failure.mockRestore();
  expect((await SELF.fetch(`${ORIGIN}/mcp`)).status).toBe(401);
});
it('cancels stalled ingress reading at its own deadline', async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  const pending = readBounded(
    new Response(new ReadableStream({ cancel })),
    100,
    50,
  ).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(51);
  expect(await pending).toMatchObject({ status: 408 });
  expect(cancel).toHaveBeenCalledOnce();
});
it('bounds external header wait and aborts rather than leaving a mutation running', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>(
    async () => new Promise<Response>(() => undefined),
  );
  vi.stubGlobal('fetch', fetcher);
  const pending = externalJson(GOOGLE_JWKS).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(3001);
  expect(await pending).toMatchObject({ status: 503 });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
});
it('cancels declared oversize body before acquiring a reader and rejects oversized URLs', async () => {
  const cancel = vi.fn(() => new Promise<void>(() => undefined));
  const response = new Response(new ReadableStream({ cancel }), {
    headers: { 'Content-Length': '99999' },
  });
  await expect(readBounded(response, 100)).rejects.toMatchObject({
    status: 413,
  });
  expect(cancel).toHaveBeenCalledOnce();
  await expect(
    boundedRequest(new Request(`${ORIGIN}/?${'x'.repeat(8193)}`)),
  ).rejects.toMatchObject({ status: 414 });
});
