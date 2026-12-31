import { constants } from 'node:fs';
import { link, lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join, resolve, dirname, parse } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  OAuthClientInformationSchema,
  OAuthTokensSchema,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';

const flights = new Map<string, Promise<unknown>>();
const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Parents must exist, be real directories, and not be writable by other users. */
async function checkParents(path: string): Promise<void> {
  let current = dirname(resolve(path));
  while (current !== parse(current).root) {
    const stat = await lstat(current);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      ((stat.mode & 0o022) !== 0 && !(stat.mode & 0o1000))
    ) {
      throw new Error('Unsafe cache parent');
    }
    current = dirname(current);
  }
}
async function check(path: string, directory: boolean): Promise<void> {
  const stat = await lstat(path);
  if (
    stat.isSymbolicLink() ||
    (directory ? !stat.isDirectory() : !stat.isFile()) ||
    (stat.mode & 0o777) !== (directory ? 0o700 : 0o600) ||
    stat.uid !== process.getuid?.() ||
    (!directory && stat.nlink !== 1)
  ) {
    throw new Error('Unsafe private cache permissions or link');
  }
}
export async function privateDirectory(path: string): Promise<void> {
  await checkParents(path);
  await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  await check(path, true);
}
export async function writePrivateFile(
  path: string,
  data: unknown,
  update?: { createOnly: boolean; verifySnapshot: () => Promise<void> },
): Promise<boolean> {
  await checkParents(path);
  await check(dirname(path), true);
  await check(path, false).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  const temporary = join(dirname(path), `.${randomUUID()}.tmp`);
  const file = await open(
    temporary,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  let cleanupTemporary = true;
  try {
    await file.chmod(0o600);
    await file.writeFile(JSON.stringify(data));
    await file.sync();
    await file.close();
    const directory = await open(dirname(path), constants.O_RDONLY);
    try {
      await update?.verifySnapshot();
      if (update?.createOnly) {
        // Linking commits only if the destination still does not exist.
        await link(temporary, path);
        cleanupTemporary = false;
        // The private reader rejects a destination with two hard links.
        await unlink(temporary)
          .catch(() => unlink(temporary))
          .catch(() => check(path, false));
      } else {
        await rename(temporary, path);
      }
      try {
        await directory.sync();
      } catch (error) {
        if (!update) throw error;
        // The new file is already installed. Report durability separately.
        return false;
      }
      return true;
    } finally {
      if (update) await directory.close().catch(() => undefined);
      else await directory.close();
    }
  } finally {
    await file.close().catch(() => undefined);
    if (cleanupTemporary) await unlink(temporary).catch(() => undefined);
  }
}

export class TokenStore {
  readonly directory: string;
  constructor(
    readonly root: string,
    readonly resource: string,
    readonly issuer: string,
  ) {
    this.directory = join(root, digest([resource, issuer]));
  }
  private async initialize() {
    await privateDirectory(this.root);
    await privateDirectory(this.directory);
  }
  private path(name: string) {
    return join(this.directory, name);
  }
  private async read(name: string): Promise<unknown> {
    const path = this.path(name);
    try {
      await check(path, false);
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = await file.stat();
        if (
          stat.uid !== process.getuid?.() ||
          (stat.mode & 0o777) !== 0o600 ||
          stat.nlink !== 1
        )
          throw new Error('Unsafe cache file');
        return JSON.parse(await file.readFile('utf8'));
      } finally {
        await file.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }
  private tokenName(clientID: string) {
    return `tokens-${digest([this.resource, this.issuer, clientID])}.json`;
  }
  async client(): Promise<OAuthClientInformationMixed | undefined> {
    const raw = await this.read('client.json');
    if (raw === undefined) return undefined;
    const client = OAuthClientInformationSchema.parse(raw);
    if (client.issuer !== this.issuer)
      throw new Error('Cached client issuer mismatch');
    return client;
  }
  async saveClient(client: OAuthClientInformationMixed) {
    if (client.issuer !== this.issuer)
      throw new Error('Client issuer mismatch');
    await writePrivateFile(this.path('client.json'), client);
  }
  async tokens(clientID: string): Promise<OAuthTokens | undefined> {
    const raw = await this.read(this.tokenName(clientID));
    if (raw === undefined) return undefined;
    const tokens = OAuthTokensSchema.parse(raw);
    if (tokens.issuer !== this.issuer)
      throw new Error('Cached token issuer mismatch');
    return tokens;
  }
  async saveTokens(clientID: string, tokens: OAuthTokens) {
    if (tokens.issuer !== this.issuer) throw new Error('Token issuer mismatch');
    await writePrivateFile(this.path(this.tokenName(clientID)), tokens);
  }
  async clearTokens(clientID: string) {
    const name = this.tokenName(clientID);
    await check(this.path(name), false).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      },
    );
    await unlink(this.path(name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    // Make deletion durable before sending a rotating refresh token.
    const directory = await open(this.directory, constants.O_RDONLY);
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
  /** Every operation reading or changing credentials must hold this process-wide and cross-process lock. */
  async exclusive<T>(
    operation: () => Promise<T>,
    timeoutMs = 5_000,
  ): Promise<T> {
    const key = resolve(this.directory);
    const preceding = flights.get(key) ?? Promise.resolve();
    const result = preceding
      .catch(() => undefined)
      .then(async () => {
        await this.initialize();
        const lockPath = this.path('lock');
        const deadline = Date.now() + timeoutMs;
        let lock;
        for (;;) {
          try {
            lock = await open(
              lockPath,
              constants.O_CREAT |
                constants.O_EXCL |
                constants.O_WRONLY |
                constants.O_NOFOLLOW,
              0o600,
            );
            break;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            await check(lockPath, false);
            if (Date.now() >= deadline)
              throw new Error(
                'Credential cache locked; verify no CLI process remains before removing the lock',
                { cause: error },
              );
            await delay(25);
          }
        }
        try {
          return await operation();
        } finally {
          // Cleanup must preserve both a verified result and a typed uncertain outcome.
          // A lock left behind fails closed on the next invocation; never replay the operation.
          await lock.close().catch(() => undefined);
          await unlink(lockPath).catch(() => undefined);
        }
      });
    flights.set(key, result);
    try {
      return await result;
    } finally {
      if (flights.get(key) === result) flights.delete(key);
    }
  }
}
