#!/usr/bin/env node
// Writes dist/srca-web.zip: the source bundle for Elastic Beanstalk ("Upload and
// deploy") and the zipped code the course asks for (§18).
//
// Uses the system `zip` command (preinstalled on macOS and Amazon Linux / CloudShell;
// on Windows use WSL) instead of an npm archiver, to keep dependencies down. Files are
// stored relative to the repo root so package.json, Procfile, .platform/ and
// .ebextensions/ sit at the top of the archive, where Beanstalk looks for them.
//
// Only files git tracks go in (`git ls-files`, as they are in the working tree), so
// nothing untracked can leak: not a .env, not node_modules, not test output, and not
// the agent worktrees under .claude/worktrees/ with their own .env files, which
// .git/info/exclude hides from `git status` (security audit finding D3). Commit or
// `git add` a new file before zipping, or it is left out (the script says how many).
// Outside a git checkout (an unpacked copy of this zip) it falls back to excluding
// those paths by name.
//
// The zip is what production runs, so what goes in matters: the deploy is exactly the
// committed tree. node_modules is never shipped; Beanstalk's Node.js platform installs
// the dependencies from package.json and package-lock.json on the instance. -X leaves
// out extra file attributes (owner ids, macOS extended attributes) that mean nothing on
// the server.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'srca-web.zip');

// Only for the fallback: zip's -x patterns match whole paths, and * also matches "/".
const EXCLUDE = [
  'node_modules/*',
  '*/node_modules/*',
  '.env',
  '*/.env',
  '.env.local',
  '*/.env.local',
  'dist/*',
  '.git',
  '.git/*',
  '.claude/*',
  '.scratch/*',
  'test-results/*',
  'playwright-report/*',
  '*.DS_Store',
];

// core.quotePath=false makes git print non-ASCII file names as they are, not as quoted
// octal escapes, so zip receives names it can open.
const git = (...args) => spawnSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

mkdirSync(path.dirname(out), { recursive: true });
rmSync(out, { force: true });

const tracked = git('ls-files', '--cached');
let res;
if (tracked.status === 0) {
  // Tracked files still in the working tree (one deleted but not yet committed would
  // make zip fail).
  const files = tracked.stdout.split('\n').filter((f) => f && existsSync(path.join(root, f)));
  // zip -@ reads the list of names from stdin, one per line.
  res = spawnSync('zip', ['-q', '-X', out, '-@'], { cwd: root, input: `${files.join('\n')}\n`, stdio: ['pipe', 'inherit', 'inherit'] });
  const untracked = git('ls-files', '--others', '--exclude-standard');
  const left = untracked.status === 0 ? untracked.stdout.split('\n').filter(Boolean).length : 0;
  if (left) console.log(`Left out ${left} untracked file${left === 1 ? '' : 's'} (git add or commit ${left === 1 ? 'it' : 'them'} to include; \`git status\` lists them).`);
} else {
  console.log('Not a git checkout: zipping everything except node_modules, .env, .claude, test output and dist.');
  res = spawnSync('zip', ['-r', '-q', '-X', out, '.', '-x', ...EXCLUDE], { cwd: root, stdio: 'inherit' });
}

if (res.error?.code === 'ENOENT') {
  console.error('The "zip" command is not installed. Install it (e.g. apt install zip) and retry.');
  process.exit(1);
}
if (res.status !== 0) process.exit(res.status ?? 1);

const mb = (statSync(out).size / 1024 / 1024).toFixed(1);
console.log(`Wrote ${path.relative(root, out)} (${mb} MB)`);
