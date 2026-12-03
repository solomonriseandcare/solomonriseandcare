// Password hashing under `node --watch` (early verification of the stage-1 build,
// finding 1, high: dev, demo and grader servers).
//
// Under `node --watch` (npm run dev, the README quick start, npm run dev:lane) Node posts
// {"watch:import": [...]} messages from every new worker thread. The pool in
// services/passwordHash.js used to take any message as the current job's reply: the
// first hash on a new worker resolved undefined (acceptInvite then answered 500), a
// compare could resolve with another job's hash string (a WRONG password accepted), and
// a worker went idle twice (poolStats().busy below 0). Each job now carries an id that
// the worker echoes, and only that reply resolves it.
//
// This file starts a child `node --watch-path=<empty temp folder>` (watch mode, without
// restarting on our own edits) over a small script using the pool, and checks its
// answers. It needs no database.
//
// How the child is checked: the script it runs hashes once (the first job on a new
// worker, where the stray message used to arrive), compares a wrong and a right
// password, runs three compares and three hashes in parallel, and prints one RESULT line
// of JSON. The parent reads that line, stops the child and checks every answer; a child
// that never answers fails after 45 s. The temporary folder is removed afterwards.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const POOL = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src/services/passwordHash.js')).href;

test('under node --watch: hash gives a bcrypt hash, compare answers true/false exactly, and no worker is idle twice', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'srca-pw-watch-'));
  try {
    const script = path.join(dir, 'cross.mjs');
    writeFileSync(
      script,
      `import { hash, compare, poolStats } from ${JSON.stringify(POOL)};
const h = await hash('right password', 4);
const first = { hash: typeof h === 'string' && h.length === 60 && h.startsWith('$2') };
first.wrong = await compare('WRONG password', h);
first.right = await compare('right password', h);
const parallel = await Promise.all([compare('WRONG', h), compare('right password', h), compare('WRONG again', h)]);
const h2 = await Promise.all([hash('a', 4), hash('b', 4), hash('c', 4)]);
const stats = poolStats();
process.stdout.write('RESULT ' + JSON.stringify({ ...first, parallel, hashes: h2.every((x) => typeof x === 'string' && x.length === 60), busy: stats.busy }) + '\\n');
process.exit(0);
`,
    );
    const watchDir = mkdtempSync(path.join(dir, 'watch-'));
    const child = spawn(process.execPath, [`--watch-path=${watchDir}`, script], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } });
    const out = await new Promise((resolve, reject) => {
      let text = '';
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`no answer in time: ${text}`));
      }, 45_000);
      child.stdout.on('data', (d) => {
        text += d;
        const m = /RESULT (.*)\n/.exec(text);
        if (m) {
          clearTimeout(timer);
          child.kill();
          resolve(JSON.parse(m[1]));
        }
      });
      child.stderr.on('data', (d) => (text += d));
    });
    assert.equal(out.hash, true, 'the first hash on a new worker is a bcrypt hash');
    assert.equal(out.wrong, false, 'a wrong password is refused');
    assert.equal(out.right, true, 'the right password is accepted');
    assert.deepEqual(out.parallel, [false, true, false], 'parallel compares each get their own answer');
    assert.equal(out.hashes, true);
    assert.ok(out.busy >= 0, `poolStats().busy is ${out.busy}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
