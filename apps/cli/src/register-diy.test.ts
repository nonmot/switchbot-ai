import { PassThrough } from 'node:stream';
import { readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parseArgs, readPrivateJson, runCli } from './index.js';
import { registrationTerminal } from './register-diy.js';
import { json, temporaryDirectory } from './test-helpers.js';
import { writePrivateFile } from './token-store.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, unlink: vi.fn(actual.unlink) };
});

const learned = '学習済み 信号';
const devices = [{ kind: 'hub3', alias: 'hub', deviceId: 'PRIVATE_HUB' }];
const existing = {
  device: 'dev:' + '0'.repeat(40),
  remoteType: 'DIY Air Conditioner',
  buttons: [{ label: 'cool', command: '別の信号' }],
};
const original = { devices, diyRemotes: [existing] };
const remote = {
  deviceId: 'PRIVATE_REMOTE',
  hubDeviceId: 'PRIVATE_HUB',
  remoteType: 'DIY Light',
  deviceName: 'Reading lamp',
};
let directory: string;
let config: string;
let credentials: string;
let inventory: object;
const fetch = vi.fn<typeof globalThis.fetch>(async () =>
  json({ statusCode: 100, body: inventory }),
);

beforeEach(async () => {
  directory = await temporaryDirectory('diy-register-');
  config = join(directory, 'devices.json');
  credentials = join(directory, 'credentials.json');
  await writeFile(
    credentials,
    JSON.stringify({ token: 'token', secret: 'secret' }),
    { mode: 0o600 },
  );
  inventory = {
    deviceList: [{ deviceId: 'PRIVATE_HUB', deviceType: 'Hub 3' }],
    infraredRemoteList: [remote],
  };
  fetch.mockClear();
});
afterEach(async () => rm(directory, { recursive: true, force: true }));

async function register(
  answers: (string | undefined)[],
  beforeSecret?: () => Promise<void>,
) {
  const write = vi.fn<(text: string) => void>();
  const read = vi.fn(async (_prompt: string, hidden?: boolean) => {
    if (hidden) await beforeSecret?.();
    return answers.shift();
  });
  const exit = await runCli(
    [
      '--direct',
      'register_diy_button',
      '--config',
      config,
      '--credentials',
      credentials,
    ],
    {
      registrationTerminal: { read, write },
      stderr: write,
      stdout: write,
      clientOptions: { fetch },
    },
  );
  const output = write.mock.calls.flat().join('');
  expect(output).not.toContain(learned);
  expect(output).not.toContain(remote.deviceId);
  return { exit, read, output };
}

it('creates a private config, then preserves all entries when appending', async () => {
  const result = await register(['1', 'reading', learned]);
  expect(result.exit).toBe(0);
  expect(result.output).toContain('1. DIY Light Reading lamp (dev:');
  expect(result.read).toHaveBeenLastCalledWith(expect.any(String), true);
  expect((await stat(config)).mode & 0o777).toBe(0o600);
  const created = JSON.parse(await readFile(config, 'utf8'));
  expect(created).toEqual({
    devices: [],
    diyRemotes: [
      {
        device: expect.stringMatching(/^dev:/),
        remoteType: 'DIY Light',
        buttons: [{ label: 'reading', command: learned }],
      },
    ],
  });
  await writeFile(
    config,
    JSON.stringify({ devices, diyRemotes: [existing, ...created.diyRemotes] }),
  );
  expect((await register(['1', 'night', '別の学習名'])).exit).toBe(0);
  expect(JSON.parse(await readFile(config, 'utf8'))).toEqual({
    devices,
    diyRemotes: [
      existing,
      {
        ...created.diyRemotes[0],
        buttons: [
          { label: 'reading', command: learned },
          { label: 'night', command: '別の学習名' },
        ],
      },
    ],
  });
  expect(fetch.mock.calls).toHaveLength(4);
  for (const [url, options] of fetch.mock.calls) {
    expect(new URL(String(url)).pathname).toBe('/v1.1/devices');
    expect(options?.method).toBe('GET');
  }
});

it.each([
  ['invalid selection', ['2']],
  ['cancel at hidden prompt', ['1', 'reading', undefined]],
  ['label matches command', ['1', 'reading', ' READING ']],
])('preserves the original bytes on %s', async (_case, answers) => {
  const bytes = JSON.stringify(original, null, 2);
  await writeFile(config, bytes, { mode: 0o600 });
  expect((await register(answers)).exit).not.toBe(0);
  expect(await readFile(config, 'utf8')).toBe(bytes);
});

it('rejects changes during the prompts without overwriting the current file', async () => {
  const bytes = JSON.stringify(original);
  const result = await register(['1', 'reading', learned], () =>
    writeFile(config, bytes, { mode: 0o600 }),
  );
  expect(result.exit).not.toBe(0);
  expect(await readFile(config, 'utf8')).toBe(bytes);
});

