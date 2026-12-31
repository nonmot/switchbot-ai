import {
  chmod,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  publicEnvelopeSchema,
  type PublicEnvelope,
} from '@switchbot-ai/contracts';
import {
  exitCodeFor,
  formatHuman,
  parseArgs,
  readPrivateJson,
  runCli,
} from './index.js';

const files: string[] = [];
const config = {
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
const inventory = {
  deviceList: [
    {
      deviceId: 'PRIVATE_HUB',
      deviceType: 'Hub 3',
      deviceName: 'PRIVATE_NAME',
    },
  ],
  infraredRemoteList: [
    {
      deviceId: 'PRIVATE_IR',
      remoteType: 'Light',
      hubDeviceId: 'PRIVATE_HUB',
      deviceName: 'PRIVATE_NAME',
    },
  ],
};
const response = (body: unknown, statusCode = 100, status = 200) =>
  new Response(
    JSON.stringify({ statusCode, body, message: 'PRIVATE_MESSAGE' }),
    { status },
  );
async function fixture(
  hubKind: 'hub2' | 'hub3' = 'hub3',
  withCurtain: boolean | 'writable' = false,
) {
  const hubType = hubKind === 'hub2' ? 'Hub 2' : 'Hub 3';
  const directory = await mkdtemp(join(tmpdir(), 'switchbot-cli-'));
  files.push(directory);
  await chmod(directory, 0o700);
  const configPath = join(directory, 'devices.json');
  const credentialsPath = join(directory, 'credentials.json');
  await writeFile(
    configPath,
    JSON.stringify({
      devices: [
        { ...config.devices[0], kind: hubKind },
        config.devices[1],
        ...(withCurtain
          ? [
              {
                kind: 'curtain3',
                alias: 'curtain',
                deviceId: 'PRIVATE_CURTAIN',
                ...(withCurtain === 'writable'
                  ? { positionControl: { mode: 'standalone' } }
                  : {}),
              },
            ]
          : []),
      ],
    }),
    { mode: 0o600 },
  );
  await writeFile(
    credentialsPath,
    JSON.stringify({ token: 'PRIVATE_TOKEN', secret: 'PRIVATE_SECRET' }),
    { mode: 0o600 },
  );
  const paths = ['--config', configPath, '--credentials', credentialsPath];
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    if (String(url).endsWith('/commands')) return response({});
    if (String(url).endsWith('/PRIVATE_CURTAIN/status'))
      return response({
        deviceId: 'PRIVATE_CURTAIN',
        deviceType: 'Curtain3',
        slidePosition: 0,
        group: false,
        calibrate: true,
        battery: 80,
      });
    if (String(url).endsWith('/status'))
      return response({
        deviceId: 'PRIVATE_HUB',
        hubDeviceId: 'PRIVATE_HUB',
        deviceType: hubType,
        ...(hubKind === 'hub3'
          ? { onlineStatus: 'online' }
          : { lightLevel: 20, version: 'V4.2' }),
        temperature: 23.5,
        humidity: 42,
      });
    return response({
      ...inventory,
      deviceList: [
        { ...inventory.deviceList[0], deviceType: hubType },
        ...(withCurtain
          ? [
              {
                deviceId: 'PRIVATE_CURTAIN',
                deviceType: 'Curtain3',
                group: false,
              },
            ]
          : []),
      ],
    });
  });
  async function run(args: string[], json = true) {
    let stdout = '';
    let stderr = '';
    const code = await runCli(
      [...args, ...paths, ...(json ? ['--json'] : [])],
      {
        stdout: (text) => {
          stdout += text;
        },
        stderr: (text) => {
          stderr += text;
        },
        clientOptions: { fetch: fetcher },
      },
    );
    return {
      code,
      stdout,
      stderr,
      envelope: json
        ? publicEnvelopeSchema.parse(JSON.parse(stdout))
        : undefined,
    };
  }
  return { directory, configPath, credentialsPath, fetcher, run };
}
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const path of files.splice(0))
    await rm(path, { recursive: true, force: true });
});

