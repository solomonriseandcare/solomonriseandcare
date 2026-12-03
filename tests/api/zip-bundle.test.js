// npm run zip (scripts/zip.mjs) never packs another checkout, a secret or dependencies
// (security audit finding D3). The script packs only the files git tracks; this test
// runs the real script inside a throwaway git repository that holds exactly the things
// the audit found in the real checkout: an agent worktree under .claude/worktrees/ with
// its own .env, a local .env, a node_modules symlink and test output, all untracked
// (and hidden by .git/info/exclude or .gitignore, as they are there). None may appear
// in the archive; every tracked file must, including one changed but not committed.
//
// Set-up: no database or app. The test builds a throwaway git repository in the
// system temp folder, copies the real scripts/zip.mjs into it, commits a few tracked
// files, then adds the untracked dangers, runs the script there and lists the zip
// with unzip. It is skipped when git, zip or unzip is missing, and the temp folder is
// always removed. Why it matters: this zip is what gets uploaded to Beanstalk, so a
// stray .env or another worktree in it would ship secrets to the server.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tools = ['git', 'zip', 'unzip'].every((cmd) => spawnSync(cmd, ['-v']).error?.code !== 'ENOENT');

describe('npm run zip', () => {
  test('packs only tracked files: no other worktree, .env, node_modules or test output', { skip: !tools && 'needs git, zip and unzip' }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'srca-zip-'));
    const git = (...args) => {
      const res = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
      assert.equal(res.status, 0, res.stderr);
      return res.stdout;
    };
    const put = (rel, text = 'x\n') => {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    };
    try {
      git('init', '-q');
      mkdirSync(path.join(dir, 'scripts'));
      copyFileSync(path.join(ROOT, 'scripts', 'zip.mjs'), path.join(dir, 'scripts', 'zip.mjs'));
      for (const rel of ['package.json', 'Procfile', 'server.js', 'src/app.js', '.platform/nginx/conf.d/upload.conf', '.ebextensions/01-options.config', '.env.example']) put(rel);
      put('.gitignore', 'node_modules\n.env\ndist/\ntest-results/\n');
      git('add', '-A');
      git('commit', '-q', '-m', 'fixture');

      // What the audit found in the real checkout, none of it tracked.
      writeFileSync(path.join(dir, '.git', 'info', 'exclude'), '.claude/worktrees/\n');
      put('.env', 'SESSION_SECRET=do-not-ship\n');
      put('.claude/worktrees/lane-x/.env', 'SESSION_SECRET=do-not-ship\n');
      put('.claude/worktrees/lane-x/src/app.js');
      put('test-results/report.txt');
      put('elsewhere/node_modules/pkg/index.js');
      symlinkSync(path.join(dir, 'elsewhere', 'node_modules'), path.join(dir, 'node_modules'));
      // A tracked file changed but not committed goes in as it is on disk.
      put('src/app.js', 'changed\n');

      const res = spawnSync(process.execPath, [path.join(dir, 'scripts', 'zip.mjs')], { cwd: dir, encoding: 'utf8' });
      assert.equal(res.status, 0, res.stderr);
      const zip = path.join(dir, 'dist', 'srca-web.zip');
      const names = spawnSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).sort();
      assert.deepEqual(names, ['.ebextensions/01-options.config', '.env.example', '.gitignore', '.platform/nginx/conf.d/upload.conf', 'Procfile', 'package.json', 'scripts/zip.mjs', 'server.js', 'src/app.js'].sort());
      assert.equal(spawnSync('unzip', ['-p', zip, 'src/app.js'], { encoding: 'utf8' }).stdout, 'changed\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
