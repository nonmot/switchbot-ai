import { env } from 'cloudflare:workers';
import { SELF, runInDurableObject } from 'cloudflare:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { expect, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker-provider.js';
import { GOOGLE_JWKS, GOOGLE_TOKEN, pkceChallenge } from '../src/security.js';
import type { Env } from '../src/env.js';
import { modelConsentForm } from '../../../scripts/consent-form-model.js';

export const ORIGIN = 'https://switchbot-ai.invalid';
export const RESOURCE = `${ORIGIN}/mcp`;
export const CONFIG = {
  devices: [
    { kind: 'hub3', alias: 'climate', deviceId: 'PRIVATE_HUB' },
    {
      kind: 'ir-light',
      alias: 'light',
      deviceId: 'PRIVATE_IR',
      hubAlias: 'climate',
      dedicatedOffConfirmed: true,
    },
  ],
};
let keys: Awaited<ReturnType<typeof generateKeyPair>>;
let jwks: { keys: Record<string, unknown>[] };
export async function initializeKeys() {
  keys = await generateKeyPair('RS256', { extractable: true });
  jwks = {
    keys: [
      {
        ...(await exportJWK(keys.publicKey)),
        kid: 'local',
        alg: 'RS256',
        use: 'sig',
      },
    ],
  };
}
export const authorityStub = () =>
  env.AUTHORITY.get(env.AUTHORITY.idFromName('authority-v1'));
