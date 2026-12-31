import { AppError, parsePrivateDeviceConfig } from '@switchbot-ai/core';
import type { ApplyDeviceConfigArgs } from './args.js';
import { readPrivateJson } from './private-config.js';

export async function applyDeviceConfig(
  { accountId, worker, environment, configPath }: ApplyDeviceConfigArgs,
  network: typeof fetch,
  print: (text: string) => void,
): Promise<'accepted' | 'access_denied' | 'rejected' | 'unknown'> {
  const config = await readPrivateJson(configPath);
  const { devices, diyRemotes } = parsePrivateDeviceConfig(config);
  if (!diyRemotes?.length) throw new AppError('configuration_error');
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token || !/^[\x21-\x7e]+$/.test(token))
    throw new AppError('configuration_error');

  print(
    `Replacing all of DEVICE_CONFIG for account ${accountId}, Worker ${worker} (${environment}). Config contains ${devices.length} devices, ${diyRemotes.length} DIY remotes, and ${diyRemotes.reduce((count, remote) => count + remote.buttons.length, 0)} DIY buttons.\n`,
  );
  const headers = new Headers({ 'content-type': 'application/json' });
  headers.set('authorization', `Bearer ${token}`);
  try {
    const response = await network(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${worker}/secrets`,
      {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          name: 'DEVICE_CONFIG',
          type: 'secret_text',
          text: JSON.stringify(config),
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401 || response.status === 403)
        return 'access_denied';
      if (
        response.status >= 400 &&
        response.status < 500 &&
        response.status !== 408
      )
        return 'rejected';
      return 'unknown';
    }
    const result: unknown = await response.json();
    if (result && typeof result === 'object' && 'success' in result) {
      if (result.success === true) return 'accepted';
      if (result.success === false) return 'rejected';
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}
