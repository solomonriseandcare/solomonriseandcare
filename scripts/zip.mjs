#!/usr/bin/env node
// Writes dist/srca-web.zip: the source bundle for Elastic Beanstalk ("Upload and
// deploy") and the zipped code the course asks for (§18).
//
// Uses the system `zip` command (preinstalled on macOS and Amazon Linux / CloudShell;
// on Windows use WSL) instead of an npm archiver, to keep dependencies down. Files are
// stored relative to the repo root so package.json, Procfile, .platform/ and
// .ebextensions/ sit at the top of the archive, where Beanstalk looks for them.
//
// Excluded: node_modules (Beanstalk runs npm install from package-lock.json), .env
// (secrets come from Secrets Manager, §17.6), dist itself, git history, scratch space
// and test output.

import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'srca-web.zip');

const EXCLUDE = [
  'node_modules/*',
  '.env',
  'dist/*',
  '.git/*',
  '.scratch/*',
  'test-results/*',
  'playwright-report/*',
  '*.DS_Store',
];

mkdirSync(path.dirname(out), { recursive: true });
rmSync(out, { force: true });

const args = ['-r', '-q', '-X', out, '.', '-x', ...EXCLUDE];
const res = spawnSync('zip', args, { cwd: root, stdio: 'inherit' });
if (res.error?.code === 'ENOENT') {
  console.error('The "zip" command is not installed. Install it (e.g. apt install zip) and retry.');
  process.exit(1);
}
if (res.status !== 0) process.exit(res.status ?? 1);

const mb = (statSync(out).size / 1024 / 1024).toFixed(1);
console.log(`Wrote ${path.relative(root, out)} (${mb} MB)`);
