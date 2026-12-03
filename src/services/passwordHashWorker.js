// Runs inside a worker thread started by services/passwordHash.js: one bcrypt hash or
// compare per message, synchronously, so the CPU time is spent here and never on the
// thread that answers web requests.
//
// Message in:  { id, op: 'hash', password, cost } or { id, op: 'compare', password, hash }
// Message out: { id, result } (the hash string, or true/false) or { id, error } (text).
// Errors are sent back as text rather than thrown, so one bad input never kills the thread.

import { parentPort } from 'node:worker_threads';
import bcrypt from 'bcryptjs';

// The reply echoes the job's id, so the pool pairs it with that job only.
parentPort.on('message', ({ id, op, password, hash, cost }) => {
  try {
    const result = op === 'hash' ? bcrypt.hashSync(String(password), cost) : bcrypt.compareSync(String(password), String(hash));
    parentPort.postMessage({ id, result });
  } catch (err) {
    parentPort.postMessage({ id, error: String(err?.message ?? err) });
  }
});