export async function patchEnv(patch: Partial<Env>) {
  await runInDurableObject(authorityStub(), (instance) => {
    const target = instance as unknown as { env: Env };
    target.env = { ...target.env, ...patch };
  });
}
export async function resetAuthority() {
  await (await SELF.fetch(`${ORIGIN}/health`)).arrayBuffer();
  await runInDurableObject(authorityStub(), (instance, state) => {
    const target = instance as unknown as { env: Env };
    target.env = {
      ...target.env,
      OWNER_ISSUER: 'https://accounts.google.com',
      OWNER_SUB: 'owner-sub',
      REVOKED_CLIENT_IDS: '[]',
      DEVICE_CONFIG: JSON.stringify(CONFIG),
      ALLOWED_ORIGINS: '["https://client.invalid"]',
    };
    for (const table of [
      'request_limits',
      'oauth_kv',
      'oauth_consumed_refresh',
      'oauth_revoked_grants',
    ])
      state.storage.sql.exec(`DELETE FROM ${table}`);
  });
}
export function backend(hubKind: 'hub2' | 'hub3' = 'hub3') {
  const hubType = hubKind === 'hub2' ? 'Hub 2' : 'Hub 3';
  const codes = new Map<string, { nonce: string; challenge: string }>();
  const mode: {
    hubType: string;
    climate: Record<string, unknown>;
    parentId: string;
    claims: Record<string, unknown>;
    corrupt: boolean;
    expectedIrCommand: string;
    command: 'accepted' | 'rejected' | 'unknown' | 'disconnect' | 'timeout';
  } = {
    hubType,
    climate: {},
    parentId: 'PRIVATE_HUB',
    claims: {},
    corrupt: false,
    expectedIrCommand: 'turnOff',
    command: 'accepted',
  };
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url === GOOGLE_TOKEN) {
      const form = new URLSearchParams(String(init?.body));
      const code = codes.get(form.get('code') ?? '');
      expect(code).toBeDefined();
      expect(form.get('client_secret')).toBe('google-secret');
      expect(form.get('redirect_uri')).toBe(`${ORIGIN}/callback`);
      if ((await pkceChallenge(form.get('code_verifier')!)) !== code?.challenge)
        return Response.json({ error: 'invalid_grant' }, { status: 400 });
      const token = await new SignJWT({ nonce: code!.nonce, ...mode.claims })
        .setProtectedHeader({ alg: 'RS256', kid: 'local' })
        .setIssuer(String(mode.claims.iss ?? 'https://accounts.google.com'))
        .setSubject(String(mode.claims.sub ?? 'owner-sub'))
        .setAudience(
          (mode.claims.aud as string | string[] | undefined) ?? 'google-client',
        )
        .setIssuedAt(Number(mode.claims.iat ?? Math.floor(Date.now() / 1000)))
        .setExpirationTime(
          Number(mode.claims.exp ?? Math.floor(Date.now() / 1000) + 3600),
        )
        .sign(keys.privateKey);
      return Response.json({
        id_token: mode.corrupt ? `${token.slice(0, -8)}AAAAAAAA` : token,
        access_token: 'DISCARD_GOOGLE_TOKEN',
      });
    }
    if (url === GOOGLE_JWKS) return Response.json(jwks);
    if (url === 'https://api.switch-bot.com/v1.1/devices')
      return Response.json({
        statusCode: 100,
        body: {
          deviceList: [
            { deviceId: 'PRIVATE_CURTAIN', deviceType: 'Curtain3' },
            {
              deviceId: 'PRIVATE_HUB',
              deviceType: mode.hubType,
              deviceName: 'PRIVATE_NAME',
            },
          ],
          infraredRemoteList: [
            {
              deviceId: 'PRIVATE_IR',
              hubDeviceId: mode.parentId,
              remoteType: 'Light',
              deviceName: 'PRIVATE_NAME',
            },
          ],
        },
      });
    if (url.endsWith('/PRIVATE_CURTAIN/status'))
      return Response.json({
        statusCode: 100,
        body: {
          deviceId: 'PRIVATE_CURTAIN',
          deviceType: 'Curtain3',
          slidePosition: '100',
          battery: 5,
        },
      });
    if (url.endsWith('/PRIVATE_HUB/status'))
      return Response.json({
        statusCode: 100,
        body: {
          deviceId: 'PRIVATE_HUB',
          hubDeviceId: 'PRIVATE_HUB',
          deviceType: hubType,
          temperature: 20.5,
          humidity: 45,
          ...(hubKind === 'hub3'
            ? { onlineStatus: 'online' }
            : { lightLevel: 20, version: 'V4.2' }),
          ...mode.climate,
        },
      });
    if (url.endsWith('/PRIVATE_IR/commands')) {
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).get('sign')).toBeTruthy();
      expect(JSON.parse(String(init?.body))).toEqual({
        commandType: 'command',
        command: mode.expectedIrCommand,
        parameter: 'default',
      });
      if (mode.command === 'timeout') return new Response(new ReadableStream());
      if (mode.command === 'disconnect')
        throw new Error('PRIVATE_UPSTREAM_ERROR');
      return Response.json({
        statusCode: mode.command === 'rejected' ? 161 : 100,
        body: mode.command === 'unknown' ? { items: [{ code: 161 }] } : {},
      });
    }
    throw new Error('Unmocked outbound request');
  });
  vi.stubGlobal('fetch', fetcher);
  return {
    codes,
    mode,
    fetcher,
    switchbotCalls: () =>
      fetcher.mock.calls.filter(([url]) =>
        String(url).startsWith('https://api.switch-bot.com'),
      ),
    posts: () =>
      fetcher.mock.calls.filter(
        ([, init]) =>
          init?.method === 'POST' && String(init.body).includes('turnOff'),
      ),
  };
}
export function browser() {
  const cookies = new Map<string, string>();
  async function request(path: string | URL, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    if (cookies.size)
      headers.set(
        'Cookie',
        [...cookies].map(([key, value]) => `${key}=${value}`).join('; '),
      );
    const response = await SELF.fetch(new URL(path, ORIGIN).href, {
      ...init,
      headers,
      redirect: 'manual',
    });
    for (const value of response.headers.getAll('Set-Cookie')) {
      const pair = value.split(';')[0]!;
      const index = pair.indexOf('=');
      const key = pair.slice(0, index);
      if (/Max-Age=0/i.test(value)) cookies.delete(key);
      else cookies.set(key, pair.slice(index + 1));
    }
    return response;
  }
  return { request, cookies };
}
export async function register(
  clientName = '<script>untrusted</script>',
  redirectUris = ['http://127.0.0.1:4567/callback'],
) {
  const response = await SELF.fetch(`${ORIGIN}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  expect(response.status, await response.clone().text()).toBe(201);
  return ((await response.json()) as { client_id: string }).client_id;
}
export async function consent(
  clientId: string,
  scope = 'devices:read devices:control',
  requestBrowser = browser(),
) {
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: 'http://127.0.0.1:4567/callback',
    scope,
    resource: RESOURCE,
    state: 'original-client-state',
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: 'S256',
  });
  const response = await requestBrowser.request(`/authorize?${query}`);
  const html = await response.text();
  expect(response.status, html).toBe(200);
  expect(html).not.toContain('<script>untrusted');
  const documentUrl = new URL(`/authorize?${query}`, ORIGIN);
  const referrerPolicy = response.headers.get('Referrer-Policy');
  const form = modelConsentForm(documentUrl, referrerPolicy, html);
  return {
    requestBrowser,
    handle: form.handle,
    verifier,
    query,
    form,
    referrerPolicy,
    response,
  };
}
export async function approve(
  transaction: Awaited<ReturnType<typeof consent>>,
) {
  const response = await transaction.requestBrowser.request(
    transaction.form.actionUrl,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: transaction.form.origin,
      },
      body: new URLSearchParams({
        handle: transaction.handle,
        decision: 'approve',
      }).toString(),
    },
  );
  expect(response.status, await response.clone().text()).toBe(302);
  return new URL(response.headers.get('Location')!);
}
export async function grant(
  mock: ReturnType<typeof backend>,
  clientId: string,
  scope?: string,
) {
  const transaction = await consent(clientId, scope);
  const google = await approve(transaction);
  expect(google.searchParams.get('scope')).toBe('openid email');
  expect(google.searchParams.has('access_type')).toBe(false);
  const code = crypto.randomUUID();
  mock.codes.set(code, {
    nonce: google.searchParams.get('nonce')!,
    challenge: google.searchParams.get('code_challenge')!,
  });
  const response = await transaction.requestBrowser.request(
    `/callback?${new URLSearchParams({ state: google.searchParams.get('state')!, code })}`,
  );
  expect(response.status, await response.clone().text()).toBe(302);
  const redirect = new URL(response.headers.get('Location')!);
  expect(redirect.searchParams.get('state')).toBe('original-client-state');
  expect(redirect.searchParams.get('iss')).toBe(ORIGIN);
  return {
    code: redirect.searchParams.get('code')!,
    verifier: transaction.verifier,
  };
}
export async function token(
  clientId: string,
  parameters: Record<string, string>,
  contentType = 'application/x-www-form-urlencoded',
) {
  return SELF.fetch(`${ORIGIN}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body: new URLSearchParams({
      client_id: clientId,
      ...parameters,
    }).toString(),
  });
}
export interface Tokens {
  access_token: string;
  refresh_token: string;
  scope: string;
  resource: string;
}
export async function login(
  mock: ReturnType<typeof backend>,
  clientId: string,
  scope?: string,
): Promise<Tokens> {
  const authorization = await grant(mock, clientId, scope);
  const response = await token(clientId, {
    grant_type: 'authorization_code',
    code: authorization.code,
    code_verifier: authorization.verifier,
    redirect_uri: 'http://127.0.0.1:4567/callback',
    resource: RESOURCE,
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return response.json() as Promise<Tokens>;
}
export async function mcp(access: string) {
  const client = new Client(
    { name: 'authenticated-worker-test', version: '0.0.0' },
    { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
  );
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    fetch: async (input, init) => {
      const request = new Request(input as string | Request, init);
      request.headers.set('Authorization', `Bearer ${access}`);
      return SELF.fetch(request);
    },
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 1,
      maxReconnectionDelay: 1,
      reconnectionDelayGrowFactor: 1,
    },
  });
  await client.connect(transport);
  return client;
}
