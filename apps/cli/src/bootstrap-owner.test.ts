import { loopbackRequest } from './test-helpers.js';
import { beforeAll, expect, it } from 'vitest';
import { generateKeyPair, SignJWT, createLocalJWKSet, exportJWK } from 'jose';
import type { JWTVerifyGetKey, JWTPayload } from 'jose';
import { verifyGoogleOwner } from './bootstrap-owner.js';
let key: JWTVerifyGetKey;
let sign: (extra?: JWTPayload) => Promise<string>;
beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  key = createLocalJWKSet({
    keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'test', alg: 'RS256' }],
  });
  sign = (extra = {}) =>
    new SignJWT({ nonce: 'nonce', ...extra })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' })
      .setIssuer(
        typeof extra.iss === 'string'
          ? extra.iss
          : 'https://accounts.google.com',
      )
      .setSubject('owner-sub')
      .setAudience(extra.aud ?? 'desktop-client')
      .setIssuedAt()
      .setExpirationTime(extra.exp ?? '5m')
      .sign(pair.privateKey);
});
it('returns only signature-verified issuer and subject', async () => {
  expect(
    await verifyGoogleOwner(await sign(), {
      clientID: 'desktop-client',
      nonce: 'nonce',
      key,
    }),
  ).toEqual({ iss: 'https://accounts.google.com', sub: 'owner-sub' });
});
it.each([
  { nonce: 'wrong' },
  { aud: 'other-client' },
  { iss: 'https://evil.example' },
  { exp: 1 },
  { azp: 'other-client' },
  { aud: ['desktop-client', 'other-client'] },
])('rejects invalid identity binding %j', async (claims) => {
  await expect(
    verifyGoogleOwner(await sign(claims), {
      clientID: 'desktop-client',
      nonce: 'nonce',
      key,
    }),
  ).rejects.toThrow();
});
it('rejects a forged signature even when all claims match', async () => {
  const token = await sign();
  const pieces = token.split('.');
  pieces[2] = 'AAAA';
  await expect(
    verifyGoogleOwner(pieces.join('.'), {
      clientID: 'desktop-client',
      nonce: 'nonce',
      key,
    }),
  ).rejects.toThrow();
});
it('accepts multiple audiences only with an explicit matching authorized party', async () => {
  expect(
    await verifyGoogleOwner(
      await sign({
        aud: ['desktop-client', 'other-client'],
        azp: 'desktop-client',
      }),
      { clientID: 'desktop-client', nonce: 'nonce', key },
    ),
  ).toMatchObject({ sub: 'owner-sub' });
});

it('uses a fixed registered bootstrap callback with PKCE/nonce and no offline scope', async () => {
  const { createServer } = await import('node:http');
  const { bootstrapOwner } = await import('./bootstrap-owner.js');
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const pair = await generateKeyPair('RS256');
  const publicKey = {
    ...(await exportJWK(pair.publicKey)),
    kid: 'bootstrap',
    alg: 'RS256',
  };
  let nonce = '';
  const output: string[] = [];
  const calls: string[] = [];
  const owner = await bootstrapOwner({
    clientID: 'web-client',
    clientSecret: 'local-secret',
    loopbackPort: port,
    print: (text) => output.push(text),
    browser: async (url) => {
      expect(url.searchParams.get('redirect_uri')).toBe(
        `http://127.0.0.1:${port}/callback`,
      );
      expect(url.searchParams.get('scope')).toBe('openid email');
      expect(url.searchParams.get('access_type')).toBe('online');
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.has('client_secret')).toBe(false);
      nonce = url.searchParams.get('nonce')!;
      const callback = new URL(url.searchParams.get('redirect_uri')!);
      callback.searchParams.set('state', url.searchParams.get('state')!);
      callback.searchParams.set('code', 'google-code');
      expect((await loopbackRequest(callback)).status).toBe(200);
    },
    fetch: async (input, init) => {
      calls.push(String(input));
      expect(init?.redirect).toBe('error');
      if (String(input).endsWith('/certs'))
        return new Response(JSON.stringify({ keys: [publicKey] }), {
          headers: { 'content-type': 'application/json' },
        });
      expect(String(input)).toBe('https://oauth2.googleapis.com/token');
      const body = new URLSearchParams(String(init?.body));
      expect(body.get('code')).toBe('google-code');
      expect(body.get('client_secret')).toBe('local-secret');
      expect(body.get('code_verifier')!.length).toBeGreaterThan(40);
      const idToken = await new SignJWT({ nonce })
        .setProtectedHeader({ alg: 'RS256', kid: 'bootstrap' })
        .setIssuer('https://accounts.google.com')
        .setSubject('owner-sub')
        .setAudience('web-client')
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(pair.privateKey);
      return new Response(
        JSON.stringify({
          access_token: 'google-access',
          id_token: idToken,
          token_type: 'Bearer',
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    },
  });
  expect(owner).toEqual({
    iss: 'https://accounts.google.com',
    sub: 'owner-sub',
  });
  expect(output).toEqual([JSON.stringify(owner)]);
  expect(calls).toEqual([
    'https://oauth2.googleapis.com/token',
    'https://www.googleapis.com/oauth2/v3/certs',
  ]);
});
