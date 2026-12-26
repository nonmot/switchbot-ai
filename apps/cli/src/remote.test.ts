import { afterEach, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { callRemoteTool, RemoteCallUncertainError } from './remote.js';
import { discovery, json, resource, seeded } from './test-helpers.js';
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((fn) => fn()));
});

it.each(['list', 'status', 'off'] as const)(
  'uses official Client + Streamable HTTP for %s and validates structured result',
  async (action) => {
    let toolCalls = 0;
    const schema = z.object({
      outcome: z.literal('accepted'),
      device: z.string().optional(),
    });
    async function handle(request: Request) {
      const server = new McpServer({ name: 'mock-worker', version: '1' });
      for (const name of ['list_devices', 'get_climate', 'turn_light_off']) {
        server.registerTool(
          name,
          { inputSchema: { device: z.string().optional() } },
          async (args) => {
            toolCalls++;
            const result = {
              outcome: 'accepted',
              ...(args.device ? { device: args.device } : {}),
            };
            return {
              content: [{ type: 'text', text: JSON.stringify(result) }],
              structuredContent: result,
            };
          },
        );
      }
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await server.connect(transport);
      cleanup.push(() => server.close());
      return transport.handleRequest(request);
    }
    const network: typeof fetch = async (input, init) => {
      expect(init?.redirect).toBe('error');
      const found = discovery(String(input));
      if (found) return found;
      if (String(input).endsWith('/oauth/token'))
        return json({
          access_token: 'fresh',
          refresh_token: 'rotated',
          token_type: 'Bearer',
        });
      expect(String(input)).toBe(resource);
      expect(new Headers(init?.headers).get('authorization')).toBe(
        'Bearer fresh',
      );
      return handle(new Request(input, init));
    };
    const fixture = await seeded(network);
    cleanup.push(fixture.cleanup);
    const result = await callRemoteTool({
      serverUrl: resource,
      cacheDirectory: fixture.root,
      fetch: network,
      command: action === 'list' ? { action } : { action, device: 'lamp' },
      resultSchema: schema,
    });
    expect(result).toEqual(
      action === 'list'
        ? { outcome: 'accepted' }
        : { outcome: 'accepted', device: 'lamp' },
    );
    expect(toolCalls).toBe(1);
  },
);

it.each(['disconnect', 'unauthorized', 'malformed'] as const)(
  'never replays off after %s',
  async (failure) => {
    let toolCalls = 0;
    async function handle(request: Request) {
      const server = new McpServer({ name: 'mock-worker', version: '1' });
      server.registerTool(
        'turn_light_off',
        { inputSchema: { device: z.string() } },
        async () => ({
          content: [],
          structuredContent: { outcome: 'accepted' },
        }),
      );
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await server.connect(transport);
      cleanup.push(() => server.close());
      return transport.handleRequest(request);
    }
    const network: typeof fetch = async (input, init) => {
      const found = discovery(String(input));
      if (found) return found;
      if (String(input).endsWith('/oauth/token'))
        return json({
          access_token: 'fresh',
          refresh_token: 'rotated',
          token_type: 'Bearer',
        });
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      if (body?.method === 'tools/call') {
        toolCalls++;
        if (failure === 'disconnect')
          throw new TypeError('response lost after dispatch');
        if (failure === 'unauthorized')
          return new Response('denied', {
            status: 401,
            headers: {
              'www-authenticate':
                'Bearer resource_metadata="https://evil.example/steal"',
            },
          });
        return json({
          jsonrpc: '2.0',
          id: body.id,
          result: { content: [], structuredContent: { outcome: 'invalid' } },
        });
      }
      return handle(new Request(input, init));
    };
    const fixture = await seeded(network);
    cleanup.push(fixture.cleanup);
    await expect(
      callRemoteTool({
        serverUrl: resource,
        cacheDirectory: fixture.root,
        fetch: network,
        command: { action: 'off', device: 'lamp' },
        resultSchema: z.object({ outcome: z.literal('accepted') }),
      }),
    ).rejects.toBeInstanceOf(RemoteCallUncertainError);
    expect(toolCalls).toBe(1);
  },
);

it.each(['rejected', 'not_attempted', 'unknown'] as const)(
  'preserves a valid %s domain result even with MCP isError',
  async (outcome) => {
    async function handle(request: Request) {
      const server = new McpServer({ name: 'mock-worker', version: '1' });
      server.registerTool(
        'turn_light_off',
        { inputSchema: { device: z.string() } },
        async () => ({
          content: [],
          isError: true,
          structuredContent: { outcome },
        }),
      );
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await server.connect(transport);
      cleanup.push(() => server.close());
      return transport.handleRequest(request);
    }
    const network: typeof fetch = async (input, init) => {
      const found = discovery(String(input));
      if (found) return found;
      if (String(input).endsWith('/oauth/token'))
        return json({
          access_token: 'fresh',
          refresh_token: 'rotated',
          token_type: 'Bearer',
        });
      return handle(new Request(input, init));
    };
    const fixture = await seeded(network);
    cleanup.push(fixture.cleanup);
    expect(
      await callRemoteTool({
        serverUrl: resource,
        cacheDirectory: fixture.root,
        fetch: network,
        command: { action: 'off', device: 'lamp' },
        resultSchema: z.object({
          outcome: z.enum(['rejected', 'not_attempted', 'unknown']),
        }),
      }),
    ).toEqual({ outcome });
  },
);

