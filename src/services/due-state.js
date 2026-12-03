// One rule for "late" (R22, F9): a check-in date is late when it is before today in
// the staff time zone, due when it is today, upcoming after. The admin's lists, the
// services and the field app's bootstrap all use dueState, so the phone's "Late" and
// the admin's words agree ("Late" everywhere; "Due now" only for due today).
//
// Days are 'YYYY-MM-DD' calendar days. A Date (a timestamptz) is first read as its day
// on the staff clock, so 23:30 in Honiara is still that day even though it is the
// next day's 12:30 UTC.
//
// The staff clock is the staff_time_zone setting (Settings), else STAFF_TZ from the
// environment (config.staffTz; Pacific/Guadalcanal in production). Callers that only
// have the environment's value use the sync functions; staffToday reads the setting.
// Callers: services/checkins.js (askedNow, the project page's "What workers are asked
// now"), the field API and its bootstrap (routes/api/field.js, services/sync.js), and
// other services that need the staff day (media, documents, the quarterly report and
// its AI draft). No tables except settings (read). Note that checkins.js has its own
// staffToday, which asks the database (srca_today()) and returns a bare string.

import config from '../config.js';
import { dayIn } from './holidays.js';
import { getSetting } from './settings.js';

export const DUE_STATES = Object.freeze(['late', 'due', 'upcoming']);

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A calendar day 'YYYY-MM-DD' from a day string or an instant read in `tz`.
 * @param {string|Date} value
 * @param {string} tz IANA time zone
 */
export function toStaffDay(value, tz = config.staffTz) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new TypeError('Not a valid date');
    return dayIn(tz, value);
  }
  if (typeof value === 'string' && ISO_DAY.test(value)) return value;
  // An ISO instant (a timestamptz as JSON); never a locale string such as 02/12/2026.
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return dayIn(tz, d);
  }
  throw new TypeError(`Not a calendar day: "${value}"`);
}

/**
 * Today on the staff clock, from the given time zone (sync; default STAFF_TZ).
 * @param {string} [tz]
 * @param {Date} [now]
 */
export function todayIn(tz = config.staffTz, now = new Date()) {
  return dayIn(tz, now);
}

/**
 * Today on the staff clock, using the staff_time_zone setting (which wins over
 * STAFF_TZ, §9.13).
 * @param {{now?: Date, trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<{today: string, tz: string}>}
 */
export async function staffToday({ now = new Date(), trx } = {}) {
  // A failed settings read falls back to the environment's zone rather than failing
  // the page: a day computed in the configured zone is still right in production.
  const tz = await getSetting('staff_time_zone', trx ? { trx } : undefined).catch(() => config.staffTz);
  return { today: dayIn(tz, now), tz };
}

/**
 * late | due | upcoming for a due date against today (both on the staff clock).
 * @param {string|Date} date the due date ('YYYY-MM-DD', or an instant read in tz)
 * @param {string|Date} [today] today's staff day (default: today in tz)
 * @param {{tz?: string}} [opts] the staff time zone for any Date given
 * @returns {'late'|'due'|'upcoming'}
 */
export function dueState(date, today, { tz = config.staffTz } = {}) {
  // 'YYYY-MM-DD' strings compare correctly as text, so no Date maths is needed.
  const day = toStaffDay(date, tz);
  const now = today === undefined ? todayIn(tz) : toStaffDay(today, tz);
  if (day < now) return 'late';
  if (day === now) return 'due';
  return 'upcoming';
}

/** Whether a due date is late (before today on the staff clock). */
export function isLate(date, today, opts) {
  return dueState(date, today, opts) === 'late';
}
