import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import {
  publicEnvelopeSchema,
  toolInputSchemas,
  type PublicEnvelope,
  type ToolName,
} from '@switchbot-ai/contracts';
import {
  AppError,
  createDeviceService,
  executeTool,
  publicErrorCode,
  type Principal,
} from '@switchbot-ai/core';
import {
  createSwitchBotClient,
  type SwitchBotClientOptions,
} from '@switchbot-ai/switchbot';
import { CLI_HELP, parseArgs } from './args.js';
import {
  readDefaultDeviceConfig,
  readPrivateJson,
  readPublicJson,
} from './private-config.js';
import { exitCodeFor, formatHuman } from './output.js';
import {
  canonicalResource,
  CliOAuth,
  LoginRequiredError,
  openBrowser,
  RemoteRevocationUnconfirmedError,
} from './oauth-client.js';
import { privateDirectory } from './token-store.js';
import { callRemoteCommand, type RemoteCommand } from './remote.js';
import {
  registerDiyButton,
  registrationTerminal,
  type RegistrationTerminal,
} from './register-diy.js';
import { applyDeviceConfig } from './apply-device-config.js';
import { bootstrapOwner } from './bootstrap-owner.js';

export * from './args.js';
export * from './output.js';
export * from './private-config.js';
export * from './remote.js';
export * from './oauth-client.js';
export * from './bootstrap-owner.js';
export interface CliOptions {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  clientOptions?: SwitchBotClientOptions;
  fetch?: typeof fetch;
  registrationTerminal?: RegistrationTerminal;
  browser?: (url: URL) => Promise<void>;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new AppError('configuration_error');
  return value as Record<string, unknown>;
}
function toRemoteCommand(tool: ToolName, input: unknown): RemoteCommand {
  switch (tool) {
    case 'discover_devices':
      return { action: 'discover' };
    case 'list_devices':
      return { action: 'list' };
    case 'set_curtain_position':
      return { action: 'setPosition', ...toolInputSchemas[tool].parse(input) };
    case 'set_plug_power':
      return { action: 'setPlugPower', ...toolInputSchemas[tool].parse(input) };
    case 'set_light_power':
      return {
        action: 'setLightPower',
        ...toolInputSchemas[tool].parse(input),
      };
    case 'adjust_light_brightness':
      return {
        action: 'adjustLightBrightness',
        ...toolInputSchemas[tool].parse(input),
      };
    case 'set_tv_power':
      return { action: 'setTvPower', ...toolInputSchemas[tool].parse(input) };
    case 'adjust_tv_volume':
      return {
        action: 'adjustTvVolume',
        ...toolInputSchemas[tool].parse(input),
      };
    case 'adjust_tv_channel':
      return {
        action: 'adjustTvChannel',
        ...toolInputSchemas[tool].parse(input),
      };
    case 'set_tv_channel':
      return { action: 'setTvChannel', ...toolInputSchemas[tool].parse(input) };
    case 'press_diy_button':
      return {
        action: 'pressDiyButton',
        ...toolInputSchemas[tool].parse(input),
      };
    case 'get_plug_power':
      return { action: 'plugPower', ...toolInputSchemas[tool].parse(input) };
    case 'get_climate':
      return { action: 'status', ...toolInputSchemas[tool].parse(input) };
    case 'get_room_light_level':
      return { action: 'lightLevel', ...toolInputSchemas[tool].parse(input) };
    case 'get_device_status':
      return { action: 'deviceStatus', ...toolInputSchemas[tool].parse(input) };
    case 'turn_light_off':
      return { action: 'off', ...toolInputSchemas[tool].parse(input) };
  }
}
export async function runCli(
  args: readonly string[],
  options: CliOptions = {},
): Promise<number> {
  const stdout =
    options.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr =
    options.stderr ?? ((text: string) => process.stderr.write(text));
  let json = args.includes('--json');
  let envelope: PublicEnvelope;
  try {
    const parsed = parseArgs(args);
    if (parsed.mode === 'help') {
      stdout(CLI_HELP);
      return 0;
    }
    json = parsed.json;
    if (parsed.mode === 'apply-device-config') {
      const status = await applyDeviceConfig(
        parsed,
        options.fetch ?? fetch,
        stderr,
      );
      if (json)
        stdout(`${JSON.stringify({ ok: status === 'accepted', status })}\n`);
      else stderr(`Cloudflare DEVICE_CONFIG update: ${status}.\n`);
      if (status === 'unknown')
        stderr('Check the Worker deployment before applying again.\n');
      return { accepted: 0, access_denied: 3, rejected: 4, unknown: 5 }[status];
    }
    if (parsed.mode === 'bootstrap-owner') {
      const credentials = object(await readPrivateJson(parsed.credentialsPath));
      const loopbackPort = parsed.loopbackPort ?? credentials.loopbackPort;
      if (
        typeof credentials.clientId !== 'string' ||
        !credentials.clientId ||
        typeof credentials.clientSecret !== 'string' ||
        !credentials.clientSecret ||
        typeof loopbackPort !== 'number' ||
        !Number.isInteger(loopbackPort) ||
        loopbackPort < 1 ||
        loopbackPort > 65535
      )
        throw new AppError('configuration_error');
      await bootstrapOwner({
        clientID: credentials.clientId,
        clientSecret: credentials.clientSecret,
        loopbackPort,
        outputFile: parsed.outputPath,
        ...(options.fetch ? { fetch: options.fetch } : {}),
        browser:
          options.browser ??
          ((url) => openBrowser(url, (text) => stderr(`${text}\n`))),
        print: (text) => stdout(`${text}\n`),
      });
      return 0;
    }
    // Environment variables select paths only; credential values are never read from argv/env.
    const directory =
      process.env.SWITCHBOT_AI_CONFIG_DIR ??
      join(homedir(), '.config', 'switchbot-ai');
    const directPrincipal: Principal = {
      subject: 'local-direct',
      scopes: ['devices:read', 'devices:control'],
    };
    if (parsed.mode === 'register-diy') {
      await registerDiyButton({
        configPath: parsed.configPath ?? join(directory, 'devices.json'),
        credentialsPath:
          parsed.credentialsPath ?? join(directory, 'credentials.json'),
        principal: directPrincipal,
        terminal: options.registrationTerminal ?? registrationTerminal(),
        ...(options.clientOptions
          ? { clientOptions: options.clientOptions }
          : {}),
      });
      return 0;
    }
    if (parsed.mode === 'direct') {
      const config = parsed.configPath
        ? await readPrivateJson(parsed.configPath)
        : await readDefaultDeviceConfig(join(directory, 'devices.json'));
      const credentials = await readPrivateJson(
        parsed.credentialsPath ?? join(directory, 'credentials.json'),
      );
      const service = createDeviceService(
        config,
        createSwitchBotClient(credentials, options.clientOptions),
      );
      const result = await executeTool(
        service,
        directPrincipal,
        parsed.tool,
        parsed.input,
      );
      envelope = publicEnvelopeSchema.parse({ ok: true, result });
    } else {
      const connection = parsed.serverUrl
        ? { serverUrl: parsed.serverUrl }
        : object(
            await readPublicJson(
              parsed.configPath ?? join(directory, 'connection.json'),
            ),
          );
      if (typeof connection.serverUrl !== 'string')
        throw new AppError('configuration_error');
      let serverUrl: string;
      try {
        serverUrl = canonicalResource(connection.serverUrl).href;
      } catch {
        throw new AppError('configuration_error');
      }
      // Create only the selected application directory and its immediate config parent.
      await mkdir(dirname(directory), { mode: 0o700 }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== 'EEXIST') throw error;
        },
      );
      await privateDirectory(directory);
      const remoteOptions = {
        serverUrl,
        cacheDirectory: join(directory, 'token-cache'),
        ...(options.fetch ? { fetch: options.fetch } : {}),
      };
      if (parsed.mode === 'login' || parsed.mode === 'logout') {
        const oauth = new CliOAuth(remoteOptions);
        if (parsed.mode === 'login')
          await oauth.login(
            options.browser ??
              ((url) => openBrowser(url, (text) => stderr(`${text}\n`))),
          );
        else await oauth.logout();
        if (json)
          stdout(`${JSON.stringify({ ok: true, action: parsed.mode })}\n`);
        else
          stderr(
            parsed.mode === 'login'
              ? 'Logged in.\n'
              : 'Current CLI connection logged out.\n',
          );
        return 0;
      }
      if (parsed.mode !== 'remote') throw new AppError('invalid_input');
      const command = toRemoteCommand(parsed.tool, parsed.input);
      envelope = publicEnvelopeSchema.parse(
        await callRemoteCommand({ ...remoteOptions, command }),
      );
    }
  } catch (error) {
    if (error instanceof LoginRequiredError) {
      envelope = { ok: false, error: { code: 'access_denied' } };
      stderr(
        'Login required. Run switchbot-ai login --server https://WORKER/mcp.\n',
      );
    } else {
      envelope = { ok: false, error: { code: publicErrorCode(error) } };
      if (error instanceof RemoteRevocationUnconfirmedError)
        stderr(
          'Remote revocation unconfirmed; local credentials retained. Retry logout.\n',
        );
    }
  }
  if (json) stdout(`${JSON.stringify(envelope)}\n`);
  else stderr(`${formatHuman(envelope)}\n`);
  return exitCodeFor(envelope);
}
