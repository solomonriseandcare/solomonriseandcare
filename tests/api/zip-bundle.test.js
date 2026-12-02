// npm run zip (scripts/zip.mjs) never packs another checkout, a secret, dependencies or
// a symlink (harden note D3). The rules are tested as functions on made-up trees, then
// the real script builds this checkout's bundle into a temporary folder and the archive
// itself is listed. This checkout has a local .env and a node_modules symlink at its
// root, and the main checkout keeps other worktrees under .claude/: none may appear.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUNDLE_ROOTS, checkArchive, forbiddenReason, parseLsTree, planBundle, symlinkLines } from '../../scripts/lib/bundle.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const blob = (p, mode = '100644') => ({ mode, type: 'blob', path: p });

describe('the bundle allowlist', () => {
  test('secrets, other checkouts, dependencies, git data and test output are forbidden anywhere', () => {
    for (const p of [
      '.env',
      'src/.env',
      '.env.local',
      '.env.production',
      '.claude/worktrees/lane-x/.env',
      '.claude/settings.local.json',
      'node_modules/express/index.js',
      'public/node_modules/x.js',
      '.git/config',
      'dist/srca-web.zip',
      'test-results/server.log',
      'certs/private.key',
      'certs/other.pem',
      'public/.DS_Store',
    ]) {
      assert.ok(forbiddenReason(p), p);
    }
    for (const p of ['.env.example', 'src/app.js', 'certs/rds-global-bundle.pem', 'docs/envelope.md', 'src/services/environment.js']) {
      assert.equal(forbiddenReason(p), null, p);
    }
  });

  test('only files under the roots are packed; symlinks and submodules stop the build', () => {
    const plan = planBundle([
      blob('package.json'),
      blob('Procfile'),
      blob('src/app.js'),
      blob('scripts/zip.mjs', '100755'),
      blob('.claude/worktrees/lane-x/src/app.js'),
      blob('.claude/worktrees/lane-x/.env'),
      blob('notes/todo.md'),
      blob('public/vendor/link.js', '120000'),
      blob('node_modules', '120000'),
      { mode: '160000', type: 'commit', path: 'src/vendored-repo' },
    ]);
    assert.deepEqual(plan.files, ['package.json', 'Procfile', 'src/app.js', 'scripts/zip.mjs']);
    assert.deepEqual(plan.skipped, ['notes/todo.md']);
    assert.deepEqual(
      plan.refused.map((r) => r.path),
      ['.claude/worktrees/lane-x/src/app.js', '.claude/worktrees/lane-x/.env', 'public/vendor/link.js', 'node_modules', 'src/vendored-repo'],
    );
    assert.ok(!BUNDLE_ROOTS.includes('.claude'));
  });

  test('the archive check catches anything that is not a planned file', () => {
    const planned = ['package.json', 'src/app.js', 'src/lib/x.js'];
    assert.deepEqual(checkArchive(['package.json', 'src/', 'src/app.js', 'src/lib/', 'src/lib/x.js'], planned), []);
    const problems = checkArchive(['package.json', 'src/', 'src/app.js', '.claude/worktrees/a/.env', 'extra.txt'], planned);
    assert.ok(problems.some((p) => p.startsWith('.claude/worktrees/a/.env')));
    assert.ok(problems.some((p) => p.startsWith('extra.txt')));
    assert.ok(problems.some((p) => p.startsWith('src/lib/x.js: missing')));
    assert.deepEqual(symlinkLines('-rw-r--r--  3.0 unx  1 tx 1 stor 25-Dec-01 10:00 a.js\nlrwxr-xr-x  3.0 unx 10 bx 10 stor 25-Dec-01 10:00 b.js'), [
      'lrwxr-xr-x  3.0 unx 10 bx 10 stor 25-Dec-01 10:00 b.js',
    ]);
  });

  test('parses git ls-tree -z output, names with spaces included', () => {
    const out = ['100644 blob abc\tpackage.json', '120000 blob def\tnode_modules', '100644 blob 012\tdocs/a b.md', ''].join('\u0000');
    assert.deepEqual(parseLsTree(out), [blob('package.json'), blob('node_modules', '120000'), blob('docs/a b.md')]);
  });
});

describe('npm run zip on this checkout', () => {
  test('packs the deploy files and nothing local', { skip: !existsSync(path.join(ROOT, '.git')) && 'not a git checkout' }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'srca-zip-'));
    try {
      const out = path.join(dir, 'bundle.zip');
      const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'zip.mjs'), '--allow-dirty', '--out', out], { cwd: ROOT, encoding: 'utf8' });
      assert.equal(res.status, 0, res.stderr);
      const names = spawnSync('unzip', ['-Z1', out], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
      for (const must of ['package.json', 'package-lock.json', 'Procfile', 'server.js', 'src/app.js', '.platform/nginx/conf.d/upload.conf', '.ebextensions/01-options.config', 'certs/rds-global-bundle.pem', 'public/robots.txt']) {
        assert.ok(names.includes(must), `${must} is in the bundle`);
      }
      for (const name of names) {
        assert.doesNotMatch(name, /(^|\/)(\.claude|node_modules|\.git)(\/|$)/, name);
        assert.doesNotMatch(name, /(^|\/)\.env$/, name);
      }
      assert.equal(symlinkLines(spawnSync('unzip', ['-Z', out], { encoding: 'utf8' }).stdout).length, 0, 'no symlinks');
      // The things it must leave out really are here to be left out (in a lane checkout).
      if (existsSync(path.join(ROOT, 'node_modules')) && lstatSync(path.join(ROOT, 'node_modules')).isSymbolicLink()) {
        assert.ok(!names.some((n) => n.startsWith('node_modules')));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