it.each(['accepted', 'rejected', 'not_attempted', 'unknown'] as const)(
  'preserves frozen P2 operation status %s through the CLI envelope adapter',
  async (status) => {
    const { callRemoteCommand } = await import('./remote.js');
    const result = {
      device: 'lamp',
      action: 'turn_light_off',
      status,
      actualState: 'unknown',
      stateVerified: false,
      commandAccepted:
        status === 'accepted' ? true : status === 'unknown' ? null : false,
      ...(status === 'accepted' ? {} : { reason: 'access_denied' }),
    };
    async function handle(request: Request) {
      const server = new McpServer({ name: 'mock-worker', version: '1' });
      server.registerTool(
        'turn_light_off',
        { inputSchema: { device: z.string() } },
        async () => ({
          content: [],
          isError: status !== 'accepted',
          structuredContent: result,
        }),
      );
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await server.connect(transport);
      cleanup.push(() => server.close());
      return transport.handleRequest(request);
    }
    const network: typeof fetch = async (input, init) => {
      const found = discovery(String(input));
      if (found) return found;
      if (String(input).endsWith('/oauth/token'))
        return json({
          access_token: 'fresh',
          refresh_token: 'rotated',
          token_type: 'Bearer',
        });
      return handle(new Request(input, init));
    };
    const fixture = await seeded(network);
    cleanup.push(fixture.cleanup);
    expect(
      await callRemoteCommand({
        serverUrl: resource,
        cacheDirectory: fixture.root,
        fetch: network,
        command: { action: 'off', device: 'lamp' },
      }),
    ).toEqual({ ok: true, result });
  },
);

it('returns unsupported_operation/not_attempted with zero tools/call when the light tool is disabled', async () => {
  const { callRemoteCommand } = await import('./remote.js');
  let listCalls = 0;
  let toolCalls = 0;
  async function handle(request: Request) {
    const server = new McpServer({ name: 'mock-worker', version: '1' });
    server.registerTool('list_devices', { inputSchema: {} }, async () => ({
      content: [],
      structuredContent: { devices: [], unavailable: [] },
    }));
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
    });
    await server.connect(transport);
    cleanup.push(() => server.close());
    return transport.handleRequest(request);
  }
  const network: typeof fetch = async (input, init) => {
    const found = discovery(String(input));
    if (found) return found;
    if (String(input).endsWith('/oauth/token'))
      return json({
        access_token: 'fresh',
        refresh_token: 'rotated',
        token_type: 'Bearer',
      });
    const body =
      typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    if (body?.method === 'tools/list') listCalls++;
    if (body?.method === 'tools/call') toolCalls++;
    return handle(new Request(input, init));
  };
  const fixture = await seeded(network);
  cleanup.push(fixture.cleanup);
  expect(
    await callRemoteCommand({
      serverUrl: resource,
      cacheDirectory: fixture.root,
      fetch: network,
      command: { action: 'off', device: 'lamp' },
    }),
  ).toEqual({
    ok: true,
    result: {
      device: 'lamp',
      action: 'turn_light_off',
      status: 'not_attempted',
      commandAccepted: false,
      actualState: 'unknown',
      stateVerified: false,
      reason: 'unsupported_operation',
    },
  });
  expect(listCalls).toBeGreaterThanOrEqual(1);
  expect(toolCalls).toBe(0);
});

it.each(['response-loss', 'accepted'] as const)(
  'preserves dispatched OFF %s when credential lock cleanup fails',
  async (outcome) => {
    const { mkdir, unlink } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { callRemoteCommand } = await import('./remote.js');
    let calls = 0;
    async function handle(request: Request) {
      const server = new McpServer({ name: 'mock-worker', version: '1' });
      server.registerTool(
        'turn_light_off',
        { inputSchema: { device: z.string() } },
        async () => {
          calls++;
          return {
            content: [],
            structuredContent: {
              device: 'lamp',
              action: 'turn_light_off',
              status: 'accepted',
              commandAccepted: true,
              actualState: 'unknown',
              stateVerified: false,
            },
          };
        },
      );
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await server.connect(transport);
      cleanup.push(() => server.close());
      return transport.handleRequest(request);
    }
    const network: typeof fetch = async (input, init) => {
      const found = discovery(String(input));
      if (found) return found;
      if (String(input).endsWith('/oauth/token'))
        return json({
          access_token: 'fresh',
          refresh_token: 'rotated',
          token_type: 'Bearer',
        });
      const response = await handle(new Request(input, init));
      const body =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as { method?: string })
          : undefined;
      if (body?.method === 'tools/call') {
        // The server has executed OFF; replacing the lock with a directory makes unlink fail.
        const lockPath = join(fixture.oauth.store.directory, 'lock');
        await unlink(lockPath);
        await mkdir(lockPath, { mode: 0o700 });
        if (outcome === 'response-loss')
          throw new TypeError('Response lost after dispatch');
      }
      return response;
    };
    const fixture = await seeded(network);
    cleanup.push(fixture.cleanup);
    const result = await callRemoteCommand({
      serverUrl: resource,
      cacheDirectory: fixture.root,
      fetch: network,
      command: { action: 'off', device: 'lamp' },
    });
    expect(result).toMatchObject({
      ok: true,
      result: {
        status: outcome === 'response-loss' ? 'unknown' : 'accepted',
        commandAccepted: outcome === 'response-loss' ? null : true,
        actualState: 'unknown',
        stateVerified: false,
      },
    });
    expect(calls).toBe(1);
  },
);
