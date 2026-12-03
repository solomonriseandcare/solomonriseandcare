// In-process background jobs (§12). No cron daemon or queue service: SRCA runs one or
// two small instances, so a timer in each instance plus a Postgres advisory lock is
// enough to make sure only one instance runs a given job.
//
// Jobs are declared in src/jobs/*.js (one file per area, auto-loaded):
//   import { registerJob } from '../jobs.js';
//   registerJob('checkins.generate', { every: 'day', at: '02:00', tz: 'staff' }, async () => { … });
// All of §12: checkins.generate, holidays.refresh, digest.send, invites.expire,
// email_log.prune and milestones.report_due (src/jobs/board.js, the university board);
// since the 2026-12 redesign also notify.entries (src/jobs/email.js) and costs.fetch
// (src/jobs/costs.js); since the final polish also deleted.purge (src/jobs/deleted.js),
// project_updates.send (src/jobs/project-updates.js) and quarterly_report.send
// (src/jobs/quarterly-report.js); since the 2026-12-02 sweep also
// quarterly_report.sweep (src/jobs/quarterly-report.js) and digest.retry
// (src/jobs/email.js).
//
// The full timetable (staff time is the Staff time zone setting, Pacific/Guadalcanal in
// production):
//   every 5 minutes        quarterly_report.sweep  sweep stuck AI drafts
//   every 5 minutes        quarterly_report.send   resume reports still Sending
//   every 15 minutes       notify.entries          "entries to review" email
//   hourly at :00          invites.expire          Activity row for invites that ran out
//   hourly at :30          digest.retry            today's held or failed weekly summary
//   02:00 staff            checkins.generate       the next 60 days of check-ins
//   03:00 UTC              holidays.refresh        public holidays (production only)
//   03:30 UTC              deleted.purge           Recently deleted older than 30 days
//   06:00 UTC              costs.fetch             AWS costs (when switched on)
//   07:00 staff            milestones.report_due   university milestone reminders
//   18:00 staff            project_updates.send    the evening project update emails
//   Mondays 08:00 staff    digest.send             the weekly summary to staff
//   Sundays 04:00 UTC      email_log.prune         email_log older than 180 days
//
// Who calls this file: server.js (startJobs at boot, stopJobs on SIGTERM) and tests
// (loadJobs, runJobNow, runHeldForTests). It writes no table itself; the only database
// work here is the advisory lock (pg_try_advisory_lock / pg_advisory_unlock).
//
// Schedules:
//   { every: 'day',  at: 'HH:MM', tz: 'staff' | 'UTC' | <IANA zone> }
//   { every: 'hour', minute: 0-59 }                       (default minute 0)
//   { every: 'week', day: 'mon'…'sun', at: 'HH:MM', tz }
//   { every: 'minutes', step: 5 | 10 | 15 | 20 | 30 }     (on the UTC clock: :00, :15, …)
// 'staff' means the Staff time zone setting (§9.13), falling back to STAFF_TZ.
// An optional fourth argument { atBoot: async () => boolean } also runs the job once
// shortly after startJobs() when the check says so (e.g. "the holidays table is
// empty"), without delaying the server's start.
//
// Every job must be safe to run twice (e.g. INSERT … ON CONFLICT DO NOTHING): the
// lock prevents overlap, not a rerun after a restart or a manual "run now".
//
// Work that must happen at save time (§12: "when a project or rule is saved, generate
// its check-ins at once") does NOT go through runJobNow. runJobNow skips whenever the
// lock is held: by a scheduled run (held for MIN_LOCK_HOLD_MS after it ends), or by
// another admin's save a moment earlier. A run that started before the save committed
// would not see the new rule either. So the save handler calls the job's idempotent
// service function for that one project directly, after its transaction commits and
// outside the lock; ON CONFLICT (rule_id, due_date) DO NOTHING makes overlapping with
// the nightly run harmless. Keep each job a thin loop over such a function so both
// paths share one implementation.

