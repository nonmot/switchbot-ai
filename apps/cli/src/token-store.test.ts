import { afterEach, describe, expect, it } from 'vitest';
import {
  rm,
  stat,
  readdir,
  chmod,
  symlink,
  mkdir,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { temporaryDirectory } from './test-helpers.js';
import { TokenStore } from './token-store.js';

const roots: string[] = [];
async function temporary() {
  const root = await temporaryDirectory('sb-cli-test-');
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
const issuer = 'https://worker.example';
const token = {
  access_token: 'access',
  refresh_token: 'refresh',
  token_type: 'Bearer',
  issuer,
};

describe('private credential storage', () => {
  it('partitions resource, issuer and client ID, preserving SDK issuer binding', async () => {
    const root = await temporary();
    const first = new TokenStore(root, `${issuer}/mcp`, issuer);
    await first.exclusive(async () => {
      await first.saveClient({ client_id: 'cli', issuer });
      await first.saveTokens('cli', token);
      await first.saveTokens('other-client', {
        ...token,
        access_token: 'other',
      });
      expect(await first.tokens('cli')).toEqual(token);
      expect(await first.tokens('other-client')).toMatchObject({
        access_token: 'other',
      });
      expect((await first.client())?.issuer).toBe(issuer);
      await expect(
        first.saveTokens('cli', { ...token, issuer: 'https://evil.example' }),
      ).rejects.toThrow('issuer');
    });
    const resource = new TokenStore(root, `${issuer}/other`, issuer);
    const otherIssuer = new TokenStore(
      root,
      `${issuer}/mcp`,
      'https://other.example',
    );
    await resource.exclusive(async () =>
      expect(await resource.tokens('cli')).toBeUndefined(),
    );
    await otherIssuer.exclusive(async () =>
      expect(await otherIssuer.tokens('cli')).toBeUndefined(),
    );
    expect((await stat(root)).mode & 0o777).toBe(0o700);
    expect((await stat(first.directory)).mode & 0o777).toBe(0o700);
    for (const name of await readdir(first.directory))
      expect((await stat(join(first.directory, name))).mode & 0o777).toBe(
        0o600,
      );
  });
  it('rejects unsafe directory/file permissions and symlink files', async () => {
    const root = await temporary();
    const store = new TokenStore(root, `${issuer}/mcp`, issuer);
    await chmod(root, 0o755);
    await expect(store.exclusive(async () => undefined)).rejects.toThrow(
      'Unsafe',
    );
    await chmod(root, 0o700);
    await store.exclusive(async () => {
      await store.saveClient({ client_id: 'cli', issuer });
    });
    const path = join(store.directory, 'client.json');
    await chmod(path, 0o644);
    await expect(store.exclusive(() => store.client())).rejects.toThrow(
      'Unsafe',
    );
    await chmod(path, 0o600);
    await rm(path);
    await symlink(join(root, 'target'), path);
    await expect(store.exclusive(() => store.client())).rejects.toThrow(
      'Unsafe',
    );
    await expect(
      store.exclusive(() => store.saveClient({ client_id: 'cli', issuer })),
    ).rejects.toThrow('Unsafe');
  });
  it('rejects linked directories and unsafe locks; never breaks an existing lock', async () => {
    const root = await temporary();
    const store = new TokenStore(root, `${issuer}/mcp`, issuer);
    await mkdir(join(root, 'target'), { mode: 0o700 });
    await symlink(join(root, 'target'), store.directory);
    await expect(store.exclusive(async () => undefined)).rejects.toThrow(
      'Unsafe',
    );
    await rm(store.directory);
    await store.exclusive(async () => undefined);
    await writeFile(join(store.directory, 'lock'), '', { mode: 0o600 });
    await expect(store.exclusive(async () => undefined, 40)).rejects.toThrow(
      'locked',
    );
    expect((await stat(join(store.directory, 'lock'))).isFile()).toBe(true);
  });
  it('single-flights independently constructed stores and atomically replaces data', async () => {
    const root = await temporary();
    const stores = [
      new TokenStore(root, `${issuer}/mcp`, issuer),
      new TokenStore(root, `${issuer}/mcp`, issuer),
    ];
    let active = 0;
    let maximum = 0;
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        stores[i % 2]!.exclusive(async () => {
          active++;
          maximum = Math.max(maximum, active);
          await new Promise((resolve) => setTimeout(resolve, 2));
          await stores[i % 2]!.saveTokens('cli', {
            ...token,
            access_token: String(i),
          });
          active--;
        }),
      ),
    );
    expect(maximum).toBe(1);
    expect(
      (await readdir(stores[0]!.directory)).filter((name) =>
        name.endsWith('.tmp'),
      ),
    ).toEqual([]);
    await stores[0]!.exclusive(async () =>
      expect((await stores[0]!.tokens('cli'))?.access_token).toBe('9'),
    );
  });
});

