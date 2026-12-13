import { env } from 'cloudflare:workers';
import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker-provider.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMcpApp } from '../src/mcp.js';

describe('Workers compatibility foundation', () => {
  it('routes Hono health with a real Worker variable binding', async () => {
    const response = await SELF.fetch('https://switchbot-ai.invalid/health');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      service: 'switchbot-ai',
      stage: 'foundation',
      environment: 'foundation',
    });
  });

  it('connects the official client to stateless web-standard MCP through Hono', async () => {
    const app = createMcpApp();
    const sessions: (string | null)[] = [];
    const client = new Client(
      { name: 'foundation-test', version: '0.0.0' },
      { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
    );
    const transport = new StreamableHTTPClientTransport(
      new URL('https://fixture.invalid/mcp'),
      {
        fetch: async (input, init) => {
          const response = await app.fetch(
            new Request(input as string | Request, init),
          );
          sessions.push(response.headers.get('mcp-session-id'));
          return response;
        },
      },
    );
    try {
      await client.connect(transport);
      expect(client.getServerVersion()?.name).toBe('switchbot-ai-foundation');
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(['foundation_status']);
      const result = await client.callTool({
        name: 'foundation_status',
        arguments: {},
      });
      const expected = { service: 'switchbot-ai', stage: 'foundation' };
      expect(result.structuredContent).toEqual(expected);
      expect(result.content).toEqual([
        { type: 'text', text: JSON.stringify(expected) },
      ]);
      expect(sessions.length).toBeGreaterThanOrEqual(3);
      expect(sessions.every((session) => session === null)).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('uses provider discovery and protects MCP while issuance remains closed', async () => {
    const metadata = await SELF.fetch(
      'https://switchbot-ai.invalid/.well-known/oauth-authorization-server',
    );
    expect(metadata.status).toBe(200);
    expect(await metadata.json()).toMatchObject({
      token_endpoint: 'https://switchbot-ai.invalid/oauth/token',
      scopes_supported: ['devices:read', 'devices:control'],
    });
    const protectedResponse = await SELF.fetch(
      'https://switchbot-ai.invalid/mcp',
    );
    expect(protectedResponse.status).toBe(401);
    expect(protectedResponse.headers.get('www-authenticate')).toContain(
      'resource_metadata',
    );
    expect(
      (await SELF.fetch('https://switchbot-ai.invalid/authorize')).status,
    ).toBe(503);
    expect(
      (
        await SELF.fetch('https://switchbot-ai.invalid/oauth/token', {
          method: 'POST',
        })
      ).status,
    ).toBe(503);
    expect(
      (await SELF.fetch('https://switchbot-ai.invalid/not-found')).status,
    ).toBe(404);
  });

  it('provides isolated local KV and Workers Web Crypto', async () => {
    await env.OAUTH_KV.put('fixture:key', 'local-only', { expirationTtl: 60 });
    expect(await env.OAUTH_KV.get('fixture:key')).toBe('local-only');
    await env.OAUTH_KV.delete('fixture:key');
    expect(await env.OAUTH_KV.get('fixture:key')).toBeNull();
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode('abc'),
    );
    expect(
      [...new Uint8Array(digest)]
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join(''),
    ).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('blocks unmocked external requests', async () => {
    await expect(
      fetch('https://api.switch-bot.com/v1.1/devices'),
    ).rejects.toThrow();
  });
});
