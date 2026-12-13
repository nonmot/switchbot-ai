import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  publicEnvelopeSchema,
  type PublicEnvelope,
} from '@switchbot-ai/contracts';
import {
  createDeviceService,
  executeTool,
  publicErrorCode,
} from '@switchbot-ai/core';
import {
  createSwitchBotClient,
  type SwitchBotClientOptions,
} from '@switchbot-ai/switchbot';
import { parseArgs } from './args.js';
import { readPrivateJson } from './private-config.js';
import { exitCodeFor, formatHuman } from './output.js';

export * from './args.js';
export * from './output.js';
export * from './private-config.js';
export interface CliOptions {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  clientOptions?: SwitchBotClientOptions;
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
    json = parsed.json;
    // This environment variable selects only a path; no credential value is read from env.
    const directory =
      process.env.SWITCHBOT_AI_CONFIG_DIR ??
      join(homedir(), '.config', 'switchbot-ai');
    const config = await readPrivateJson(
      parsed.configPath ?? join(directory, 'devices.json'),
    );
    const credentials = await readPrivateJson(
      parsed.credentialsPath ?? join(directory, 'credentials.json'),
    );
    const service = createDeviceService(
      config,
      createSwitchBotClient(credentials, options.clientOptions),
    );
    const result = await executeTool(
      service,
      { subject: 'local-direct', scopes: ['devices:read', 'devices:control'] },
      parsed.tool,
      parsed.input,
    );
    envelope = publicEnvelopeSchema.parse({ ok: true, result });
  } catch (error) {
    envelope = { ok: false, error: { code: publicErrorCode(error) } };
  }
  if (json) stdout(`${JSON.stringify(envelope)}\n`);
  else stderr(`${formatHuman(envelope)}\n`);
  return exitCodeFor(envelope);
}
