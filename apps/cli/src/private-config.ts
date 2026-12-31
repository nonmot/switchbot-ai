import { constants } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { AppError } from '@switchbot-ai/core';
import { privateDirectory, writePrivateFile } from './token-store.js';

const maxBytes = 65_536;

export function readRegistrationConfig(filePath: string): Promise<unknown> {
  return readJson(filePath, true, { value: undefined });
}

/** Serialize registration writers and reject changes made during prompting. */
export async function updateRegistrationConfig(
  filePath: string,
  previous: unknown,
  next: unknown,
): Promise<boolean> {
  const path = resolve(filePath);
  if (Buffer.byteLength(JSON.stringify(next)) > maxBytes)
    throw new AppError('configuration_error');
  try {
    await privateDirectory(dirname(path));
    const lockPath = `${path}.lock`;
    const lock = await open(
      lockPath,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    try {
      return await writePrivateFile(path, next, {
        createOnly: previous === undefined,
        async verifySnapshot() {
          if (
            JSON.stringify(await readRegistrationConfig(path)) !==
            JSON.stringify(previous)
          )
            throw new AppError('configuration_error');
        },
      });
    } finally {
      await lock.close().catch(() => undefined);
      await unlink(lockPath).catch(() => undefined);
    }
  } catch {
    throw new AppError('configuration_error');
  }
}

/** Reads only owner-private regular files; no auto-creation or permission repair. */
export async function readPrivateJson(filePath: string): Promise<unknown> {
  return readJson(filePath, true);
}

export async function readDefaultDeviceConfig(
  filePath: string,
): Promise<unknown> {
  return readJson(filePath, true, { value: { devices: [] } });
}

/** Public connection configuration contains only a URL, never credentials. */
export async function readPublicJson(filePath: string): Promise<unknown> {
  return readJson(filePath, false);
}

async function readJson(
  filePath: string,
  privateOnly: boolean,
  missingFallback?: { value: unknown },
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
      return missingFallback.value;
    throw new AppError('configuration_error');
  } finally {
    await handle?.close();
  }
}
