import { afterEach, expect, it, vi } from 'vitest';
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { runCli, parseArgs, CliOAuth } from './index.js';
import * as bootstrap from './bootstrap-owner.js';
import {
  discovery,
  issuer,
  json,
  resource,
  metadata,
  loopbackRequest,
  temporaryDirectory,
} from './test-helpers.js';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(cleanup.splice(0).map((fn) => fn()));
});
async function fixture(
  options: { light?: boolean; loseWrite?: boolean; rejectWrite?: boolean } = {},
) {
  const directory = await temporaryDirectory('sb-cli-entry-');
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  vi.stubEnv('SWITCHBOT_AI_CONFIG_DIR', directory);
  let tools = 0;
  let lists = 0;
  let refreshes = 0;
  const revokeTokens: string[] = [];
  async function mcp(request: Request) {
    const server = new McpServer({ name: 'mock-worker', version: '1' });
    server.registerTool('list_devices', { inputSchema: {} }, async () => ({
      content: [],
      structuredContent: { devices: [], unavailable: [] },
    }));
    server.registerTool(
      'get_device_status',
      { inputSchema: { device: z.string() } },
      async ({ device }) => ({
        content: [],
        structuredContent: {
          ok: true,
          result: { device, openPercent: 100, battery: 80 },
        },
      }),
    );
    if (options.light !== false)
      server.registerTool(
        'turn_light_off',
        { inputSchema: { device: z.string() } },
        async (args) => ({
          content: [],
          isError: options.rejectWrite === true,
          structuredContent: {
            device: args.device,
            action: 'turn_light_off',
            status: options.rejectWrite ? 'rejected' : 'accepted',
            commandAccepted: options.rejectWrite ? false : true,
            actualState: 'unknown',
            stateVerified: false,
            ...(options.rejectWrite ? { reason: 'device_offline' } : {}),
          },
        }),
      );
    server.registerTool(
      'adjust_light_brightness',
      {
        inputSchema: { device: z.string(), direction: z.enum(['up', 'down']) },
      },
      async ({ device, direction }) => ({
        content: [],
        structuredContent: {
          device,
          action: 'adjust_light_brightness',
          requestedDirection: direction,
          status: 'accepted',
          commandAccepted: true,
          actualState: 'unknown',
          stateVerified: false,
        },
      }),
    );
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    await server.connect(transport);
    cleanup.push(() => server.close());
    return transport.handleRequest(request);
  }
  const network = vi.fn<typeof fetch>(async (input, init) => {
    expect(init?.redirect).toBe('error');
    const found = discovery(String(input));
    if (found) return found;
    if (String(input) === metadata.registration_endpoint)
      return json(
        { ...JSON.parse(String(init?.body)), client_id: 'registered-cli' },
        201,
      );
    if (String(input) === metadata.token_endpoint) {
      const form = new URLSearchParams(String(init?.body));
      expect(form.get('client_id')).toMatch(/cli/);
      if (form.has('token')) {
        revokeTokens.push(form.get('token')!);
        return new Response(null, { status: 200 });
      }
      refreshes++;
      return json({
        access_token: 'worker-access',
        refresh_token: `rotation-${refreshes}`,
        token_type: 'Bearer',
      });
    }
    expect(String(input)).toBe(resource);
    expect(new Headers(init?.headers).get('authorization')).toBe(
      'Bearer worker-access',
    );
    const body =
      typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (body?.method === 'tools/list') lists++;
    if (body?.method === 'tools/call') {
      tools++;
      if (
        options.loseWrite &&
        ['turn_light_off', 'adjust_light_brightness'].includes(body.params.name)
      )
        throw new TypeError('PRIVATE_RESPONSE_LOST');
    }
    return mcp(new Request(input, init));
  });
  const oauth = new CliOAuth({
    serverUrl: resource,
    cacheDirectory: join(directory, 'token-cache'),
    fetch: network,
  });
  await oauth.store.exclusive(async () => {
    await oauth.store.saveClient({ client_id: 'cli', issuer });
    await oauth.store.saveTokens('cli', {
      access_token: 'initial',
      refresh_token: 'initial-refresh',
      token_type: 'Bearer',
      issuer,
    });
  });
  const direct = vi.fn<typeof fetch>();
  async function run(args: string[], browser?: (url: URL) => Promise<void>) {
    let stdout = '';
    let stderr = '';
    const code = await runCli(args, {
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      fetch: network,
      clientOptions: { fetch: direct },
      ...(browser ? { browser } : {}),
    });
    expect(direct).not.toHaveBeenCalled();
    expect(stdout + stderr).not.toMatch(
      /PRIVATE_|worker-access|initial-refresh|rotation-|client_secret/,
    );
    return {
      code,
      stdout,
      stderr,
      ...(stdout.startsWith('{')
        ? { envelope: JSON.parse(stdout) as unknown }
        : {}),
    };
  }
  return {
    directory,
    oauth,
    network,
    run,
    counts: () => ({ tools, lists }),
    revokeTokens,
  };
}

it.each([false, true])(
  'remote IR adjustment dispatches once when response loss is %s',
  async (loseWrite) => {
    const f = await fixture({ loseWrite });
    const device = 'dev:' + 'a'.repeat(40);
    const result = await f.run([
      'adjust_light_brightness',
      device,
      'down',
      '--server',
      resource,
      '--json',
    ]);
    expect(result.envelope).toMatchObject({
      ok: true,
      result: {
        device,
        action: 'adjust_light_brightness',
        requestedDirection: 'down',
        status: loseWrite ? 'unknown' : 'accepted',
        commandAccepted: loseWrite ? null : true,
        actualState: 'unknown',
        stateVerified: false,
      },
    });
    expect(f.counts()).toEqual({ lists: 1, tools: 1 });
  },
);