it('sends only standard IR light commands through the direct CLI without manual config', async () => {
  const { directory, configPath, fetcher } = await fixture();
  await rm(configPath);
  vi.stubEnv('SWITCHBOT_AI_CONFIG_DIR', directory);
  fetcher.mockImplementation(async (url) =>
    String(url).endsWith('/devices') ? response(inventory) : response({}),
  );
  const run = async (...args: string[]) => {
    let stdout = '';
    await runCli(['--direct', ...args, '--json'], {
      stdout: (line) => {
        stdout += line;
      },
      clientOptions: { fetch: fetcher },
    });
    return publicEnvelopeSchema.parse(JSON.parse(stdout));
  };
  const discovery = await run('discover_devices');
  if (!discovery.ok || !('discoveredDevices' in discovery.result))
    throw new Error('Expected discovery results');
  const device = discovery.result.discoveredDevices.find(
    (row) => row.source === 'infrared',
  )?.device;
  expect(device).toMatch(/^dev:/);
  for (const [tool, value, command] of [
    ['set_light_power', 'on', 'turnOn'],
    ['set_light_power', 'off', 'turnOff'],
    ['adjust_light_brightness', 'up', 'brightnessUp'],
    ['adjust_light_brightness', 'down', 'brightnessDown'],
  ] as const) {
    fetcher.mockClear();
    expect(await run(tool, device!, value)).toMatchObject({
      ok: true,
      result: {
        action: tool,
        status: 'accepted',
        actualState: 'unknown',
        stateVerified: false,
      },
    });
    expect(
      fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname),
    ).toEqual(['/v1.1/devices', '/v1.1/devices/PRIVATE_IR/commands']);
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({
      command,
      commandType: 'command',
      parameter: 'default',
    });
  }
  fetcher.mockClear();
  expect(await run('adjust_light_brightness', device!, '50')).toMatchObject({
    ok: false,
    error: { code: 'invalid_input' },
  });
  expect(fetcher).not.toHaveBeenCalled();

  const moved = {
    deviceList: [
      ...inventory.deviceList,
      { deviceId: 'NEW_HUB', deviceType: 'Hub 2' },
    ],
    infraredRemoteList: [
      { ...inventory.infraredRemoteList[0]!, hubDeviceId: 'NEW_HUB' },
    ],
  };
  fetcher.mockImplementation(async () => response(moved));
  expect(await run('set_light_power', device!, 'off')).toMatchObject({
    ok: true,
    result: { status: 'not_attempted', reason: 'unknown_device' },
  });
  expect(
    fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname),
  ).toEqual(['/v1.1/devices']);
  const updated = await run('discover_devices');
  if (!updated.ok || !('discoveredDevices' in updated.result))
    throw new Error('Expected discovery results');
  const newDevice = updated.result.discoveredDevices.find(
    (row) => row.source === 'infrared',
  )?.device;
  expect(newDevice).toMatch(/^dev:/);
  expect(newDevice).not.toBe(device);
  fetcher.mockImplementation(async (url) =>
    String(url).endsWith('/devices') ? response(moved) : response({}),
  );
  expect(await run('set_light_power', newDevice!, 'off')).toMatchObject({
    ok: true,
    result: { status: 'accepted' },
  });
});

it('discovers and controls a Plug Mini through direct CLI without a device config', async () => {
  const { directory, configPath, fetcher } = await fixture();
  await rm(configPath);
  vi.stubEnv('SWITCHBOT_AI_CONFIG_DIR', directory);
  fetcher.mockImplementation(async (url) => {
    if (String(url).endsWith('/commands')) return response({});
    if (String(url).endsWith('/status'))
      return response({
        deviceId: 'PRIVATE_PLUG',
        deviceType: 'Plug Mini (JP)',
        power: 'off',
      });
    return response({
      deviceList: [{ deviceId: 'PRIVATE_PLUG', deviceType: 'Plug Mini (JP)' }],
      infraredRemoteList: [],
    });
  });
  async function direct(...args: string[]) {
    let stdout = '';
    const code = await runCli(['--direct', ...args, '--json'], {
      stdout: (text) => {
        stdout += text;
      },
      clientOptions: { fetch: fetcher },
    });
    expect(code).toBe(0);
    expect(stdout).not.toContain('PRIVATE_PLUG');
    return publicEnvelopeSchema.parse(JSON.parse(stdout));
  }
  const discovery = await direct('discover_devices');
  const ref =
    discovery.ok && 'discoveredDevices' in discovery.result
      ? discovery.result.discoveredDevices[0]?.device
      : undefined;
  expect(ref).toMatch(/^dev:/);
  expect(await direct('get_plug_power', ref ?? '')).toMatchObject({
    ok: true,
    result: { power: 'off' },
  });
  expect(await direct('set_plug_power', ref ?? '', 'on')).toMatchObject({
    ok: true,
    result: { status: 'accepted', requestedPower: 'on', stateVerified: false },
  });
  const posts = fetcher.mock.calls.filter(
    ([, init]) => init?.method === 'POST',
  );
  expect(posts).toHaveLength(1);
  expect(JSON.parse(String(posts[0]?.[1]?.body))).toEqual({
    commandType: 'command',
    command: 'turnOn',
    parameter: 'default',
  });
});

