import {
  toolInputSchemas,
  toolNameSchema,
  type ToolInputMap,
  type ToolName,
} from '@switchbot-ai/contracts';
import { AppError } from '@switchbot-ai/core';

interface CommonArgs {
  json: boolean;
  configPath?: string;
}
export interface DirectArgs extends CommonArgs {
  mode: 'direct';
  tool: ToolName;
  input: ToolInputMap[ToolName];
  credentialsPath?: string;
}
export interface RegisterDiyArgs extends CommonArgs {
  mode: 'register-diy';
  credentialsPath?: string;
}
export interface ApplyDeviceConfigArgs {
  mode: 'apply-device-config';
  json: boolean;
  accountId: string;
  worker: string;
  environment: 'staging' | 'production';
  configPath: string;
}
export interface RemoteArgs extends CommonArgs {
  mode: 'remote';
  tool: ToolName;
  input: ToolInputMap[ToolName];
  serverUrl?: string;
}
export interface SessionArgs extends CommonArgs {
  mode: 'login' | 'logout';
  serverUrl?: string;
}
export interface BootstrapArgs {
  mode: 'bootstrap-owner';
  json: boolean;
  credentialsPath: string;
  outputPath: string;
  loopbackPort?: number;
}
export type CliArgs =
  | DirectArgs
  | RegisterDiyArgs
  | ApplyDeviceConfigArgs
  | RemoteArgs
  | SessionArgs
  | BootstrapArgs
  | { mode: 'help' };
