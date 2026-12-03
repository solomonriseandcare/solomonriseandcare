#!/usr/bin/env node
// Run a command with the outbound block (house rule 13; scripts/lib/outbound-block.mjs).
//
//   node scripts/offline.mjs -- node --test "tests/api/**/*.test.js"   (npm test)
//   node scripts/offline.mjs --lane -- node --watch server.js           (npm run dev:lane)
//
// --lane adds AI_MODE=mock, EMAIL_MODE=log, HOLIDAYS_FETCH=off and COST_EXPLORER=off,
// which win over .env (src/config.js never overwrites a variable that is already set).
//
// It is a thin wrapper: it adds the variables to its own environment, starts the
// command as a child with the same terminal (stdio inherited), passes Ctrl-C and other
// stop signals on to it, and exits with the child's code (or re-raises the child's
// signal), so npm and CI see exactly what the wrapped command did. "node" is replaced
// with the running Node binary, so the child uses the same Node version.

import { spawn } from 'node:child_process';
import { LANE_ENV, OUTBOUND_BLOCK_ENV } from './lib/outbound-block.mjs';

const args = process.argv.slice(2);
const sep = args.indexOf('--');
const flags = sep === -1 ? [] : args.slice(0, sep);
const command = sep === -1 ? args : args.slice(sep + 1);
const unknown = flags.filter((f) => f !== '--lane');
if (unknown.length || !command.length) {
  console.error('usage: node scripts/offline.mjs [--lane] -- <command> [args...]');
  process.exit(2);
}

// Later spreads win: the block (and the lane values) override anything already set in
// the shell, so a stray HTTPS_PROXY or AI_MODE=live cannot undo them.
const env = { ...process.env, ...OUTBOUND_BLOCK_ENV, ...(flags.includes('--lane') ? LANE_ENV : {}) };
const [cmd, ...rest] = command;
const child = spawn(cmd === 'node' ? process.execPath : cmd, rest, { stdio: 'inherit', env });

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => child.kill(sig));
}
child.on('error', (err) => {
  console.error(`offline: could not start ${cmd}: ${err.message}`);
  process.exit(1);
});
// A child ended by a signal: the forwarding handler above is removed first, or it would
// catch the re-raised signal and Node would exit 0 as if the command had succeeded.
// With no listener left, the signal's default action ends this process the same way
// (a shell then reports 130 for SIGINT, 143 for SIGTERM).
child.on('exit', (code, signal) => {
  if (signal) {
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  } else process.exit(code ?? 1);
});