it('sets a standalone Curtain 3 through the direct CLI and reports the requested opening', async () => {
  const { run, fetcher } = await fixture('hub3', 'writable');
  const result = await run(
    ['--direct', 'set_curtain_position', 'curtain', '50'],
    false,
  );
  expect(result.code).toBe(0);
  expect(result.stderr).toContain('requested 50% open');
  expect(result.stderr).toContain('actual state unverified');
  const posts = fetcher.mock.calls.filter(
    ([, init]) => init?.method === 'POST',
  );
  expect(posts).toHaveLength(1);
  expect(JSON.parse(String(posts[0]?.[1]?.body))).toEqual({
    command: 'setPosition',
    parameter: '0,ff,50',
    commandType: 'command',
  });
});

describe('explicit direct CLI parsing', () => {
  it('uses fixed tool names and aliases', () => {
    expect(parseArgs(['--direct', 'get_climate', 'climate', '--json'])).toEqual(
      {
        mode: 'direct',
        tool: 'get_climate',
        input: { device: 'climate' },
        json: true,
      },
    );
    expect(parseArgs(['list_devices', '--direct'])).toMatchObject({
      input: {},
    });
  });
  it.each(
    [
      [],
      ['--direct', 'raw_command', 'light'],
      ['--direct', 'set_curtain_position', 'curtain'],
      ['set_curtain_position', 'curtain', '101'],
      ['set_curtain_position', 'curtain', '50.5'],
      ['set_curtain_position', 'curtain', ''],
      ['set_curtain_position', 'curtain', '0x32'],
      ['--direct', 'get_climate'],
      ['--direct', 'get_climate', 'two names'],
      ['--direct', 'list_devices', 'climate'],
      ['--direct', '--token', 'SECRET', 'list_devices'],
      ['--direct', '--secret', 'SECRET', 'list_devices'],
      ['--direct', '--device-id', 'PRIVATE_IR', 'turn_light_off'],
      ['--direct', '--direct', 'list_devices'],
      ['--direct', 'list_devices', '--config'],
      ['--direct', 'get_climate', 'climate', '--command', 'toggle'],
    ].map((args) => ({ args })),
  )('rejects unsupported/ambiguous arguments $args', ({ args }) =>
    expect(() => parseArgs(args)).toThrow('invalid_input'),
  );
  it('requires a remote server/config and never falls back to direct credentials', async () => {
    const fetcher = vi.fn<typeof fetch>();
    let output = '';
    expect(
      await runCli(
        [
          'list_devices',
          '--config',
          '/nonexistent-switchbot-test/connection.json',
          '--json',
        ],
        {
          stdout: (text) => {
            output += text;
          },
          clientOptions: { fetch: fetcher },
        },
      ),
    ).toBe(2);
    expect(JSON.parse(output)).toEqual({
      ok: false,
      error: { code: 'configuration_error' },
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('private configuration file boundary', () => {
  it('reads owner-private regular files without modifying them', async () => {
    const f = await fixture();
    expect(await readPrivateJson(f.configPath)).toEqual(config);
    expect(await readFile(f.configPath, 'utf8')).toBe(JSON.stringify(config));
  });
  it.each([0o644, 0o640, 0o660, 0o700])(
    'rejects file permissions %s',
    async (mode) => {
      const f = await fixture();
      await chmod(f.credentialsPath, mode);
      const result = await f.run(['--direct', 'list_devices']);
      expect(result.code).toBe(2);
      expect(result.envelope).toEqual({
        ok: false,
        error: { code: 'configuration_error' },
      });
      expect(f.fetcher).not.toHaveBeenCalled();
      expect(result.stdout).not.toMatch(/PRIVATE_/);
    },
  );
  it('rejects a loose parent directory', async () => {
    const f = await fixture();
    await chmod(f.directory, 0o755);
    await expect(readPrivateJson(f.credentialsPath)).rejects.toThrow(
      'configuration_error',
    );
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it('rejects symlink files and symlink parents', async () => {
    const f = await fixture();
    const linked = join(f.directory, 'linked.json');
    await symlink(f.credentialsPath, linked);
    await expect(readPrivateJson(linked)).rejects.toThrow(
      'configuration_error',
    );
    const parentLink = `${f.directory}-link`;
    files.push(parentLink);
    await symlink(f.directory, parentLink);
    await expect(
      readPrivateJson(join(parentLink, 'credentials.json')),
    ).rejects.toThrow('configuration_error');
  });
  it.each(['PRIVATE_BROKEN_JSON', 'x'.repeat(65_537)])(
    'bounds and sanitizes file parsing failures',
    async (content) => {
      const f = await fixture();
      await writeFile(f.credentialsPath, content);
      const result = await f.run(['--direct', 'list_devices']);
      expect(result.envelope).toEqual({
        ok: false,
        error: { code: 'configuration_error' },
      });
      expect(result.stdout + result.stderr).not.toMatch(/PRIVATE_|BROKEN/);
      expect(f.fetcher).not.toHaveBeenCalled();
    },
  );
  it('rejects invalid allowlists before any network call', async () => {
    const f = await fixture();
    await writeFile(
      f.configPath,
      JSON.stringify({ devices: [config.devices[0], config.devices[0]] }),
    );
    expect((await f.run(['--direct', 'list_devices'])).code).toBe(2);
    expect(f.fetcher).not.toHaveBeenCalled();
  });
});

describe('CLI results, exits and secret safety', () => {
  it('prints one validated list envelope with no names/IDs/credentials', async () => {
    const f = await fixture();
    const result = await f.run(['--direct', 'list_devices']);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout.trim().split('\n')).toHaveLength(1);
    expect(result.stdout).not.toMatch(
      /PRIVATE_|deviceId|hubDeviceId|deviceName|commandId/,
    );
    expect(result.envelope).toMatchObject({
      ok: true,
      result: {
        devices: [{ alias: 'climate' }, { alias: 'light' }],
        unavailable: [],
      },
    });
  });
  it.each(['hub2', 'hub3'] as const)(
    '%s keeps retrieval time separate from unknown observation time',
    async (hubKind) => {
      const f = await fixture(hubKind);
      const result = await f.run(['--direct', 'get_climate', 'climate']);
      expect(result.code).toBe(0);
      expect(result.envelope).toMatchObject({
        ok: true,
        result: {
          device: 'climate',
          temperature: { value: 23.5, unit: 'celsius' },
          humidity: { value: 42, unit: 'percent' },
          observedAt: null,
        },
      });
      expect(f.fetcher).toHaveBeenCalledTimes(2);
    },
  );
  it('prints Curtain3 status in JSON and human modes', async () => {
    const f = await fixture('hub3', true);
    const args = ['--direct', 'get_device_status', 'curtain'];
    expect(await f.run(args)).toMatchObject({
      code: 0,
      envelope: {
        ok: true,
        result: { device: 'curtain', openPercent: 100, battery: 80 },
      },
    });
    expect((await f.run(args, false)).stderr).toBe(
      'curtain: 100% open, battery level 80/100.\n',
    );
  });

  it('prints the Hub 2 ambient light level in JSON and human modes', async () => {
    const f = await fixture('hub2');
    const args = ['--direct', 'get_room_light_level', 'climate'];
    expect(await f.run(args)).toMatchObject({
      code: 0,
      envelope: { ok: true, result: { device: 'climate', lightLevel: 20 } },
    });
    expect((await f.run(args, false)).stderr).toBe(
      'climate: ambient light level 20/20.\n',
    );
  });

  it.each([undefined, 0, 21, 1.5, '10'])(
    'rejects invalid Hub 2 lightLevel %s',
    async (lightLevel) => {
      const f = await fixture('hub2');
      f.fetcher
        .mockImplementationOnce(async () =>
          response({
            ...inventory,
            deviceList: [{ deviceId: 'PRIVATE_HUB', deviceType: 'Hub 2' }],
          }),
        )
        .mockResolvedValueOnce(
          response({
            deviceId: 'PRIVATE_HUB',
            hubDeviceId: 'PRIVATE_HUB',
            deviceType: 'Hub 2',
            lightLevel,
          }),
        );
      expect(
        await f.run(['--direct', 'get_room_light_level', 'climate']),
      ).toMatchObject({
        code: 4,
        envelope: { ok: false, error: { code: 'invalid_response' } },
      });
    },
  );

  it('reports only API acceptance in both JSON and human modes', async () => {
    const f = await fixture();
    const json = await f.run(['--direct', 'turn_light_off', 'light']);
    expect(json.code).toBe(0);
    expect(json.envelope).toMatchObject({
      ok: true,
      result: {
        status: 'accepted',
        commandAccepted: true,
        actualState: 'unknown',
        stateVerified: false,
      },
    });
    const human = await f.run(['--direct', 'turn_light_off', 'light'], false);
    expect(human.code).toBe(json.code);
    expect(human.stdout).toBe('');
    expect(human.stderr).toContain('API accepted; actual state unverified');
    expect(human.stderr).not.toMatch(/PRIVATE_|sent|done|turned off/i);
  });
  it('keeps a malformed post response unknown with exit 5, without retry/fallback', async () => {
    const f = await fixture();
    f.fetcher.mockImplementation(async (url) =>
      String(url).endsWith('/commands')
        ? new Response('PRIVATE_INVALID_JSON')
        : response(inventory),
    );
    const result = await f.run(['--direct', 'turn_light_off', 'light']);
    expect(result.code).toBe(5);
    expect(result.envelope).toMatchObject({
      ok: true,
      result: { status: 'unknown', commandAccepted: null },
    });
    expect(
      f.fetcher.mock.calls.filter(([, init]) => init?.method === 'POST'),
    ).toHaveLength(1);
    const text = formatHuman(result.envelope!);
    expect(text).toContain(
      'device may have acted; check physically before issuing another command',
    );
    expect(text).not.toMatch(/PRIVATE_/);
  });
  it('uses exit 4 for explicit upstream refusal and does not retry', async () => {
    const f = await fixture();
    f.fetcher.mockImplementation(async (url) =>
      String(url).endsWith('/commands')
        ? response({}, 161)
        : response(inventory),
    );
    const result = await f.run(['--direct', 'turn_light_off', 'light']);
    expect(result.code).toBe(4);
    expect(result.envelope).toMatchObject({
      ok: true,
      result: {
        status: 'rejected',
        commandAccepted: false,
        reason: 'device_offline',
      },
    });
    expect(
      f.fetcher.mock.calls.filter(([, init]) => init?.method === 'POST'),
    ).toHaveLength(1);
  });
  it('never posts for disabled or unregistered targets', async () => {
    const f = await fixture();
    await writeFile(
      f.configPath,
      JSON.stringify({
        devices: [
          config.devices[0],
          { ...config.devices[1], dedicatedOffConfirmed: false },
        ],
      }),
    );
    expect((await f.run(['--direct', 'turn_light_off', 'light'])).code).toBe(3);
    expect((await f.run(['--direct', 'turn_light_off', 'missing'])).code).toBe(
      3,
    );
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it('does not use stale data or alternate paths after a failed read', async () => {
    const f = await fixture();
    f.fetcher.mockRejectedValue(new Error('PRIVATE_TOKEN'));
    const result = await f.run(['--direct', 'get_climate', 'climate']);
    expect(result.code).toBe(4);
    expect(result.envelope).toEqual({
      ok: false,
      error: { code: 'network_error' },
    });
    expect(result.stdout + result.stderr).not.toMatch(/PRIVATE_/);
    expect(f.fetcher).toHaveBeenCalledOnce();
  });
  it('reports unavailable inventory as exit 4 using aliases only', async () => {
    const f = await fixture();
    f.fetcher.mockResolvedValue(
      response({ deviceList: [], infraredRemoteList: [] }),
    );
    const result = await f.run(['--direct', 'list_devices']);
    expect(result.code).toBe(4);
    expect(result.stdout).not.toMatch(/PRIVATE_/);
  });
  it.each([
    [{ ok: false, error: { code: 'access_denied' } }, 3],
    [{ ok: false, error: { code: 'invalid_input' } }, 2],
    [{ ok: false, error: { code: 'access_denied_or_quota' } }, 4],
  ] as const)('keeps public error exits stable', (envelope, code) => {
    expect(exitCodeFor(envelope as PublicEnvelope)).toBe(code);
  });
});

it.each(['hub2', 'hub3'] as const)(
  '%s direct CLI blocks same-ID model swaps before status or POST',
  async (hubKind) => {
    const f = await fixture(hubKind);
    const opposite = hubKind === 'hub2' ? 'Hub 3' : 'Hub 2';
    f.fetcher.mockImplementation(async () =>
      response({
        ...inventory,
        deviceList: [{ ...inventory.deviceList[0], deviceType: opposite }],
      }),
    );
    const listed = await f.run(['--direct', 'list_devices']);
    expect(listed.envelope).toMatchObject({
      ok: true,
      result: {
        devices: [],
        unavailable: [
          { alias: 'climate', reason: 'kind_mismatch' },
          { alias: 'light', reason: 'parent_mismatch' },
        ],
      },
    });
    expect(
      (await f.run(['--direct', 'get_climate', 'climate'])).envelope,
    ).toMatchObject({ ok: false, error: { code: 'kind_mismatch' } });
    expect(
      (await f.run(['--direct', 'turn_light_off', 'light'])).envelope,
    ).toMatchObject({
      ok: true,
      result: {
        status: 'not_attempted',
        commandAccepted: false,
        reason: 'parent_mismatch',
      },
    });
    expect(f.fetcher).toHaveBeenCalledTimes(3);
    for (const [url, init] of f.fetcher.mock.calls) {
      expect(String(url)).toBe('https://api.switch-bot.com/v1.1/devices');
      expect(init?.method).toBe('GET');
    }
  },
);

it('configures DIY buttons from discovery and dispatches only bound TV and DIY commands', async () => {
  const { configPath, fetcher, run } = await fixture();
  const learnedName = 'PRIVATE_LEARNED_COMMAND';
  const raw = {
    deviceList: inventory.deviceList,
    infraredRemoteList: [
      { deviceId: 'PRIVATE_TV', hubDeviceId: 'PRIVATE_HUB', remoteType: 'TV' },
      {
        deviceId: 'PRIVATE_DIY',
        hubDeviceId: 'PRIVATE_HUB',
        remoteType: 'DIY Light',
        deviceName: `Lamp (${learnedName})`,
      },
      {
        deviceId: 'PRIVATE_AC',
        hubDeviceId: 'PRIVATE_HUB',
        remoteType: 'DIY Air Conditioner',
      },
    ],
  };
  fetcher.mockImplementation(async (url) =>
    String(url).endsWith('/devices') ? response(raw) : response({}),
  );
  const cli = (...args: string[]) => run(['--direct', ...args]);
  const discover = async () => {
    const { envelope } = await cli('discover_devices');
    if (!envelope?.ok || !('discoveredDevices' in envelope.result))
      throw new Error('Expected discovery');
    return envelope.result.discoveredDevices;
  };
  const rows = await discover();
  const tv = rows.find(({ model }) => model === 'TV')!.device!;
  const diy = rows.find(({ model }) => model === 'DIY Light')!.device!;
  expect(
    rows.find(({ model }) => model === 'DIY Air Conditioner'),
  ).toMatchObject({
    availability: 'unsupported',
    capabilities: [],
  });
  await writeFile(
    configPath,
    JSON.stringify({
      ...config,
      diyRemotes: [
        {
          device: diy,
          remoteType: 'DIY Light',
          buttons: [{ label: 'reading', command: learnedName }],
        },
      ],
    }),
  );
  const configured = (await discover()).find(({ device }) => device === diy);
  const button = configured?.buttons?.[0]?.reference;
  if (!button) throw new Error('Expected a button reference');
  expect(configured).toEqual({
    device: diy,
    model: 'DIY Light',
    source: 'infrared',
    capabilities: ['press_diy_button'],
    availability: 'supported',
    buttons: [{ label: 'reading', reference: button }],
  });
  const human = await run(['--direct', 'discover_devices'], false);
  expect(human.stderr).toContain('buttons: reading');
  expect(human.stdout + human.stderr).not.toContain(learnedName);
  for (const [tool, ref, value, command, parameter, commandType] of [
    ['set_tv_power', tv, 'on', 'turnOn', 'default', 'command'],
    ['set_tv_power', tv, 'off', 'turnOff', 'default', 'command'],
    ['adjust_tv_volume', tv, 'up', 'volumeAdd', 'default', 'command'],
    ['adjust_tv_volume', tv, 'down', 'volumeSub', 'default', 'command'],
    ['adjust_tv_channel', tv, 'up', 'channelAdd', 'default', 'command'],
    ['adjust_tv_channel', tv, 'down', 'channelSub', 'default', 'command'],
    ['set_tv_channel', tv, '15', 'SetChannel', '15', 'command'],
    ['press_diy_button', diy, button, learnedName, 'default', 'customize'],
  ]) {
    fetcher.mockClear();
    const result = await cli(tool!, ref!, value!);
    expect(result.envelope).toMatchObject({
      ok: true,
      result: {
        action: tool,
        status: 'accepted',
        actualState: 'unknown',
        stateVerified: false,
      },
    });
    expect(result.stdout + result.stderr).not.toContain(learnedName);
    expect(
      fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname),
    ).toEqual([
      '/v1.1/devices',
      `/v1.1/devices/${ref === tv ? 'PRIVATE_TV' : 'PRIVATE_DIY'}/commands`,
    ]);
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toEqual({
      command,
      parameter,
      commandType,
    });
  }
  fetcher.mockClear();
  for (const value of ['0', '-1', '1.5', '9007199254740992']) {
    expect((await cli('set_tv_channel', tv, value)).envelope).toEqual({
      ok: false,
      error: { code: 'invalid_input' },
    });
  }
  expect(fetcher).not.toHaveBeenCalled();
  expect(
    (await cli('press_diy_button', diy, 'dev:' + '0'.repeat(40))).envelope,
  ).toMatchObject({
    ok: true,
    result: { status: 'not_attempted', reason: 'unsupported_operation' },
  });
  await writeFile(
    configPath,
    JSON.stringify({
      ...config,
      diyRemotes: [
        {
          device: diy,
          remoteType: 'DIY Light',
          buttons: [{ label: 'reading', command: 'changed signal' }],
        },
      ],
    }),
  );
  fetcher.mockClear();
  expect((await cli('press_diy_button', diy, button)).envelope).toMatchObject({
    ok: true,
    result: { status: 'not_attempted', reason: 'unsupported_operation' },
  });
  expect(
    fetcher.mock.calls.map(([url]) => new URL(String(url)).pathname),
  ).toEqual(['/v1.1/devices']);
  raw.deviceList.push({
    deviceId: 'NEW_HUB',
    deviceType: 'Hub 3',
    deviceName: 'Other Hub',
  });
  raw.infraredRemoteList[1]!.hubDeviceId = 'NEW_HUB';
  expect((await cli('press_diy_button', diy, button)).envelope).toMatchObject({
    ok: true,
    result: { status: 'not_attempted', reason: 'unknown_device' },
  });
  expect(
    (await discover()).find(({ model }) => model === 'DIY Light'),
  ).toMatchObject({
    availability: 'unsupported',
    capabilities: [],
  });
  expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(
    true,
  );
});
