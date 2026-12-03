#!/usr/bin/env node
// Run a command with the outbound block (house rule 13; scripts/lib/outbound-block.mjs).
//
//   node scripts/offline.mjs -- node --test "tests/api/**/*.test.js"   (npm test)
//   node scripts/offline.mjs --lane -- node --watch server.js           (npm run dev:lane)
//
// --lane adds AI_MODE=mock, EMAIL_MODE=log, HOLIDAYS_FETCH=off and COST_EXPLORER=off,
// which win over .env (src/config.js never overwrites a variable that is already set).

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
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
