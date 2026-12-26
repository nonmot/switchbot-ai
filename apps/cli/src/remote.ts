import {
  publicEnvelopeSchema,
  toolInputSchemas,
  toolResultSchemas,
} from '@switchbot-ai/contracts';
import type { PublicEnvelope, ToolName } from '@switchbot-ai/contracts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { CliOAuth } from './oauth-client.js';
import type { ConnectionOptions } from './oauth-client.js';

export type RemoteCommand =
  | { action: 'list' }
  | {
      action: 'status' | 'lightLevel' | 'deviceStatus' | 'off';
      device: string;
    };
export interface ResultValidator<T> {
  parse(value: unknown): T;
}
export interface RemoteToolNames {
  list: string;
  status: string;
  off: string;
  lightLevel?: string;
  deviceStatus?: string;
}
const defaultToolNames = {
  list: 'list_devices',
  status: 'get_climate',
  lightLevel: 'get_room_light_level',
  deviceStatus: 'get_device_status',
  off: 'turn_light_off',
} as const satisfies Record<RemoteCommand['action'], ToolName>;

export class RemoteToolUnavailableError extends Error {
  constructor() {
    super('Operation is unavailable; command was not dispatched.');
  }
}
export class RemoteCallUncertainError extends Error {
  constructor() {
    super(
      'Remote operation result is unknown; command was not replayed. Check device status before another operation.',
    );
  }
}
/** P2 integration supplies the domain result schema; MCP validates the outer tool result too. */
export async function callRemoteTool<T>(
  options: ConnectionOptions & {
    command: RemoteCommand;
    resultSchema: ResultValidator<T>;
    toolNames?: RemoteToolNames;
    deviceArgument?: string;
  },
): Promise<T> {
  const oauth = new CliOAuth(options);
  return oauth.authorized(async (accessToken) => {
    const client = new Client(
      { name: 'switchbot-ai-cli', version: '0.0.0' },
      { capabilities: {} },
    );
    let dispatched = false;
    let callPending = false;
    const transport = new StreamableHTTPClientTransport(oauth.policy.resource, {
      fetch: async (input, init) => {
        // Observe the HTTP dispatch boundary; SDK local checks can fail before a POST.
        if (callPending && init?.method === 'POST') dispatched = true;
        return oauth.policy.fetch(input, init);
      },
      requestInit: {
        headers: { Authorization: `Bearer ${accessToken}` },
        redirect: 'error',
      },
      reconnectionOptions: {
        maxRetries: 0,
        initialReconnectionDelay: 1000,
        maxReconnectionDelay: 1000,
        reconnectionDelayGrowFactor: 1,
      },
    });
    try {
      await client.connect(transport);
      const command = options.command;
      const names = options.toolNames ?? defaultToolNames;
      const args =
        command.action === 'list'
          ? {}
          : { [options.deviceArgument ?? 'device']: command.device };
      if (command.action === 'off') {
        let cursor: string | undefined;
        let available = false;
        const cursors = new Set<string>();
        do {
          const page = await client.listTools(cursor ? { cursor } : {});
          if (page.tools.some((tool) => tool.name === names.off)) {
            available = true;
            break;
          }
          cursor = page.nextCursor;
          if (cursor) {
            if (cursors.has(cursor) || cursors.size >= 100)
              throw new Error('Invalid tool pagination');
            cursors.add(cursor);
          }
        } while (cursor);
        if (!available) throw new RemoteToolUnavailableError();
      }
      callPending = true;
      const result = CallToolResultSchema.parse(
        await client.callTool({
          name: names[command.action] ?? defaultToolNames[command.action],
          arguments: args,
        }),
      );
      if (!result.structuredContent)
        throw new Error('Invalid or unsuccessful MCP tool result');
      return options.resultSchema.parse(result.structuredContent);
    } catch (error) {
      if (error instanceof RemoteToolUnavailableError) throw error;
      if (dispatched && options.command.action === 'off')
        throw new RemoteCallUncertainError();
      // eslint-disable-next-line preserve-caught-error -- Protocol error causes can contain credential-bearing response bodies.
      throw new Error('Remote request failed; command was not replayed.');
    } finally {
      await client.close().catch(() => undefined);
    }
  });
}

/** CLI-facing adapter keeps the same public envelope as direct development mode. */
export async function callRemoteCommand(
  options: ConnectionOptions & { command: RemoteCommand },
): Promise<PublicEnvelope> {
  const tool = defaultToolNames[options.command.action];
  const input =
    options.command.action === 'list' ? {} : { device: options.command.device };
  toolInputSchemas[tool].parse(input);
  try {
    return await callRemoteTool({
      ...options,
      resultSchema: {
        parse(value: unknown): PublicEnvelope {
          if (typeof value === 'object' && value !== null && 'ok' in value) {
            const envelope = publicEnvelopeSchema.parse(value);
            if (!envelope.ok) return envelope;
            return {
              ok: true,
              result: toolResultSchemas[tool].parse(envelope.result),
            };
          }
          return { ok: true, result: toolResultSchemas[tool].parse(value) };
        },
      },
    });
  } catch (error) {
    if (
      error instanceof RemoteToolUnavailableError &&
      options.command.action === 'off'
    ) {
      return {
        ok: true,
        result: {
          device: options.command.device,
          action: 'turn_light_off',
          status: 'not_attempted',
          commandAccepted: false,
          actualState: 'unknown',
          stateVerified: false,
          reason: 'unsupported_operation',
        },
      };
    }
    if (
      error instanceof RemoteCallUncertainError &&
      options.command.action === 'off'
    ) {
      return {
        ok: true,
        result: {
          device: options.command.device,
          action: 'turn_light_off',
          status: 'unknown',
          commandAccepted: null,
          actualState: 'unknown',
          stateVerified: false,
          reason: 'network_error',
        },
      };
    }
    throw error;
  }
}
