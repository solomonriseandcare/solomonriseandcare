// Data insights (brief 2.9, "the intense spot"): the figures behind the Data page's
// charts for a chosen period (last 30 days, last 3 months, this year, all time, or a
// custom From/To range: final polish R30).
//
// Each figure is explainable in one sentence; the page prints that sentence under it:
//   - Inquiries: real messages (not suspected spam), by when they arrived, by kind.
//   - Where they came from: the page whose form was sent (inquiries.source_page).
//   - Reply speed: working days from arrival to the first staff reply (the brief's
//     average, i.e. the mean; the median too), and the share answered within the reply
//     limit (5 working days), the CRM's own rule. The Dashboard's key figure (spec
//     §9.2, IS 403) is this function's median over the last 30 days
//     (services/dashboard.js dashboardMetric).
//   - Field entries: received in the period; "approved" is their status now, "sent
//     back" means sent back at least once (report.needs_changes in the audit log, or
//     waiting for changes now). The loader's baseline entries (client_app_version
//     'srca-program-data') are not field work and are left out, and nor are admins'
//     adjustments (entry_type 'adjustment', DECISIONS §159: corrections, not entries).
//   - On time: of a worker's entries that answered a To do item (a check-in), the share
//     made on the phone on or before that check-in's last day (due date + window).
//   - Project progress: today's goal or "ongoing" reading (v_project_goal_progress), not
//     affected by the period.
//   - Page views: counted by the site itself (services/pageViews.js). The most-viewed
//     projects and the pages list name live projects only, examples only while example
//     data is shown (D7, D8): views on other project pages still count in the total.
// Example rows are left out while example data is hidden (srca_show_example_data()),
// as on the CRM's own figures. Entries and project progress count live projects only
// (final polish D8: drafts and projects in Recently deleted leave every figure;
// services/project-state.js). Archived messages still count here (D2: archive is
// staff housekeeping, not a change to what happened).
//   - Indicators: services/indicator-readings.js (R31).
//
// Who calls it: routes/admin/data.js (the dashboard: resolvePeriod, insightsData,
// bucketLabels; the downloads: rangeWindow, periodQuery), services/exports.js
// (progressFor for the projects file), routes/admin/spending.js (shareClicks) and
// services/dashboard.js (rangeWindow and replySpeed for the Dashboard's key figure).
// Read only: nothing here writes.
//
// Time: every period is a run of whole calendar days on the staff clock (crmClock,
// the staff time zone: Pacific/Guadalcanal in production). A window carries both the
// days (from, to: 'YYYY-MM-DD', both included) and the instants that bound them (since,
// until: the start of `from` and of the day after `to` in that zone), so timestamp
// columns (submitted_at, received_at) are compared with instants and day columns
// (page_view_counts.day) with days. Buckets are Postgres date_trunc weeks (from Monday)
// or months, taken in the staff zone, matching pageViews.js bucketStarts.
// Tables read: inquiries, inquiry_types, field_reports, field_report_checkins, checkins,
// project_checkin_rules, audit_log (report.needs_changes), users, user_roles, roles,
// projects, v_project_progress, v_project_goal_progress, page_view_counts,
// share_click_counts.

import { z } from 'zod';
import db from '../db.js';
import { crmClock } from './crm.js';
import { startOfDayIn } from './holidays.js';
import { liveProjectSql } from './project-state.js';
import { pageGroupOf, viewsByBucket, topPages, viewsTotal, bucketStarts, addDays, firstCountedDay } from './pageViews.js';
import { dayLabel, monthLabel } from '../admin/charts.js';

// The preset periods: the chips at the top of the Data page.
export const RANGES = Object.freeze({
  '30d': { label: 'Last 30 days', short: 'last 30 days' },
  '3m': { label: 'Last 3 months', short: 'last 3 months' },
  year: { label: 'This year', short: 'this year' },
  all: { label: 'All time', short: 'all time' },
});
export const DEFAULT_RANGE = '3m';

/** A range key from the address; anything else is the default (no 400). */
export const parseRange = (v) => (typeof v === 'string' && Object.hasOwn(RANGES, v) ? v : DEFAULT_RANGE);

