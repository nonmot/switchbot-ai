import OAuthProvider from '@cloudflare/workers-oauth-provider';
import { Hono } from 'hono';
import { getFoundationStatus } from '@switchbot-ai/core';
import type { Env } from './env.js';
import { createMcpApp } from './mcp.js';

const app = new Hono<{ Bindings: Env }>();
app.get('/health', (c) =>
  c.json({ ...getFoundationStatus(), environment: c.env.SERVICE_STAGE }),
);
app.all('/authorize', (c) =>
  c.json({ error: 'authorization_not_configured' }, 503),
);

const provider = new OAuthProvider<Env>({
  apiRoute: '/mcp',
  apiHandler: createMcpApp(),
  defaultHandler: app,
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/oauth/token',
  scopesSupported: ['devices:read', 'devices:control'],
  resourceMetadata: {
    resource: 'https://switchbot-ai.invalid/mcp',
    authorization_servers: ['https://switchbot-ai.invalid'],
  },
  requiredScopes: ['devices:read'],
});

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    // P1 MUST NOT issue tokens against eventually consistent KV. P3 must replace
    // this closed boundary with a serialized SQLite Durable Object authority,
    // including atomic refresh consumption/revocation and TTL-aware storage.
    // The real provider already owns discovery and protected-handler routing.
    if (new URL(request.url).pathname === '/oauth/token') {
      return Response.json(
        { error: 'authorization_not_configured' },
        { status: 503 },
      );
    }
    return provider.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
