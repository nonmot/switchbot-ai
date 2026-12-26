import { afterEach, describe, expect, it, vi } from 'vitest';
import { request } from 'node:http';
import { rm } from 'node:fs/promises';
import {
  canonicalResource,
  CliOAuth,
  loopbackLogin,
  WorkerPolicy,
} from './oauth-client.js';
import {
  discovery,
  issuer,
  json,
  metadata,
  protectedMetadata,
  resource,
  seeded,
  temporaryDirectory,
  loopbackRequest,
} from './test-helpers.js';
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((fn) => fn()));
});

describe('Worker OAuth destination binding', () => {
  it.each([
    'http://worker.example/mcp',
    'https://user:pass@worker.example/mcp',
    `${resource}?x=1`,
    `${resource}#x`,
    `${issuer}/other`,
  ])('rejects unsafe resource %s', (value) => {
    expect(() => canonicalResource(value)).toThrow();
  });
  it('rejects malicious issuer/resource/token/register/revoke metadata before sending credentials', async () => {
    const malicious = [
      {
        protected: {
          ...protectedMetadata,
          authorization_servers: ['https://evil.example'],
        },
      },
      {
        protected: {
          ...protectedMetadata,
          resource: 'https://evil.example/mcp',
        },
      },
      ...[
        'issuer',
        'token_endpoint',
        'registration_endpoint',
        'revocation_endpoint',
      ].map((key) => ({
        metadata: { ...metadata, [key]: 'https://evil.example/steal' },
      })),
    ];
    for (const attack of malicious) {
      const calls: string[] = [];
      const network: typeof fetch = async (input, init) => {
        const url = String(input);
        calls.push(url);
        expect(init?.redirect).toBe('error');
        expect(new Headers(init?.headers).has('authorization')).toBe(false);
        expect(init?.body).toBeUndefined();
        if (url.includes('oauth-protected-resource'))
          return json(
            'protected' in attack ? attack.protected : protectedMetadata,
          );
        return json('metadata' in attack ? attack.metadata : metadata);
      };
      const { oauth, cleanup: remove } = await seeded(network);
      cleanup.push(remove);
      await expect(oauth.authorized(async () => undefined)).rejects.toThrow();
      expect(calls.every((url) => url.startsWith(issuer))).toBe(true);
      expect(await oauth.store.tokens('cli')).toBeDefined(); // discovery failed before refresh started
    }
  });
  it('rejects redirects and endpoint changes even within the Worker', async () => {
    const network = vi.fn(
      async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        expect(init?.redirect).toBe('error');
        return new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/steal' },
        });
      },
    );
    const policy = new WorkerPolicy(resource, network);
    await expect(policy.discover()).rejects.toThrow();
    expect(
      network.mock.calls.every(([input]) => String(input).startsWith(issuer)),
    ).toBe(true);
    const clean = new WorkerPolicy(resource);
    const state = {
      authorizationServerUrl: issuer,
      resourceMetadata: protectedMetadata,
      authorizationServerMetadata: metadata,
    };
    clean.validateDiscovery(state);
    expect(() =>
      clean.validateDiscovery({
        ...state,
        authorizationServerMetadata: {
          ...metadata,
          token_endpoint: `${issuer}/changed`,
        },
      }),
    ).toThrow('changed');
    const leak = vi.fn();
    await expect(
      new WorkerPolicy(resource, leak).fetch('https://evil.example/token', {
        body: 'secret',
        method: 'POST',
      }),
    ).rejects.toThrow();
    expect(leak).not.toHaveBeenCalled();
  });
});