// ---------------------------------------------------------------------------------
// A custom range (final polish R30): ?range=custom&from=YYYY-MM-DD&to=YYYY-MM-DD.
// Both real calendar days, From on or before To, To not after the staff today, From
// not before CUSTOM_FLOOR (SRCA's founding year, DECISIONS §47), so a typo such as
// 0201 cannot ask for 1,800 years of buckets. Bad input never answers 400: the page
// shows the default period with one plain error under the form.

export const CUSTOM_RANGE = 'custom';
export const CUSTOM_LABEL = 'Custom range';
/** The earliest day a custom range may start. */
export const CUSTOM_FLOOR = '2025-01-01';
// A custom span up to this many days (about three months) is drawn by week, every
// chart; longer by month (the plan's R30).
export const CUSTOM_WEEK_DAYS = 92;

// A real calendar day (2026-02-30 is not).
const realDay = (iso) => {
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === iso;
};
const isoDayText = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDay);

/**
 * The address's custom range, checked against the staff today. Never throws.
 * @param {{ range?: unknown, from?: unknown, to?: unknown }} query
 * @param {string} today 'YYYY-MM-DD' on the staff clock
 * @returns {{ ok: true, from: string, to: string } | { ok: false, error: string, from: string|null, to: string|null } | null}
 *   null when the address does not ask for a custom range
 */
export function parseCustomRange(query, today) {
  if (query?.range !== CUSTOM_RANGE) return null;
  // Only a string counts as typed; arrays (?from=a&from=b) and objects do not.
  const raw = (v) => (typeof v === 'string' ? v.slice(0, 20) : null);
  const from = isoDayText.safeParse(query.from);
  const to = isoDayText.safeParse(query.to);
  // The form shows back what was typed only when it is a real day (a date input
  // drops anything else anyway).
  const echo = { from: from.success ? from.data : null, to: to.success ? to.data : null };
  if (!raw(query.from) || !raw(query.to)) return { ok: false, error: 'Choose both a From and a To date.', ...echo };
  if (!from.success || !to.success) return { ok: false, error: 'Enter the dates as real days, for example 2026-09-01.', ...echo };
  if (from.data > to.data) return { ok: false, error: 'The From date must be on or before the To date.', ...echo };
  if (to.data > today) return { ok: false, error: `The To date can’t be after today (${dayLabel(today)}, ${today.slice(0, 4)}).`, ...echo };
  if (from.data < CUSTOM_FLOOR) return { ok: false, error: `The From date can’t be before ${dayLabel(CUSTOM_FLOOR)}, ${CUSTOM_FLOOR.slice(0, 4)}.`, ...echo };
  return { ok: true, from: from.data, to: to.data };
}

/**
 * The period the address asks for: a preset key, or a custom range when it is valid.
 * Bad custom input falls back to the default preset and carries one error.
 * @returns {{ key: string, from?: string, to?: string, error: string|null, typed: { from: string|null, to: string|null } }}
 */
export function resolvePeriod(query, today) {
  const custom = parseCustomRange(query ?? {}, today);
  if (custom?.ok) return { key: CUSTOM_RANGE, from: custom.from, to: custom.to, error: null, typed: { from: custom.from, to: custom.to } };
  if (custom) return { key: DEFAULT_RANGE, error: custom.error, typed: { from: custom.from, to: custom.to } };
  return { key: parseRange(query?.range), error: null, typed: { from: null, to: null } };
}

/** Whole days from `from` to `to`, both counted. */
export const spanDays = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

