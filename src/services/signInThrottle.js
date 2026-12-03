// Sign-in failure counters that a stranger cannot turn against the account's owner
// (hardening sweep AUTH-2 / SB-1).
//
// The §15 lock used to be account-wide: five wrong passwords from anywhere locked the
// account for 15 minutes, and while it was locked even the owner's right password was
// refused, from any address, and so was a signed-in admin's MFA re-check. Anyone who
// knew a staff email could keep that person locked out with five requests every 15
// minutes. Now:
//
//   passwords   counted per account AND client address (ipKeyGenerator, so an IPv6
//               home network is one client). Five wrong passwords lock that account for
//               that address only, for 15 minutes, doubling with each new lock from the
//               same address (15, 30, 60 minutes … at most 24 hours) until a day passes
//               without one. The owner on any other connection is never refused.
//   codes       wrong sign-in codes and recovery codes keep the account-wide lock in the
//               database (services/users.js startAttempt). Reaching the code step takes
//               the right password, so a stranger cannot add to that count.
//   re-checks   a signed-in person confirming their code again (requireRecentMfa) is
//               counted per session: five wrong codes end that session. Nothing anyone
//               else does can block it.
//
// Counts live in memory, one store per app instance, like the rate limiters in
// middleware/rateLimits.js: with the one or two instances SRCA runs, a client could get
// at most double the budget. Unlock now (Team, final polish R27) clears this instance's
// counts for an account (clearAccount); another instance's lapse on their own. Each try is claimed synchronously before the secret is
// checked (claim), so parallel requests cannot all slip in under the limit.

import { ipKeyGenerator } from 'express-rate-limit';

export const MAX_FAILURES = 5;
export const BASE_LOCK_MS = 15 * 60 * 1000;
export const MAX_LOCK_MS = 24 * 60 * 60 * 1000;
/** How long a lock level, or a run of failures short of a lock, is remembered. */
const MEMORY_MS = 24 * 60 * 60 * 1000;
/** Oldest entries are dropped beyond this many (memory bound against address spraying). */
const MAX_ENTRIES = 20_000;

let now = () => Date.now();
/** key → { failures, lockedUntil, lockedAt, lastLockEnd, level, touched } */
const entries = new Map();

/** The password counter's key: this account from this client address. */
export function passwordKey(userId, req) {
  return `pw:${userId}|${ipKeyGenerator(req?.ip ?? '')}`;
}

/** The MFA re-check counter's key: this session. */
export function recheckKey(req) {
  return `recheck:${req.sessionID}`;
}

function lockMs(level) {
  return Math.min(BASE_LOCK_MS * 2 ** level, MAX_LOCK_MS);
}

function read(key) {
  const e = entries.get(key);
  if (!e) return null;
  const t = now();
  if (e.lockedUntil && e.lockedUntil <= t) {
    // The lock ran out: the next try starts a new run at one.
    e.failures = 0;
    e.lockedUntil = 0;
  }
  // A day without a new lock forgets the escalation; a day without a try forgets a
  // run of failures that never reached the limit.
  if (e.lastLockEnd && t - e.lastLockEnd > MEMORY_MS) {
    e.level = 0;
    e.lastLockEnd = 0;
  }
  if (!e.lockedUntil && t - e.touched > MEMORY_MS) e.failures = 0;
  if (!e.failures && !e.lockedUntil && !e.level) {
    entries.delete(key);
    return null;
  }
  return e;
}

function write(key, e) {
  // Re-inserting moves the key to the end, so the Map stays in least-recently-used order.
  entries.delete(key);
  entries.set(key, e);
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
}

/**
 * Claim one try before checking the secret.
 * @returns {{allowed: boolean, lastTry: boolean, lockedAt: number|null}} allowed false →
 *   locked (do not check the secret); lastTry → this try set the lock
 */
export function claim(key) {
  const e = read(key) ?? { failures: 0, lockedUntil: 0, lockedAt: 0, lastLockEnd: 0, level: 0, touched: 0 };
  if (e.lockedUntil) return { allowed: false, lastTry: false, lockedAt: null };
  const t = now();
  e.failures += 1;
  e.touched = t;
  let lastTry = false;
  if (e.failures >= MAX_FAILURES) {
    e.lockedUntil = t + lockMs(e.level);
    e.lockedAt = t;
    e.lastLockEnd = e.lockedUntil;
    e.level += 1;
    lastTry = true;
  }
  write(key, e);
  return { allowed: true, lastTry, lockedAt: lastTry ? e.lockedAt : null };
}

/** A try that turned out right gives its slot back, and lifts the lock if it was the one that set it. */
export function refund(key, attempt) {
  const e = read(key);
  if (!e) return;
  e.failures = Math.max(e.failures - 1, 0);
  if (attempt?.lastTry && e.lockedAt === attempt.lockedAt && e.lockedUntil) {
    e.lockedUntil = 0;
    e.lastLockEnd = 0;
    e.level = Math.max(e.level - 1, 0);
  }
  write(key, e);
  read(key); // drops the entry when nothing is left in it
}

/** Forget the counter (a completed sign-in, a passed re-check, an ended session). */
export function clear(key) {
  entries.delete(key);
}

const accountPrefix = (userId) => `pw:${userId}|`;

/**
 * How many addresses this instance holds a password lock for, for this account (the
 * Team person panel and Unlock now; final polish R27).
 */
export function lockedAddresses(userId) {
  const prefix = accountPrefix(userId);
  let n = 0;
  for (const key of [...entries.keys()]) if (key.startsWith(prefix) && read(key)?.lockedUntil) n += 1;
  return n;
}

/**
 * Unlock now (final polish R27): forget every per-address password count and lock this
 * instance holds for the account. A lock held by another instance's memory cannot be
 * reached from here; it lapses on its own (at most its lock time).
 * @returns {number} how many address locks were lifted here
 */
export function clearAccount(userId) {
  const prefix = accountPrefix(userId);
  let lifted = 0;
  for (const key of [...entries.keys()]) {
    if (!key.startsWith(prefix)) continue;
    if (read(key)?.lockedUntil) lifted += 1;
    entries.delete(key);
  }
  return lifted;
}

/** When the lock on this key ends (ms since epoch), or null when it is not locked. */
export function lockedUntil(key) {
  return read(key)?.lockedUntil || null;
}

/** Tests only: forget every count and go back to the real clock. */
export function resetSignInThrottle() {
  entries.clear();
  now = () => Date.now();
}

/** Tests only: read time from `clock` (e.g. to step past a lock) without forgetting counts. */
export function setSignInThrottleClock(clock) {
  now = clock;
}
