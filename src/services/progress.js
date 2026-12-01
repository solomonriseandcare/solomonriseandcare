// Project progress (§5.3 v_project_progress): one reading for the admin, the field app
// (§10.2 bars) and, from phase 3, the Project board. The percentages are computed in
// the view, never here, so every screen shows the same number; this module only
// shapes the row and words its label.

import db from '../db.js';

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
  const row = await q('v_checkins as c')
    .where({ 'c.project_status': 'active', 'c.is_tracked': true })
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