it('prints help successfully without reading credentials or making network calls', async () => {
  const f = await fixture();
  const result = await f.run([
    '--help',
    '--credentials',
    '/missing/private.json',
  ]);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain('Usage:');
  expect(result.stdout).toContain('--direct');
  expect(f.network).not.toHaveBeenCalled();
});
it('defaults to remote mode and rejects credential arguments outside explicit direct/bootstrap modes', () => {
  expect(parseArgs(['list_devices', '--server', resource])).toMatchObject({
    mode: 'remote',
    tool: 'list_devices',
  });
  expect(() =>
    parseArgs(['list_devices', '--credentials', 'secret.json']),
  ).toThrow('invalid_input');
  expect(() => parseArgs(['login', '--secret', 'PRIVATE_SECRET'])).toThrow(
    'invalid_input',
  );
  expect(() =>
    parseArgs(['--direct', 'list_devices', '--server', resource]),
  ).toThrow('invalid_input');
});
it('runs a remote list with only public URL config and no SwitchBot files', async () => {
  const f = await fixture();
  const config = join(f.directory, 'connection.json');
  await writeFile(config, JSON.stringify({ serverUrl: resource }), {
    mode: 0o644,
  });
  const result = await f.run(['list_devices', '--config', config, '--json']);
  expect(result.code).toBe(0);
  expect(result.envelope).toEqual({
    ok: true,
    result: { devices: [], unavailable: [] },
  });
  expect(f.counts().tools).toBe(1);
});
it('reads Curtain3 status over MCP and parses the public result', async () => {
  const f = await fixture();
  const result = await f.run([
    'get_device_status',
    'curtain',
    '--server',
    resource,
    '--json',
  ]);
  expect(result.code).toBe(0);
  expect(result.envelope).toEqual({
    ok: true,
    result: { device: 'curtain', openPercent: 100, battery: 80 },
  });
  expect(f.counts()).toEqual({ tools: 1, lists: 0 });
});
it.each([
  [{ light: false }, 3, 'not_attempted', 0],
  [{ rejectWrite: true }, 4, 'rejected', 1],
  [{ loseWrite: true }, 5, 'unknown', 1],
] as const)(
  'keeps remote operation semantics and exit codes for %j',
  async (options, exit, status, count) => {
    const f = await fixture(options);
    const result = await f.run([
      'turn_light_off',
      'lamp',
      '--server',
      resource,
      '--json',
    ]);
    expect(result.code).toBe(exit);
    expect(result.envelope).toMatchObject({
      ok: true,
      result: { status, actualState: 'unknown', stateVerified: false },
    });
    expect(f.counts().tools).toBe(count);
    expect(f.counts().lists).toBeGreaterThanOrEqual(1);
  },
);
it('login and logout use the remote connection and revoke only its current refresh token', async () => {
  const f = await fixture();
  const login = await f.run(
    ['login', '--server', resource, '--json'],
    async (url) => {
      const callback = new URL(url.searchParams.get('redirect_uri')!);
      callback.searchParams.set('state', url.searchParams.get('state')!);
      callback.searchParams.set('code', 'code');
      expect((await loopbackRequest(callback)).status).toBe(200);
    },
  );
  expect(login.code).toBe(0);
  expect(login.envelope).toEqual({ ok: true, action: 'login' });
  expect(
    (await f.run(['list_devices', '--server', resource, '--json'])).code,
  ).toBe(0);
  const logout = await f.run(['logout', '--server', resource, '--json']);
  expect(logout.code).toBe(0);
  expect(logout.envelope).toEqual({ ok: true, action: 'logout' });
  expect(f.revokeTokens).toEqual(['rotation-2']);
  expect(await f.oauth.store.tokens('registered-cli')).toBeUndefined();
});
it('refuses an unsafe remote URL without network calls or local fallback', async () => {
  const f = await fixture();
  const result = await f.run([
    'list_devices',
    '--server',
    `${resource}?secret=PRIVATE_QUERY`,
    '--json',
  ]);
  expect(result.code).toBe(2);
  expect(result.envelope).toEqual({
    ok: false,
    error: { code: 'configuration_error' },
  });
  expect(f.network).not.toHaveBeenCalled();
});
it('reads Google secret only from private JSON and uses fixed bootstrap port plus ignored output path', async () => {
  const f = await fixture();
  const credentials = join(f.directory, 'google.json');
  await writeFile(
    credentials,
    JSON.stringify({
      clientId: 'google-client',
      clientSecret: 'PRIVATE_GOOGLE_SECRET',
      loopbackPort: 42813,
    }),
    { mode: 0o600 },
  );
  const owner = { iss: 'https://accounts.google.com', sub: 'verified-owner' };
  const setup = vi
    .spyOn(bootstrap, 'bootstrapOwner')
    .mockImplementation(async (options) => {
      expect(options.clientID).toBe('google-client');
      expect(options.clientSecret).toBe('PRIVATE_GOOGLE_SECRET');
      expect(options.loopbackPort).toBe(42813);
      expect(options.outputFile).toBe('secrets/owner-staging.json');
      options.print?.(JSON.stringify(owner));
      return owner;
    });
  const result = await f.run(['bootstrap-owner', '--credentials', credentials]);
  expect(result.code).toBe(0);
  expect(result.envelope).toEqual(owner);
  expect(setup).toHaveBeenCalledOnce();
  expect(f.network).not.toHaveBeenCalled();
});
