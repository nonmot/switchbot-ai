import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { AppError } from '@switchbot-ai/core';

/** Reads only owner-private regular files; no auto-creation or permission repair. */
export async function readPrivateJson(filePath: string): Promise<unknown> {
  return readJson(filePath, true);
}

export async function readDefaultDeviceConfig(
  filePath: string,
): Promise<unknown> {
  return readJson(filePath, true, { devices: [] });
}

/** Public connection configuration contains only a URL, never credentials. */
export async function readPublicJson(filePath: string): Promise<unknown> {
  return readJson(filePath, false);
}

async function readJson(
  filePath: string,
  privateOnly: boolean,
  missingFallback?: unknown,
): Promise<unknown> {
  if (
    (process.platform !== 'darwin' && process.platform !== 'linux') ||
    !process.getuid
  )
    throw new AppError('configuration_error');
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const absolute = resolve(filePath);
    const directory = await lstat(dirname(absolute));
    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      (privateOnly
        ? (directory.mode & 0o777) !== 0o700
        : (directory.mode & 0o022) !== 0) ||
      directory.uid !== process.getuid()
    )
      throw new AppError('configuration_error');
    handle = await open(
      absolute,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const info = await handle.stat();
    const maxBytes = 65_536;
    if (
      !info.isFile() ||
      (privateOnly
        ? (info.mode & 0o777) !== 0o600
        : (info.mode & 0o022) !== 0) ||
      info.nlink !== 1 ||
      info.uid !== process.getuid() ||
      info.size > maxBytes
    )
      throw new AppError('configuration_error');
    const bytes = new Uint8Array(maxBytes + 1);
    let size = 0;
    for (;;) {
      const { bytesRead } = await handle.read(
        bytes,
        size,
        bytes.length - size,
        null,
      );
      size += bytesRead;
      if (size > maxBytes) throw new AppError('configuration_error');
      if (bytesRead === 0) break;
    }
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)),
    ) as unknown;
  } catch (error) {
    if (
      missingFallback !== undefined &&
      error instanceof Error &&
      'code' in error &&
      error.code === 'ENOENT'
    )
      return missingFallback;
    throw new AppError('configuration_error');
  } finally {
    await handle?.close();
  }
}
