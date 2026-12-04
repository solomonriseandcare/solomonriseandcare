// Project progress (§5.3 v_project_progress): one reading for the admin, the field app
// (§10.2 bars) and, from phase 3, the Project board. The percentages are computed in
// the view, never here, so every screen shows the same number; this module only
// shapes the row and words its label.
//
// Two different "progress" readings live here:
//   * check-in progress (progressFor, overallOnSchedule): how well the plan of
//     check-ins is kept, from v_project_progress / v_checkins. Used by the field sync,
//     exports, insights (Data) and the Dashboard's "Check-ins on schedule".
//   * goal progress (goalProgressFor, the second half): how far a project is toward its
//     goal on one indicator ("105 of 150 wash stations built"), for All projects and
//     the project page.
// Read-only: no writes, no audit. Tables and views: v_project_progress, v_checkins,
// projects, field_reports, field_metric_values, metric_definitions (+ versions).

import db from '../db.js';
import { liveProjectSql } from './project-state.js';

/**
 * @typedef {object} Progress
 * @property {number} projectId
 * @property {'completion'|'on_schedule'} kind
 * @property {number|null} pct               approved only (the solid part of the bar)
 * @property {number|null} pctWithSubmitted  plus entries waiting for review (striped)
 * @property {number|null} completionPct
 * @property {number|null} completionPctWithSubmitted
 * @property {number|null} onSchedulePct
 * @property {string|null} nextDue            'YYYY-MM-DD'
 * @property {number} overdueCount
 * @property {number} approvedReportCount
 * @property {string|null} lastApprovedVisitDate
 * @property {string} label                   "60% complete", "On schedule 90%"
 */

/**
 * The bar's words (§10.2): "60% complete" for projects with completion check-ins,
 * "On schedule 90%" for ongoing ones. A project with nothing to measure yet says so
 * instead of showing 0%, which would read as failure. On-schedule counts only check-ins
 * that are overdue, or sent and past their due date, so "nothing measured" can coexist
 * with one that is due now: the words match the field app's (public/field/strings.js)
 * rather than claim that nothing is due.
 * @param {{kind: string, pct: number|null}} p
 */
export function progressLabel(p) {
  if (p.kind === 'completion') return p.pct == null ? 'No completion check-ins yet' : `${p.pct}% complete`;
  return p.pct == null ? 'No check-ins sent yet' : `On schedule ${p.pct}%`;
}

/** A v_project_progress row → the Progress object (see the typedef above), with its label. */
function fromRow(r) {
  const p = {
    projectId: r.project_id,
    kind: r.progress_kind,
    pct: r.progress_pct,
    pctWithSubmitted: r.progress_pct_with_submitted,
    completionPct: r.completion_pct,
    completionPctWithSubmitted: r.completion_pct_with_submitted,
    onSchedulePct: r.on_schedule_pct,
    nextDue: r.next_due_date,
    overdueCount: r.overdue_count ?? 0,
    approvedReportCount: r.approved_report_count ?? 0,
    lastApprovedVisitDate: r.last_approved_visit_date,
  };
  p.label = progressLabel(p);
  return p;
}

/**
 * Progress of some projects (or all, when `projectIds` is omitted).
 * @param {number[]} [projectIds]
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<Map<number, Progress>>}
 */
export async function progressFor(projectIds, { trx } = {}) {
  const q = trx ?? db;
  if (Array.isArray(projectIds) && projectIds.length === 0) return new Map();
  const rows = await q('v_project_progress').modify((qb) => {
    if (Array.isArray(projectIds)) qb.whereIn('project_id', projectIds);
  });
  return new Map(rows.map((r) => [r.project_id, fromRow(r)]));
}

/**
 * One project's progress.
 * @param {number} projectId
 * @returns {Promise<Progress|null>}
 */
export async function projectProgress(projectId, { trx } = {}) {
  return (await progressFor([projectId], { trx })).get(projectId) ?? null;
}

/**
 * Admin Home's "Check-ins on schedule" (§9.2): the §5.3 on-schedule rule applied to
 * every active project together, i.e. (done + submitted) ÷ (done + submitted +
 * overdue) over check-ins due in the last 12 months, skipped ones left out. Pooled
 * over check-ins rather than averaged over projects, so a project with two check-ins
 * does not weigh as much as one with fifty. Tracked check-ins only, as in
 * v_project_progress: past ones an earlier version of a rule keeps still count.
 * Example projects count only while show_example_data is on (§2.3): Home's key
 * metric, like its cards and the 08:00 digest, is about real work once examples are
 * hidden at launch.
 * @returns {Promise<{pct: number|null, kept: number, overdue: number}>}
 */
