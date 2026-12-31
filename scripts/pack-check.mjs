import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../apps/cli/', import.meta.url));
const bin = 'dist/main.js';
// Keep this independent of package.json so broadening "files" cannot weaken CI.
const modules = [
  'apply-device-config',
  'args',
  'bootstrap-owner',
  'index',
  'oauth-client',
  'output',
  'private-config',
  'register-diy',
  'remote',
  'token-store',
];
const expected = [
  'package.json',
  'LICENSE',
  bin,
  ...modules.flatMap((name) => [`dist/${name}.js`, `dist/${name}.d.ts`]),
];

// The OAuth endpoint constant and interpolated Bearer header contain no credentials.
const sensitive = [
  /(?:token|secret|password|api[_-]?key|device[_-]?id|authorization)["']?\s*[:=]\s*["'`][^"'`\s]+/i,
  /\bBearer\s+[\w.+/=-]{8,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[\w-]+\.[\w-]+\.[\w-]+/,
  /sourceMappingURL=/,
];
const directory = mkdtempSync(join(tmpdir(), 'switchbot-cli-'));
try {
  execFileSync('pnpm', ['pack', '--pack-destination', directory], {
    cwd: cli,
    stdio: 'ignore',
  });
  const archives = readdirSync(directory);
  assert.equal(archives.length, 1);
  const archive = join(directory, archives[0]);
  const tar = (flags, ...args) =>
    execFileSync('tar', [flags, archive, ...args], { encoding: 'utf8' });
  const entries = tar('-tzf').trimEnd().split('\n');
  assert.deepEqual(
    [...entries].sort(),
    expected.map((name) => 'package/' + name).sort(),
    'Unexpected CLI package contents',
  );
  const modes = tar('-tvzf').trimEnd().split('\n');
  assert.equal(modes.length, entries.length);
  assert.ok(
    modes.every((line) => line.startsWith('-')),
    'Only regular files are allowed',
  );
  assert.equal(
    modes[entries.indexOf('package/' + bin)][3],
    'x',
    'CLI bin must be executable',
  );
  for (const entry of entries) {
    const content = tar('-xOzf', entry);
    if (entry === 'package/LICENSE')
      assert.equal(content, readFileSync(join(cli, '../../LICENSE'), 'utf8'));
    // Do not print matched values or source lines in CI.
    const scanned = content
      .replaceAll("const TOKEN = 'https://oauth2.googleapis.com/token';", '')
      .replaceAll('Authorization: `Bearer ${accessToken}`', '');
    if (sensitive.some((pattern) => pattern.test(scanned)))
      throw new Error(`Possible credential or source map in ${entry}`);
    if (entry === 'package/package.json') {
      const manifest = JSON.parse(content);
      assert.equal(manifest.private, true);
      assert.deepEqual(manifest.bin, { 'switchbot-ai': './' + bin });
    }
    if (entry === 'package/' + bin)
      assert.ok(
        content.startsWith('#!/usr/bin/env node\n'),
        'Missing Node shebang',
      );
  }
  execFileSync('tar', ['-xzf', archive, '-C', directory]);
  const packaged = join(directory, 'package');
  symlinkSync(join(cli, 'node_modules'), join(packaged, 'node_modules'), 'dir');
  const executable = join(packaged, bin);
  const help = execFileSync(process.execPath, [executable, '--help'], {
    encoding: 'utf8',
  });
  assert.match(help, /--direct register_diy_button/);
  assert.match(help, /apply_device_config/);
  const registration = spawnSync(
    process.execPath,
    [executable, '--direct', 'register_diy_button'],
    { input: '', encoding: 'utf8' },
  );
  assert.equal(registration.status, 2);
  assert.equal(registration.stdout, '');
  assert.match(registration.stderr, /invalid_input/);
  const apply = spawnSync(
    process.execPath,
    [
      executable,
      'apply_device_config',
      '--account-id',
      'a'.repeat(32),
      '--worker',
      'switchbot-ai-staging',
      '--environment',
      'production',
      '--config',
      'unused.json',
      '--apply',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(apply.status, 2);
  assert.equal(apply.stdout, '');
  assert.match(apply.stderr, /invalid_input/);
  console.log(
    `CLI pack verified (${entries.length} files, private, executable bin).`,
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
