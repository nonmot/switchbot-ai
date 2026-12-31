import { chmod, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runCli } from './index.js';
import { temporaryDirectory } from './test-helpers.js';

const token = 'mock-cloudflare-token';
const accountId = 'a'.repeat(32);
const worker = 'switchbot-ai-staging';
const config = {
  devices: [{ kind: 'hub3', alias: 'hub', deviceId: 'PRIVATE_HUB' }],
  diyRemotes: [
    {
      device: 'dev:' + '0'.repeat(40),
      remoteType: 'DIY Light',
      buttons: [{ label: 'reading', command: '非公開の学習名' }],
    },
  ],
};
const network = vi.fn<typeof globalThis.fetch>();
let directory: string;
let configPath: string;
let args: string[];

beforeEach(async () => {
  directory = await temporaryDirectory('apply-device-config-');
  configPath = join(directory, 'devices.json');
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  args = [
    'apply_device_config',
    '--account-id',
    accountId,
    '--worker',
    worker,
    '--environment',
    'staging',
    '--config',
    configPath,
    '--apply',
  ];
  network.mockReset();
  vi.stubEnv('CLOUDFLARE_API_TOKEN', token);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

async function apply() {
  const stdout = vi.fn<(text: string) => void>();
  const stderr = vi.fn<(text: string) => void>();
  const exit = await runCli([...args, '--json'], {
    stdout,
    stderr,
    fetch: network,
  });
  const output = [...stdout.mock.calls, ...stderr.mock.calls].flat().join('');
  for (const value of [
    token,
    configPath,
    config.devices[0]?.deviceId,
    ...config.diyRemotes
      .map(({ device, buttons }) => [device, buttons[0]?.command])
      .flat(),
  ])
    expect(output).not.toContain(value);
  return { exit, output, stdout, stderr };
}

it('shows the target before sending the complete configuration once', async () => {
  network.mockResolvedValue(Response.json({ success: true }));
  const { exit, output, stderr } = await apply();
  expect(exit).toBe(0);
  expect(output).toContain('"status":"accepted"');
  expect(output).toContain('Replacing all of DEVICE_CONFIG');
  expect(output).toContain('1 devices, 1 DIY remotes, and 1 DIY buttons');
  const headers = new Headers(network.mock.calls[0]?.[1]?.headers);
  expect(headers.get('authorization')).toBe(`Bearer ${token}`);
  expect(headers.get('content-type')).toBe('application/json');
  expect(stderr).toHaveBeenCalledWith(
    expect.stringContaining(`${accountId}, Worker ${worker} (staging)`),
  );
  expect(stderr.mock.invocationCallOrder[0]).toBeLessThan(
    network.mock.invocationCallOrder[0] ?? 0,
  );
  expect(network).toHaveBeenCalledExactlyOnceWith(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${worker}/secrets`,
    expect.objectContaining({
      method: 'PUT',
      redirect: 'error',
      body: JSON.stringify({
        name: 'DEVICE_CONFIG',
        type: 'secret_text',
        text: JSON.stringify(config),
      }),
    }),
  );
});

it.each([
  ['auth denied', 403, 3, 'access_denied'],
  ['request rejected', 400, 4, 'rejected'],
  ['gateway failure', 502, 5, 'unknown'],
] as const)(
  'handles %s in a single request with sanitized output',
  async (_, http, code, status) => {
    network.mockResolvedValue(
      Response.json(
        { success: false, detail: { token, config } },
        { status: http },
      ),
    );
    const { exit, output } = await apply();
    expect(exit).toBe(code);
    expect(output).toContain(`"status":"${status}"`);
    expect(network).toHaveBeenCalledTimes(1);
  },
);

it.each(['disconnect', 'incomplete response'])(
  'returns unknown after %s without retrying',
  async (failure) => {
    if (failure === 'disconnect')
      network.mockRejectedValue(new Error(JSON.stringify({ token, config })));
    else network.mockResolvedValue(new Response('{"success":'));
    const { exit, output } = await apply();
    expect(exit).toBe(5);
    expect(output).toContain('"status":"unknown"');
    expect(network).toHaveBeenCalledTimes(1);
  },
);

it.each(['--apply', '--account-id', '--worker', '--environment', '--config'])(
  'requires %s',
  async (flag) => {
    args.splice(args.indexOf(flag), flag === '--apply' ? 1 : 2);
    expect((await apply()).exit).toBe(2);
    expect(network).not.toHaveBeenCalled();
  },
);

it('rejects invalid schema and non-private files before calling Cloudflare', async () => {
  await writeFile(configPath, JSON.stringify({ devices: [config] }));
  expect((await apply()).output).toContain('configuration_error');
  await writeFile(configPath, JSON.stringify(config));
  await chmod(configPath, 0o644);
  expect((await apply()).output).toContain('configuration_error');
  expect(network).not.toHaveBeenCalled();
});

it.each([
  ['staging', 'custom-worker-production'],
  ['production', 'custom-worker-staging'],
])(
  'rejects environment %s with Worker %s before calling Cloudflare',
  async (environment, workerName) => {
    args[args.indexOf('--environment') + 1] = environment;
    args[args.indexOf('--worker') + 1] = workerName;
    expect((await apply()).output).toContain('invalid_input');
    expect(network).not.toHaveBeenCalled();
  },
);

it.each([{ devices: [] }, { devices: config.devices, diyRemotes: [] }])(
  'rejects a configuration without DIY remotes before calling Cloudflare',
  async (candidate) => {
    await writeFile(configPath, JSON.stringify(candidate));
    expect((await apply()).output).toContain('configuration_error');
    expect(network).not.toHaveBeenCalled();
  },
);
