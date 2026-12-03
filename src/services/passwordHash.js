// bcrypt off the event loop (§15 cost 12; hardening sweep AUTH-3 / D2).
//
// bcryptjs is plain JavaScript. Its "async" API only cuts each hash into slices that
// still run on the main thread, so a burst of 25-30 failed sign-ins (each one, wrong
// email or not, pays a cost-12 compare of about 0.25-0.5 s) stalled every request on
// the instance, the load balancer's health check included, for several seconds.
//
// Here every hash and compare runs in a small pool of worker threads, so the main
// thread keeps answering pages while passwords are checked. The pool is a concurrency
// gate as well: at most POOL_SIZE checks run at once and QUEUE_LIMIT wait; anything
// beyond that is refused at once with code 'busy' (the caller answers 503 "try again in
// a moment") instead of piling up memory and seconds of queueing. Hashes are unchanged
// ($2a/$2b from bcryptjs), so no stored password needs rehashing.
//
//   import { hash, compare } from './passwordHash.js';
//   const stored = await hash('a long passphrase', 12);
//   const ok = await compare('a long passphrase', stored);

import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import bcrypt from 'bcryptjs';

const WORKER_URL = new URL('./passwordHashWorker.js', import.meta.url);

/**
 * Worker threads: one per spare core, at most two. The production t4g.small has two
 * vCPUs, so it gets one hashing thread and the main thread keeps the other core.
 */
export const POOL_SIZE = Math.max(1, Math.min(2, availableParallelism() - 1));
/** Checks allowed to wait for a free thread before new ones are refused as busy. */
export const QUEUE_LIMIT = 32;

const workers = new Set();
const idle = [];
const queue = [];
// Set if a worker thread cannot be started at all (it would fail on every sign-in):
// checks then run on the main thread, as they did before, rather than not at all.
let inline = false;

/** A job's work done with bcryptjs's own async API on this thread (the fallback). */
function runInline({ msg, resolve, reject }) {
  const work = msg.op === 'hash' ? bcrypt.hash(msg.password, msg.cost) : bcrypt.compare(msg.password, msg.hash);
  work.then(resolve, reject);
}

function busyError() {
  const err = new Error('Too many password checks at once.');
  err.code = 'busy';
  return err;
}

function start() {
  // execArgv: [] so the thread does not inherit flags meant for the main script
  // (--input-type, --watch), which would stop it from starting.
  const worker = new Worker(WORKER_URL, { execArgv: [] });
  worker.job = null;
  worker.done = 0;
  // An idle worker must not keep the process alive (scripts and tests exit when done);
  // run() refs it while a job is in flight.
  worker.unref();
  worker.on('message', (msg) => {
    // Only the reply to this worker's current job counts: under `node --watch` (npm run
    // dev, dev:lane) Node also posts {"watch:import": [...]} from every new worker, and
    // taking one of those as a reply resolved a job with undefined (a 500 on an invite,
    // a wrong password accepted, a worker idle twice). Early verification finding 1.
    if (!msg || typeof msg !== 'object' || worker.job == null || msg.id !== worker.job.id) return;
    if (!Object.hasOwn(msg, 'result') && !Object.hasOwn(msg, 'error')) return;
    const { job } = worker;
    worker.job = null;
    worker.done += 1;
    worker.unref();
    if (job) {
      if (msg?.error) job.reject(new Error(msg.error));
      else job.resolve(msg?.result);
    }
    next(worker);
  });
  const lost = (err) => {
    if (!workers.delete(worker)) return;
    const i = idle.indexOf(worker);
    if (i >= 0) idle.splice(i, 1);
    if (!worker.done && !inline) {
      inline = true;
      process.emitWarning(`Password hashing worker could not start (${err?.message}); hashing on the main thread instead.`);
    }
    // The job it held runs again, on a new thread or (fallback) here; a job that has
    // already taken a thread down once is refused rather than retried for ever.
    const { job } = worker;
    worker.job = null;
    if (job && (job.retried || worker.done)) job.reject(err);
    else if (job) queue.unshift({ ...job, retried: true });
    pump();
  };
  worker.on('error', lost);
  worker.on('exit', (code) => lost(new Error(`password worker stopped (exit code ${code})`)));
  workers.add(worker);
  return worker;
}

let lastJobId = 0;

function run(worker, job) {
  job.id ??= ++lastJobId;
  worker.job = job;
  worker.ref();
  worker.postMessage({ ...job.msg, id: job.id });
}

function next(worker) {
  const job = queue.shift();
  if (job) run(worker, job);
  else idle.push(worker);
}

function pump() {
  if (inline) {
    while (queue.length) runInline(queue.shift());
    return;
  }
  while (queue.length) {
    const worker = idle.pop() ?? (workers.size < POOL_SIZE ? start() : null);
    if (!worker) return;
    run(worker, queue.shift());
  }
}

function submit(msg) {
  return new Promise((resolve, reject) => {
    if (queue.length >= QUEUE_LIMIT) return reject(busyError());
    queue.push({ msg, resolve, reject });
    pump();
  });
}

/**
 * bcrypt hash of a password, computed on a worker thread.
 * @param {string} password
 * @param {number} cost bcrypt work factor
 * @returns {Promise<string>}
 */
export async function hash(password, cost) {
  const out = await submit({ op: 'hash', password: String(password), cost });
  // A stray value must never be stored as a password hash.
  if (typeof out !== 'string' || out.length !== 60 || !out.startsWith('$2')) throw new Error('Password hashing gave no hash.');
  return out;
}

/**
 * Compare a password with a bcrypt hash on a worker thread.
 * @returns {Promise<boolean>} rejects with err.code 'busy' when the pool is full
 */
export async function compare(password, stored) {
  // Only a real `true` accepts a password (a stray value never does).
  return (await submit({ op: 'compare', password: String(password), hash: String(stored) })) === true;
}

/** Threads started and checks waiting (tests and diagnostics). */
export function poolStats() {
  return { workers: workers.size, busy: workers.size - idle.length, queued: queue.length };
}
