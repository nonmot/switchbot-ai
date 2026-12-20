import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { SELF } from 'cloudflare:test';
import {
  approve,
  backend,
  browser,
  consent,
  initializeKeys,
  ORIGIN,
  register,
  resetAuthority,
} from './helpers.js';

beforeAll(initializeKeys);
beforeEach(resetAuthority);
afterEach(() => vi.restoreAllMocks());

function expectSecurityHeaders(response: Response, policy = 'no-referrer') {
  expect(response.headers.get('Referrer-Policy')).toBe(policy);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('Pragma')).toBe('no-cache');
  expect(response.headers.get('Content-Security-Policy')).toBe(
    "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  expect(response.headers.get('X-Frame-Options')).toBe('DENY');
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
}

it('approves a policy-derived same-origin form POST and rejects replay', async () => {
  const mock = backend();
  const transaction = await consent(await register());
  const { actionUrl, handle, origin } = transaction.form;
  const submit = () =>
    transaction.requestBrowser.request(actionUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: origin,
      },
      body: new URLSearchParams({ handle, decision: 'approve' }).toString(),
    });
  const approved = await submit();
  expect(
    approved.status,
    `served policy: ${transaction.referrerPolicy}; modeled Origin: ${origin}`,
  ).toBe(302);
  expectSecurityHeaders(transaction.response, 'same-origin');
  expect(origin).toBe(ORIGIN);
  expectSecurityHeaders(approved);
  expect(new URL(approved.headers.get('Location')!).origin).toBe(
    'https://accounts.google.com',
  );
  const replay = await submit();
  expect(replay.status).toBe(400);
  expectSecurityHeaders(replay);
  expect(mock.fetcher).not.toHaveBeenCalled();
});

it.each([undefined, 'null', 'https://foreign.invalid'])(
  'rejects consent Origin %s without consuming the valid consent',
  async (origin) => {
    const mock = backend();
    const transaction = await consent(await register());
    const headers = new Headers({
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    if (origin !== undefined) headers.set('Origin', origin);
    const response = await transaction.requestBrowser.request(
      transaction.form.actionUrl,
      {
        method: 'POST',
        headers,
        body: new URLSearchParams({
          handle: transaction.handle,
          decision: 'approve',
        }).toString(),
      },
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'invalid_origin' });
    expect(response.headers.has('Location')).toBe(false);
    expectSecurityHeaders(response);
    expect((await approve(transaction)).origin).toBe(
      'https://accounts.google.com',
    );
    expect(mock.fetcher).not.toHaveBeenCalled();
  },
);

it('retains browser binding for a form with the correct modeled Origin', async () => {
  backend();
  const transaction = await consent(await register());
  const response = await browser().request(transaction.form.actionUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: transaction.form.origin,
    },
    body: new URLSearchParams({
      handle: transaction.handle,
      decision: 'approve',
    }).toString(),
  });
  expect(response.status).toBe(400);
  expectSecurityHeaders(response);
  expect((await approve(transaction)).origin).toBe(
    'https://accounts.google.com',
  );
});

it('keeps denial redirects private and rejects replay', async () => {
  const mock = backend();
  const transaction = await consent(await register());
  const submit = () =>
    transaction.requestBrowser.request(transaction.form.actionUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: transaction.form.origin,
      },
      body: new URLSearchParams({
        handle: transaction.handle,
        decision: 'deny',
      }).toString(),
    });
  const denied = await submit();
  expect(denied.status).toBe(302);
  expect(
    new URL(denied.headers.get('Location')!).searchParams.get('error'),
  ).toBe('access_denied');
  expectSecurityHeaders(denied);
  const replay = await submit();
  expect(replay.status).toBe(400);
  expectSecurityHeaders(replay);
  expect(mock.fetcher).not.toHaveBeenCalled();
});

it('keeps successful callbacks and callback errors private', async () => {
  const mock = backend();
  const transaction = await consent(await register());
  const google = await approve(transaction);
  const code = 'fixture-callback-code';
  mock.codes.set(code, {
    nonce: google.searchParams.get('nonce')!,
    challenge: google.searchParams.get('code_challenge')!,
  });
  const path = `/callback?${new URLSearchParams({ state: google.searchParams.get('state')!, code })}`;
  const response = await transaction.requestBrowser.request(path);
  expect(response.status).toBe(302);
  expectSecurityHeaders(response);
  const replay = await transaction.requestBrowser.request(path);
  expect(replay.status).toBe(400);
  expectSecurityHeaders(replay);
});

it.each([
  ['GET', '/authorize', 400],
  ['POST', '/authorize', 403],
  ['PUT', '/authorize', 404],
  ['GET', '/callback?state=bad&code=fixture-code', 400],
  ['GET', '/health', 200],
  ['GET', '/mcp', 401],
  ['GET', '/.well-known/oauth-authorization-server', 200],
  ['GET', '/.well-known/oauth-protected-resource/mcp', 200],
  ['POST', '/oauth/token', 400],
] as const)('keeps %s %s (%s) private', async (method, path, status) => {
  backend();
  const response = await SELF.fetch(`${ORIGIN}${path}`, { method });
  expect(response.status).toBe(status);
  expectSecurityHeaders(response);
});

it('keeps HEAD consent responses private even when GET would serve the document', async () => {
  backend();
  const transaction = await consent(await register());
  const response = await transaction.requestBrowser.request(
    `/authorize?${transaction.query}`,
    { method: 'HEAD' },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
  expectSecurityHeaders(response);
});