export const CLI_HELP = `Usage:
  switchbot-ai <list_devices|discover_devices|get_climate DEVICE|get_room_light_level DEVICE|get_device_status DEVICE|turn_light_off ALIAS|set_curtain_position DEVICE OPEN_PERCENT|get_plug_power REF|set_plug_power REF (on/off)|set_light_power REF (on/off)|adjust_light_brightness REF (up/down)|set_tv_power REF (on/off)|adjust_tv_volume REF (up/down)|adjust_tv_channel REF (up/down)|set_tv_channel REF CHANNEL|press_diy_button REF BUTTON_REF> --server https://WORKER/mcp [--json]
  switchbot-ai <login|logout> --server https://WORKER/mcp
  switchbot-ai bootstrap-owner --credentials secrets/google-staging.json [--port 42813] [--output secrets/owner-staging.json]
  switchbot-ai --direct <list_devices|discover_devices|get_climate DEVICE|get_room_light_level DEVICE|get_device_status DEVICE|turn_light_off ALIAS|set_curtain_position DEVICE OPEN_PERCENT|get_plug_power REF|set_plug_power REF (on/off)|set_light_power REF (on/off)|adjust_light_brightness REF (up/down)|set_tv_power REF (on/off)|adjust_tv_volume REF (up/down)|adjust_tv_channel REF (up/down)|set_tv_channel REF CHANNEL|press_diy_button REF BUTTON_REF> [--config PATH] [--credentials PATH] [--json]

  switchbot-ai --direct register_diy_button [--config PATH] [--credentials PATH]
  switchbot-ai apply_device_config --account-id ID --worker NAME --environment staging|production --config PATH --apply [--json]
  Worker NAME must end with -staging or -production to match --environment.
  --apply replaces all of DEVICE_CONFIG. Reads CLOUDFLARE_API_TOKEN from the environment.

Remote mode is the default. --config may select a public JSON {"serverUrl":"https://WORKER/mcp"} file.
Default remote config: ~/.config/switchbot-ai/connection.json; private tokens stay in its token-cache directory.
Bootstrap credentials are read only from a private JSON file with clientId, clientSecret, loopbackPort.
Register the exact fixed bootstrap redirect URI http://127.0.0.1:PORT/callback with your Google Web application client.
SwitchBot credentials are used only with explicit --direct. No remote failure falls back to direct mode.
`;
export function parseArgs(args: readonly string[]): CliArgs {
  if (args.includes('--help') || args.includes('-h')) return { mode: 'help' };
  const flags = new Set<string>();
  const values = new Map<string, string>();
  const positional: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const value = args[index];
    if (!value) throw new AppError('invalid_input');
    if (!value.startsWith('-')) {
      positional.push(value);
      continue;
    }
    if (
      ![
        '--direct',
        '--json',
        '--config',
        '--credentials',
        '--server',
        '--output',
        '--port',
        '--account-id',
        '--worker',
        '--environment',
        '--apply',
      ].includes(value) ||
      flags.has(value)
    )
      throw new AppError('invalid_input');
    flags.add(value);
    if (value !== '--direct' && value !== '--json' && value !== '--apply') {
      const argument = args[++index];
      if (!argument || argument.startsWith('-') || argument.includes('\0'))
        throw new AppError('invalid_input');
      values.set(value, argument);
    }
  }
  const configPath = values.get('--config');
  const credentialsPath = values.get('--credentials');
  const serverUrl = values.get('--server');
  const json = flags.has('--json');
  const common = { json, ...(configPath ? { configPath } : {}) };
  const command = positional[0];
  const accountId = values.get('--account-id');
  const worker = values.get('--worker');
  const environment = values.get('--environment');
  if (command === 'apply_device_config') {
    if (
      !flags.has('--apply') ||
      !accountId ||
      !/^[a-f0-9]{32}$/i.test(accountId) ||
      !worker ||
      !/^[a-z0-9_][a-z0-9_-]*$/.test(worker) ||
      (environment !== 'staging' && environment !== 'production') ||
      !worker.endsWith(`-${environment}`) ||
      !configPath ||
      positional.length !== 1 ||
      [...flags].some((flag) =>
        [
          '--direct',
          '--server',
          '--credentials',
          '--output',
          '--port',
        ].includes(flag),
      )
    )
      throw new AppError('invalid_input');
    return {
      mode: 'apply-device-config',
      json,
      accountId,
      worker,
      environment,
      configPath,
    };
  }
  if (accountId || worker || environment || flags.has('--apply'))
    throw new AppError('invalid_input');
  if (command === 'bootstrap-owner') {
    if (
      flags.has('--direct') ||
      serverUrl ||
      configPath ||
      !credentialsPath ||
      positional.length !== 1
    )
      throw new AppError('invalid_input');
    const port = values.get('--port');
    const loopbackPort = port && /^\d+$/.test(port) ? Number(port) : undefined;
    if (port && (!loopbackPort || loopbackPort > 65535))
      throw new AppError('invalid_input');
    return {
      mode: 'bootstrap-owner',
      json,
      credentialsPath,
      outputPath: values.get('--output') ?? 'secrets/owner-staging.json',
      ...(loopbackPort ? { loopbackPort } : {}),
    };
  }
  if (flags.has('--output') || flags.has('--port'))
    throw new AppError('invalid_input');
  if (command === 'login' || command === 'logout') {
    if (flags.has('--direct') || credentialsPath || positional.length !== 1)
      throw new AppError('invalid_input');
    return { ...common, mode: command, ...(serverUrl ? { serverUrl } : {}) };
  }
  if (command === 'register_diy_button') {
    if (!flags.has('--direct') || serverUrl || json || positional.length !== 1)
      throw new AppError('invalid_input');
    return {
      ...common,
      mode: 'register-diy',
      ...(credentialsPath ? { credentialsPath } : {}),
    };
  }
  const aliases: Record<string, string> = {
    list: 'list_devices',
    status: 'get_climate',
    off: 'turn_light_off',
  };
  const tool = toolNameSchema.safeParse(
    command ? (aliases[command] ?? command) : undefined,
  );
  if (!tool.success) throw new AppError('invalid_input');
  const [, device, value] = positional;
  const list = tool.data === 'list_devices' || tool.data === 'discover_devices';
  let input: unknown;
  if (list && positional.length === 1) input = {};
  if (!list && positional.length === 2) input = { device };
  if (positional.length === 3) {
    switch (tool.data) {
      case 'set_curtain_position':
        if (value && /^[0-9]{1,3}$/.test(value))
          input = { device, openPercent: Number(value) };
        break;
      case 'set_tv_channel':
        if (value && /^[0-9]+$/.test(value))
          input = { device, channel: Number(value) };
        break;
      case 'set_plug_power':
      case 'set_light_power':
      case 'set_tv_power':
        input = { device, power: value };
        break;
      case 'adjust_light_brightness':
      case 'adjust_tv_volume':
      case 'adjust_tv_channel':
        input = { device, direction: value };
        break;
      case 'press_diy_button':
        input = { device, button: value };
        break;
    }
  }
  const parsedInput = toolInputSchemas[tool.data].safeParse(input);
  if (!parsedInput.success) throw new AppError('invalid_input');
  if (flags.has('--direct')) {
    if (serverUrl) throw new AppError('invalid_input');
    return {
      ...common,
      mode: 'direct',
      tool: tool.data,
      input: parsedInput.data,
      ...(credentialsPath ? { credentialsPath } : {}),
    };
  }
  if (credentialsPath) throw new AppError('invalid_input');
  return {
    ...common,
    mode: 'remote',
    tool: tool.data,
    input: parsedInput.data,
    ...(serverUrl ? { serverUrl } : {}),
  };
}
