// Solomon Islands public holidays and business days (§9.4, §9.13, §12, §14).
//
// SRCA promises inquirers a reply within a number of *business* days (Settings →
// Inquiry response limit, 5 by default). Business days are the Settings "Business
// days" weekdays, read in the staff time zone (Solomon Islands time), minus the
// Solomon Islands' public holidays (final polish R35, call 25: SRCA works in the
// Solomon Islands; before, US holidays were skipped). The holidays come from an
// external API once a day (refreshHolidays, job holidays.refresh) and are read from the
// `holidays` table, never from the API during a request. The table's key includes the
// country, and every read filters on HOLIDAY_COUNTRY, so US rows stored before the
// switch are kept and simply no longer read (no schema change).
//
// Failure handling (§14): a refresh that fails keeps whatever is stored, and a
// calendar that cannot read the table counts weekends only. Business-day answers
// therefore never wait on, or fail because of, the outside world; at worst a holiday
// is counted as a working day, which flags an inquiry a day early, never late.
//
// Dates are 'YYYY-MM-DD' calendar days (the form `date` columns arrive in, see
// src/db.js); a Date is first read as its day on the staff clock. Day arithmetic runs
// on whole-day numbers in UTC, where a calendar day has no daylight-saving gaps.
//
// Who calls it:
//   * src/jobs/holidays.js: refreshHolidays() once a day at 03:00 UTC, and at start-up
//     when no Solomon Islands holiday is stored yet (holidaysMissing()). Gated by
//     HOLIDAYS_FETCH, on in production only, so tests never reach the internet.
//   * src/services/crm.js (getBusinessCalendar: Inquiries' "Late" flag, due dates and
//     reply times) and crm-model.js and dashboard.js (responseOverdueCutoff: the late
//     count in SQL).
//   * src/services/activity.js, board.js, insights.js, due-state.js and pageViews.js:
//     the plain time-zone helpers dayIn() and startOfDayIn().
//
// Table: holidays (date, country_code, name; primary key (date, country_code)). Written
// only by storeYear() here and by an admin adding a day on the Data screen; never
// deleted by the refresh.
//
// Outside service: Nager.Date's free public holidays API (nagerholidays.com v4, with the
// older date.nager.at v3 as a fallback). No key, no personal data sent: the request is
// only the country code and the year.

import config from '../config.js';
import db from '../db.js';
import logger from '../logger.js';
import { getSetting } from './settings.js';

const log = logger.child({ component: 'holidays' });

/** The country whose public holidays are skipped: the Solomon Islands (final polish R35). */
export const HOLIDAY_COUNTRY = 'SB';
export const HOLIDAYS_API = 'https://nagerholidays.com/api/v4/Holidays';
export const HOLIDAYS_LEGACY_API = 'https://date.nager.at/api/v3/PublicHolidays';
/** §14: one slow answer must not hold the job (and a pooled connection) for long. */
export const FETCH_TIMEOUT_MS = 5_000;
// A year's answer is a few kilobytes. Anything far larger is not the API we know, and
// parsing it would only cost memory.
const MAX_BODY_CHARS = 512 * 1024;
const MAX_PER_YEAR = 100;
// The table changes once a day at most, so a list page or a loop asking for the
// calendar many times reads it once. Kept short so a day an admin adds on the Data
// screen counts within a minute on every instance; the instance that ran a refresh
// clears its copy at once.
const HOLIDAY_CACHE_MS = 60 * 1000;
// After a failed read, try again soon rather than counting weekends only for ten minutes.
const FAILED_READ_RETRY_MS = 30 * 1000;
const DAY_MS = 86_400_000;
// Longest walk any business-day loop may take. Settings always keep at least one
// business weekday, so a real calendar never gets near it; reaching it means the
// calendar itself is broken (every day a holiday), which must fail loudly.
const MAX_WALK_DAYS = 3_660;

// ---------------------------------------------------------------------------------
// Calendar days

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 'YYYY-MM-DD' → whole days since 1970-01-01, or null when it is not a real day. */
function dayNumberOf(iso) {
  const m = ISO_DAY.exec(iso);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return ms / DAY_MS;
}