it('serializes rotating refreshes across actual CLI processes', async () => {
  const { readFile } = await import('node:fs/promises');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { transpileModule, ModuleKind } = await import('typescript');
  const { fileURLToPath, pathToFileURL } = await import('node:url');
  const root = await temporaryDirectory('sb-cli-process-test-');
  roots.push(root);
  let nodeModules = dirname(
    fileURLToPath(
      import.meta.resolve('@modelcontextprotocol/sdk/client/auth.js'),
    ),
  );
  while (basename(nodeModules) !== 'node_modules') {
    const parent = dirname(nodeModules);
    if (parent === nodeModules)
      throw new Error('SDK node_modules directory unavailable');
    nodeModules = parent;
  }
  await symlink(nodeModules, join(root, 'node_modules'), 'dir');
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ type: 'module' }),
  );
  for (const name of ['token-store', 'oauth-client']) {
    const source = await readFile(
      new URL(`./${name}.ts`, import.meta.url),
      'utf8',
    );
    await writeFile(
      join(root, `${name}.js`),
      transpileModule(source, {
        compilerOptions: { target: 99, module: ModuleKind.ESNext },
      }).outputText,
    );
  }
  const cache = join(root, 'cache');
  const store = new TokenStore(cache, `${issuer}/mcp`, issuer);
  await store.exclusive(async () => {
    await store.saveClient({ client_id: 'cli', issuer });
    await store.saveTokens('cli', token);
  });
  const script = `
    import { CliOAuth } from ${JSON.stringify(pathToFileURL(join(root, 'oauth-client.js')).href)};
    import { appendFile } from 'node:fs/promises';
    const issuer = ${JSON.stringify(issuer)};
    const reply = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
    const oauth = new CliOAuth({ serverUrl: issuer + '/mcp', cacheDirectory: ${JSON.stringify(cache)}, fetch: async (input, init) => {
      if (String(input).includes('oauth-protected-resource')) return reply({ resource: issuer + '/mcp', authorization_servers: [issuer] });
      if (String(input).includes('oauth-authorization-server')) return reply({ issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token', registration_endpoint: issuer + '/register', revocation_endpoint: issuer + '/token', response_types_supported: ['code'] });
      const refresh = new URLSearchParams(String(init.body)).get('refresh_token');
      await appendFile(${JSON.stringify(join(root, 'refresh.log'))}, refresh + '\\n');
      await new Promise(resolve => setTimeout(resolve, 50));
      return reply({ access_token: 'access', refresh_token: 'rotated-' + process.pid, token_type: 'Bearer' });
    } });
    await oauth.authorized(async () => undefined);
  `;
  await Promise.all(
    [1, 2].map(() =>
      promisify(execFile)(process.execPath, [
        '--input-type=module',
        '-e',
        script,
      ]),
    ),
  );
  const sent = (await readFile(join(root, 'refresh.log'), 'utf8'))
    .trim()
    .split('\n');
  expect(sent).toHaveLength(2);
  expect(sent[0]).toBe('refresh');
  expect(sent[1]).toMatch(/^rotated-/);
  expect(new Set(sent).size).toBe(2);
});
