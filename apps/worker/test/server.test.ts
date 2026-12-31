import { SELF, runInDurableObject } from 'cloudflare:test';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { publicEnvelopeSchema } from '@switchbot-ai/contracts';
import { SqliteKV } from '../src/sqlite-kv.js';
import { pkceChallenge, sha256 } from '../src/security.js';
import {
  approve,
  authorityStub,
  backend,
  browser,
  CONFIG,
  consent,
  grant,
  initializeKeys,
  login,
  mcp,
  ORIGIN,
  patchEnv,
  register,
  resetAuthority,
  RESOURCE,
  token,
  type Tokens,
} from './helpers.js';

beforeAll(initializeKeys);
beforeEach(resetAuthority);
afterEach(() => vi.restoreAllMocks());

async function refresh(clientId: string, value: string, contentType?: string) {
  return token(
    clientId,
    { grant_type: 'refresh_token', refresh_token: value, resource: RESOURCE },
    contentType,
  );
}
describe('Google browser identity and immutable authorization binding', () => {
  it('uses escaped consent, browser-bound single-use handles, PKCE and issuer/state binding', async () => {
    const mock = backend();
    const clientId = await register();
    const transaction = await consent(clientId);
    const otherBrowser = browser();
    const bad = await otherBrowser.request('/authorize', {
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
    expect(bad.status).toBe(400);
    const google = await approve(transaction);
    expect(google.origin).toBe('https://accounts.google.com');
    const replay = await transaction.requestBrowser.request('/authorize', {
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
    expect(replay.status).toBe(400);
    const code = 'google-code';
    mock.codes.set(code, {
      nonce: google.searchParams.get('nonce')!,
      challenge: google.searchParams.get('code_challenge')!,
    });
    const callback = `/callback?${new URLSearchParams({ state: google.searchParams.get('state')!, code })}`;
    expect((await otherBrowser.request(callback)).status).toBe(400);
    const response = await transaction.requestBrowser.request(callback);
    expect(response.status).toBe(302);
    const result = new URL(response.headers.get('Location')!);
    expect(result.searchParams.get('state')).toBe('original-client-state');
    expect(result.searchParams.get('iss')).toBe(ORIGIN);
    expect((await transaction.requestBrowser.request(callback)).status).toBe(
      400,
    );
    expect(mock.switchbotCalls()).toHaveLength(0);
  });
  it('rejects added consent scope/redirect fields and swapping state across browser transactions', async () => {
    const mock = backend();
    const clientId = await register();
    const first = await consent(clientId);
    const injected = await first.requestBrowser.request('/authorize', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: first.form.origin,
      },
      body: new URLSearchParams({
        handle: first.handle,
        decision: 'approve',
        scope: 'devices:control',
        redirect_uri: 'https://evil.invalid',
      }).toString(),
    });
    expect(injected.status).toBe(400);
    const firstGoogle = await approve(first);
    const second = await consent(clientId);
    const secondGoogle = await approve(second);
    expect(
      (
        await second.requestBrowser.request(
          `/callback?state=${firstGoogle.searchParams.get('state')}&code=not-exchanged`,
        )
      ).status,
    ).toBe(400);
    expect(firstGoogle.searchParams.get('state')).not.toBe(
      secondGoogle.searchParams.get('state'),
    );
    expect(mock.fetcher).not.toHaveBeenCalled();
  });
  it.each([
    { nonce: 'wrong' },
    { iss: 'https://evil.invalid' },
    { sub: 'another-owner' },
    { aud: 'other-client' },
    { aud: ['google-client', 'other-client'] },
    { aud: ['google-client', 'other-client'], azp: 'other-client' },
    { azp: 'other-client' },
    { exp: 1 },
    { iat: 1 },
  ])(
    'refuses invalid Google claims %j before any device API',
    async (claims) => {
      const mock = backend();
      mock.mode.claims = claims;
      const clientId = await register();
      await expect(login(mock, clientId)).rejects.toThrow();
      expect(mock.switchbotCalls()).toHaveLength(0);
    },
  );
  it('rejects altered signatures and bad state without leaking tokens', async () => {
    const mock = backend();
    mock.mode.corrupt = true;
    await expect(login(mock, await register())).rejects.toThrow();
    expect(
      (await SELF.fetch(`${ORIGIN}/callback?state=bad&code=PRIVATE_CODE`))
        .status,
    ).toBe(400);
    expect(mock.switchbotCalls()).toHaveLength(0);
  });
  it('rejects unregistered redirect changes, unsupported scopes and plain PKCE', async () => {
    const mock = backend();
    const clientId = await register();
    const initial = await consent(clientId);
    for (const patch of [
      { redirect_uri: 'https://evil.invalid/cb' },
      { scope: 'openid' },
      { code_challenge_method: 'plain' },
      { resource: 'https://evil.invalid/mcp' },
    ]) {
      const query = new URLSearchParams(initial.query);
      for (const [key, value] of Object.entries(patch)) query.set(key, value);
      expect(
        (await SELF.fetch(`${ORIGIN}/authorize?${query}`)).status,
      ).toBeGreaterThanOrEqual(400);
    }
    expect(mock.switchbotCalls()).toHaveLength(0);
  });
});

describe('code single use, refresh replay and per-client revocation', () => {
  it('allows only one concurrent code exchange and rejects wrong verifier/redirect/resource', async () => {
    const mock = backend();
    const clientId = await register();
    const auth = await grant(mock, clientId);
    const good = {
      grant_type: 'authorization_code',
      code: auth.code,
      code_verifier: auth.verifier,
      redirect_uri: 'http://127.0.0.1:4567/callback',
      resource: RESOURCE,
    };
    for (const patch of [
      { code_verifier: 'wrong' },
      { redirect_uri: 'https://evil.invalid' },
      { resource: 'https://evil.invalid/mcp' },
    ])
      expect((await token(clientId, { ...good, ...patch })).status).toBe(400);
    const pair = await Promise.all([
      token(clientId, good),
      token(clientId, good),
    ]);
    expect(pair.map((response) => response.status).sort()).toEqual([200, 400]);
    expect(mock.switchbotCalls()).toHaveLength(0);
  });
  it('persists replay guard for mixed-case MIME and revokes a racing refresh family', async () => {
    const mock = backend();
    const clientId = await register();
    const tokens = await login(mock, clientId);
    const first = await refresh(
      clientId,
      tokens.refresh_token,
      'Application/X-Www-Form-Urlencoded ; charset=UTF-8',
    );
    expect(first.status, await first.clone().text()).toBe(200);
    const rotated = (await first.json()) as Tokens;
    const digest = await sha256(tokens.refresh_token);
    await runInDurableObject(authorityStub(), (_, state) => {
      const kv = new SqliteKV(state.storage.sql, {
        maxTokenLifetimeSeconds: 2_592_600,
      });
      expect(kv.consumedRefreshIdentity(digest)?.clientId).toBe(clientId);
    });
    const race = await Promise.all([
      refresh(clientId, rotated.refresh_token),
      refresh(clientId, rotated.refresh_token),
    ]);
    expect(race.map((response) => response.status).sort()).toEqual([200, 400]);
    const latest = (await race
      .find((response) => response.status === 200)!
      .json()) as Tokens;
    expect(
      (
        await SELF.fetch(RESOURCE, {
          headers: { Authorization: `Bearer ${latest.access_token}` },
        })
      ).status,
    ).toBe(401);
    expect((await refresh(clientId, latest.refresh_token)).status).toBe(400);
  });
  it('revokes the latest generation on oldest consumed-token replay while isolating another client', async () => {
    const mock = backend();
    const clientId = await register();
    const other = await register('other-client');
    const original = await login(mock, clientId);
    const independent = await login(mock, other);
    let latest = original;
    for (let index = 0; index < 3; index++) {
      const response = await refresh(clientId, latest.refresh_token);
      expect(response.status).toBe(200);
      latest = (await response.json()) as Tokens;
    }
    expect((await refresh(clientId, original.refresh_token)).status).toBe(400);
    expect((await refresh(clientId, latest.refresh_token)).status).toBe(400);
    expect(
      (
        await SELF.fetch(RESOURCE, {
          headers: { Authorization: `Bearer ${latest.access_token}` },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await SELF.fetch(RESOURCE, {
          headers: { Authorization: `Bearer ${independent.access_token}` },
        })
      ).status,
    ).toBe(405);
    expect((await refresh(other, independent.refresh_token)).status).toBe(200);
  });
  it('does not consume refresh for wrong client/resource/duplicate parameters', async () => {
    const mock = backend();
    const clientId = await register();
    const other = await register('other');
    const tokens = await login(mock, clientId);
    expect((await refresh(other, tokens.refresh_token)).status).toBe(400);
    expect(
      (
        await token(clientId, {
          grant_type: 'refresh_token',
          refresh_token: tokens.refresh_token,
          resource: 'https://evil.invalid/mcp',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await SELF.fetch(`${ORIGIN}/oauth/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `client_id=${clientId}&grant_type=refresh_token&refresh_token=${encodeURIComponent(tokens.refresh_token)}&refresh_token=other`,
        })
      ).status,
    ).toBe(400);
    expect((await refresh(clientId, tokens.refresh_token)).status).toBe(200);
  });
  it('keeps refresh consumption after token persistence fails and suppresses dependency diagnostics', async () => {
    const mock = backend();
    const clientId = await register();
    const tokens = await login(mock, clientId);
    const original = SqliteKV.prototype.put;
    const warn = vi.spyOn(console, 'warn');
    const failure = vi
      .spyOn(SqliteKV.prototype, 'put')
      .mockImplementation(async function (this: SqliteKV, key, value, options) {
        if (key.startsWith('token:'))
          throw new Error('PRIVATE_STORAGE_DETAILS');
        return original.call(this, key, value, options);
      });
    const response = await refresh(clientId, tokens.refresh_token);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toMatch(/PRIVATE_|grant|token:/);
    failure.mockRestore();
    expect((await refresh(clientId, tokens.refresh_token)).status).toBe(400);
    expect(warn).not.toHaveBeenCalled();
  });
  it('revokes only the presented access token, then revokes its family by refresh', async () => {
    const mock = backend();
    const clientId = await register();
    const otherId = await register('other');
    const first = await login(mock, clientId);
    const other = await login(mock, otherId);
    expect(
      (
        await token(clientId, {
          token: first.access_token,
          token_type_hint: 'access_token',
        })
      ).status,
    ).toBe(200);
    const rotatedResponse = await refresh(clientId, first.refresh_token);
    expect(rotatedResponse.status).toBe(200);
    const rotated = (await rotatedResponse.json()) as Tokens;
    expect(
      (
        await token(clientId, {
          token: rotated.refresh_token,
          token_type_hint: 'refresh_token',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await SELF.fetch(RESOURCE, {
          headers: { Authorization: `Bearer ${rotated.access_token}` },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await SELF.fetch(RESOURCE, {
          headers: { Authorization: `Bearer ${other.access_token}` },
        })
      ).status,
    ).toBe(405);
  });
  it('rechecks owner and client denylist on access and refresh, denying malformed policy', async () => {
    const mock = backend();
    const clientId = await register();
    const otherId = await register('other');
    const first = await login(mock, clientId);
    const other = await login(mock, otherId);
    await patchEnv({ REVOKED_CLIENT_IDS: JSON.stringify([clientId]) });
    expect(
      (
        await SELF.fetch(RESOURCE, {
          headers: { Authorization: `Bearer ${first.access_token}` },
        })
      ).status,
    ).toBe(403);
    expect((await refresh(clientId, first.refresh_token)).status).toBe(400);
    expect(
      (
        await SELF.fetch(RESOURCE, {
          headers: { Authorization: `Bearer ${other.access_token}` },
        })
      ).status,
    ).toBe(405);
    await expect(consent(clientId)).rejects.toThrow();
    await patchEnv({ REVOKED_CLIENT_IDS: 'invalid-json' });
    expect(
      (
        await SELF.fetch(RESOURCE, {
          headers: { Authorization: `Bearer ${other.access_token}` },
        })
      ).status,
    ).toBe(503);
    await patchEnv({
      REVOKED_CLIENT_IDS: '[]',
      OWNER_SUB: 'operator-changed-owner',
    });
    expect(
      (
        await SELF.fetch(RESOURCE, {
          headers: { Authorization: `Bearer ${other.access_token}` },
        })
      ).status,
    ).toBe(403);
    expect((await refresh(otherId, other.refresh_token)).status).toBe(400);
  });
});

describe('official MCP client through authenticated Worker', () => {
  it.each(['accepted', 'rejected', 'unknown', 'disconnect'] as const)(
    'returns validated %s OFF outcome with exactly one device POST',
    async (mode) => {
      const mock = backend();
      mock.mode.command = mode;
      const tokens = await login(mock, await register());
      const client = await mcp(tokens.access_token);
      try {
        const tools = await client.listTools();
        expect(tools.tools.map((tool) => tool.name)).toEqual([
          'list_devices',
          'get_climate',
          'get_room_light_level',
          'get_device_status',
          'discover_devices',
          'get_plug_power',
          'set_plug_power',
          'set_light_power',
          'adjust_light_brightness',
          'set_tv_power',
          'adjust_tv_volume',
          'adjust_tv_channel',
          'set_tv_channel',
          'press_diy_button',
          'turn_light_off',
          'set_curtain_position',
        ]);
        expect(
          tools.tools.find((tool) => tool.name === 'turn_light_off')
            ?.annotations,
        ).toMatchObject({ readOnlyHint: false, idempotentHint: false });
        const response = await client.callTool({
          name: 'turn_light_off',
          arguments: { device: 'light' },
        });
        const result = publicEnvelopeSchema.parse(response.structuredContent);
        expect(result).toMatchObject({
          ok: true,
          result: {
            status: mode === 'disconnect' ? 'unknown' : mode,
            commandAccepted:
              mode === 'accepted' ? true : mode === 'rejected' ? false : null,
            stateVerified: false,
            actualState: 'unknown',
          },
        });
        expect(response.content).toEqual([
          { type: 'text', text: JSON.stringify(result) },
        ]);
        expect(mock.posts()).toHaveLength(1);
        expect(JSON.stringify(result)).not.toMatch(
          /PRIVATE_|dummy-token|dummy-secret/,
        );
      } finally {
        await client.close();
      }
    },
  );
  it('discovers an IR Light and dispatches typed control calls via MCP', async () => {
    const mock = backend();
    const tokens = await login(mock, await register());
    const client = await mcp(tokens.access_token);
    try {
      const tools = (await client.listTools()).tools;
      const discovery = await client.callTool({
        name: 'discover_devices',
        arguments: {},
      });
      const result = discovery.structuredContent as {
        result: {
          discoveredDevices: {
            source: string;
            device: string;
            capabilities: string[];
          }[];
        };
      };
      const light = result.result.discoveredDevices.find(
        (entry) => entry.source === 'infrared',
      );
      expect(light?.capabilities).toEqual([
        'set_light_power',
        'adjust_light_brightness',
      ]);
      for (const [name, command, args, requested] of [
        [
          'set_light_power',
          'turnOff',
          { power: 'off' },
          { requestedPower: 'off' },
        ],
        [
          'adjust_light_brightness',
          'brightnessUp',
          { direction: 'up' },
          { requestedDirection: 'up' },
        ],
      ] as const) {
        mock.mode.expectedIrCommand = command;
        expect(
          tools.find((tool) => tool.name === name)?.annotations,
        ).toMatchObject({
          readOnlyHint: false,
          idempotentHint: false,
        });
        const response = await client.callTool({
          name,
          arguments: { device: light?.device, ...args },
        });
        expect(response.structuredContent).toMatchObject({
          ok: true,
          result: {
            action: name,
            status: 'accepted',
            actualState: 'unknown',
            stateVerified: false,
            ...requested,
          },
        });
      }
    } finally {
      await client.close();
    }
  });

  it('exposes Curtain3 status as read-only and lists its capability', async () => {
    await patchEnv({
      DEVICE_CONFIG: JSON.stringify({
        devices: [
          ...CONFIG.devices,
          { kind: 'curtain3', alias: 'curtain', deviceId: 'PRIVATE_CURTAIN' },
        ],
      }),
    });
    const tokens = await login(backend(), await register(), 'devices:read');
    const client = await mcp(tokens.access_token);
    try {
      const { tools } = await client.listTools();
      expect(
        tools.find((tool) => tool.name === 'get_device_status')?.annotations,
      ).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      const list = await client.callTool({
        name: 'list_devices',
        arguments: {},
      });
      expect(list.structuredContent).toMatchObject({
        ok: true,
        result: {
          devices: expect.arrayContaining([
            {
              alias: 'curtain',
              kind: 'curtain3',
              readable: ['status'],
              actions: [],
            },
          ]),
        },
      });
      const status = await client.callTool({
        name: 'get_device_status',
        arguments: { device: 'curtain' },
      });
      expect(status.structuredContent).toEqual({
        ok: true,
        result: { device: 'curtain', openPercent: 0, battery: 5 },
      });
    } finally {
      await client.close();
    }
  });

  it('supports control-only initialization/OFF and denies reads without upstream calls', async () => {
    const mock = backend();
    const tokens = await login(mock, await register(), 'devices:control');
    const client = await mcp(tokens.access_token);
    try {
      const read = await client.callTool({
        name: 'list_devices',
        arguments: {},
      });
      expect(read.isError).toBe(true);
      expect(read.structuredContent).toEqual({
        ok: false,
        error: { code: 'access_denied' },
      });
      expect(mock.switchbotCalls()).toHaveLength(0);
      expect(
        (
          await client.callTool({
            name: 'turn_light_off',
            arguments: { device: 'light' },
          })
        ).structuredContent,
      ).toMatchObject({ ok: true, result: { status: 'accepted' } });
      expect(mock.posts()).toHaveLength(1);
    } finally {
      await client.close();
    }
  });
  it('keeps not_attempted false without a POST for read-only control attempts', async () => {
    const mock = backend();
    const tokens = await login(mock, await register(), 'devices:read');
    const client = await mcp(tokens.access_token);
    try {
      const response = await client.callTool({
        name: 'turn_light_off',
        arguments: { device: 'light' },
      });
      expect(response.structuredContent).toMatchObject({
        ok: true,
        result: {
          status: 'not_attempted',
          commandAccepted: false,
          reason: 'access_denied',
        },
      });
      expect(mock.switchbotCalls()).toHaveLength(0);
    } finally {
      await client.close();
    }
  });
  it('omits unconfirmed writes, returns shared climate, and refuses standalone SSE', async () => {
    const mock = backend();
    await patchEnv({
      DEVICE_CONFIG: JSON.stringify({
        devices: [
          CONFIG.devices[0],
          { ...CONFIG.devices[1], dedicatedOffConfirmed: false },
        ],
      }),
    });
    const tokens = await login(mock, await register());
    const client = await mcp(tokens.access_token);
    try {
      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(
        [
          'list_devices',
          'get_climate',
          'get_room_light_level',
          'get_device_status',
          'discover_devices',
          'get_plug_power',
          'set_plug_power',
          'set_light_power',
          'adjust_light_brightness',
          'set_tv_power',
          'adjust_tv_volume',
          'adjust_tv_channel',
          'set_tv_channel',
          'press_diy_button',
          'set_curtain_position',
        ],
      );
      const result = await client.callTool({
        name: 'get_climate',
        arguments: { device: 'climate' },
      });
      expect(result.structuredContent).toMatchObject({
        ok: true,
        result: {
          device: 'climate',
          temperature: { value: 20.5, unit: 'celsius' },
          observedAt: null,
        },
      });
      for (const method of ['GET', 'DELETE'])
        expect(
          (
            await SELF.fetch(RESOURCE, {
              method,
              headers: { Authorization: `Bearer ${tokens.access_token}` },
            })
          ).status,
        ).toBe(405);
      expect(mock.posts()).toHaveLength(0);
    } finally {
      await client.close();
    }
  });
});

it('keeps device body timeout unknown, expires a queued caller, then recovers without retry', async () => {
  const mock = backend();
  mock.mode.command = 'timeout';
  const tokens = await login(mock, await register());
  const client = await mcp(tokens.access_token);
  try {
    const command = client.callTool({
      name: 'turn_light_off',
      arguments: { device: 'light' },
    });
    await vi.waitFor(() => expect(mock.posts()).toHaveLength(1));
    const waiting = await SELF.fetch(
      `${ORIGIN}/.well-known/oauth-authorization-server`,
    );
    expect(waiting.status).toBe(503);
    const result = await command;
    expect(result.structuredContent).toMatchObject({
      ok: true,
      result: { status: 'unknown', commandAccepted: null, reason: 'timeout' },
    });
    expect(mock.posts()).toHaveLength(1);
    expect(
      (await SELF.fetch(`${ORIGIN}/.well-known/oauth-authorization-server`))
        .status,
    ).toBe(200);
  } finally {
    await client.close();
  }
}, 20_000);

it.each(['client_id', 'redirect_uri', 'scope', 'resource', 'code_challenge'])(
  'rejects added consent field %s without consuming or changing the approved request',
  async (field) => {
    const mock = backend();
    const alternateRedirect = 'https://client.invalid/alternate';
    const clientId = await register('original-client', [
      'http://127.0.0.1:4567/callback',
      alternateRedirect,
    ]);
    const secondClientId = await register('second-client');
    const transaction = await consent(clientId, 'devices:read');
    const replacements: Record<string, string> = {
      client_id: secondClientId,
      redirect_uri: alternateRedirect,
      scope: 'devices:control',
      resource: 'https://foreign.invalid/mcp',
      code_challenge: await pkceChallenge(
        crypto.randomUUID() + crypto.randomUUID(),
      ),
    };
    const response = await transaction.requestBrowser.request('/authorize', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: transaction.form.origin,
      },
      body: new URLSearchParams({
        handle: transaction.handle,
        decision: 'approve',
        [field]: replacements[field]!,
      }).toString(),
    });
    expect(response.status).toBe(400);
    expect(response.headers.has('Location')).toBe(false);
    expect((await approve(transaction)).origin).toBe(
      'https://accounts.google.com',
    );
    expect(mock.fetcher).not.toHaveBeenCalled();
  },
);
it('rejects callback state/code swaps between concurrent tabs sharing one browser cookie jar', async () => {
  const mock = backend();
  const sharedBrowser = browser();
  const first = await consent(
    await register('first-client'),
    'devices:read',
    sharedBrowser,
  );
  const second = await consent(
    await register('second-client'),
    'devices:control',
    sharedBrowser,
  );
  const firstGoogle = await approve(first);
  const secondGoogle = await approve(second);
  for (const key of ['state', 'nonce', 'code_challenge'])
    expect(firstGoogle.searchParams.get(key)).not.toBe(
      secondGoogle.searchParams.get(key),
    );
  expect(
    [...sharedBrowser.cookies.keys()].filter((name) =>
      name.includes('upstream'),
    ),
  ).toHaveLength(2);
  mock.codes.set('code-first', {
    nonce: firstGoogle.searchParams.get('nonce')!,
    challenge: firstGoogle.searchParams.get('code_challenge')!,
  });
  mock.codes.set('code-second', {
    nonce: secondGoogle.searchParams.get('nonce')!,
    challenge: secondGoogle.searchParams.get('code_challenge')!,
  });
  for (const [state, code] of [
    [secondGoogle.searchParams.get('state')!, 'code-first'],
    [firstGoogle.searchParams.get('state')!, 'code-second'],
  ]) {
    const response = await sharedBrowser.request(
      `/callback?${new URLSearchParams({ state: state!, code: code! })}`,
    );
    expect(response.status).toBe(403);
    expect(response.headers.has('Location')).toBe(false);
    expect(await response.text()).not.toMatch(
      /access_token|refresh_token|code-first|code-second/,
    );
  }
  expect(mock.switchbotCalls()).toHaveLength(0);
  await runInDurableObject(authorityStub(), (_, state) => {
    expect(
      state.storage.sql
        .exec<{ count: number }>(
          "SELECT count(*) AS count FROM oauth_kv WHERE key LIKE 'grant:%' OR key LIKE 'token:%'",
        )
        .toArray()[0]?.count,
    ).toBe(0);
  });
});

describe.each(['hub2', 'hub3'] as const)(
  '%s authenticated MCP regressions',
  (hubKind) => {
    const hubType = hubKind === 'hub2' ? 'Hub 2' : 'Hub 3';
    const opposite = hubKind === 'hub2' ? 'Hub 3' : 'Hub 2';
    async function configured() {
      const mock = backend(hubKind);
      await patchEnv({
        DEVICE_CONFIG: JSON.stringify({
          devices: [{ ...CONFIG.devices[0], kind: hubKind }, CONFIG.devices[1]],
        }),
      });
      return mock;
    }
    it('lists and reads configured climate with unknown observation time, preserving dedicated OFF acceptance', async () => {
      const mock = await configured();
      const tokens = await login(mock, await register());
      const client = await mcp(tokens.access_token);
      try {
        const list = await client.callTool({
          name: 'list_devices',
          arguments: {},
        });
        expect(
          publicEnvelopeSchema.parse(list.structuredContent),
        ).toMatchObject({
          ok: true,
          result: {
            devices: [
              { alias: 'climate', kind: hubKind, readable: ['climate'] },
              { alias: 'light', kind: 'ir-light' },
            ],
          },
        });
        const climate = await client.callTool({
          name: 'get_climate',
          arguments: { device: 'climate' },
        });
        const envelope = publicEnvelopeSchema.parse(climate.structuredContent);
        expect(envelope).toMatchObject({
          ok: true,
          result: {
            device: 'climate',
            temperature: { value: 20.5, unit: 'celsius' },
            humidity: { value: 45, unit: 'percent' },
            retrievedAt: expect.any(String),
            observedAt: null,
          },
        });
        expect(climate.content).toEqual([
          { type: 'text', text: JSON.stringify(envelope) },
        ]);
        expect(JSON.stringify(envelope)).not.toMatch(
          /PRIVATE_|deviceId|hubDeviceId|onlineStatus|lightLevel|version/,
        );
        expect(
          (
            await client.callTool({
              name: 'turn_light_off',
              arguments: { device: 'light' },
            })
          ).structuredContent,
        ).toMatchObject({
          ok: true,
          result: {
            status: 'accepted',
            actualState: 'unknown',
            stateVerified: false,
          },
        });
        expect(mock.posts()).toHaveLength(1);
      } finally {
        await client.close();
      }
    });
    it('blocks same-ID inventory model swaps and parent changes before status or POST', async () => {
      const mock = await configured();
      const tokens = await login(mock, await register());
      const client = await mcp(tokens.access_token);
      try {
        mock.mode.hubType = opposite;
        expect(
          (
            await client.callTool({
              name: 'get_climate',
              arguments: { device: 'climate' },
            })
          ).structuredContent,
        ).toEqual({ ok: false, error: { code: 'kind_mismatch' } });
        expect(
          (
            await client.callTool({
              name: 'turn_light_off',
              arguments: { device: 'light' },
            })
          ).structuredContent,
        ).toMatchObject({
          ok: true,
          result: { status: 'not_attempted', reason: 'parent_mismatch' },
        });
        expect(
          mock
            .switchbotCalls()
            .every(([url]) => String(url).endsWith('/devices')),
        ).toBe(true);
        mock.mode.hubType = hubType;
        mock.mode.parentId = 'OTHER_HUB';
        expect(
          (
            await client.callTool({
              name: 'turn_light_off',
              arguments: { device: 'light' },
            })
          ).structuredContent,
        ).toMatchObject({
          ok: true,
          result: { status: 'not_attempted', reason: 'parent_mismatch' },
        });
        expect(mock.posts()).toHaveLength(0);
      } finally {
        await client.close();
      }
    });
    it('rejects invalid status identities, model, values and offline readings', async () => {
      const mock = await configured();
      const tokens = await login(mock, await register());
      const client = await mcp(tokens.access_token);
      try {
        for (const patch of [
          { deviceType: opposite },
          { deviceId: 'OTHER' },
          { hubDeviceId: 'OTHER' },
          { temperature: '20' },
          { humidity: 100.5 },
          { humidity: -1 },
          { humidity: 101 },
          { onlineStatus: false },
          { onlineStatus: 'offline' },
        ]) {
          mock.mode.climate = patch;
          expect(
            (
              await client.callTool({
                name: 'get_climate',
                arguments: { device: 'climate' },
              })
            ).structuredContent,
          ).toEqual({
            ok: false,
            error: {
              code:
                patch.onlineStatus === 'offline'
                  ? 'device_offline'
                  : 'invalid_response',
            },
          });
        }
        expect(mock.posts()).toHaveLength(0);
      } finally {
        await client.close();
      }
    });
    it('denies read-only control before any SwitchBot request', async () => {
      const mock = await configured();
      const tokens = await login(mock, await register(), 'devices:read');
      const client = await mcp(tokens.access_token);
      try {
        expect(
          (
            await client.callTool({
              name: 'turn_light_off',
              arguments: { device: 'light' },
            })
          ).structuredContent,
        ).toMatchObject({
          ok: true,
          result: {
            status: 'not_attempted',
            commandAccepted: false,
            reason: 'access_denied',
          },
        });
        expect(mock.switchbotCalls()).toHaveLength(0);
      } finally {
        await client.close();
      }
    });
  },
);
