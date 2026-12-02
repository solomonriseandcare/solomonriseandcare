#!/usr/bin/env node
// Writes dist/srca-web.zip: the source bundle for Elastic Beanstalk ("Upload and
// deploy") and the zipped code the course asks for (§18).
//
//   npm run zip                          the last commit (the working tree must be clean)
//   node scripts/zip.mjs --out x.zip     somewhere else
//   node scripts/zip.mjs --allow-dirty   uncommitted changes are left out, with a warning
//
// Built with `git archive` from HEAD and an allowlist (scripts/lib/bundle.mjs), never by
// zipping the folder: the checkout can hold other worktrees under .claude/, local .env
// files and symlinked node_modules, and none of that may ship (harden note D3). Files
// are stored relative to the repo root so package.json, Procfile, .platform/ and
// .ebextensions/ sit at the top of the archive, where Beanstalk looks for them.
// node_modules is never packed: Beanstalk runs npm ci from package-lock.json, and the
// secrets come from Secrets Manager (§17.6), never from a .env.
//
// After writing, the archive is listed with `unzip` and checked again; any surprise
// deletes it and exits non-zero. Needs git and unzip (macOS, Amazon Linux, CloudShell).

import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArchive, parseLsTree, planBundle, symlinkLines } from './lib/bundle.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const outArg = args.includes('--out') ? args[args.indexOf('--out') + 1] : null;
const out = outArg ? path.resolve(outArg) : path.join(root, 'dist', 'srca-web.zip');
const allowDirty = args.includes('--allow-dirty');

// Elastic Beanstalk refuses source bundles over 500 MB; ours is about 1 MB, so anything
// near the limit means something went badly wrong.
const MAX_BYTES = 100 * 1024 * 1024;

function fail(message) {
  console.error(message);
  rmSync(out, { force: true });
  process.exit(1);
}

function run(cmd, cmdArgs, { binary = false } = {}) {
  const res = spawnSync(cmd, cmdArgs, {
    cwd: root,
    encoding: binary ? 'buffer' : 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    // Paths are passed to git as literal names, never as glob patterns.
    env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' },
  });
  if (res.error?.code === 'ENOENT') fail(`The "${cmd}" command is not installed. Install it and retry.`);
  if (res.status !== 0) fail(`${cmd} ${cmdArgs[0]} failed:\n${String(res.stderr ?? '').trim()}`);
  return res.stdout;
}

// 1. What is being bundled is what is committed.
const dirty = run('git', ['status', '--porcelain', '--untracked-files=no']).trim();
if (dirty && !allowDirty) {
  fail('The working tree has uncommitted changes, and the bundle is built from the last commit.\nCommit them first (or pass --allow-dirty to bundle HEAD without them).');
}
if (dirty) console.warn('Warning: uncommitted changes are NOT in the bundle (it is built from HEAD).');

// 2. Choose the files.
const plan = planBundle(parseLsTree(run('git', ['ls-tree', '-r', '-z', '--full-tree', 'HEAD'])));
if (plan.refused.length) {
  fail(`These committed paths must not be bundled:\n${plan.refused.map((r) => `  ${r.path}: ${r.reason}`).join('\n')}`);
}
if (plan.skipped.length) {
  console.warn(`Left out (not under a bundle root in scripts/lib/bundle.mjs):\n${plan.skipped.map((p) => `  ${p}`).join('\n')}`);
}
if (!plan.files.includes('package.json') || !plan.files.includes('Procfile')) fail('package.json and Procfile must be committed.');

// 3. Write it.
mkdirSync(path.dirname(out), { recursive: true });
rmSync(out, { force: true });
run('git', ['archive', '--format=zip', '-o', out, 'HEAD', '--', ...plan.files]);

// 4. Check what was written, not what was meant to be written.
const names = run('unzip', ['-Z1', out]).split('\n').filter(Boolean);
const problems = [...checkArchive(names, plan.files), ...symlinkLines(run('unzip', ['-Z', out])).map((l) => `symbolic link: ${l}`)];
if (problems.length) fail(`The archive failed its check and was deleted:\n${problems.map((p) => `  ${p}`).join('\n')}`);
const { size } = statSync(out);
if (size > MAX_BYTES) fail(`The archive is ${(size / 1024 / 1024).toFixed(0)} MB, which is far more than expected; it was deleted.`);

const shown = out.startsWith(root + path.sep) ? path.relative(root, out) : out;
console.log(`Wrote ${shown} (${(size / 1024 / 1024).toFixed(1)} MB, ${plan.files.length} files from ${run('git', ['rev-parse', '--short', 'HEAD']).trim()})`);