describe('refresh and logout', () => {
  it('deletes refresh credentials before sending, preserves issuer and never retries an ambiguous refresh', async () => {
    let posts = 0;
    const fixture = await seeded(async (input, init) => {
      const found = discovery(String(input));
      if (found) return found;
      posts++;
      expect(init?.redirect).toBe('error');
      expect(await oauth.store.tokens('cli')).toBeUndefined();
      expect(new URLSearchParams(String(init?.body)).get('refresh_token')).toBe(
        'current-cli-refresh',
      );
      throw new TypeError('response lost after token consumed');
    });
    const oauth = fixture.oauth;
    cleanup.push(fixture.cleanup);
    const operation = vi.fn();
    await expect(oauth.authorized(operation)).rejects.toThrow('uncertain');
    await expect(oauth.authorized(operation)).rejects.toThrow('Login required');
    expect(posts).toBe(1);
    expect(operation).not.toHaveBeenCalled();
  });
  it('uses SDK refresh once and stores new issuer-bound tokens', async () => {
    const { oauth, cleanup: remove } = await seeded(async (input, init) => {
      const found = discovery(String(input));
      if (found) return found;
      expect(new URLSearchParams(String(init?.body)).get('resource')).toBe(
        resource,
      );
      return json({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        token_type: 'Bearer',
      });
    });
    cleanup.push(remove);
    expect(await oauth.authorized(async (token) => token)).toBe('new-access');
    expect(await oauth.store.tokens('cli')).toMatchObject({
      issuer,
      refresh_token: 'new-refresh',
    });
  });
  it('revokes only the current CLI refresh token using Provider 1.4.2 token endpoint', async () => {
    const bodies: URLSearchParams[] = [];
    const { oauth, cleanup: remove } = await seeded(async (input, init) => {
      const found = discovery(String(input));
      if (found) return found;
      expect(String(input)).toBe(metadata.revocation_endpoint);
      bodies.push(new URLSearchParams(String(init?.body)));
      return new Response(null, { status: 200 });
    });
    cleanup.push(remove);
    await oauth.store.exclusive(() =>
      oauth.store.saveTokens('ai-client', {
        issuer,
        access_token: 'ai',
        token_type: 'Bearer',
        refresh_token: 'ai-refresh',
      }),
    );
    await oauth.logout();
    expect(Object.fromEntries(bodies[0]!)).toEqual({
      token: 'current-cli-refresh',
      token_type_hint: 'refresh_token',
      client_id: 'cli',
    });
    expect(await oauth.store.tokens('cli')).toBeUndefined();
    expect((await oauth.store.tokens('ai-client'))?.refresh_token).toBe(
      'ai-refresh',
    );
  });
  it('reports unconfirmed remote revocation and retains local credentials', async () => {
    const { oauth, cleanup: remove } = await seeded(
      async (input) =>
        discovery(String(input)) ?? Promise.reject(new Error('lost response')),
    );
    cleanup.push(remove);
    await expect(oauth.logout()).rejects.toThrow('unconfirmed');
    expect(await oauth.store.tokens('cli')).toBeDefined();
  });
});