import { createHash } from 'node:crypto';
import { readdirSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import config from './config.js';
import db from './db.js';
import logger from './logger.js';

const log = logger.child({ component: 'jobs' });
const jobs = new Map();
const timers = new Map();
let started = false;
// Set by stopJobs(), cleared by startJobs(): a run that ends after shutdown began
// releases its lock at once instead of holding it.
let stopping = false;
// Lock holds waiting out MIN_LOCK_HOLD_MS. stopJobs() ends them, so a SIGTERM within
// two minutes of a run does not keep the pool's connection (and so closeDb, and the
// process) waiting until server.js's 10-second force exit.
const holds = new Set();

// Both instances fire at (almost) the same instant. The winner keeps the lock for at
// least this long, so the other instance's attempt, a few seconds late because of
// clock skew or a busy event loop, still finds it taken instead of running a second
// time right after a quick job finished.
const MIN_LOCK_HOLD_MS = 2 * 60 * 1000;
// setTimeout cannot wait longer than ~24.8 days; we also re-plan at least hourly so a
// changed Staff time zone setting takes effect without a restart.
const MAX_SLEEP_MS = 60 * 60 * 1000;

const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
// Steps that divide the hour, so every slot lands on the same minutes each hour.
const MINUTE_STEPS = Object.freeze([5, 10, 15, 20, 30]);

/** 64-bit advisory lock key for a job (stable across instances and deploys). */
export function jobLockKey(name) {
  return createHash('sha256').update(`srca.job:${name}`).digest().readBigInt64BE(0).toString();
}

// "HH:MM" (24-hour) as [hours, minutes]; throws for anything else, so a typo in a
// job's schedule fails at registerJob (boot), not silently at run time.
function parseHHMM(at) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(at ?? '');
  if (!m) throw new Error(`Schedule time must be "HH:MM", got "${at}"`);
  return [Number(m[1]), Number(m[2])];
}

// Throws for a schedule shape the planner does not understand (see the header).
function validateSchedule(s) {
  if (s?.every === 'day') parseHHMM(s.at);
  else if (s?.every === 'week') {
    parseHHMM(s.at);
    if (!(s.day in DAYS)) throw new Error(`Weekly schedule needs day: mon…sun, got "${s.day}"`);
  } else if (s?.every === 'hour') {
    const m = s.minute ?? 0;
    if (!Number.isInteger(m) || m < 0 || m > 59) throw new Error('Hourly schedule minute must be 0-59');
  } else if (s?.every === 'minutes') {
    if (!MINUTE_STEPS.includes(s.step)) throw new Error(`Minutes schedule step must be one of ${MINUTE_STEPS.join(', ')}`);
  } else throw new Error('Schedule "every" must be day, hour, week or minutes');
}

// Wall-clock parts of an instant in a time zone.
function partsIn(tz, date) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return {
    y: Number(p.year),
    mo: Number(p.month),
    d: Number(p.day),
    h: Number(p.hour),
    mi: Number(p.minute),
    s: Number(p.second),
    dow: DAYS[p.weekday.toLowerCase().slice(0, 3)],
  };
}

/**
 * The UTC instant at which the wall clock in `tz` reads y-mo-d h:mi. A local time
 * skipped by a daylight-saving jump resolves to the moment after the jump (so a job
 * at 02:00 on the spring-forward day runs at 03:00 rather than not at all).
 */
function zonedToUtc(tz, y, mo, d, h, mi) {
  const target = Date.UTC(y, mo - 1, d, h, mi);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = partsIn(tz, new Date(guess));
    const seen = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
    if (seen === target) return guess;
    guess += target - seen;
  }
  return guess;
}

/**
 * The IANA zone a schedule means: its own zone, or for 'staff' the Staff time zone
 * setting (checked by building a formatter with it, which throws for a bad zone), else
 * STAFF_TZ. Read at every planning, so a changed setting applies from the next plan.
 */
async function resolveTz(tz) {
  if (tz && tz !== 'staff') return tz;
  try {
    // Imported lazily so jobs.js does not pin the settings module at load time.
    const { getSetting } = await import('./services/settings.js');
    const fromSettings = await getSetting('staff_time_zone');
    if (fromSettings) {
      new Intl.DateTimeFormat('en-US', { timeZone: fromSettings });
      return fromSettings;
    }
  } catch (err) {
    log.warn({ err }, 'could not read the staff time zone setting; using STAFF_TZ');
  }
  return config.staffTz;
}