export async function overallOnSchedule({ trx } = {}) {
  const q = trx ?? db;
  // D8: drafts and projects in Recently deleted are out, as on the Check-ins overdue
  // card and in the weekly summary (data-requests 8).
  const row = await q('v_checkins as c')
    .join('projects as p', 'p.id', 'c.project_id')
    .where({ 'c.project_status': 'active', 'c.is_tracked': true })
    .whereRaw(liveProjectSql('p'))
    .whereRaw("c.due_date > (c.today - interval '12 months')::date and c.due_date <= c.today")
    .andWhereRaw('(srca_show_example_data() or not c.project_is_example)')
    .first(
      q.raw("count(*) filter (where c.state in ('done', 'submitted'))::int as kept"),
      q.raw("count(*) filter (where c.state = 'overdue')::int as overdue"),
    );
  const kept = row?.kept ?? 0;
  const overdue = row?.overdue ?? 0;
  return { pct: kept + overdue > 0 ? Math.round((100 * kept) / (kept + overdue)) : null, kept, overdue };
}

// ---------------------------------------------------------------------------------
// Goal progress (brief 2.3.5; orchestrator amendment I3)
//
// A project either works toward a goal (one of its indicators, a target and an
// optional date) or is ongoing. The staff reading is computed here from the base
// tables rather than read from v_project_goal_progress, so every admin screen (All
// projects, the project page) shows the same number whatever the view's public rules:
// approved entries only; for an indicator that adds up (aggregation 'sum') the total
// of every approved entry, otherwise the latest approved value (by visit date, then
// arrival). Example entries and example projects are left out while example data is
// off, as on every staff list. The public site reads v_project_goal_progress.

const MONTH_YEAR = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const WHOLE = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const DECIMAL = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/** "1,050" or "12.5": whole numbers without decimals, others with up to two. */
export function formatGoalNumber(value) {
  const n = Number(value ?? 0);
  return Number.isInteger(n) ? WHOLE.format(n) : DECIMAL.format(n);
}

/** 'YYYY-MM-DD' → "by Dec 2026", or '' without a date. */
export function goalDateText(iso) {
  if (!iso) return '';
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? '' : `by ${MONTH_YEAR.format(d)}`;
}

/** The indicator's words in a sentence: "Wash stations built" → "wash stations built". */
function inSentence(label) {
  const s = String(label ?? '').trim();
  if (!s) return '';
  // Keep acronyms and names ("SRCA visits") as they are.
  return /^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s;
}

/**
 * "105 of 150 wash stations built" (the goal's indicator name in sentence case), or
 * "Ongoing since 2025" for a project without a goal.
 * @param {{hasGoal: boolean, value: number, target: number, label: string, sinceYear: number|null}} g
 */
export function goalText(g) {
  if (!g?.hasGoal) return g?.sinceYear ? `Ongoing since ${g.sinceYear}` : 'Ongoing';
  const words = inSentence(g.label);
  return `${formatGoalNumber(g.value)} of ${formatGoalNumber(g.target)}${words ? ` ${words}` : ''}`;
}

/**
 * @typedef {object} GoalProgress
 * @property {number} projectId
 * @property {'goal'|'ongoing'} mode      what the project chose
 * @property {boolean} hasGoal            mode 'goal' with an indicator and a target
 * @property {number|null} metricId
 * @property {string|null} label          the indicator's name
 * @property {string|null} unit
 * @property {string|null} valueType
 * @property {string|null} aggregation
 * @property {boolean} retired            the goal's indicator was removed
 * @property {number|null} target
 * @property {string|null} date           'YYYY-MM-DD' or null
 * @property {number} value               approved total (sum) or latest approved value
 * @property {number|null} pct            floored, 0-100, null without a goal
 * @property {number|null} sinceYear      the year the project started
 * @property {string|null} lastApprovedVisitDate
 * @property {string} text                goalText()
 * @property {string} dateText            goalDateText()
 */

/**
 * Goal progress of some projects (staff reading, see above).
 * @param {number[]} projectIds
 * @param {{trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<Map<number, GoalProgress>>}
 */
