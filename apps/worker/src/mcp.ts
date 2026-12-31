import { controlToolNameSchema } from '@switchbot-ai/contracts';
import { Hono } from 'hono';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker-provider.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  createDeviceService,
  executeTool,
  parsePrivateDeviceConfig,
  publicErrorCode,
} from '@switchbot-ai/core';
import { createSwitchBotClient } from '@switchbot-ai/switchbot';
import {
  publicEnvelopeSchema,
  toolInputSchemas,
  toolResultSchemas,
  type Scope,
  type ToolName,
} from '@switchbot-ai/contracts';
import type { RequestEnv } from './env.js';
import {
  clientAllowed,
  errorResponse,
  isOwner,
  publicOrigin,
  sha256,
} from './security.js';

export function createMcpHandler() {
  return {
    async fetch(
      request: Request,
      env: RequestEnv,
      ctx: ExecutionContext<unknown>,
    ): Promise<Response> {
      const auth = z
        .object({
          audience: z.string(),
          scope: z.array(z.string()),
          userId: z.string(),
          clientId: z.string(),
        })
        .safeParse('auth' in ctx ? ctx.auth : undefined);
      if (!auth.success) return errorResponse(401, 'invalid_token');
      if (
        !clientAllowed(auth.data.clientId, env) ||
        !isOwner(ctx.props, env) ||
        auth.data.userId !==
          (await sha256(JSON.stringify([ctx.props.iss, ctx.props.sub]))) ||
        auth.data.audience !== `${publicOrigin(env)}/mcp`
      )
        return errorResponse(403, 'access_denied');
      if (
        !auth.data.scope.some(
          (scope) => scope === 'devices:read' || scope === 'devices:control',
        ) ||
        !auth.data.clientId
      )
        return errorResponse(403, 'insufficient_scope');
      if (
        !(await env.limitIdentity(
          JSON.stringify([auth.data.userId, auth.data.clientId]),
        ))
      )
        return errorResponse(429, 'rate_limited');
      if (request.method !== 'POST')
        return new Response(null, { status: 405, headers: { Allow: 'POST' } });
      const config = parsePrivateDeviceConfig(
        JSON.parse(env.DEVICE_CONFIG ?? '{"devices":[]}'),
      );
      const service = createDeviceService(
        config,
        createSwitchBotClient({
          token: env.SWITCHBOT_TOKEN,
          secret: env.SWITCHBOT_SECRET,
        }),
      );
      const principal = {
        subject: auth.data.userId,
        scopes: auth.data.scope.filter(
          (scope): scope is Scope =>
            scope === 'devices:read' || scope === 'devices:control',
        ),
      };
      const server = new McpServer(
        { name: 'switchbot-ai', version: '0.0.0' },
        { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
      );
      const descriptions = {
        list_devices:
          'List configured device aliases and inventory capabilities.',
        discover_devices:
          'List current physical and infrared devices with public references and supported tools.',
        get_climate:
          'Read climate from a Hub 2 or Hub 3 by alias or discovered reference.',
        get_room_light_level:
          'Read the Hub 2 ambient light level (1–20) by alias or discovered reference.',
        get_device_status:
          'Read Curtain 3 opening percentage and battery level by alias or discovered reference.',
        get_plug_power:
          'Read the API-reported power state of a Plug Mini (JP) by discovered reference.',
        set_plug_power:
          'Set a Plug Mini (JP) to on or off. API acceptance leaves actual state unverified.',
        set_curtain_position:
          'Request a Curtain 3 opening percentage (0 closed, 100 open). API acceptance leaves actual state unverified.',
        set_light_power:
          'Request power on or off for a discovered infrared light. Actual state remains unverified.',
        adjust_light_brightness:
          'Request one brightness step for a discovered infrared light. Actual state remains unverified.',
        set_tv_power:
          'Request TV power on or off. Actual state remains unverified.',
        adjust_tv_volume:
          'Request one TV volume step. Actual state remains unverified.',
        adjust_tv_channel:
          'Request one TV channel step. Actual state remains unverified.',
        set_tv_channel:
          'Request a positive integer TV channel. Actual state remains unverified.',
        press_diy_button:
          'Press a configured DIY remote button by its discovered button reference. Actual state remains unverified.',
        turn_light_off:
          'Request dedicated OFF for a confirmed infrared light. Actual state remains unverified.',
      } satisfies Record<ToolName, string>;
      const tools: ToolName[] = [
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
      ];
      if (
        config.devices.some(
          (device) =>
            device.kind === 'ir-light' && device.dedicatedOffConfirmed,
        )
      )
        tools.push('turn_light_off');
      tools.push('set_curtain_position');
      for (const tool of tools) {
        const control = controlToolNameSchema.safeParse(tool).success;
        server.registerTool(
          tool,
          {
            description: descriptions[tool],
            inputSchema: toolInputSchemas[tool],
            outputSchema: z
              .object({ ok: z.literal(true), result: toolResultSchemas[tool] })
              .strict(),
            annotations: {
              readOnlyHint: !control,
              destructiveHint: control,
              idempotentHint: !control,
              openWorldHint: false,
            },
          },
          async (input: unknown): Promise<CallToolResult> => {
            try {
              const result = toolResultSchemas[tool].parse(
                await executeTool(service, principal, tool, input),
              );
              const envelope = { ok: true, result };
              return {
                content: [{ type: 'text', text: JSON.stringify(envelope) }],
                structuredContent: envelope,
              };
            } catch (error) {
              const envelope = publicEnvelopeSchema.parse({
                ok: false,
                error: { code: publicErrorCode(error) },
              });
              return {
                isError: true,
                content: [{ type: 'text', text: JSON.stringify(envelope) }],
                structuredContent: envelope,
              };
            }
          },
        );
      }
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await server.connect(transport);
      const app = new Hono();
      app.all('/mcp', (c) => transport.handleRequest(c.req.raw));
      app.onError(() => errorResponse(503, 'temporarily_unavailable'));
      try {
        return await app.fetch(request);
      } finally {
        await server.close();
      }
    },
  };
}
