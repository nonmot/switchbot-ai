import { Hono } from 'hono';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker-provider.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { getFoundationStatus } from '@switchbot-ai/core';
import { foundationStatusSchema } from '@switchbot-ai/contracts';

/** Mounted behind OAuthProvider in production; tests exercise this harmless fixture directly. */
export function createMcpApp() {
  const app = new Hono();
  app.all('/mcp', async (c) => {
    const server = new McpServer(
      {
        name: 'switchbot-ai-foundation',
        version: '0.0.0',
      },
      { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
    );
    server.registerTool(
      'foundation_status',
      {
        description:
          'Returns compatibility fixture data. Does not access devices.',
        inputSchema: {},
        outputSchema: foundationStatusSchema,
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      () => {
        const status = getFoundationStatus();
        return {
          content: [{ type: 'text', text: JSON.stringify(status) }],
          structuredContent: status,
        };
      },
    );
    const transport = new WebStandardStreamableHTTPServerTransport({
      // Omitting sessionIdGenerator selects stateless mode.
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      // JSON responses are fully materialized; this fixture never opens SSE streams.
      await server.close();
    }
  });
  return app;
}
