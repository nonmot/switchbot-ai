import {
  publicEnvelopeSchema,
  toolInputSchemas,
  toolResultSchemas,
} from '@switchbot-ai/contracts';
import type {
  PublicEnvelope,
  ToolInputMap,
  ToolName,
} from '@switchbot-ai/contracts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { CliOAuth } from './oauth-client.js';
import type { ConnectionOptions } from './oauth-client.js';

export type RemoteCommand =
  | { action: 'list' | 'discover' }
  | {
      action: 'setLightPower' | 'setPlugPower';
      device: string;
      power: 'on' | 'off';
    }
  | {
      action: 'adjustLightBrightness';
      device: string;
      direction: 'up' | 'down';
    }
  | ({ action: 'setTvPower' } & ToolInputMap['set_tv_power'])
  | ({ action: 'adjustTvVolume' } & ToolInputMap['adjust_tv_volume'])
  | ({ action: 'adjustTvChannel' } & ToolInputMap['adjust_tv_channel'])
  | ({ action: 'setTvChannel' } & ToolInputMap['set_tv_channel'])
  | ({ action: 'pressDiyButton' } & ToolInputMap['press_diy_button'])
  | { action: 'setPosition'; device: string; openPercent: number }
  | {
      action: 'status' | 'lightLevel' | 'deviceStatus' | 'plugPower' | 'off';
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
  setPosition?: string;
  discover?: string;
  plugPower?: string;
  setPlugPower?: string;
  setLightPower?: string;
  adjustLightBrightness?: string;
  pressDiyButton?: string;
  setTvChannel?: string;
  adjustTvChannel?: string;
  adjustTvVolume?: string;
  setTvPower?: string;
}
const defaultToolNames = {
  list: 'list_devices',
  discover: 'discover_devices',
  plugPower: 'get_plug_power',
  setPlugPower: 'set_plug_power',
  setLightPower: 'set_light_power',
  adjustLightBrightness: 'adjust_light_brightness',
  setTvPower: 'set_tv_power',
  adjustTvVolume: 'adjust_tv_volume',
  adjustTvChannel: 'adjust_tv_channel',
  setTvChannel: 'set_tv_channel',
  pressDiyButton: 'press_diy_button',
  status: 'get_climate',
  lightLevel: 'get_room_light_level',
  deviceStatus: 'get_device_status',
  off: 'turn_light_off',
  setPosition: 'set_curtain_position',
} as const satisfies Record<RemoteCommand['action'], ToolName>;

function commandArgs(command: RemoteCommand, deviceArgument = 'device') {
  if (!('device' in command)) return {};
  return {
    [deviceArgument]: command.device,
    ...('button' in command ? { button: command.button } : {}),
    ...('channel' in command ? { channel: command.channel } : {}),
    ...('power' in command ? { power: command.power } : {}),
    ...('direction' in command ? { direction: command.direction } : {}),
    ...(command.action === 'setPosition'
      ? { openPercent: command.openPercent }
      : {}),
  };
}

function operationFields(command: RemoteCommand) {
  switch (command.action) {
    case 'setPosition':
      return {
        device: command.device,
        action: 'set_curtain_position',
        requestedOpenPercent: command.openPercent,
      } as const;
    case 'setLightPower':
    case 'setPlugPower':
      return {
        device: command.device,
        action: defaultToolNames[command.action],
        requestedPower: command.power,
      } as const;
    case 'adjustLightBrightness':
      return {
        device: command.device,
        action: 'adjust_light_brightness',
        requestedDirection: command.direction,
      } as const;
    case 'setTvPower':
      return {
        device: command.device,
        action: 'set_tv_power',
        requestedPower: command.power,
      } as const;
    case 'adjustTvVolume':
      return {
        device: command.device,
        action: 'adjust_tv_volume',
        requestedDirection: command.direction,
      } as const;
    case 'adjustTvChannel':
      return {
        device: command.device,
        action: 'adjust_tv_channel',
        requestedDirection: command.direction,
      } as const;
    case 'setTvChannel':
      return {
        device: command.device,
        action: 'set_tv_channel',
        requestedChannel: command.channel,
      } as const;
    case 'pressDiyButton':
      return { device: command.device, action: 'press_diy_button' } as const;
    case 'off':
      return { device: command.device, action: 'turn_light_off' } as const;
    default:
      return undefined;
  }
}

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
  const command = options.command;
  const control = operationFields(command) !== undefined;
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
      const names = options.toolNames ?? defaultToolNames;
      const name = names[command.action] ?? defaultToolNames[command.action];
      if (control) {
        let cursor: string | undefined;
        let available = false;
        const cursors = new Set<string>();
        do {
          const page = await client.listTools(cursor ? { cursor } : {});
          if (page.tools.some((tool) => tool.name === name)) {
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
          name,
          arguments: commandArgs(command, options.deviceArgument),
        }),
      );
      if (!result.structuredContent)
        throw new Error('Invalid or unsuccessful MCP tool result');
      return options.resultSchema.parse(result.structuredContent);
    } catch (error) {
      if (error instanceof RemoteToolUnavailableError) throw error;
      if (dispatched && control) throw new RemoteCallUncertainError();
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
  const command = options.command;
  toolInputSchemas[tool].parse(commandArgs(command));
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
    const action = operationFields(command);
    if (
      action &&
      (error instanceof RemoteToolUnavailableError ||
        error instanceof RemoteCallUncertainError)
    ) {
      const outcome =
        error instanceof RemoteToolUnavailableError
          ? {
              status: 'not_attempted' as const,
              commandAccepted: false as const,
              reason: 'unsupported_operation' as const,
            }
          : {
              status: 'unknown' as const,
              commandAccepted: null,
              reason: 'network_error' as const,
            };
      return {
        ok: true,
        result: {
          ...action,
          ...outcome,
          actualState: 'unknown',
          stateVerified: false,
        },
      };
    }
    throw error;
  }
}