it('allows only one concurrent writer to create the missing config', async () => {
  let ready = 0;
  let release: () => void = () => undefined;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const beforeSecret = async () => {
    ready++;
    if (ready === 2) release();
    await barrier;
  };
  const results = await Promise.all([
    register(['1', 'reading', learned], beforeSecret),
    register(['1', 'other', 'different'], beforeSecret),
  ]);
  expect(results.filter(({ exit }) => exit === 0)).toHaveLength(1);
  const saved = JSON.parse(await readFile(config, 'utf8'));
  expect(saved.diyRemotes[0].buttons).toHaveLength(1);
});

it('does not overwrite a destination created after the snapshot check', async () => {
  const bytes = JSON.stringify(original);
  await expect(
    writePrivateFile(
      config,
      { devices: [] },
      {
        createOnly: true,
        verifySnapshot: async () => {
          await expect(stat(config)).rejects.toMatchObject({ code: 'ENOENT' });
          await writeFile(config, bytes, { mode: 0o600, flag: 'wx' });
        },
      },
    ),
  ).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await readFile(config, 'utf8')).toBe(bytes);
});

it.each([1, 2])(
  'handles %i temporary unlink failure(s) after linking',
  async (failures) => {
    const fs =
      await vi.importActual<typeof import('node:fs/promises')>(
        'node:fs/promises',
      );
    let attempts = 0;
    await vi.mocked(unlink).withImplementation(
      async (path) => {
        if (String(path).endsWith('.tmp') && ++attempts <= failures)
          throw Object.assign(new Error('Mock temp unlink failure'), {
            code: 'EACCES',
          });
        await fs.unlink(path);
      },
      async () => {
        const { exit, output } = await register(['1', 'reading', learned]);
        expect(attempts).toBe(2);
        if (failures === 1) {
          expect(exit).toBe(0);
          await expect(readPrivateJson(config)).resolves.toMatchObject({
            devices: [],
          });
        } else {
          expect(exit).toBe(2);
          expect(output).toContain('configuration_error');
          expect(output).not.toContain('DIY button registered');
          expect((await stat(config)).nlink).toBe(2);
          await expect(readPrivateJson(config)).rejects.toThrow(
            'configuration_error',
          );
        }
      },
    );
  },
);

it('rejects an invalid config before discovery or prompts', async () => {
  const bytes = JSON.stringify({
    ...original,
    devices: [...devices, ...devices],
  });
  await writeFile(config, bytes, { mode: 0o600 });
  const result = await register([]);
  expect(result.exit).not.toBe(0);
  expect(result.read).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(await readFile(config, 'utf8')).toBe(bytes);
});

it('rejects duplicate inventory rows and a missing parent', async () => {
  inventory = { deviceList: [], infraredRemoteList: [remote, remote] };
  expect(
    (await register(['1', 'reading', learned])).read,
  ).not.toHaveBeenCalled();
  inventory = { deviceList: [], infraredRemoteList: [remote] };
  expect((await register(['1', 'reading', learned])).exit).not.toBe(0);
  await expect(stat(config)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('rejects duplicate labels and commands for the same remote', async () => {
  expect((await register(['1', 'reading', learned])).exit).toBe(0);
  const bytes = await readFile(config, 'utf8');
  expect(
    (await register(['1', 'reading', 'different'])).read,
  ).toHaveBeenCalledTimes(2);
  expect((await register(['1', 'another', learned])).exit).not.toBe(0);
  expect(await readFile(config, 'utf8')).toBe(bytes);
});

it.each(
  [
    ['register_diy_button'],
    ['--direct', 'register_diy_button', 'value'],
    ['--direct', 'register_diy_button', '--server', 'https://example.com'],
    ['--direct', 'register_diy_button', '--json'],
  ].map((args) => ({ args })),
)('restricts the command to interactive direct use ($args)', ({ args }) => {
  expect(() => parseArgs(args)).toThrow('invalid_input');
});

it('does not echo hidden keystrokes and restores terminal mode on submit and Ctrl+C', async () => {
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: vi.fn(),
  });
  const output = Object.assign(new PassThrough(), { isTTY: true });
  let printed = '';
  output.on('data', (bytes: Buffer) => {
    printed += bytes.toString();
  });
  const terminal = registrationTerminal(
    input as unknown as typeof process.stdin,
    output as unknown as typeof process.stderr,
  );
  const answer = terminal.read('Hidden: ', true);
  input.write(learned + '\r');
  await expect(answer).resolves.toBe(learned);
  const cancelled = terminal.read('Hidden: ', true);
  input.write(learned + '\x03');
  await expect(cancelled).resolves.toBeUndefined();
  expect(printed).toBe('Hidden: \nHidden: \n');
  expect(input.setRawMode.mock.calls).toEqual([
    [true],
    [false],
    [true],
    [false],
  ]);
});
