import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const { packageManager } = JSON.parse(
  readFileSync(path.join(root, 'package.json'), 'utf8'),
);
const bin = (name) => path.join(root, 'node_modules', '.bin', name);
const baseEnv = {
  ...process.env,
  HUSKY: '0',
  NO_COLOR: '1',
  WRANGLER_SEND_METRICS: 'false',
};
// A child test runner must execute tests, not inherit node:test's recursion marker.
delete baseEnv.NODE_TEST_CONTEXT;

function fixture(run) {
  const directory = mkdtempSync(path.join(tmpdir(), 'switchbot-tooling-'));
  const write = (name, content) =>
    writeFileSync(path.join(directory, name), content);
  const read = (name) => readFileSync(path.join(directory, name), 'utf8');
  function command(program, args, success = true) {
    const result = spawnSync(program, args, {
      cwd: directory,
      env: baseEnv,
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.ifError(result.error);
    const output = `${result.stdout}\n${result.stderr}`;
    if (success) assert.equal(result.status, 0, output);
    else
      assert.notEqual(
        result.status,
        0,
        `Expected rejection: ${program} ${args.join(' ')}\n${output}`,
      );
    return output;
  }
  const git = (...args) => command('git', args);
  try {
    mkdirSync(path.join(directory, '.husky'));
    copyFileSync(
      path.join(root, '.husky/pre-commit'),
      path.join(directory, '.husky/pre-commit'),
    );
    symlinkSync(
      path.join(root, 'node_modules'),
      path.join(directory, 'node_modules'),
      'dir',
    );
    for (const name of [
      'lint-staged.config.js',
      'eslint.config.js',
      '.prettierignore',
      '.npmrc',
      '.prettierrc.json',
    ]) {
      copyFileSync(path.join(root, name), path.join(directory, name));
    }
    write(
      'package.json',
      JSON.stringify({
        private: true,
        type: 'module',
        packageManager,
        scripts: {
          'test:unit': 'node --test unit.test.mjs',
          precommit: 'lint-staged --hide-all --concurrent false',
        },
      }),
    );
    write('.gitignore', 'node_modules/\n');
    write('pnpm-workspace.yaml', 'packages: []\n');
    write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
    write('value.js', 'export const value = 1;\n');
    write('helper.js', 'export const helper = 1;\n');
    write(
      'unit.test.mjs',
      "import assert from 'node:assert/strict';\nimport { value } from './value.js';\nimport { helper } from './helper.js';\nassert.equal(value, 1);\nassert.equal(helper, 1);\n",
    );
    git('init', '--initial-branch=main');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'user.name', 'Tooling Fixture');
    git('config', 'user.email', 'fixture@example.invalid');
    git('add', '.');
    // Only this disposable repository is committed; never the shared checkout.
    git('-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'Fixture baseline');
    run({ write, read, command, git });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function hook(f, success = true) {
  return f.command('sh', ['.husky/pre-commit'], success);
}

test('hook rejects staged failure hidden by an unstaged fix and restores both snapshots', () =>
  fixture((f) => {
    f.write('value.js', 'export const value = 2;\n');
    f.git('add', 'value.js');
    f.write('value.js', 'export const value = 1;\n');
    const beforeIndex = f.git('diff', '--cached');
    const beforeWorktree = f.git('diff');
    hook(f, false);
    assert.equal(f.git('diff', '--cached'), beforeIndex);
    assert.equal(f.git('diff'), beforeWorktree);
    assert.equal(f.read('value.js'), 'export const value = 1;\n');
  }));

test('hook hides wholly unstaged tracked changes and untracked files', () =>
  fixture((f) => {
    f.write('value.js', 'export const value=1\n');
    f.git('add', 'value.js');
    f.write('helper.js', 'export const helper = 999;\n');
    f.write('untracked.test.mjs', "throw new Error('must be hidden');\n");
    f.write(
      'unit.test.mjs',
      f.read('unit.test.mjs') +
        "import { existsSync } from 'node:fs';\nassert.equal(existsSync('untracked.test.mjs'), false);\n",
    );
    f.git('add', 'unit.test.mjs');
    hook(f);
    assert.equal(f.read('helper.js'), 'export const helper = 999;\n');
    assert.match(f.read('untracked.test.mjs'), /must be hidden/);
    assert.equal(f.git('show', ':value.js').trim(), 'export const value = 1;');
  }));

test('hook stages format fixes and preserves partial-stage edits', () =>
  fixture((f) => {
    f.write('value.js', 'export const value=1\n\n\n// staged comment\n');
    f.git('add', 'value.js');
    f.write('value.js', f.read('value.js') + '\n\n// unstaged comment\n');
    hook(f);
    const staged = f.git('show', ':value.js');
    assert.match(staged, /export const value = 1;/);
    assert.match(staged, /staged comment/);
    assert.doesNotMatch(staged, /unstaged comment/);
    assert.match(f.read('value.js'), /unstaged comment/);
    assert.match(f.git('diff'), /unstaged comment/);
  }));

test('hook restores formatting and index after lint failure', () =>
  fixture((f) => {
    f.write('value.js', 'export const value = missing;\n');
    f.git('add', 'value.js');
    f.write(
      'helper.js',
      '// private unstaged work\nexport const helper = 1;\n',
    );
    const staged = f.git('diff', '--cached');
    const unstaged = f.git('diff');
    hook(f, false);
    assert.equal(f.git('diff', '--cached'), staged);
    assert.equal(f.git('diff'), unstaged);
  }));

test('quality gates reject deliberate lint, format, type, test, and Worker build defects', () =>
  fixture((f) => {
    f.write('bad.js', 'export const value = missing;\n');
    assert.match(
      f.command(bin('eslint'), ['bad.js', '--max-warnings=0'], false),
      /no-undef/,
    );
    f.write('format.js', 'export const value=1');
    assert.match(
      f.command(bin('prettier'), ['format.js', '--check'], false),
      /format/i,
    );
    f.write('bad.ts', 'const value: string = 1;\n');
    assert.match(
      f.command(bin('tsc'), ['--noEmit', '--skipLibCheck', 'bad.ts'], false),
      /TS2322/,
    );
    f.write('value.js', 'export const value = 2;\n');
    assert.match(
      f.command('pnpm', ['run', 'test:unit'], false),
      /AssertionError/,
    );
    f.write(
      'wrangler.jsonc',
      JSON.stringify({
        name: 'invalid-build-fixture',
        main: 'absent-worker.ts',
        compatibility_date: '2026-12-08',
      }),
    );
    assert.match(
      f.command(
        bin('wrangler'),
        ['deploy', '--dry-run', '--config', 'wrangler.jsonc'],
        false,
      ),
      /absent-worker|entry.point/i,
    );
  }));

test('hook rejects unstaged config that would suppress staged failures', () =>
  fixture((f) => {
    f.write('value.js', 'export const value = 2;\n');
    f.git('add', 'value.js');
    const config = f.read('lint-staged.config.js');
    f.write('lint-staged.config.js', 'export default {};\n');
    assert.match(hook(f, false), /stage or stash unstaged changes/);
    assert.equal(f.git('show', ':value.js').trim(), 'export const value = 2;');
    assert.equal(f.read('lint-staged.config.js'), 'export default {};\n');
    f.write('lint-staged.config.js', config);
    const manifest = f.read('package.json');
    const bypass = JSON.parse(manifest);
    bypass.scripts.precommit = 'node -e "process.exit(0)"';
    f.write('package.json', JSON.stringify(bypass));
    assert.match(hook(f, false), /stage or stash unstaged changes/);
  }));

for (const control of ['pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc']) {
  test(`hook runs unit tests for a ${control}-only staged change`, () =>
    fixture((f) => {
      // The committed unit failure is visible even when no code is staged.
      f.write('value.js', 'export const value = 2;\n');
      f.git('add', 'value.js');
      f.git(
        '-c',
        'core.hooksPath=/dev/null',
        'commit',
        '-m',
        'Failing baseline',
      );
      f.write(control, f.read(control) + '# dependency configuration change\n');
      f.git('add', control);
      assert.match(hook(f, false), /AssertionError/);
    }));

  test(`hook rejects unstaged and untracked ${control} before pnpm reads it`, () =>
    fixture((f) => {
      const original = f.read(control);
      f.write(control, original + '# unstaged configuration\n');
      assert.match(hook(f, false), /stage or stash unstaged changes/);
      f.write(control, original);
      f.git('rm', '--cached', control);
      assert.match(hook(f, false), /stage untracked control file/);
    }));
}
