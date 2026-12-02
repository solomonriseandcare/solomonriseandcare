// Runs inside a worker thread started by services/passwordHash.js: one bcrypt hash or
// compare per message, synchronously, so the CPU time is spent here and never on the
// thread that answers web requests.

import { parentPort } from 'node:worker_threads';
import bcrypt from 'bcryptjs';

parentPort.on('message', ({ op, password, hash, cost }) => {
  try {
    const result = op === 'hash' ? bcrypt.hashSync(String(password), cost) : bcrypt.compareSync(String(password), String(hash));
    parentPort.postMessage({ result });
  } catch (err) {
    parentPort.postMessage({ error: String(err?.message ?? err) });
  }
});
