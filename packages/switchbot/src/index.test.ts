import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createSwitchBotClient,
  parseSwitchBotCredentials,
  signSwitchBotRequest,
  SWITCHBOT_API_ORIGIN,
} from './index.js';

const credentials = { token: 'test-token', secret: 'test-secret' };
const response = (
  statusCode: number,
  body: unknown = {},
  status = 200,
  extras = {},
) =>
  new Response(
    JSON.stringify({
      statusCode,
      body,
      message: 'arbitrary-localized-message',
      ...extras,
    }),
    { status },
  );
const inventoryBody = {
  deviceList: [
    { deviceId: 'PRIVATE_HUB', deviceType: 'Hub 3', deviceName: 'SECRET_NAME' },
  ],
  infraredRemoteList: [
    {
      deviceId: 'PRIVATE_IR',
      remoteType: 'Light',
      hubDeviceId: 'PRIVATE_HUB',
      deviceName: 'SECRET_NAME',
    },
  ],
};
const climate = {
  deviceId: 'PRIVATE_HUB',
  deviceType: 'Hub 3',
  hubDeviceId: 'PRIVATE_HUB',
  temperature: 20.25,
  humidity: 50,
  onlineStatus: 'online',
};
function clientReturning(
  factory: () => Response | Promise<Response>,
  extra = {},
) {
  const fetcher = vi.fn<typeof fetch>(async () => factory());
  return {
    client: createSwitchBotClient(credentials, { fetch: fetcher, ...extra }),
    fetcher,
  };
}
afterEach(() => vi.restoreAllMocks());