/**
 * Next run time (ms since epoch) strictly after `now`.
 * @param {object} schedule
 * @param {number} now
 */
export async function nextRunAt(schedule, now = Date.now()) {
  if (schedule.every === 'minutes') {
    // The next UTC multiple of `step` minutes strictly after now.
    const stepMs = schedule.step * 60 * 1000;
    return (Math.floor(now / stepMs) + 1) * stepMs;
  }
  if (schedule.every === 'hour') {
    const minute = schedule.minute ?? 0;
    const d = new Date(now);
    let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), minute);
    if (t <= now) t += 60 * 60 * 1000;
    return t;
  }
  const tz = await resolveTz(schedule.tz);
  const [h, mi] = parseHHMM(schedule.at);
  const today = partsIn(tz, new Date(now));
  // Walk forward day by day (at most 8) in the zone's calendar until a slot is after now.
  for (let add = 0; add <= 8; add++) {
    const day = new Date(Date.UTC(today.y, today.mo - 1, today.d + add));
    const dow = day.getUTCDay();
    if (schedule.every === 'week' && dow !== DAYS[schedule.day]) continue;
    const t = zonedToUtc(tz, day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, mi);
    if (t > now) return t;
  }
  throw new Error('could not compute the next run time');
}

/**
 * Declare a job. Registering the same name twice is an error (it would run twice).
 * @param {string} name e.g. 'checkins.generate'
 * @param {object} schedule see the header comment
 * @param {() => Promise<unknown>} fn
 * @param {{atBoot?: () => Promise<boolean>|boolean}} [options]
 */
export function registerJob(name, schedule, fn, { atBoot } = {}) {
  if (jobs.has(name)) throw new Error(`Job "${name}" is already registered`);
  if (typeof fn !== 'function') throw new Error(`Job "${name}" needs a function`);
  if (atBoot !== undefined && typeof atBoot !== 'function') throw new Error(`Job "${name}": atBoot must be a function`);
  validateSchedule(schedule);
  jobs.set(name, { name, schedule, fn, atBoot, lastRun: null, lastError: null });
  if (started) plan(jobs.get(name));
}

/**
 * Run a job under its advisory lock. Session-level lock on a dedicated pooled
 * connection, because a transaction-level lock would hold a transaction open (and
 * row versions alive) for the whole job.
 * @returns {Promise<{ran: boolean, result?: unknown, error?: Error}>}
 */
async function runLocked(job, { holdMs = 0 } = {}) {
  const key = jobLockKey(job.name);
  const conn = await db.client.acquireConnection();
  const startedAt = Date.now();
  try {
    const { rows } = await conn.query('SELECT pg_try_advisory_lock($1::bigint) AS ok', [key]);
    if (!rows[0].ok) {
      log.info({ job: job.name }, 'job skipped: another instance holds its lock');
      return { ran: false };
    }
    try {
      log.info({ job: job.name }, 'job started');
      const result = await job.fn();
      job.lastRun = new Date();
      job.lastError = null;
      log.info({ job: job.name, ms: Date.now() - startedAt }, 'job finished');
      return { ran: true, result };
    } catch (error) {
      job.lastError = error;
      log.error({ job: job.name, err: error }, 'job failed');
      return { ran: true, error };
    } finally {
      const wait = holdMs - (Date.now() - startedAt);
      if (wait > 0 && !stopping) await holdFor(wait);
      await conn.query('SELECT pg_advisory_unlock($1::bigint)', [key]).catch(() => {});
    }
  } finally {
    await db.client.releaseConnection(conn);
  }
}

/** Wait `ms`, unless stopJobs() ends the wait first. */
function holdFor(ms) {
  return new Promise((resolve) => {
    const hold = { resolve, timer: null };
    hold.timer = setTimeout(() => {
      holds.delete(hold);
      resolve();
    }, ms);
    hold.timer.unref?.();
    holds.add(hold);
  });
}

/**
 * Tests only: run a job the way the scheduler does, holding its lock for `holdMs`
 * after it ends (the scheduler never starts under NODE_ENV=test).
 * @param {string} name
 * @param {number} [holdMs]
 */