describe('external browser and exact loopback callback', () => {
  it('returns 400 for a malformed absolute request-target and preserves the pending login', async () => {
    const callback = await loopbackLogin(3000);
    cleanup.push(callback.close);
    const address = new URL(callback.redirectUrl);
    let settled = false;
    void callback.code.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    const invalid = await new Promise<{
      status: number | undefined;
      body: string;
    }>((resolve, reject) => {
      // Supply the raw request-target separately so the HTTP client does not parse it as a URL.
      const req = request(
        {
          hostname: '127.0.0.1',
          port: address.port,
          method: 'GET',
          path: 'http://[',
          headers: { Host: address.host },
        },
        (response) => {
          let body = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => {
            body += String(chunk);
          });
          response.once('error', reject);
          response.once('end', () =>
            resolve({ status: response.statusCode, body }),
          );
        },
      );
      req.setTimeout(1000, () =>
        req.destroy(new Error('Malformed callback request timed out')),
      );
      req.once('error', reject);
      req.end();
    });
    expect(invalid).toEqual({ status: 400, body: 'Invalid callback' });
    expect(settled).toBe(false);
    address.searchParams.set('state', callback.state);
    address.searchParams.set('code', 'valid-after-malformed');
    expect((await loopbackRequest(address)).status).toBe(200);
    expect(await callback.code).toBe('valid-after-malformed');
  });
  it('rejects wrong method/path/state/host and duplicate state without consuming pending login', async () => {
    const callback = await loopbackLogin(2000);
    cleanup.push(callback.close);
    const valid = new URL(callback.redirectUrl);
    valid.searchParams.set('state', callback.state);
    valid.searchParams.set('code', 'valid-code');
    const wrongPath = new URL(valid);
    wrongPath.pathname = '/other';
    const wrongState = new URL(valid);
    wrongState.searchParams.set('state', 'wrong');
    const duplicate = new URL(valid);
    duplicate.searchParams.append('state', callback.state);
    for (const [url, init] of [
      [valid, { method: 'POST' }],
      [wrongPath, {}],
      [wrongState, {}],
      [duplicate, {}],
    ] as const) {
      expect((await loopbackRequest(url, init)).status).toBe(400);
    }
    expect(
      await new Promise<number | undefined>((resolve, reject) => {
        const req = request(
          valid,
          { headers: { host: 'evil.example' } },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on('error', reject);
        req.end();
      }),
    ).toBe(400);
    expect((await loopbackRequest(valid)).status).toBe(200);
    expect(await callback.code).toBe('valid-code');
    expect((await loopbackRequest(valid)).status).toBe(400);
  });
  it('times out a pending callback', async () => {
    const callback = await loopbackLogin(20);
    cleanup.push(callback.close);
    await expect(callback.code).rejects.toThrow('timed out');
  });
  it.each([
    { scopes: ['devices:read'] },
    { scopes: ['devices:read', 'devices:control'] },
  ])(
    'requests both scopes through SDK discovery/DCR/PKCE when PRM advertises $scopes',
    async ({ scopes }) => {
      const root = await temporaryDirectory('sb-login-test-');
      cleanup.push(() => rm(root, { recursive: true, force: true }));
      let exchanges = 0;
      const oauth = new CliOAuth({
        serverUrl: resource,
        cacheDirectory: root,
        fetch: async (input, init) => {
          expect(init?.redirect).toBe('error');
          if (String(input).includes('oauth-protected-resource'))
            return json({ ...protectedMetadata, scopes_supported: scopes });
          const found = discovery(String(input));
          if (found) return found;
          if (String(input) === metadata.registration_endpoint) {
            expect(JSON.parse(String(init?.body))).toMatchObject({
              scope: 'devices:read devices:control',
            });
            return json(
              { ...JSON.parse(String(init?.body)), client_id: 'new-cli' },
              201,
            );
          }
          exchanges++;
          const params = new URLSearchParams(String(init?.body));
          expect(params.get('grant_type')).toBe('authorization_code');
          expect(params.get('code')).toBe('browser-code');
          expect(params.get('code_verifier')!.length).toBeGreaterThan(40);
          return json({
            access_token: 'access',
            refresh_token: 'refresh',
            token_type: 'Bearer',
          });
        },
      });
      await oauth.login(async (url) => {
        expect(url.origin).toBe(issuer);
        expect(url.searchParams.get('scope')).toBe(
          'devices:read devices:control',
        );
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
        const callback = new URL(url.searchParams.get('redirect_uri')!);
        callback.searchParams.set('code', 'browser-code');
        callback.searchParams.set('state', url.searchParams.get('state')!);
        expect((await loopbackRequest(callback)).status).toBe(200);
      });
      expect(exchanges).toBe(1);
      expect(await oauth.store.tokens('new-cli')).toMatchObject({
        issuer,
        refresh_token: 'refresh',
      });
    },
  );
});

it('bounds slow fetch, slow body reads and oversized decoded responses', async () => {
  const { boundedFetch } = await import('./oauth-client.js');
  await expect(
    boundedFetch(
      resource,
      undefined,
      async () => new Promise(() => undefined),
      20,
      100,
    ),
  ).rejects.toThrow('deadline');
  await expect(
    boundedFetch(
      resource,
      undefined,
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(1));
            },
          }),
        ),
      20,
      100,
    ),
  ).rejects.toThrow('deadline');
  await expect(
    boundedFetch(
      resource,
      undefined,
      async () => new Response('x'.repeat(101)),
      100,
      100,
    ),
  ).rejects.toThrow('large');
  await expect(
    boundedFetch(
      resource,
      undefined,
      async () => new Response('x', { headers: { 'content-length': '101' } }),
      100,
      100,
    ),
  ).rejects.toThrow('large');
});

it('clears credentials when a rotating refresh response omits a replacement token', async () => {
  const fixture = await seeded(
    async (input) =>
      discovery(String(input)) ??
      json({ access_token: 'fresh', token_type: 'Bearer' }),
  );
  cleanup.push(fixture.cleanup);
  await expect(fixture.oauth.authorized(async () => undefined)).rejects.toThrow(
    'credentials cleared',
  );
  expect(await fixture.oauth.store.tokens('cli')).toBeUndefined();
});