const isoOf = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
// 1970-01-01 was a Thursday (ISO weekday 4); ISO numbers Monday 1 … Sunday 7, the
// numbering the business_days setting stores.
const isoWeekdayOf = (n) => ((((n + 3) % 7) + 7) % 7) + 1;

// Building a formatter costs far more than using one, and the CRM reads the staff day
// of every row it lists, so one is kept per zone.
const formatters = new Map();
/**
 * The wall-clock reading of an instant in a time zone, as numbers:
 * { y, mo, d, h, mi, s }. Uses Intl (the zone database built into Node), so it follows
 * the zone's real offset on that date. hourCycle 'h23' makes midnight 0, not 24.
 */
function wallClock(tz, instant) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(instant).map((x) => [x.type, Number(x.value)]));
  return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}

/** The calendar day an instant falls on in `tz`. */
export function dayIn(tz, instant) {
  const p = wallClock(tz, instant);
  return `${String(p.y).padStart(4, '0')}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/**
 * The first instant of a calendar day in `tz`. Where a daylight-saving jump skips
 * midnight, that is the moment after the jump, so "submitted before the start of day
 * X" still means exactly "submitted on a staff day before X".
 */
export function startOfDayIn(tz, iso) {
  const n = dayNumberOf(iso);
  if (n === null) throw new TypeError(`Not a calendar day: "${iso}"`);
  // Solve "which instant reads as 00:00 on this day in tz?" by correction: start from
  // UTC midnight, see what the zone's clock says then, move by the difference, repeat.
  // One step is enough for a fixed offset (Pacific/Guadalcanal is always UTC+11); the
  // extra rounds settle a daylight-saving change.
  const target = n * DAY_MS;
  let guess = target;
  for (let i = 0; i < 4; i++) {
    const p = wallClock(tz, new Date(guess));
    const seen = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
    if (seen === target) return new Date(guess);
    guess += target - seen;
  }
  return new Date(guess);
}

// ---------------------------------------------------------------------------------
// The business-day calendar

/**
 * @typedef {object} BusinessCalendar
 * @property {string} tz                       staff time zone
 * @property {number[]} businessDays           ISO weekdays (Mon 1 … Sun 7)
 * @property {number} holidayCount             holidays known to this calendar
 * @property {'holidays'|'weekends_only'} basis 'weekends_only' when no holiday could be read
 * @property {(value: string|Date) => string} dayOf
 * @property {(now?: Date) => string} today
 * @property {(value: string|Date) => boolean} isBusinessDay
 * @property {(value: string|Date, n: number) => string} addBusinessDays
 * @property {(from: string|Date, to: string|Date) => number} businessDaysBetween
 * @property {(submittedAt: string|Date, days: number) => string} responseDueDate
 * @property {(submittedAt: string|Date, days: number, now?: Date) => boolean} isResponseOverdue
 * @property {(days: number, now?: Date) => {lastOverdueDay: string, submittedBefore: Date}} responseOverdueCutoff
 */

/**
 * A calendar from explicit rules. getBusinessCalendar() builds the live one; tests
 * and loops over many rows use this object's synchronous methods directly.
 * @param {{tz?: string, businessDays?: number[], holidays?: Iterable<string>, basis?: 'holidays'|'weekends_only'}} [rules]
 * @returns {BusinessCalendar}
 */
export function makeCalendar({ tz = config.staffTz, businessDays = [1, 2, 3, 4, 5], holidays = [], basis } = {}) {
  new Intl.DateTimeFormat('en-US', { timeZone: tz }); // throws RangeError on an unknown zone
  const weekdays = new Set(businessDays.map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7));
  if (!weekdays.size) throw new RangeError('A business calendar needs at least one business day');
  const off = new Set();
  for (const h of holidays) {
    const n = dayNumberOf(String(h));
    if (n !== null) off.add(n);
  }

  // Any input to a whole-day number: a Date is first read on the staff clock (an inquiry
  // sent at 23:30 Honiara time is that Honiara day, not the next UTC one); a string must
  // already be a real 'YYYY-MM-DD'.
  const toDay = (value) => {
    if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) throw new TypeError('Invalid date');
      return dayNumberOf(dayIn(tz, value));
    }
    const n = dayNumberOf(String(value));
    if (n === null) throw new TypeError(`Expected a 'YYYY-MM-DD' day or a Date, got "${value}"`);
    return n;
  };
  // A business day: one of the chosen weekdays and not a stored public holiday.
  const open = (n) => weekdays.has(isoWeekdayOf(n)) && !off.has(n);

  /** The n-th business day after (n > 0) or before (n < 0) day `start`; n = 0 is `start`. */
  const step = (start, n) => {
    if (!Number.isInteger(n)) throw new TypeError(`Business days must be a whole number, got ${n}`);
    const dir = Math.sign(n);
    let left = Math.abs(n);
    let day = start;
    for (let walked = 0; left > 0; walked++) {
      if (walked > MAX_WALK_DAYS + Math.abs(n) * 7) throw new RangeError('No business days found: check the business days setting and holidays');
      day += dir;
      if (open(day)) left -= 1;
    }
    return day;
  };

  /** Business days in (a, b]: how many working days have to pass to get from a to b. */
  const between = (a, b) => {
    const sign = b >= a ? 1 : -1;
    const [lo, hi] = sign === 1 ? [a, b] : [b, a];
    let count = 0;
    for (let n = lo + 1; n <= hi; n++) if (open(n)) count += 1;
    return sign * count;
  };

  const dueDay = (submittedAt, days) => step(toDay(submittedAt), days);

  return Object.freeze({
    tz,
    businessDays: [...weekdays].sort((x, y) => x - y),
    holidayCount: off.size,
    basis: basis ?? (off.size ? 'holidays' : 'weekends_only'),
    dayOf: (value) => isoOf(toDay(value)),
    today: (now = new Date()) => dayIn(tz, now),
    isBusinessDay: (value) => open(toDay(value)),
    addBusinessDays: (value, n) => isoOf(step(toDay(value), n)),
    businessDaysBetween: (from, to) => between(toDay(from), toDay(to)),
    // §9.4 "no staff response after 5 business days": a reply is due by the end of the
    // n-th business day after the staff day it arrived (one sent on a Saturday counts
    // from the Saturday, so its first business day is Monday), and it is overdue from
    // the next day on, weekend or not, until somebody responds.
    responseDueDate: (submittedAt, days) => isoOf(dueDay(submittedAt, days)),
    isResponseOverdue: (submittedAt, days, now = new Date()) => toDay(dayIn(tz, now)) > dueDay(submittedAt, days),
    // The same rule as one cut-off instant, so SQL can select overdue inquiries with
    // `submitted_at < ?` on its index instead of testing each row in JS. Due dates only
    // grow as the arrival day grows, so the overdue arrival days are exactly the days
    // up to the last one whose due date is before today.
    //
    // Worked example (limit 5, Monday to Friday, no holidays), today Wednesday 10th:
    // an inquiry from Tuesday 2nd is due Tuesday 9th, which is before today, so it is
    // overdue; one from Wednesday 3rd is due Wednesday 10th (today), so it is not yet.
    // The walk starts at yesterday and steps back until it finds the latest arrival day
    // whose due day is before today (here the 2nd); everything submitted before the
    // start of the next day (the 3rd, 00:00 staff time) is overdue.
    responseOverdueCutoff: (days, now = new Date()) => {
      const today = toDay(dayIn(tz, now));
      let day = today - 1;
      for (let walked = 0; step(day, days) >= today; walked++) {
        if (walked > MAX_WALK_DAYS) throw new RangeError('No business days found: check the business days setting and holidays');
        day -= 1;
      }
      return { lastOverdueDay: isoOf(day), submittedBefore: startOfDayIn(tz, isoOf(day + 1)) };
    },
  });
}

// This instance's copy of the stored holidays, for at most a minute (see
// HOLIDAY_CACHE_MS). Only holiday dates are cached; settings are read fresh each time.
let holidayCache = null; // { dates: string[], ok: boolean, expiresAt }

/** Forget this instance's copy of the holidays table (after a refresh, and in tests). */
export function clearHolidayCache() {
  holidayCache = null;
}

/**
 * The Solomon Islands holiday dates from the table (cached). Never throws: a failed read
 * gives an empty list marked ok: false, so the calendar counts weekends only and says so
 * (basis 'weekends_only'), and the read is tried again after 30 seconds.
 */
async function storedHolidayDates() {
  if (holidayCache && holidayCache.expiresAt > Date.now()) return holidayCache;
  try {
    const rows = await db('holidays').where({ country_code: HOLIDAY_COUNTRY }).select(db.raw('date::text as date'));
    holidayCache = { dates: rows.map((r) => r.date), ok: true, expiresAt: Date.now() + HOLIDAY_CACHE_MS };
  } catch (err) {
    // §14: never block on holidays. Counting weekends only is the documented fallback.
    log.warn({ err }, 'holidays: could not read stored holidays; counting weekends only');
    holidayCache = { dates: [], ok: false, expiresAt: Date.now() + FAILED_READ_RETRY_MS };
  }
  return holidayCache;
}

/**
 * The live calendar: Settings → Staff time zone and Business days (§9.13), and the
 * stored Solomon Islands public holidays. Settings are re-read on every call (settings.js caches
 * them for seconds), so a changed setting applies at once.
 * @returns {Promise<BusinessCalendar>}
 */
export async function getBusinessCalendar() {
  const [tz, businessDays, stored] = await Promise.all([getSetting('staff_time_zone'), getSetting('business_days'), storedHolidayDates()]);
  return makeCalendar({ tz, businessDays, holidays: stored.dates, basis: stored.ok && stored.dates.length ? 'holidays' : 'weekends_only' });
}

/** Settings → Inquiry response limit (§9.13), in business days. */
export const responseLimitDays = () => getSetting('inquiry_response_business_days');

/**
 * Is this day (or the staff day of this instant) a business day?
 * @param {string|Date} value
 * @param {{calendar?: BusinessCalendar}} [opts] pass a calendar when calling in a loop
 */
export async function isBusinessDay(value, { calendar } = {}) {
  return (calendar ?? (await getBusinessCalendar())).isBusinessDay(value);
}

/**
 * The n-th business day after (or, for negative n, before) a day. n = 0 is the day itself.
 * @param {string|Date} value
 * @param {number} n
 * @param {{calendar?: BusinessCalendar}} [opts]
 * @returns {Promise<string>} 'YYYY-MM-DD'
 */
export async function addBusinessDays(value, n, { calendar } = {}) {
  return (calendar ?? (await getBusinessCalendar())).addBusinessDays(value, n);
}

/**
 * Business days after `from` up to and including `to` (negative when `to` is earlier).
 * Same staff day → 0; Friday → Monday → 1. With instants, this is "how many business
 * days did the first reply take" for the reply-time figures (insights.js).
 * @param {string|Date} from
 * @param {string|Date} to
 * @param {{calendar?: BusinessCalendar}} [opts]
 */
export async function businessDaysBetween(from, to, { calendar } = {}) {
  return (calendar ?? (await getBusinessCalendar())).businessDaysBetween(from, to);
}

/**
 * The last staff day a reply to an inquiry is on time (§9.4).
 * @param {string|Date} submittedAt
 * @param {{calendar?: BusinessCalendar, days?: number}} [opts] days default: the setting
 */
export async function responseDueDate(submittedAt, { calendar, days } = {}) {
  const [cal, limit] = await Promise.all([calendar ?? getBusinessCalendar(), days ?? responseLimitDays()]);
  return cal.responseDueDate(submittedAt, limit);
}

/**
 * Has an unanswered inquiry waited longer than the response limit (§9.4)? Callers
 * check first_staff_response_at and is_spam; this answers only the clock question.
 * @param {string|Date} submittedAt
 * @param {{now?: Date, calendar?: BusinessCalendar, days?: number}} [opts]
 */
export async function isResponseOverdue(submittedAt, { now = new Date(), calendar, days } = {}) {
  const [cal, limit] = await Promise.all([calendar ?? getBusinessCalendar(), days ?? responseLimitDays()]);
  return cal.isResponseOverdue(submittedAt, limit, now);
}

/**
 * The overdue rule as a cut-off for SQL: an unanswered, non-spam inquiry is overdue
 * exactly when `submitted_at < submittedBefore`.
 * @param {{now?: Date, calendar?: BusinessCalendar, days?: number}} [opts]
 * @returns {Promise<{lastOverdueDay: string, submittedBefore: Date, days: number, calendar: BusinessCalendar}>}
 */
export async function responseOverdueCutoff({ now = new Date(), calendar, days } = {}) {
  const [cal, limit] = await Promise.all([calendar ?? getBusinessCalendar(), days ?? responseLimitDays()]);
  return { ...cal.responseOverdueCutoff(limit, now), days: limit, calendar: cal };
}

// ---------------------------------------------------------------------------------
// The external holidays API (§14)

/**
 * The holidays in one API answer, read defensively: the body must be a list; each
 * entry needs a real calendar day in the requested year; the name is `name`, else
 * `localName`, else a neutral word. Only nationwide public holidays are kept (v4
 * `nationalHoliday` and `holidayTypes`, v3 `global` and `types`): a day off in one
 * province only (a Province Day) or a bank-only one is a normal working day for most
 * of the team. An entry missing those flags is kept, so a slimmer answer
 * still counts its holidays. Two entries on one day keep the first name.
 * @param {unknown} body parsed JSON
 * @param {number} year
 * @returns {{date: string, name: string}[]}
 */
export function parseHolidays(body, year) {
  if (!Array.isArray(body)) throw new Error('the answer is not a list of holidays');
  const byDate = new Map();
  for (const entry of body.slice(0, MAX_PER_YEAR * 4)) {
    if (!entry || typeof entry !== 'object') continue;
    const rawDate = typeof entry.date === 'string' ? entry.date.trim().slice(0, 10) : '';
    if (dayNumberOf(rawDate) === null || Number(rawDate.slice(0, 4)) !== year) continue;
    const national = entry.nationalHoliday ?? entry.global;
    if (national === false) continue;
    const types = entry.holidayTypes ?? entry.types;
    if (Array.isArray(types) && !types.some((t) => String(t).toLowerCase() === 'public')) continue;
    const name = [entry.name, entry.localName]
      .map((v) => (typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim() : ''))
      .find(Boolean);
    if (!byDate.has(rawDate)) byDate.set(rawDate, (name || 'Public holiday').slice(0, 200));
    if (byDate.size >= MAX_PER_YEAR) break;
  }
  return [...byDate].map(([date, name]) => ({ date, name })).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * GET a JSON answer with a hard timeout (AbortSignal.timeout) and a size cap. A non-2xx
 * status, a timeout, an oversized body or bad JSON all throw; fetchYear records why.
 * The URL is built from constants and a year, never from user input.
 */
async function fetchJson(url, timeoutMs) {
  const res = await fetch(url, { headers: { accept: 'application/json' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_BODY_CHARS) throw new Error('the answer is too large');
  return JSON.parse(text);
}

/** One year from the current API, else the legacy one. Throws when both fail. */
async function fetchYear(year, timeoutMs) {
  const sources = [
    { source: 'nagerholidays.com v4', url: `${HOLIDAYS_API}/${HOLIDAY_COUNTRY}/${year}` },
    { source: 'date.nager.at v3', url: `${HOLIDAYS_LEGACY_API}/${year}/${HOLIDAY_COUNTRY}` },
  ];
  const problems = [];
  for (const { source, url } of sources) {
    try {
      // External API call (§14, the course's external API requirement): Nager.Date's
      // public holidays, free and keyless. It exists so the inquiry response limit and
      // the overdue flag count business days the way SRCA's team in the Solomon
      // Islands actually works, skipping its public holidays, without anyone typing a
      // holiday list in each year. It runs only in the daily job (gated by
      // HOLIDAYS_FETCH: production only by default), never in a request, with a 5 s
      // timeout per call.
      const holidays = parseHolidays(await fetchJson(url, timeoutMs), year);
      // Every year has public holidays; an empty list is a broken answer, and
      // storing it would look like a successful refresh.
      if (!holidays.length) throw new Error('the answer listed no public holidays');
      return { source, holidays };
    } catch (err) {
      const reason = err?.name === 'TimeoutError' ? `no answer within ${timeoutMs / 1000} s` : String(err?.message ?? err).slice(0, 200);
      problems.push(`${source}: ${reason}`);
    }
  }
  throw new Error(problems.join('; '));
}

/**
 * Upsert one year. Insert and rename only, never delete: a failed or partial answer
 * can never empty the table, and a day an admin added through the Data screen (§9.14)
 * survives the next refresh.
 */
async function storeYear(holidays) {
  const rows = holidays.map((h) => ({ date: h.date, country_code: HOLIDAY_COUNTRY, name: h.name }));
  // An unchanged name is skipped by the WHERE, so a daily refresh of the same answer
  // writes nothing; (xmax = 0) in RETURNING tells an inserted row from a renamed one.
  const written = await db('holidays')
    .insert(rows)
    .onConflict(['date', 'country_code'])
    .merge(['name'])
    .whereRaw('holidays.name is distinct from excluded.name')
    .returning(db.raw('(xmax = 0) as inserted'));
  return { inserted: written.filter((r) => r.inserted).length, renamed: written.filter((r) => !r.inserted).length };
}

/**
 * The daily refresh (§12, 03:00 UTC): this year and next from the API into
 * `holidays`. Never throws: a year that fails keeps its stored rows and is reported
 * in the result (and the log).
 * @param {{now?: Date, years?: number[], timeoutMs?: number}} [opts]
 * @returns {Promise<{ok: boolean, years: Array<{year: number, ok: boolean, source?: string, count?: number, inserted?: number, renamed?: number, error?: string, kept?: number|null}>}>}
 */
export async function refreshHolidays({ now = new Date(), years, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const thisYear = now.getUTCFullYear();
  const results = [];
  for (const year of years ?? [thisYear, thisYear + 1]) {
    try {
      const { source, holidays } = await fetchYear(year, timeoutMs);
      const stored = await storeYear(holidays);
      results.push({ year, ok: true, source, count: holidays.length, ...stored });
    } catch (err) {
      // Report how many holidays of that year are still stored (they keep counting), or
      // null if even that read failed.
      const kept = await db('holidays')
        .where({ country_code: HOLIDAY_COUNTRY })
        .whereBetween('date', [`${year}-01-01`, `${year}-12-31`])
        .count({ n: '*' })
        .first()
        .then((r) => r.n)
        .catch(() => null);
      const error = String(err?.message ?? err).slice(0, 500);
      log.warn({ year, kept, error }, 'holidays: refresh failed; keeping the stored holidays (weekends only if none)');
      results.push({ year, ok: false, error, kept });
    }
  }
  // This instance sees the new days at once; other instances within HOLIDAY_CACHE_MS.
  clearHolidayCache();
  const ok = results.every((r) => r.ok);
  if (ok) log.info({ years: results.map(({ year, count, inserted, renamed }) => ({ year, count, inserted, renamed })) }, 'holidays refreshed');
  return { ok, years: results };
}

/** True when no holiday of HOLIDAY_COUNTRY is stored: the boot-time check for a first refresh (§12). */
export async function holidaysMissing() {
  const row = await db('holidays').where({ country_code: HOLIDAY_COUNTRY }).first(db.raw('1 as one'));
  return !row;
}
