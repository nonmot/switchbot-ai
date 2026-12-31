import { createInterface } from 'node:readline';
import {
  discoveryResultSchema,
  diyButtonLabelSchema,
} from '@switchbot-ai/contracts';
import {
  AppError,
  createDeviceService,
  diyRemoteTypeSchema,
  executeTool,
  parsePrivateDeviceConfig,
  type Principal,
} from '@switchbot-ai/core';
import {
  createSwitchBotClient,
  type SwitchBotClientOptions,
} from '@switchbot-ai/switchbot';
import {
  readPrivateJson,
  readRegistrationConfig,
  updateRegistrationConfig,
} from './private-config.js';

export interface RegistrationTerminal {
  write(text: string): void;
  read(prompt: string, hidden?: boolean): Promise<string | undefined>;
}

export function registrationTerminal(
  input = process.stdin,
  output = process.stderr,
): RegistrationTerminal {
  if (!input.isTTY || !output.isTTY || input.isRaw)
    throw new AppError('invalid_input');
  return {
    write: (text) => output.write(text),
    read(prompt, hidden = false) {
      return new Promise((resolve, reject) => {
        // A hidden prompt has no readline output stream, including redisplay.
        const terminal = createInterface({
          input,
          ...(hidden ? {} : { output }),
          terminal: true,
          historySize: 0,
        });
        let answer: string | undefined;
        terminal.once('line', (line) => {
          answer = line;
          terminal.close();
        });
        terminal.once('SIGINT', () => terminal.close());
        terminal.once('SIGTSTP', () => terminal.close());
        terminal.once('error', () => {
          reject(new AppError('invalid_input'));
          terminal.close();
        });
        terminal.once('close', () => {
          if (hidden) output.write('\n');
          resolve(answer);
        });
        if (hidden) output.write(prompt);
        else {
          terminal.setPrompt(prompt);
          terminal.prompt();
        }
      });
    },
  };
}

function normalizedCommand(command: string): string {
  return command.trim().toLowerCase();
}

export async function registerDiyButton(options: {
  configPath: string;
  credentialsPath: string;
  clientOptions?: SwitchBotClientOptions;
  principal: Principal;
  terminal: RegistrationTerminal;
}): Promise<void> {
  const { configPath, credentialsPath, principal, terminal } = options;
  const previous = await readRegistrationConfig(configPath);
  const raw = previous === undefined ? { devices: [] } : previous;
  const config = parsePrivateDeviceConfig(raw);
  const client = createSwitchBotClient(
    await readPrivateJson(credentialsPath),
    options.clientOptions,
  );
  const discover = async (candidate: unknown) =>
    discoveryResultSchema.parse(
      await executeTool(
        createDeviceService(candidate, client),
        principal,
        'discover_devices',
        {},
      ),
    ).discoveredDevices;
  const candidates = (await discover(config)).flatMap((row) => {
    const type = diyRemoteTypeSchema.safeParse(row.model);
    if (row.source !== 'infrared' || row.device === null || !type.success)
      return [];
    return [{ device: row.device, remoteType: type.data, name: row.name }];
  });
  if (candidates.length === 0) throw new AppError('unknown_device');
  for (const [index, { device, remoteType, name }] of candidates.entries()) {
    const display = name?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');
    terminal.write(
      `${index + 1}. ${remoteType}${display ? ` ${display}` : ''} (${device})\n`,
    );
  }
  const selection = await terminal.read('Device number (blank to cancel): ');
  const target =
    selection && /^[1-9]\d*$/.test(selection)
      ? candidates[Number(selection) - 1]
      : undefined;
  if (!target) throw new AppError('invalid_input');
  const { device, remoteType } = target;
  const remotes = config.diyRemotes ?? [];
  const existing = remotes.find((remote) => remote.device === device);
  if (existing && existing.remoteType !== remoteType)
    throw new AppError('configuration_error');

  const label = diyButtonLabelSchema.safeParse(
    await terminal.read('Public button label: '),
  );
  const buttons = existing?.buttons ?? [];
  if (
    !label.success ||
    buttons.some(
      (button) =>
        button.label === label.data ||
        normalizedCommand(button.command) === label.data,
    )
  )
    throw new AppError('invalid_input');
  const command = await terminal.read('Learned button name (hidden): ', true);
  if (
    !command?.trim() ||
    command.length > 128 ||
    normalizedCommand(command) === label.data ||
    buttons.some(
      (button) =>
        button.label === normalizedCommand(command) ||
        normalizedCommand(button.command) === normalizedCommand(command),
    )
  )
    throw new AppError('invalid_input');

  const remote = {
    device,
    remoteType,
    buttons: [...buttons, { label: label.data, command }],
  };
  const next = {
    ...(raw as { devices: unknown }),
    diyRemotes: existing
      ? remotes.map((entry) => (entry === existing ? remote : entry))
      : [...remotes, remote],
  };
  parsePrivateDeviceConfig(next);
  // Discovery with the proposed config also checks the current parent and
  // confirms the label can be published by the existing device service.
  const verified = (await discover(next)).find((row) => row.device === device);
  if (!verified?.buttons?.some((button) => button.label === label.data))
    throw new AppError('unsupported_operation');

  const directorySynced = await updateRegistrationConfig(
    configPath,
    previous,
    next,
  );
  terminal.write(
    directorySynced
      ? 'DIY button registered.\n'
      : 'DIY button registered. Directory sync could not be confirmed.\n',
  );
}