export function runHeldForTests(name, holdMs = MIN_LOCK_HOLD_MS) {
  const job = jobs.get(name);
  if (!job) throw new Error(`Unknown job "${name}"`);
  return runLocked(job, { holdMs });
}

/**
 * Run a whole job now (only tests call it today; there is no admin "run now" button).
 * Respects the lock and returns { ran:false } without waiting if it is held (a run is in
 * progress or just finished), so it is not the save-time path: see the header comment.
 * Throws if the job itself throws, so callers and tests see the failure.
 * @param {string} name
 * @returns {Promise<{ran: boolean, result?: unknown}>}
 */
export async function runJobNow(name) {
  const job = jobs.get(name);
  if (!job) throw new Error(`Unknown job "${name}"`);
  const out = await runLocked(job);
  if (out.error) throw out.error;
  return out;
}

// `after` is the slot just handled, so a timer that fires a millisecond early can
// never schedule the same slot again.
// One timer per job: it sleeps until the next slot (or at most an hour, then plans
// again without running), runs the job under its lock with the minimum hold, then plans
// the next slot. A job that runs long delays its own next slot on this instance (the
// timer is only set after the run ends); the other instance finds the lock held.
function plan(job, after = 0) {
  clearTimeout(timers.get(job.name));
  nextRunAt(job.schedule, Math.max(Date.now(), after))
    .then((at) => {
      if (!started) return;
      const delta = at - Date.now();
      const due = delta <= MAX_SLEEP_MS;
      const wait = Math.min(Math.max(delta, 0), MAX_SLEEP_MS);
      const t = setTimeout(async () => {
        if (due) await runLocked(job, { holdMs: MIN_LOCK_HOLD_MS }).catch((err) => log.error({ err, job: job.name }, 'job runner error'));
        if (started) plan(job, due ? at : 0);
      }, wait);
      t.unref?.();
      timers.set(job.name, t);
    })
    .catch((err) => log.error({ err, job: job.name }, 'could not schedule job'));
}

/**
 * Import every src/jobs/*.js so their registerJob calls run. Idempotent. Tests call it
 * (instead of startJobs) to use runJobNow without starting timers.
 */
export async function loadJobs() {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'jobs');
  if (!existsSync(dir)) return [...jobs.keys()];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.js')).sort()) {
    await import(pathToFileURL(path.join(dir, file)).href);
  }
  return [...jobs.keys()];
}

/**
 * Load and schedule every job. Called once by server.js after the app is built.
 * Never starts under NODE_ENV=test: tests must be deterministic and call runJobNow.
 */
export async function startJobs() {
  if (config.isTest || started) return;
  await loadJobs();
  started = true;
  stopping = false;
  for (const job of jobs.values()) plan(job);
  for (const job of jobs.values()) if (job.atBoot) runAtBoot(job);
  log.info({ jobs: [...jobs.keys()] }, 'jobs scheduled');
}

// Not awaited: the server listens while it runs. Under the same lock and hold as a
// scheduled run, so two instances booting together run it once; the check itself is
// repeated by whichever instance comes second and then finds nothing to do.
function runAtBoot(job) {
  Promise.resolve()
    .then(() => job.atBoot())
    .then((needed) => {
      if (!needed || !started) return null;
      log.info({ job: job.name }, 'running job once at start-up');
      return runLocked(job, { holdMs: MIN_LOCK_HOLD_MS });
    })
    .catch((err) => log.error({ err, job: job.name }, 'start-up job check failed'));
}

/**
 * Stop all timers and end every lock hold (graceful shutdown): a held lock is then
 * released and its connection returned to the pool, so closeDb() can finish. A job
 * still running keeps going until it ends (server.js's force exit bounds it).
 */
export function stopJobs() {
  started = false;
  stopping = true;
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  for (const hold of holds) {
    clearTimeout(hold.timer);
    hold.resolve();
  }
  holds.clear();
}

/** Registered jobs with their schedules and last outcome (only tests read it today; no admin screen does). */
export function listJobs() {
  return [...jobs.values()].map(({ name, schedule, lastRun, lastError }) => ({
    name,
    schedule,
    lastRun,
    lastError: lastError ? String(lastError.message ?? lastError) : null,
  }));
}
