import {
  toolInputSchemas,
  toolNameSchema,
  type ToolInputMap,
  type ToolName,
} from '@switchbot-ai/contracts';
import { AppError } from '@switchbot-ai/core';

export interface DirectArgs {
  mode: 'direct';
  tool: ToolName;
  input: ToolInputMap[ToolName];
  json: boolean;
  configPath?: string;
  credentialsPath?: string;
}
export function parseArgs(args: readonly string[]): DirectArgs {
  const flags = new Set<string>();
  const positional: string[] = [];
  let configPath: string | undefined;
  let credentialsPath: string | undefined;
  for (let index = 0; index < args.length; index++) {
    const value = args[index];
    if (value === undefined) throw new AppError('invalid_input');
    if (!value.startsWith('-')) {
      positional.push(value);
      continue;
    }
    if (
      !['--direct', '--json', '--config', '--credentials'].includes(value) ||
      flags.has(value)
    )
      throw new AppError('invalid_input');
    flags.add(value);
    if (value === '--config' || value === '--credentials') {
      const path = args[++index];
      if (!path || path.startsWith('-') || path.includes('\0'))
        throw new AppError('invalid_input');
      if (value === '--config') configPath = path;
      else credentialsPath = path;
    }
  }
  const command = toolNameSchema.safeParse(positional[0]);
  if (
    !flags.has('--direct') ||
    !command.success ||
    positional.length !== (command.data === 'list_devices' ? 1 : 2)
  )
    throw new AppError('invalid_input');
  const input =
    command.data === 'list_devices' ? {} : { device: positional[1] };
  if (!toolInputSchemas[command.data].safeParse(input).success)
    throw new AppError('invalid_input');
  return {
    mode: 'direct',
    tool: command.data,
    input: input as ToolInputMap[ToolName],
    json: flags.has('--json'),
    ...(configPath ? { configPath } : {}),
    ...(credentialsPath ? { credentialsPath } : {}),
  };
}