/** The address of a period (for links that keep it): "range=3m" or "range=custom&from=…&to=…". */
export function periodQuery(win) {
  return win?.key === CUSTOM_RANGE ? `range=${CUSTOM_RANGE}&from=${win.from}&to=${win.to}` : `range=${parseRange(win?.key)}`;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** `iso` moved by n calendar months (the day clamped to the month's last day). */
export function addMonths(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

/** "Sep 2 – Dec 1, 2026" */
export function periodText(from, to) {
  const f = new Date(`${from}T00:00:00Z`);
  const t = new Date(`${to}T00:00:00Z`);
  const left = `${dayLabel(from)}${f.getUTCFullYear() === t.getUTCFullYear() ? '' : `, ${f.getUTCFullYear()}`}`;
  return `${left} – ${dayLabel(to)}, ${t.getUTCFullYear()}`;
}

/**
 * The period's days and instants on the staff clock.
 * @param {string|{ key: string, from?: string, to?: string }} period a RANGES key, or
 *   `{ key: 'custom', from, to }` (already checked by resolvePeriod)
 * @param {{ now?: Date, clock?: object }} [opts]
 */
// Returns { key, label, short, tz, today, from, to, since, until, previous, inquiryBucket,
// monthlyBucket, clock, text, days }. previous is the comparison period of the same
// length just before (the same days last year for This year); null for All time.
export async function rangeWindow(period, { now = new Date(), clock: given } = {}) {
  const clock = given ?? (await crmClock(now));
  if (period && typeof period === 'object' && period.key === CUSTOM_RANGE) return customWindow(period, clock);
  const k = parseRange(typeof period === 'object' && period ? period.key : period);
  const tz = clock.calendar.tz;
  const today = clock.today;
  let from;
  let previous = null;
  if (k === '30d') {
    // Today and the 29 days before it: 30 days, today included.
    from = addDays(today, -29);
    previous = { from: addDays(from, -30), to: addDays(from, -1) };
  } else if (k === '3m') {
    // The day after the same date three months ago, up to today.
    from = addDays(addMonths(today, -3), 1);
    previous = { from: addMonths(from, -3), to: addDays(from, -1) };
  } else if (k === 'year') {
    // January 1 of the staff year to today; compared with the same stretch last year.
    from = `${today.slice(0, 4)}-01-01`;
    const lastYear = String(Number(today.slice(0, 4)) - 1);
    previous = { from: `${lastYear}-01-01`, to: addMonths(today, -12) };
  } else {
    const { rows } = await db.raw(
      // All time starts at the first day anything was counted: the earliest real inquiry, the
      // earliest field entry of a live project, or the first page view (example rows only while
      // examples are shown). With nothing at all, it is just today.
      `select least(
         (select min((submitted_at at time zone ?)::date) from inquiries where not is_spam and (srca_show_example_data() or not is_example)),
         (select min((fr.received_at at time zone ?)::date) from field_reports fr where ${examples('fr')} and fr.client_app_version is distinct from 'srca-program-data' and fr.entry_type <> 'adjustment' and ${onLiveProject('fr')}),
         (select min(day) from page_view_counts))::text as first`,
      [tz, tz],
    );
    from = rows[0]?.first && rows[0].first < today ? rows[0].first : today;
  }
  const since = startOfDayIn(tz, from);
  const until = startOfDayIn(tz, addDays(today, 1));
  if (previous) {
    previous.since = startOfDayIn(tz, previous.from);
    previous.until = startOfDayIn(tz, addDays(previous.to, 1));
  }
  // Weeks for the short periods, months for the long ones; never more than 60 columns.
  let inquiryBucket = k === '30d' || k === '3m' ? 'week' : 'month';
  let monthlyBucket = k === '30d' ? 'week' : 'month';
  if (bucketStarts(from, today, inquiryBucket).length > 60) inquiryBucket = 'month';
  if (bucketStarts(from, today, monthlyBucket).length > 60) monthlyBucket = 'month';
  return { key: k, label: RANGES[k].label, short: RANGES[k].short, tz, today, from, to: today, since, until, previous, inquiryBucket, monthlyBucket, clock, text: periodText(from, today), days: spanDays(from, today) };
}

/**
 * A custom range's window: the same shape as a preset's. The comparison period is the
 * same number of days just before From; every chart is by week up to about three
 * months (CUSTOM_WEEK_DAYS, the plan's R30), longer by month, with the 60-bucket guard
 * kept.
 */
function customWindow({ from, to }, clock) {
  const tz = clock.calendar.tz;
  const days = spanDays(from, to);
  const previous = { from: addDays(from, -days), to: addDays(from, -1) };
  previous.since = startOfDayIn(tz, previous.from);
  previous.until = startOfDayIn(tz, addDays(previous.to, 1));
  const unit = days <= CUSTOM_WEEK_DAYS ? 'week' : 'month';
  let inquiryBucket = unit;
  let monthlyBucket = unit;
  if (bucketStarts(from, to, inquiryBucket).length > 60) inquiryBucket = 'month';
  if (bucketStarts(from, to, monthlyBucket).length > 60) monthlyBucket = 'month';
  const text = periodText(from, to);
  return {
    key: CUSTOM_RANGE,
    label: 'Custom',
    short: text,
    tz,
    today: clock.today,
    from,
    to,
    since: startOfDayIn(tz, from),
    until: startOfDayIn(tz, addDays(to, 1)),
    previous,
    inquiryBucket,
    monthlyBucket,
    clock,
    text,
    days,
  };
}

/** Labels for a list of bucket starts: short x labels and longer names. */
export function bucketLabels(starts, unit) {
  const years = new Set(starts.map((s) => s.slice(0, 4)));
  if (unit === 'week') return { labels: starts.map(dayLabel), names: starts.map((s) => `Week of ${dayLabel(s)}`) };
  return {
    labels: starts.map((s) => monthLabel(s, years.size > 1)),
    names: starts.map((s) => `${MONTH_NAMES[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}`),
  };
}

// SQL: example rows count only while example data is shown (srca_show_example_data(), D7).
const EXAMPLES = '(srca_show_example_data() or not %s.is_example)';
const examples = (alias) => EXAMPLES.replace('%s', alias);
/** SQL: the entry `alias` belongs to a live project (D8). */
const onLiveProject = (alias) => `exists (select 1 from projects lp where lp.id = ${alias}.project_id and ${liveProjectSql('lp')})`;

// ---------------------------------------------------------------------------------
// Inquiries

/** Kinds as chart series: fixed by kind, never by rank (colour follows the entity). */
export const INQUIRY_SERIES = Object.freeze([
  { key: 'donors', label: 'Donors', className: 'chart__s1', kinds: ['donor'] },
  { key: 'funders', label: 'Funders', className: 'chart__s2', kinds: ['funder'] },
  { key: 'volunteers', label: 'Volunteers & mentors', className: 'chart__s3', kinds: ['volunteer_mentor'] },
  { key: 'other', label: 'Other', className: 'chart__s4', kinds: null },
]);

// The series an inquiry type falls in; a kind not named above (and "none") is Other.
const seriesOfKind = (kind) => INQUIRY_SERIES.find((s) => s.kinds?.includes(kind))?.key ?? 'other';

// Real inquiries per bucket, stacked by kind (INQUIRY_SERIES), plus every kind's count for
// the "All kinds" table and the total. Example rows only while examples are shown.
export async function inquiriesOverTime(win) {
  const unit = win.inquiryBucket;
  const { rows } = await db.raw(
    `select date_trunc(?, i.submitted_at at time zone ?)::date::text as b,
            coalesce(t.key, 'none') as kind, coalesce(t.label, 'No kind') as label, count(*)::int as n
       from inquiries i left join inquiry_types t on t.id = i.inquiry_type_id
      where not i.is_spam and ${examples('i')}
        and i.submitted_at >= ? and i.submitted_at < ?
      group by 1, 2, 3`,
    [unit, win.tz, win.since, win.until],
  );
  const starts = bucketStarts(win.from, win.to, unit);
  const index = new Map(starts.map((s, i) => [s, i]));
  const values = Object.fromEntries(INQUIRY_SERIES.map((s) => [s.key, starts.map(() => 0)]));
  const byKind = new Map();
  let total = 0;
  for (const r of rows) {
    const i = index.get(r.b);
    if (i !== undefined) values[seriesOfKind(r.kind)][i] += r.n;
    total += r.n;
    const k = byKind.get(r.kind) ?? { key: r.kind, label: r.label, count: 0 };
    k.count += r.n;
    byKind.set(r.kind, k);
  }
  return {
    unit,
    starts,
    series: INQUIRY_SERIES.map((s) => ({ key: s.key, label: s.label, className: s.className, values: values[s.key] })),
    byKind: [...byKind.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    total,
  };
}

// Where the period's inquiries came from: each source_page folded into a page group
// (pageViews.js pageGroupOf: Home, a project page, Get involved…), with its share.
export async function inquirySources(win) {
  const rows = await db('inquiries as i')
    .where('i.is_spam', false)
    .andWhereRaw(examples('i'))
    .andWhere('i.submitted_at', '>=', win.since)
    .andWhere('i.submitted_at', '<', win.until)
    .groupBy('i.source_page')
    .select('i.source_page', db.raw('count(*)::int as n'));
  const groups = new Map();
  let total = 0;
  for (const r of rows) {
    const g = pageGroupOf(r.source_page);
    groups.set(g, (groups.get(g) ?? 0) + r.n);
    total += r.n;
  }
  return [...groups.entries()]
    .map(([group, count]) => ({ group, count, pct: total ? Math.round((100 * count) / total) : 0 }))
    .sort((a, b) => b.count - a.count || a.group.localeCompare(b.group));
}

/** The middle value of a list of numbers (the mean of the two middle ones), or null. */
export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Working days to the first reply (Monday to Friday less the stored public holidays,
 * on the staff clock: services/holidays.js), for the real inquiries that arrived in
 * the period: the mean and the median over those answered, and the share answered
 * within the reply limit, counted over those answered plus those whose limit has
 * passed unanswered (ones still in time are left out until they are decided).
 */
export async function replySpeed(win, { since = win.since, until = win.until } = {}) {
  const clock = win.clock;
  const cal = clock.calendar;
  const rows = await db('inquiries')
    .where('is_spam', false)
    .andWhereRaw(examples('inquiries'))
    .andWhere('submitted_at', '>=', since)
    .andWhere('submitted_at', '<', until)
    .select('submitted_at', 'first_staff_response_at');
  const durations = [];
  let onTime = 0;
  let late = 0;
  let pending = 0;
  for (const r of rows) {
    if (r.first_staff_response_at) {
      durations.push(Math.max(0, cal.businessDaysBetween(r.submitted_at, r.first_staff_response_at)));
      if (cal.dayOf(r.first_staff_response_at) <= cal.responseDueDate(r.submitted_at, clock.days)) onTime += 1;
      else late += 1;
    // Unanswered and past the reply limit (submittedBefore is the cut-off from the working-day
    // calendar): late. Unanswered and still in time: pending, left out of the share.
    } else if (r.submitted_at < clock.submittedBefore) late += 1;
    else pending += 1;
  }
  const decided = onTime + late;
  const mean = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null;
  const mid = median(durations);
  return {
    received: rows.length,
    answered: durations.length,
    averageDays: mean === null ? null : Math.round(mean * 10) / 10,
    medianDays: mid === null ? null : Math.round(mid * 10) / 10,
    withinPct: decided ? Math.round((100 * onTime) / decided) : null,
    onTime,
    decided,
    pending,
    limitDays: clock.days,
  };
}

// ---------------------------------------------------------------------------------
// Field entries

// The period's field entries (by when they arrived): not withdrawn, not the loader's
// baseline rows, examples only while shown, live projects only (e). sb: the entries that
// were ever sent back, read from the audit log, because status shows only where an entry
// is now.
const ENTRIES_CTE = `
  e as (
    select fr.id, fr.status, fr.received_at, fr.submitted_by, fr.device_created_at
      from field_reports fr
     where fr.received_at >= ? and fr.received_at < ?
       and fr.status <> 'withdrawn'
       and ${examples('fr')}
       and fr.client_app_version is distinct from 'srca-program-data'
       and fr.entry_type <> 'adjustment'
       and ${onLiveProject('fr')}
  ),
  sb as (
    select distinct a.entity_id from audit_log a
     where a.action = 'report.needs_changes' and a.entity_type = 'field_report'
       and a.entity_id in (select id::text from e)
  )`;

// Entries per bucket: received, approved now, sent back at least once, and waiting now.
export async function entriesOverTime(win) {
  const unit = win.monthlyBucket;
  const { rows } = await db.raw(
    `with ${ENTRIES_CTE}
     select date_trunc(?, e.received_at at time zone ?)::date::text as b,
            count(*)::int as received,
            (count(*) filter (where e.status = 'approved'))::int as approved,
            (count(*) filter (where sb.entity_id is not null or e.status = 'needs_changes'))::int as sent_back,
            (count(*) filter (where e.status in ('pending_review', 'needs_changes')))::int as waiting
       from e left join sb on sb.entity_id = e.id::text
      group by 1 order by 1`,
    [win.since, win.until, unit, win.tz],
  );
  const starts = bucketStarts(win.from, win.to, unit);
  const byB = new Map(rows.map((r) => [r.b, r]));
  return {
    unit,
    starts,
    buckets: starts.map((s) => {
      const r = byB.get(s);
      return { start: s, received: r?.received ?? 0, approved: r?.approved ?? 0, sentBack: r?.sent_back ?? 0, waiting: r?.waiting ?? 0 };
    }),
  };
}

// One row per person who sent an entry in the period, plus every active field worker
// (so someone who sent nothing still shows, with 0). "On time": of their entries that
// answered a To do item, those made on the phone (device_created_at, as a day in the
// staff zone) on or before every answered check-in's last day (due date + due window).
export async function fieldWorkers(win) {
  const { rows } = await db.raw(
    `with ${ENTRIES_CTE},
     timing as (
       select e.id, bool_and((e.device_created_at at time zone ?)::date <= c.due_date + r.due_window_days) as on_time
         from e join field_report_checkins frc on frc.report_id = e.id
                join checkins c on c.id = frc.checkin_id
                join project_checkin_rules r on r.id = c.rule_id
        group by e.id
     )
     select u.id, coalesce(nullif(u.display_name, ''), u.email::text) as name,
            count(e.id)::int as entries, count(t.id)::int as timed,
            (count(t.id) filter (where t.on_time))::int as on_time,
            (count(e.id) filter (where sb.entity_id is not null or e.status = 'needs_changes'))::int as sent_back
       from users u
       left join e on e.submitted_by = u.id
       left join timing t on t.id = e.id
       left join sb on sb.entity_id = e.id::text
      where e.id is not null
         or (u.status = 'active' and exists (select 1 from user_roles ur join roles ro on ro.id = ur.role_id
                                              where ur.user_id = u.id and ro.key = 'field'))
      group by u.id
      order by entries desc, name`,
    [win.since, win.until, win.tz],
  );
  return rows.map((r) => ({
    userId: Number(r.id),
    name: r.name,
    entries: r.entries,
    timed: r.timed,
    onTime: r.on_time,
    onTimePct: r.timed ? Math.round((100 * r.on_time) / r.timed) : null,
    sentBack: r.sent_back,
  }));
}

// The previous period's entry count for the headline's change line (the same rules as
// ENTRIES_CTE).
export async function entriesTotal(since, until) {
  const row = await db('field_reports as fr')
    .where('fr.received_at', '>=', since)
    .andWhere('fr.received_at', '<', until)
    .andWhereNot('fr.status', 'withdrawn')
    .andWhereRaw(examples('fr'))
    .andWhereRaw("fr.client_app_version is distinct from 'srca-program-data'")
    .andWhereNot('fr.entry_type', 'adjustment')
    .andWhereRaw(onLiveProject('fr'))
    .first(db.raw('count(*)::int as n'));
  return row?.n ?? 0;
}

// The previous period's real inquiry count for the headline's change line.
export async function inquiriesTotal(since, until) {
  const row = await db('inquiries as i')
    .where('i.is_spam', false)
    .andWhereRaw(examples('i'))
    .andWhere('i.submitted_at', '>=', since)
    .andWhere('i.submitted_at', '<', until)
    .first(db.raw('count(*)::int as n'));
  return row?.n ?? 0;
}

// ---------------------------------------------------------------------------------
// Project progress (today, not the period)

const sentence = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : '');
const fmtNum = (n) => Number(n ?? 0).toLocaleString('en-US', { maximumFractionDigits: 2 });

/**
 * Each project's progress as the staff screens word it: "105 of 150 wash stations" for
 * a goal, "Ongoing since 2025" otherwise, with the last approved update.
 * @param {{ ids?: number[]|null, conn?: import('knex').Knex }} [opts]
 * @returns {Promise<Map<number, { kind: 'goal'|'ongoing', value: number|null, max: number|null, pct: number|null, unit: string|null, indicatorLabel: string|null, targetDate: string|null, sinceYear: number|null, lastUpdate: string|null, label: string }>>}
 */
export async function progressFor(ids = null, { conn = db } = {}) {
  // The views do the sums: v_project_progress (last approved visit) and
  // v_project_goal_progress (approved total toward the goal, the target and the percentage).
  const q = conn('projects as p')
    .leftJoin('v_project_progress as vp', 'vp.project_id', 'p.id')
    .leftJoin('v_project_goal_progress as g', 'g.project_id', 'p.id')
    .select('p.id', db.raw('extract(year from p.start_date)::int as start_year_p'), db.raw('vp.last_approved_visit_date::text as last_update'), 'g.*');
  if (Array.isArray(ids)) q.whereIn('p.id', ids);
  const rows = await q;
  const out = new Map();
  for (const r of rows) {
    const mode = r.progress_mode ?? r.progress_kind ?? 'ongoing';
    const sinceYear = r.start_year ?? r.start_year_p ?? null;
    const lastUpdate = r.last_update ?? null;
    if (mode === 'goal' && r.goal_target != null && r.goal_total != null) {
      const value = Number(r.goal_total);
      const max = Number(r.goal_target);
      const pct = r.goal_pct ?? (max > 0 ? Math.max(0, Math.min(100, Math.floor((100 * value) / max))) : null);
      const by = r.goal_date ? ` by ${MONTH_NAMES[Number(String(r.goal_date).slice(5, 7)) - 1] ?? ''} ${String(r.goal_date).slice(0, 4)}` : '';
      out.set(Number(r.id), {
        kind: 'goal',
        value,
        max,
        pct,
        unit: r.goal_unit ?? null,
        indicatorLabel: r.goal_label ?? null,
        targetDate: r.goal_date ? String(r.goal_date).slice(0, 10) : null,
        sinceYear,
        lastUpdate,
        label: `${fmtNum(value)} of ${fmtNum(max)} ${sentence(r.goal_label ?? r.goal_unit ?? '')}`.trim() + by,
      });
    } else {
      out.set(Number(r.id), { kind: 'ongoing', value: null, max: null, pct: null, unit: null, indicatorLabel: null, targetDate: null, sinceYear, lastUpdate, label: sinceYear ? `Ongoing since ${sinceYear}` : 'Ongoing' });
    }
  }
  return out;
}

// The Project progress card: live projects that have started (active, completed, paused),
// by name, with today's progress. Examples only while examples are shown.
export async function projectProgressList() {
  const projects = await db('projects as p')
    .whereIn('p.status', ['active', 'completed', 'paused'])
    .andWhereRaw(examples('p'))
    .andWhereRaw(liveProjectSql('p'))
    .orderBy('p.name')
    .select('p.id', 'p.name', 'p.status');
  const progress = await progressFor(projects.map((p) => Number(p.id)));
  return projects.map((p) => ({ id: Number(p.id), name: p.name, status: p.status, href: `/admin/projects/${p.id}`, progress: progress.get(Number(p.id)) }));
}

// ---------------------------------------------------------------------------------
// Page views of project pages (D7, D8)

/** SQL: project `alias` may appear in Data (live; an example only while examples are shown). */
const dataProject = (alias) => `${liveProjectSql(alias)} and ${examples(alias)}`;

/**
 * The most-viewed project pages in a period: live projects only, examples only while
 * example data is shown. Shape as services/pageViews.js topProjects.
 * @returns {Promise<Array<{ id: number, name: string, slug: string, views: number }>>}
 */
export async function mostViewedProjects({ from, to, limit = 5 }) {
  const { rows } = await db.raw(
    `select p.id, p.name, p.slug, sum(v.views)::int as views
       from page_view_counts v join projects p on v.path = '/projects/' || p.slug
      where v.day between ? and ? and ${dataProject('p')}
      group by p.id order by views desc, p.name limit ?`,
    [from, to, limit],
  );
  return rows;
}

/**
 * The most-viewed pages less the pages of projects Data does not show (a draft, one in
 * Recently deleted, an example while examples are hidden).
 */
async function mostViewedPages({ from, to, limit }) {
  const [pages, hidden] = await Promise.all([
    topPages({ from, to, limit }),
    db('projects as p').whereRaw(`not (${dataProject('p')})`).pluck('p.slug'),
  ]);
  const out = new Set(hidden.map((slug) => `/projects/${slug}`));
  return pages.filter((pg) => !out.has(pg.path));
}

// ---------------------------------------------------------------------------------
// Share buttons (final polish R33, optional: shown only if the footer's first-party
// counter writes share_click_counts, R41). Counts per platform, no personal data.

export const SHARE_PLATFORMS = Object.freeze([
  ['facebook', 'Facebook'],
  ['whatsapp', 'WhatsApp'],
  ['instagram', 'Instagram'],
  ['tiktok', 'TikTok'],
  ['x', 'X'],
  ['linkedin', 'LinkedIn'],
  ['copy_link', 'Copy link'],
]);

/**
 * Share-button clicks per platform between two days (both included), most first;
 * an empty list when nothing was counted (the page then shows nothing).
 * @returns {Promise<Array<{ platform: string, label: string, clicks: number }>>}
 */
export async function shareClicks({ from, to }) {
  const rows = await db('share_click_counts').whereBetween('day', [from, to]).groupBy('platform').select('platform', db.raw('sum(clicks)::int as clicks'));
  const labels = new Map(SHARE_PLATFORMS);
  return rows
    .filter((r) => r.clicks > 0 && labels.has(r.platform))
    .map((r) => ({ platform: r.platform, label: labels.get(r.platform), clicks: r.clicks }))
    .sort((a, b) => b.clicks - a.clicks || a.label.localeCompare(b.label));
}

// ---------------------------------------------------------------------------------
// The page

// Percentage change, or null when there was nothing before to compare with.
const pctChange = (now, before) => (before > 0 ? Math.round((100 * (now - before)) / before) : null);

// The change line under a headline number: "Up 12% on the 3 months before", "Same as…",
// "None in the … before", or null when there is no comparison (All time).
function changeText(value, previous, short) {
  if (previous === null || previous === undefined) return null;
  if (typeof value !== 'number' || typeof previous !== 'number') return null;
  if (previous === 0 && value === 0) return `Same as the ${short} before`;
  const pct = pctChange(value, previous);
  if (pct === null) return `None in the ${short} before`;
  if (pct === 0) return `Same as the ${short} before`;
  return `${pct > 0 ? 'Up' : 'Down'} ${Math.abs(pct)}% on the ${short} before`;
}

/**
 * The words for "the period before" in a change line: "3 months", or for a custom
 * range "91 days" ("Up 12% on the 91 days before"); null when there is none (all time).
 */
export function periodWordOf(win) {
  if (win.key === '30d') return '30 days';
  if (win.key === '3m') return '3 months';
  if (win.key === 'year') return 'year';
  if (win.key === CUSTOM_RANGE) return win.days === 1 ? 'day' : `${win.days} days`;
  return null;
}

/**
 * Everything the Data page shows for one period.
 * @param {string|{ key: string, from?: string, to?: string }} period a RANGES key or a custom range
 * @param {{ now?: Date }} [opts]
 */
export async function insightsData(period, { now = new Date() } = {}) {
  const win = await rangeWindow(period, { now });
  const prev = win.previous;
  // Every figure is read in parallel; each query is independent and read only.
  const [inquiries, sources, reply, entries, workers, progress, views, viewsByB, projectsTop, pages, firstDay, inqPrev, entPrev, viewsPrev, replyPrev] = await Promise.all([
    inquiriesOverTime(win),
    inquirySources(win),
    replySpeed(win),
    entriesOverTime(win),
    fieldWorkers(win),
    projectProgressList(),
    viewsTotal({ from: win.from, to: win.to }),
    viewsByBucket({ from: win.from, to: win.to, bucket: win.monthlyBucket }),
    mostViewedProjects({ from: win.from, to: win.to, limit: 5 }),
    mostViewedPages({ from: win.from, to: win.to, limit: 50 }),
    firstCountedDay(),
    prev ? inquiriesTotal(prev.since, prev.until) : null,
    prev ? entriesTotal(prev.since, prev.until) : null,
    prev ? viewsTotal({ from: prev.from, to: prev.to }) : null,
    prev ? replySpeed(win, { since: prev.since, until: prev.until }) : null,
  ]);
  const entriesReceived = entries.buckets.reduce((a, b) => a + b.received, 0);
  const periodWord = periodWordOf(win);
  return {
    win,
    inquiries,
    sources,
    reply,
    entries,
    workers,
    progress,
    views: { total: views, byBucket: viewsByB, topProjects: projectsTop, pages, firstDay },
    headline: {
      inquiries: { value: inquiries.total, previous: inqPrev, change: periodWord ? changeText(inquiries.total, inqPrev, periodWord) : null },
      reply: { value: reply.averageDays, previous: replyPrev?.averageDays ?? null, change: null },
      entries: { value: entriesReceived, previous: entPrev, change: periodWord ? changeText(entriesReceived, entPrev, periodWord) : null },
      views: { value: views, previous: viewsPrev, change: periodWord ? changeText(views, viewsPrev, periodWord) : null },
    },
  };
}