export async function goalProgressFor(projectIds, { trx } = {}) {
  const q = trx ?? db;
  const ids = [...new Set((projectIds ?? []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!ids.length) return new Map();
  // CTEs: p = the projects asked for; vals = every approved value of each project's goal
  // indicator; agg = their total and the latest one (by visit date, then arrival, then
  // id, so ties are stable); last_visit = the newest approved entry of any kind, for
  // "Latest update". Adjustments (DECISIONS §160): their signed value is part of the
  // total (floored at 0), but they are never the latest reading and never the
  // "Latest update" date. The ids are one bound array (any(?::bigint[])), never interpolated.
  const { rows } = await q.raw(
    `with p as (
       select p.id, p.progress_mode, p.goal_metric_id, p.goal_target, p.goal_date::text as goal_date,
              extract(year from p.start_date)::int as since_year, p.is_example
         from projects p
        where p.id = any(?::bigint[])
     ),
     vals as (
       select r.project_id, v.value, r.visit_date, r.received_at, r.id as report_id,
              (r.entry_type = 'adjustment') as is_adjustment
         from p
         join field_reports r on r.project_id = p.id and r.status = 'approved'
         join field_metric_values v on v.report_id = r.id and v.metric_definition_id = p.goal_metric_id
        where p.progress_mode = 'goal'
          and (srca_show_example_data() or not (r.is_example or p.is_example))
     ),
     agg as (
       select project_id,
              -- A sum needs at least one entry: adjustments alone are no reading (§161).
              case when bool_or(not is_adjustment) then greatest(sum(value), 0) end as total,
              (array_agg(value order by visit_date desc, received_at desc, report_id desc)
                 filter (where not is_adjustment))[1] as latest
         from vals
        group by project_id
     ),
     last_visit as (
       select r.project_id, max(r.visit_date)::text as last_date
         from field_reports r
         join p on p.id = r.project_id
        where r.status = 'approved'
          and r.entry_type <> 'adjustment'
          and (srca_show_example_data() or not (r.is_example or p.is_example))
        group by r.project_id
     )
     select p.id as project_id, p.progress_mode, p.goal_metric_id, p.goal_target, p.goal_date, p.since_year,
            md.unit, md.value_type, md.aggregation, md.retired_at,
            coalesce(pv.label, dv.label, md.key) as label,
            case when md.aggregation = 'sum' then a.total else a.latest end as value,
            lv.last_date
       from p
       left join metric_definitions md on md.id = p.goal_metric_id
       left join metric_definition_versions pv on pv.id = md.published_version_id
       left join metric_definition_versions dv on dv.id = md.draft_version_id
       left join agg a on a.project_id = p.id
       left join last_visit lv on lv.project_id = p.id`,
    [ids],
  );
  const out = new Map();
  for (const r of rows) {
    const target = r.goal_target == null ? null : Number(r.goal_target);
    // An Ongoing project keeps its old goal stored (switching back restores it) but has
    // no goal to show.
    const hasGoal = r.progress_mode === 'goal' && r.goal_metric_id != null && target > 0;
    const value = r.value == null ? 0 : Number(r.value);
    const g = {
      projectId: Number(r.project_id),
      mode: r.progress_mode === 'goal' ? 'goal' : 'ongoing',
      hasGoal,
      metricId: r.goal_metric_id == null ? null : Number(r.goal_metric_id),
      label: hasGoal ? r.label : null,
      unit: hasGoal ? r.unit : null,
      valueType: hasGoal ? r.value_type : null,
      aggregation: hasGoal ? r.aggregation : null,
      retired: Boolean(hasGoal && r.retired_at),
      target,
      date: r.goal_date ?? null,
      value,
      // Floored and capped, so a bar never shows 100% before the target is reached and
      // never overflows past it.
      pct: hasGoal ? Math.max(0, Math.min(100, Math.floor((100 * value) / target))) : null,
      sinceYear: r.since_year ?? null,
      lastApprovedVisitDate: r.last_date ?? null,
    };
    g.text = goalText(g);
    g.valueText = formatGoalNumber(value);
    g.targetText = hasGoal ? formatGoalNumber(target) : '';
    g.dateText = hasGoal ? goalDateText(g.date) : '';
    // "Ongoing" shows the latest update's date beside "Ongoing since" (brief 2.3.5).
    g.lastUpdateText = g.lastApprovedVisitDate ? `Latest update ${DAY.format(new Date(`${g.lastApprovedVisitDate}T00:00:00Z`))}` : '';
    out.set(g.projectId, g);
  }
  return out;
}