describe('SwitchBot v1.1 signing and transport boundary', () => {
  it('matches an independent HMAC-SHA256 Base64 vector, preserving case', async () => {
    expect(
      await signSwitchBotRequest(credentials, '1700000000000', 'fixed-nonce'),
    ).toBe('PT+65CgDgeaPQkE0dGVH+8cEY0nnQqHAYUDPZZbXVJQ=');
  });
  it('uses fresh timestamps/nonces and fixed origin with redirects forbidden', async () => {
    let clock = 1_700_000_000_000;
    const fetcher = vi.fn<typeof fetch>(async () =>
      response(100, inventoryBody),
    );
    const client = createSwitchBotClient(credentials, {
      fetch: fetcher,
      now: () => clock++,
    });
    await client.listInventory();
    await client.listInventory();
    expect(fetcher).toHaveBeenCalledTimes(2);
    const seen = fetcher.mock.calls.map(([url, init]) => {
      expect(url).toBe(`${SWITCHBOT_API_ORIGIN}/v1.1/devices`);
      expect(init).toMatchObject({ method: 'GET', redirect: 'error' });
      const headers = new Headers(init?.headers);
      expect(headers.get('Authorization')).toBe('test-token');
      expect(headers.get('nonce')).toMatch(/^[0-9a-f-]{36}$/);
      expect(headers.get('sign')).toBeTruthy();
      expect(init?.signal?.aborted).toBe(true); // request lifecycle always cleaned up
      return { t: headers.get('t'), nonce: headers.get('nonce') };
    });
    expect(seen[0]?.t).not.toBe(seen[1]?.t);
    expect(seen[0]?.nonce).not.toBe(seen[1]?.nonce);
  });
  it.each([
    {},
    { token: '', secret: 'secret' },
    { token: 'token\nleak', secret: 'secret' },
    { token: 'token', secret: 'secret', origin: 'https://evil.invalid' },
    { token: 'token', secret: 'secret', deviceId: 'PRIVATE_ID' },
  ])('rejects unsafe credential configuration', (input) => {
    expect(() => parseSwitchBotCredentials(input)).toThrow(
      'configuration_error',
    );
  });
  it('sends the exact dedicated OFF body once', async () => {
    const { client, fetcher } = clientReturning(() => response(100));
    expect(await client.turnLightOff('PRIVATE_IR')).toEqual({
      status: 'accepted',
      commandAccepted: true,
    });
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe(
      `${SWITCHBOT_API_ORIGIN}/v1.1/devices/PRIVATE_IR/commands`,
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      commandType: 'command',
      command: 'turnOff',
      parameter: 'default',
    });
  });
  it('honestly returns not_attempted if signing fails before fetch', async () => {
    const { client, fetcher } = clientReturning(() => response(100));
    vi.spyOn(crypto.subtle, 'sign').mockRejectedValueOnce(
      new Error('PRIVATE_SECRET'),
    );
    expect(await client.turnLightOff('PRIVATE_IR')).toEqual({
      status: 'not_attempted',
      commandAccepted: false,
      reason: 'network_error',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe.each(['Hub 2', 'Hub 3'] as const)(
  '%s read normalization and safe errors',
  (hubType) => {
    const reading = { ...climate, deviceType: hubType };
    if (hubType === 'Hub 2')
      delete (reading as { onlineStatus?: string }).onlineStatus;
    it('retains inventory names for discovery and strips unrelated upstream fields', async () => {
      const { client } = clientReturning(() =>
        response(100, inventoryBody, 200, { secret: 'SECRET' }),
      );
      const inventory = await client.listInventory();
      expect(inventory.physical[0]?.deviceName).toBe('SECRET_NAME');
      expect(inventory.infrared[0]?.deviceName).toBe('SECRET_NAME');
      expect(inventory).not.toHaveProperty('secret');
      const status = clientReturning(() =>
        response(100, {
          ...reading,
          lightLevel: 20,
          version: 'V4.2',
          secret: 'SECRET',
        }),
      );
      expect(
        await status.client.getHubClimate('PRIVATE_HUB', hubType),
      ).toMatchObject({
        temperature: 20.25,
        humidity: 50,
      });
      expect(
        JSON.stringify(
          await status.client.getHubClimate('PRIVATE_HUB', hubType),
        ),
      ).not.toMatch(/SECRET|lightLevel|version/);
    });
    it.each([
      [401, 190, 'access_denied_or_quota'],
      [403, 190, 'access_denied_or_quota'],
      [429, 190, 'rate_limited'],
      [200, 151, 'kind_mismatch'],
      [200, 152, 'missing_device'],
      [200, 160, 'unsupported_operation'],
      [200, 161, 'device_offline'],
      [200, 171, 'hub_offline'],
      [200, 190, 'upstream_error'],
      [500, 190, 'upstream_error'],
    ])(
      'normalizes HTTP %s/API %s to %s without raw message or retry',
      async (http, api, code) => {
        const { client, fetcher } = clientReturning(() =>
          response(Number(api), {}, Number(http), {
            message: 'PRIVATE_TOKEN PRIVATE_DEVICE',
          }),
        );
        try {
          await client.listInventory();
          throw new Error('must reject');
        } catch (error) {
          expect(error).toMatchObject({ code });
          expect(String(error)).not.toMatch(/PRIVATE_/);
        }
        expect(fetcher).toHaveBeenCalledOnce();
      },
    );
    it.each([
      { deviceId: 'OTHER' },
      { hubDeviceId: 'OTHER' },
      { deviceType: hubType === 'Hub 2' ? 'Hub 3' : 'Hub 2' },
      { deviceType: 'Hub Mini' },
      { deviceType: 'hub 2' },
      { temperature: null },
      { temperature: '20' },
      { humidity: '50' },
      { humidity: 100.1 },
      { humidity: -1 },
      { humidity: 101 },
      { onlineStatus: false },
      { onlineStatus: 'unexpected' },
    ])('rejects mismatched/invalid climate %j', async (patch) => {
      const { client } = clientReturning(() =>
        response(100, { ...reading, ...patch }),
      );
      await expect(
        client.getHubClimate('PRIVATE_HUB', hubType),
      ).rejects.toMatchObject({
        code: 'invalid_response',
      });
    });
    it('never presents an explicitly offline reading as current', async () => {
      const { client, fetcher } = clientReturning(() =>
        response(100, { ...reading, onlineStatus: 'offline' }),
      );
      await expect(
        client.getHubClimate('PRIVATE_HUB', hubType),
      ).rejects.toMatchObject({
        code: 'device_offline',
      });
      expect(fetcher).toHaveBeenCalledOnce();
    });
    it.each([
      {},
      { deviceList: [] },
      { deviceList: [], infraredRemoteList: [{}] },
      [],
    ])('rejects malformed inventory %j', async (body) => {
      const { client } = clientReturning(() => response(100, body));
      await expect(client.listInventory()).rejects.toMatchObject({
        code: 'invalid_response',
      });
    });
    it('rejects malformed JSON and never exposes its contents', async () => {
      const { client, fetcher } = clientReturning(
        () => new Response('PRIVATE_INVALID_JSON'),
      );
      await expect(client.listInventory()).rejects.toThrow('invalid_response');
      expect(fetcher).toHaveBeenCalledOnce();
    });
  },
);

describe('command acceptance and uncertainty', () => {
  it.each([
    [200, 151, 'kind_mismatch'],
    [200, 152, 'missing_device'],
    [200, 160, 'unsupported_operation'],
    [200, 161, 'device_offline'],
    [200, 171, 'hub_offline'],
    [401, 190, 'access_denied_or_quota'],
    [403, 190, 'access_denied_or_quota'],
    [429, 190, 'rate_limited'],
  ])(
    'keeps reliable HTTP %s/API %s rejection distinct',
    async (http, api, reason) => {
      const { client, fetcher } = clientReturning(() =>
        response(Number(api), {}, Number(http)),
      );
      expect(await client.turnLightOff('PRIVATE_IR')).toEqual({
        status: 'rejected',
        commandAccepted: false,
        reason,
      });
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );
  it.each([
    ['internal API190', () => response(190)],
    [
      'contradictory refusal with undocumented item success',
      () => response(161, { items: [{ deviceID: 'PRIVATE_IR', code: 100 }] }),
    ],
    [
      'HTTP401 with undocumented item success',
      () =>
        response(190, { items: [{ deviceID: 'PRIVATE_IR', code: 100 }] }, 401),
    ],
    ['unknown API code', () => response(999)],
    ['HTTP5xx', () => response(161, {}, 503)],
    ['contradictory HTTP401/API100', () => response(100, {}, 401)],
    ['redirect response', () => response(100, {}, 302)],
    ['malformed JSON', () => new Response('{PRIVATE_SECRET')],
    ['missing body', () => new Response(JSON.stringify({ statusCode: 100 }))],
    ['null body', () => response(100, null)],
    ['array body', () => response(100, [])],
    ['wrong message type', () => response(100, {}, 200, { message: 100 })],
    ['unknown nonempty body', () => response(100, { arbitrary: true })],
    [
      'physical commandId variant',
      () => response(100, { commandId: 'PRIVATE_COMMAND' }),
    ],
    [
      'nested refusal',
      () => response(100, { items: [{ deviceID: 'PRIVATE_IR', code: 161 }] }),
    ],
    [
      'mismatched nested target',
      () => response(100, { items: [{ deviceID: 'OTHER', code: 100 }] }),
    ],
    ['malformed nested items', () => response(100, { items: 'invalid' })],
    [
      'undocumented nested success',
      () => response(100, { items: [{ deviceId: 'PRIVATE_IR', code: 100 }] }),
    ],
  ] as const)(
    'reports %s as unknown and issues exactly one POST',
    async (_, factory) => {
      const { client, fetcher } = clientReturning(factory);
      expect(await client.turnLightOff('PRIVATE_IR')).toMatchObject({
        status: 'unknown',
        commandAccepted: null,
      });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(fetcher.mock.calls[0]?.[1]?.method).toBe('POST');
    },
  );
  it('accepts documented empty IR body without requiring an English message', async () => {
    const { client } = clientReturning(
      () => new Response(JSON.stringify({ statusCode: 100, body: {} })),
    );
    expect(await client.turnLightOff('PRIVATE_IR')).toEqual({
      status: 'accepted',
      commandAccepted: true,
    });
  });
  it.each(['disconnect', 'redirect forbidden'])(
    'does not retry after %s',
    async (message) => {
      const { client, fetcher } = clientReturning(() => {
        throw new TypeError(`PRIVATE_TOKEN ${message}`);
      });
      expect(await client.turnLightOff('PRIVATE_IR')).toEqual({
        status: 'unknown',
        commandAccepted: null,
        reason: 'network_error',
      });
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );
  it('keeps response-body read failure unknown after POST', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.error(new Error('PRIVATE_TOKEN'));
      },
    });
    const { client, fetcher } = clientReturning(() => new Response(stream));
    expect(await client.turnLightOff('PRIVATE_IR')).toEqual({
      status: 'unknown',
      commandAccepted: null,
      reason: 'network_error',
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('bounds the entire fetch lifetime even if fetch ignores AbortSignal', async () => {
    const { client, fetcher } = clientReturning(
      () => new Promise<Response>(() => undefined),
      { timeoutMs: 100 },
    );
    expect(await client.turnLightOff('PRIVATE_IR')).toEqual({
      status: 'unknown',
      commandAccepted: null,
      reason: 'timeout',
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
  it('bounds stalled body reading and cancels the stream', async () => {
    const cancel = vi.fn();
    const { client, fetcher } = clientReturning(
      () => new Response(new ReadableStream({ cancel })),
      { timeoutMs: 100 },
    );
    expect(await client.turnLightOff('PRIVATE_IR')).toMatchObject({
      status: 'unknown',
      commandAccepted: null,
      reason: 'timeout',
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it.each(['invalid', '9999999'])(
    'cancels a response rejected by Content-Length %s without waiting',
    async (length) => {
      const cancel = vi.fn(() => new Promise<void>(() => undefined));
      const { client, fetcher } = clientReturning(
        () =>
          new Response(new ReadableStream({ cancel }), {
            headers: { 'Content-Length': length },
          }),
      );
      expect(await client.turnLightOff('PRIVATE_IR')).toMatchObject({
        status: 'unknown',
        reason: 'invalid_response',
      });
      expect(cancel).toHaveBeenCalledOnce();
      expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    },
  );
  it('bounds streamed bytes even without Content-Length', async () => {
    const cancel = vi.fn();
    const { client } = clientReturning(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(129));
            },
            cancel,
          }),
        ),
      { maxResponseBytes: 128 },
    );
    expect(await client.turnLightOff('PRIVATE_IR')).toMatchObject({
      status: 'unknown',
      reason: 'invalid_response',
    });
    expect(cancel).toHaveBeenCalledOnce();
  });
});

it.each([
  [0, '0,ff,100'],
  [50, '0,ff,50'],
  [75, '0,ff,25'],
  [100, '0,ff,0'],
] as const)('maps Curtain 3 opening %i to %s', async (percent, parameter) => {
  const { client, fetcher } = clientReturning(() => response(100));
  expect(await client.setCurtainPosition('PRIVATE_CURTAIN', percent)).toEqual({
    status: 'accepted',
    commandAccepted: true,
  });
  expect(fetcher).toHaveBeenCalledOnce();
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe(
    `${SWITCHBOT_API_ORIGIN}/v1.1/devices/PRIVATE_CURTAIN/commands`,
  );
  expect(init?.method).toBe('POST');
  expect(JSON.parse(String(init?.body))).toEqual({
    commandType: 'command',
    command: 'setPosition',
    parameter,
  });
});

it('keeps a timed-out Curtain 3 POST unknown without resending', async () => {
  const { client, fetcher } = clientReturning(
    () => new Promise<Response>(() => undefined),
    { timeoutMs: 100 },
  );
  expect(await client.setCurtainPosition('PRIVATE_CURTAIN', 50)).toEqual({
    status: 'unknown',
    commandAccepted: null,
    reason: 'timeout',
  });
  expect(fetcher).toHaveBeenCalledOnce();
});

it('rejects adapter path injection before issuing a request', async () => {
  const { client, fetcher } = clientReturning(() => response(100));
  await expect(client.getHubClimate('../devices', 'Hub 3')).rejects.toThrow(
    'configuration_error',
  );
  expect(await client.turnLightOff('../devices')).toMatchObject({
    status: 'not_attempted',
    commandAccepted: false,
  });
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([undefined, 'Hub Mini', 'hub2', '', null])(
  'rejects unsupported expected model %s before fetch',
  async (expected) => {
    const { client, fetcher } = clientReturning(() => response(100, climate));
    // Deliberately bypass TypeScript to exercise untrusted runtime callers.
    await expect(
      client.getHubClimate('PRIVATE_HUB', expected as 'Hub 2'),
    ).rejects.toMatchObject({ code: 'configuration_error' });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

describe('Curtain3 status', () => {
  const status = {
    deviceId: 'PRIVATE_CURTAIN',
    deviceType: 'Curtain3',
    slidePosition: 0,
    battery: 80,
  };
  async function readStatus(overrides: Record<string, unknown>) {
    const fetcher = vi.fn<typeof fetch>(async () =>
      response(100, { ...status, ...overrides }),
    );
    const client = createSwitchBotClient(credentials, { fetch: fetcher });
    return client.getCurtainStatus('PRIVATE_CURTAIN');
  }

  it.each([
    [0, 0],
    ['0', 0],
    [100, 100],
    ['100', 100],
    ['57', 57],
  ])(
    'normalizes slidePosition %j to %i without requiring onlineStatus',
    async (slidePosition, expected) => {
      await expect(
        readStatus({ slidePosition, battery: expected }),
      ).resolves.toEqual({
        ...status,
        slidePosition: expected,
        battery: expected,
      });
    },
  );

  it.each([
    -1,
    101,
    0.5,
    '101',
    '00',
    '+1',
    '1.0',
    '1e0',
    ' 1',
    '1\n',
    '',
    null,
    undefined,
  ])('rejects invalid slidePosition %j', async (slidePosition) => {
    await expect(readStatus({ slidePosition })).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it.each([-1, 101, 0.5, '80', null, undefined])(
    'rejects invalid battery %j',
    async (battery) => {
      await expect(readStatus({ battery })).rejects.toMatchObject({
        code: 'invalid_response',
      });
    },
  );

  it.each([{ deviceId: 'OTHER_CURTAIN' }, { deviceType: 'Curtain' }])(
    'rejects status identity mismatch %j',
    async (overrides) => {
      await expect(readStatus(overrides)).rejects.toMatchObject({
        code: 'invalid_response',
      });
    },
  );

  it('rejects explicit offline status', async () => {
    await expect(readStatus({ onlineStatus: 'offline' })).rejects.toMatchObject(
      { code: 'device_offline' },
    );
  });
});
