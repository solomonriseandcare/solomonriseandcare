// Data insights (brief 2.9, "the intense spot"): the figures behind the Data page's
// charts for a chosen period (last 30 days, last 3 months, this year, all time).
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
//     'srca-program-data') are not field work and are left out.
//   - On time: of a worker's entries that answered a To do item (a check-in), the share
//     made on the phone on or before that check-in's last day (due date + window).
//   - Project progress: today's goal or "ongoing" reading (v_project_goal_progress), not
//     affected by the period.
//   - Page views: counted by the site itself (services/pageViews.js).
// Example rows are left out while example data is hidden (srca_show_example_data()),
// as on the CRM's own figures.

import db from '../db.js';
import { crmClock } from './crm.js';
import { startOfDayIn } from './holidays.js';
import { pageGroupOf, viewsByBucket, topProjects, topPages, viewsTotal, bucketStarts, addDays, firstCountedDay } from './pageViews.js';
import { dayLabel, monthLabel } from '../admin/charts.js';

export const RANGES = Object.freeze({
  '30d': { label: 'Last 30 days', short: 'last 30 days' },
  '3m': { label: 'Last 3 months', short: 'last 3 months' },
  year: { label: 'This year', short: 'this year' },
  all: { label: 'All time', short: 'all time' },
});
export const DEFAULT_RANGE = '3m';

/** A range key from the address; anything else is the default (no 400). */
export const parseRange = (v) => (typeof v === 'string' && Object.hasOwn(RANGES, v) ? v : DEFAULT_RANGE);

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
 * @param {string} key a RANGES key
 * @param {{ now?: Date, clock?: object }} [opts]
 */
export async function rangeWindow(key, { now = new Date(), clock: given } = {}) {
  const k = parseRange(key);
  const clock = given ?? (await crmClock(now));
  const tz = clock.calendar.tz;
  const today = clock.today;
  let from;
  let previous = null;
  if (k === '30d') {
    from = addDays(today, -29);
    previous = { from: addDays(from, -30), to: addDays(from, -1) };
  } else if (k === '3m') {
    from = addDays(addMonths(today, -3), 1);
    previous = { from: addMonths(from, -3), to: addDays(from, -1) };
  } else if (k === 'year') {
    from = `${today.slice(0, 4)}-01-01`;
    const lastYear = String(Number(today.slice(0, 4)) - 1);
    previous = { from: `${lastYear}-01-01`, to: addMonths(today, -12) };
  } else {
    const { rows } = await db.raw(
      `select least(
         (select min((submitted_at at time zone ?)::date) from inquiries where not is_spam and (srca_show_example_data() or not is_example)),
         (select min((received_at at time zone ?)::date) from field_reports where (srca_show_example_data() or not is_example) and client_app_version is distinct from 'srca-program-data'),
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
  let inquiryBucket = k === '30d' || k === '3m' ? 'week' : 'month';
  let monthlyBucket = k === '30d' ? 'week' : 'month';
  if (bucketStarts(from, today, inquiryBucket).length > 60) inquiryBucket = 'month';
  if (bucketStarts(from, today, monthlyBucket).length > 60) monthlyBucket = 'month';
  return { key: k, label: RANGES[k].label, short: RANGES[k].short, tz, today, from, to: today, since, until, previous, inquiryBucket, monthlyBucket, clock, text: periodText(from, today) };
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

const EXAMPLES = '(srca_show_example_data() or not %s.is_example)';
const examples = (alias) => EXAMPLES.replace('%s', alias);

// ---------------------------------------------------------------------------------
// Inquiries

/** Kinds as chart series: fixed by kind, never by rank (colour follows the entity). */
export const INQUIRY_SERIES = Object.freeze([
  { key: 'donors', label: 'Donors', className: 'chart__s1', kinds: ['donor'] },
  { key: 'funders', label: 'Funders', className: 'chart__s2', kinds: ['funder'] },
  { key: 'volunteers', label: 'Volunteers & mentors', className: 'chart__s3', kinds: ['volunteer_mentor'] },
  { key: 'other', label: 'Other', className: 'chart__s4', kinds: null },
]);

const seriesOfKind = (kind) => INQUIRY_SERIES.find((s) => s.kinds?.includes(kind))?.key ?? 'other';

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

const ENTRIES_CTE = `
  e as (
    select fr.id, fr.status, fr.received_at, fr.submitted_by, fr.device_created_at
      from field_reports fr
     where fr.received_at >= ? and fr.received_at < ?
       and fr.status <> 'withdrawn'
       and ${examples('fr')}
       and fr.client_app_version is distinct from 'srca-program-data'
  ),
  sb as (
    select distinct a.entity_id from audit_log a
     where a.action = 'report.needs_changes' and a.entity_type = 'field_report'
       and a.entity_id in (select id::text from e)
  )`;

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

export async function entriesTotal(since, until) {
  const row = await db('field_reports as fr')
    .where('fr.received_at', '>=', since)
    .andWhere('fr.received_at', '<', until)
    .andWhereNot('fr.status', 'withdrawn')
    .andWhereRaw(examples('fr'))
    .andWhereRaw("fr.client_app_version is distinct from 'srca-program-data'")
    .first(db.raw('count(*)::int as n'));
  return row?.n ?? 0;
}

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

export async function projectProgressList() {
  const projects = await db('projects as p')
    .whereIn('p.status', ['active', 'completed', 'paused'])
    .andWhereRaw(examples('p'))
    .orderBy('p.name')
    .select('p.id', 'p.name', 'p.status');
  const progress = await progressFor(projects.map((p) => Number(p.id)));
  return projects.map((p) => ({ id: Number(p.id), name: p.name, status: p.status, href: `/admin/projects/${p.id}`, progress: progress.get(Number(p.id)) }));
}

// ---------------------------------------------------------------------------------
// The page

const pctChange = (now, before) => (before > 0 ? Math.round((100 * (now - before)) / before) : null);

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
 * Everything the Data page shows for one period.
 * @param {string} rangeKey
 * @param {{ now?: Date }} [opts]
 */
export async function insightsData(rangeKey, { now = new Date() } = {}) {
  const win = await rangeWindow(rangeKey, { now });
  const prev = win.previous;
  const [inquiries, sources, reply, entries, workers, progress, views, viewsByB, projectsTop, pages, firstDay, inqPrev, entPrev, viewsPrev, replyPrev] = await Promise.all([
    inquiriesOverTime(win),
    inquirySources(win),
    replySpeed(win),
    entriesOverTime(win),
    fieldWorkers(win),
    projectProgressList(),
    viewsTotal({ from: win.from, to: win.to }),
    viewsByBucket({ from: win.from, to: win.to, bucket: win.monthlyBucket }),
    topProjects({ from: win.from, to: win.to, limit: 5 }),
    topPages({ from: win.from, to: win.to, limit: 50 }),
    firstCountedDay(),
    prev ? inquiriesTotal(prev.since, prev.until) : null,
    prev ? entriesTotal(prev.since, prev.until) : null,
    prev ? viewsTotal({ from: prev.from, to: prev.to }) : null,
    prev ? replySpeed(win, { since: prev.since, until: prev.until }) : null,
  ]);
  const entriesReceived = entries.buckets.reduce((a, b) => a + b.received, 0);
  const periodWord = win.key === '30d' ? '30 days' : win.key === '3m' ? '3 months' : win.key === 'year' ? 'year' : null;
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
