// Indicator adjustments (DECISIONS §160; spec docs/specs/admin-adjustments.md §2–8): an
// admin's plus or minus correction to ONE indicator on ONE project, with a required
// reason. "6 households were counted twice across the October visits: take 6 off."
//
// An adjustment is a field_reports row like any entry (entry_type 'adjustment'; the
// reason in note, the "Applies to" date in visit_date, gps_status 'skipped',
// client_app_version 'admin', no check-ins, photos or consents) holding exactly one
// signed field_metric_values row. It is created waiting for review and goes through the
// normal review (Projects → To review, the entry page): an admin may approve their own,
// as with every entry (R20, DECISIONS §160 D2), and nobody else may. Once approved it
// counts toward every figure of an added-up indicator; the views' rules (R1–R3) keep it
// out of "As of" dates, entry counts and the choice of the newest period.
//
// Who may: metrics.approve (admins). Which indicators: added up (aggregation 'sum'), not
// a percentage, not removed (retired) and not example data. Which projects: live (not a
// draft, not in Recently deleted), and example projects only while example data is shown.
// The database trigger field_metric_values_sign_rules is the final guard on the number.
//
// Below 0 (DECISIONS §161, correcting §160): nothing done in the admin site may LOWER a
// project's signed total for an indicator to below 0, all time or within the month,
// quarter or year of a date it touches (belowZeroProblem). That covers making, approving
// and correcting an adjustment, approving a field worker's "Removed / lost" number,
// correcting an entry's numbers or date and withdrawing an entry (services/reports.js).
// A change that raises a total (an Add, a withdrawn removal) is never refused, even while
// the total is below 0, so a repair always goes through. A take-off still waiting for
// review (or sent back) already counts against the total when an adjustment is made,
// approved or corrected, so two waiting take-offs can't each pass on the same total. The
// check runs under a lock on the project row (FOR NO KEY UPDATE, one project at a time).
// It counts the rows the website counts for the project's figure (the views' example
// rule, COUNTS_FOR_PROJECT; DECISIONS §165), and so do the review card's totals.
// A total can still go below 0 without anyone here choosing it (a phone's Fix moves an
// approved entry back to waiting, so does "Keep the phone's version"), so Data →
// Indicators, "Where does this number come from?" and the review card show the signed
// total with a "below 0" mark; the website shows such a project as 0.
//
// The preview (DECISIONS §161) says what the website would show, by the views' rules
// (v_public_metric_entries, v_project_results, v_public_results): each project's figure
// floored at 0, a project counted only with at least one entry (an adjustment is not
// one), and for a monthly, quarterly or yearly indicator only the newest period with an
// entry (the project's own for its figure, SRCA's for the total). An adjustment dated in
// another period changes no website figure now, and the preview and the confirmation say
// so. A project with no approved entry for the indicator can't be adjusted: nothing
// would count.
//
// Who calls it: src/routes/admin/adjustments.js (the "Adjust an indicator" form and its
// live preview); services/reports.js (checkAdjustmentChange, assertNotBelowZero on
// approve, correct and withdraw); services/review.js (cardTotals for the review card).
// Tables written: field_reports, field_metric_values, audit_log ('report.adjust'). Read:
// projects, business_profiles(+versions), metric_definitions (services/metrics.js
// metricBasics).

import { z } from 'zod';
import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { audit } from './audit.js';
import { auditRequest } from './versions.js';
import { staffToday, formatDay } from './checkins.js';
import { formatFigure, metricBasics } from './metrics.js';
import { liveProjectSql } from './project-state.js';
import { shownOnProjectSql } from './public-safe.js';

/** Take off / Add: the sign of the amount. */
export const DIRECTIONS = Object.freeze({ take_off: 'Take off', add: 'Add' });

export const REASON_MIN = 10;
export const REASON_MAX = 2000;
const AMOUNT_MAX = 1e12;

// The length in months of each period an indicator can count over (metric_definitions.period).
const PERIOD_MONTHS = Object.freeze({ month: 1, quarter: 3, year: 12 });
const PERIOD_WORDS = Object.freeze({ month: 'month', quarter: 'quarter', year: 'year' });

const APPLIES_TO_MESSAGE = 'Enter the date it applies to: a date from 2000 up to today.';

// The form, field by field. Every message is the sentence shown under its field.
const idInput = (message) =>
  z.preprocess((v) => (v === '' || v == null ? undefined : v), z.coerce.number({ error: message }).int(message).positive(message).max(Number.MAX_SAFE_INTEGER, message));

const adjustmentSchema = z.object({
  metricId: idInput('That indicator was not found.'),
  projectId: idInput('Choose the project.'),
  direction: z.enum(Object.keys(DIRECTIONS), { error: 'Choose Take off or Add.' }),
  amount: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().replace(/,/g, '') : v),
    z
      .string({ error: 'Enter the amount.' })
      .min(1, 'Enter the amount.')
      .pipe(z.coerce.number({ error: 'Enter the amount as a number, for example 6.' }).finite('Enter the amount as a number, for example 6.'))
      .pipe(z.number().gt(0, 'Enter an amount above 0. Choose Take off to subtract.').max(AMOUNT_MAX, 'That number is too large.')),
  ),
  appliesTo: z.iso.date({ error: 'Enter the date it applies to, as a date like 2026-10-15.' }).refine((d) => d >= '2000-01-01', APPLIES_TO_MESSAGE),
  reason: z
    .string({ error: 'Write the reason for the adjustment.' })
    .trim()
    .min(REASON_MIN, `Write the reason for the adjustment: at least ${REASON_MIN} characters.`)
    .max(REASON_MAX, `Use at most ${REASON_MAX} characters.`),
});

/** A refusal tied to one field of the form (422), as the other admin forms answer. */
function fieldError(field, message, code = 'invalid_input') {
  return new HttpError(422, code, message, { field, fields: { [field]: message } });
}

function actorOf(opts) {
  const user = opts.user ?? opts.req?.user;
  if (!user) throw new HttpError(401, 'unauthenticated', 'Please sign in.');
  if (!can(user, 'metrics.approve')) throw new HttpError(403, 'forbidden', 'Only admins can adjust an indicator.');
  return user;
}

/**
 * The indicator, or a refusal when it can't be adjusted (spec §4.2 refusal wording).
 * @returns {Promise<object>} services/metrics.js rowToMetric shape
 */
export async function adjustableIndicator(metricId, conn = db) {
  const m = await metricBasics(metricId, conn);
  if (m.retiredAt) throw new HttpError(422, 'not_adjustable', 'This indicator was removed. Bring it back before adjusting it.');
  if (m.isExample) throw new HttpError(422, 'not_adjustable', 'Example indicators can’t be adjusted.');
  if (!m.canAdjust) {
    throw new HttpError(422, 'not_adjustable', 'Adjustments only work for indicators that are added up. For this one, correct the entry or record a new reading.');
  }
  return m;
}

/**
 * The projects an adjustment may go to: live projects, example ones only while example
 * data is shown, by name. A business is known by its business name (§10.2).
 * @returns {Promise<Array<{id: number, name: string, isExample: boolean}>>}
 */
export async function projectChoices(conn = db) {
  const rows = await conn('projects as p')
    .leftJoin('business_profiles as bp', 'bp.project_id', 'p.id')
    .leftJoin('business_profile_versions as bpv', 'bpv.id', conn.raw('coalesce(bp.draft_version_id, bp.published_version_id)'))
    .whereRaw(liveProjectSql('p'))
    .whereRaw('(srca_show_example_data() or not p.is_example)')
    .orderByRaw('lower(coalesce(bpv.name, p.name)), p.id')
    .select('p.id', conn.raw('coalesce(bpv.name, p.name) as name'), 'p.is_example');
  return rows.map((r) => ({ id: Number(r.id), name: r.name, isExample: Boolean(r.is_example) }));
}

/** One project an adjustment may go to (projectChoices' rule), or a refusal on the Project field. */
async function liveProject(conn, projectId, { lock = false } = {}) {
  const q = conn('projects as p')
    .leftJoin('business_profiles as bp', 'bp.project_id', 'p.id')
    .leftJoin('business_profile_versions as bpv', 'bpv.id', conn.raw('coalesce(bp.draft_version_id, bp.published_version_id)'))
    .where('p.id', projectId)
    .first('p.id', 'p.is_draft', 'p.deleted_at', 'p.is_example', conn.raw('coalesce(bpv.name, p.name) as name'), conn.raw('srca_show_example_data() as show_examples'));
  const p = await q;
  if (!p) throw fieldError('projectId', 'Choose the project.');
  if (p.deleted_at) throw fieldError('projectId', 'This project is in Recently deleted. Restore it first.', 'project_deleted');
  if (p.is_draft) throw fieldError('projectId', 'This project is still a draft. Add it first.');
  if (p.is_example && !p.show_examples) throw fieldError('projectId', 'Example data is switched off, so example projects can’t be adjusted.');
  if (lock) {
    // One adjustment per project at a time, so the below-0 check sees the other's result.
    await conn('projects').where({ id: projectId }).forNoKeyUpdate().first('id');
  }
  return p;
}


// ---------------------------------------------------------------------------------
// Periods and figures in words

/**
 * The first day of the month, quarter or year that holds `date` ('YYYY-MM-DD'), as the
 * views' date_trunc gives it; null for an indicator without a period (all time).
 * @param {string} period metric_definitions.period
 * @param {string} date
 * @returns {string|null}
 */
export function periodStart(period, date) {
  const months = PERIOD_MONTHS[period];
  if (!months || !date) return null;
  const [y, m] = String(date).slice(0, 10).split('-').map(Number);
  const first = Math.floor((m - 1) / months) * months + 1;
  return `${String(y).padStart(4, '0')}-${String(first).padStart(2, '0')}-01`;
}

// Sums of numeric values without float noise (0.1 + 0.2).
const round4 = (n) => Math.round(n * 1e4) / 1e4;
const sumOf = (list) => round4(list.reduce((a, x) => a + Number(x.value), 0));

/**
 * A figure in words with the indicator's own format ("1,240", "7.5"), signed with a
 * true minus ("−4") when below 0; with `unit`, its unit too ("−4 people", "62%").
 */
export function figureText(n, metric, { unit = false } = {}) {
  const f = formatFigure(Math.abs(n), { unit: metric.unit, valueType: metric.valueType });
  const number = `${n < 0 ? '−' : ''}${f.number}`;
  return unit && f.unit ? `${number} ${f.unit}` : number;
}

// A figure as the website shows it: never below 0 (R3).
const shown = (n, metric) => figureText(Math.max(n, 0), metric);

// " for this month", or nothing for all time.
const thisPeriod = (metric, from) => (from ? ` for this ${PERIOD_WORDS[metric.period]}` : '');
// " for the month from Sun, Nov 1, 2026", or nothing for all time.
const thePeriod = (metric, from) => (from ? ` for the ${PERIOD_WORDS[metric.period]} from ${formatDay(from, { long: true })}` : '');

// ---------------------------------------------------------------------------------
// The below-0 rule

// Which rows count toward a project's own figure, by the example rule of the views
// (v_public_metric_entries; DECISIONS §165): every row while example data is shown;
// otherwise a real entry on a real project, or any entry of an example project while
// "Show example projects on the website" is on. On `field_reports as fr` and
// `projects as p` (a constant, never input). Example entries the website hides no longer
// hold up a real project's total in the below-0 check.
const COUNTS_FOR_PROJECT =
  '(srca_show_example_data() or (not fr.is_example and not p.is_example) or (p.is_example and srca_show_example_projects()))';

/**
 * Does the entry `reportId` count toward its project's figure under that rule? A new
 * entry (no id yet) is judged by its project alone, as it takes the project's flag.
 */
async function changeCounts(conn, projectId, reportId) {
  const { rows } = await conn.raw(
    `select ${COUNTS_FOR_PROJECT} as counts
       from projects p
       left join field_reports fr on fr.id = ?::uuid and fr.project_id = p.id
      where p.id = ?`,
    [reportId, projectId],
  );
  return rows[0]?.counts !== false;
}

/**
 * What one project holds for some indicators, as stored: every approved number and,
 * with `reserve`, every take-off still waiting for review or sent back. The entry
 * `reportId` is left out (its old numbers are the caller's `before`).
 * @returns {Promise<Array<{metricId: number, value: number, date: string}>>}
 */
async function storedValues(conn, { projectId, metricIds, reportId = null, reserve = false }) {
  const rows = await conn('field_metric_values as v')
    .join('field_reports as fr', 'fr.id', 'v.report_id')
    .join('projects as p', 'p.id', 'fr.project_id')
    .where('fr.project_id', projectId)
    .whereRaw(COUNTS_FOR_PROJECT)
    .whereIn('v.metric_definition_id', metricIds)
    .modify((q) => {
      if (reportId) q.whereNot('fr.id', reportId);
    })
    .where((q) => {
      q.where('fr.status', 'approved');
      if (reserve) q.orWhere((w) => w.where('fr.entry_type', 'adjustment').whereIn('fr.status', ['pending_review', 'needs_changes']).where('v.value', '<', 0));
    })
    .select('v.metric_definition_id as metric_id', 'v.value', conn.raw('fr.visit_date::text as date'));
  return rows.map((r) => ({ metricId: Number(r.metric_id), value: Number(r.value), date: r.date }));
}

/**
 * The below-0 rule (DECISIONS §161) for one change to what one entry adds to one
 * project: `before` is what it adds now (nothing for an entry that doesn't count yet),
 * `after` what it adds once the change is made (nothing once withdrawn). For each
 * indicator, all time and each month, quarter or year of a date in either, the change is
 * refused only when it LOWERS the project's signed total to below 0: a change that
 * raises it, or leaves it, always passes, even while the total is below 0.
 * Locks the project row first (FOR NO KEY UPDATE) unless `lock` is false; call it in
 * the transaction that makes the change.
 * @param {import('knex').Knex} conn the transaction
 * @param {{projectId: number|string, reportId?: string|null,
 *   before?: Array<{metricId: number, value: number, date: string}>,
 *   after?: Array<{metricId: number, value: number, date: string}>, reserve?: boolean, lock?: boolean}} p
 *   reserve: take-offs still waiting count against the total (adjustments)
 * @returns {Promise<null|{metric: object, from: string|null, has: number, now: number, would: number}>}
 *   the first total it would take below 0: `has` without this entry, `now` with it as
 *   it is, `would` after the change; null when the change may go ahead
 */
export async function belowZeroProblem(conn, { projectId, reportId = null, before = [], after = [], reserve = false, lock = true }) {
  const metricIds = [...new Set([...before, ...after].map((x) => Number(x.metricId)))].sort((a, b) => a - b);
  if (!metricIds.length) return null;
  if (lock) await conn('projects').where({ id: projectId }).forNoKeyUpdate().first('id');
  // A change to an entry the website hides (an example entry while example data is off)
  // moves no figure anyone sees, so it can't take one below 0.
  if (!(await changeCounts(conn, projectId, reportId))) return null;
  const stored = await storedValues(conn, { projectId, metricIds, reportId, reserve });
  for (const metricId of metricIds) {
    const mine = (list) => list.filter((x) => Number(x.metricId) === metricId).map((x) => ({ value: Number(x.value), date: x.date }));
    const rows = stored.filter((x) => x.metricId === metricId);
    const was = mine(before);
    const will = mine(after);
    // With nothing below 0 stored or coming, no total can go below 0.
    if (rows.every((x) => x.value >= 0) && will.every((x) => x.value >= 0)) continue;
    const metric = await metricBasics(metricId, conn);
    // All time first, then each period a date of this entry falls in (old and new).
    const starts = [null, ...new Set([...was, ...will].map((x) => periodStart(metric.period, x.date)).filter(Boolean))];
    for (const from of starts) {
      const inScope = (list) => (from ? list.filter((x) => periodStart(metric.period, x.date) === from) : list);
      const has = sumOf(inScope(rows));
      const now = round4(has + sumOf(inScope(was)));
      const would = round4(has + sumOf(inScope(will)));
      if (would < 0 && would < now) return { metric, from, has, now, would };
    }
  }
  return null;
}

/**
 * The words of a below-0 refusal outside the Adjust form: "That would take People
 * reached for Clinic Outreach below 0 (6 → −4 people for the month from …)."
 * @param {{metric: object, from: string|null, now: number, would: number}} problem
 * @param {string} projectName
 */
export function belowZeroMessage(problem, projectName) {
  const { metric, from, now, would } = problem;
  // "<indicator> for <project>", never a possessive: "Wash stations at family homes’s"
  // read badly (review of c727501, DECISIONS §165).
  return `That would take ${metric.label} for ${projectName} below 0 (${figureText(now, metric)} → ${figureText(would, metric, { unit: true })}${thePeriod(metric, from)}).`;
}

/**
 * The words for a total left below 0 without an admin's choice ("Keep the phone's
 * version" sends an approved entry back to waiting, DECISIONS §161): which figure and by
 * how much, and that it counts as 0 meanwhile (§165).
 * @param {import('knex').Knex} conn
 * @param {number|string} projectId
 * @param {{metric: object, from: string|null, would: number}} problem from belowZeroProblem
 */
export async function belowZeroNotice(conn, projectId, problem) {
  const { metric, from, would } = problem;
  return `While it waits for review, ${metric.label} for ${await projectName(conn, projectId)} is below 0 (${figureText(would, metric, { unit: true })}${thePeriod(metric, from)}) and counts as 0, on the website too, until it is approved again or the removals are corrected.`;
}

/** A project's name as staff know it (a business by its business name, §10.2). */
async function projectName(conn, projectId) {
  const row = await conn('projects as p')
    .leftJoin('business_profiles as bp', 'bp.project_id', 'p.id')
    .leftJoin('business_profile_versions as bpv', 'bpv.id', conn.raw('coalesce(bp.draft_version_id, bp.published_version_id)'))
    .where('p.id', projectId)
    .first(conn.raw('coalesce(bpv.name, p.name) as name'));
  return row?.name ?? `Project ${projectId}`;
}

/**
 * The below-0 rule as a refusal (422 'below_zero'), or nothing: the check every path
 * in services/reports.js runs (approve, correct, withdraw). `field` names the box the
 * message belongs under (metric-<id> on the correction form, or a function of the
 * problem that names another box; false for none); `advice` follows the
 * message ("Send it back, or correct its number, before approving.").
 * @param {import('knex').Knex.Transaction} trx
 * @param {Parameters<typeof belowZeroProblem>[1] & {advice?: string, field?: boolean|((problem: object) => string)}} p
 */
export async function assertNotBelowZero(trx, { advice = '', field = true, ...p }) {
  const problem = await belowZeroProblem(trx, p);
  if (!problem) return;
  const message = `${belowZeroMessage(problem, await projectName(trx, p.projectId))}${advice ? ` ${advice}` : ''}`;
  const name = typeof field === 'function' ? field(problem) : `metric-${problem.metric.id}`;
  throw new HttpError(422, 'below_zero', message, field ? { field: name, fields: { [name]: message } } : { metricId: problem.metric.id });
}

/** The Adjust form's below-0 refusal (spec §4.2 wording), or nothing. */
function adjustRefusal(problem, project) {
  if (!problem) return null;
  // "It has" is the total as it stands, this adjustment included when it already counts
  // (`now`), not the total without it (`has`): a correction of an approved +5 on a
  // project at 1 said "it has −4" (review of c727501; DECISIONS §165).
  return fieldError('amount', `That would take ${project.name} below 0 (it has ${figureText(problem.now, problem.metric)}${thisPeriod(problem.metric, problem.from)}).`, 'below_zero');
}

// ---------------------------------------------------------------------------------
// What the website shows (the preview)

/**
 * One indicator's figures by the views' rules (v_public_metric_entries,
 * v_project_results, v_public_results; DECISIONS §160 R1–R3), for the preview: the
 * project's own figure (its newest period with an entry) and SRCA's total (the newest
 * period with an entry among the values that feed it), each project floored at 0 and
 * counted only with an entry. Read for any adjustable indicator, on the website or not,
 * so the preview can say what its figure is.
 * @returns {Promise<object>} see the return below
 */
async function websiteFigures(conn, metric, projectId) {
  const { rows } = await conn.raw(
    `select fr.project_id, fr.visit_date::text as date, (fr.entry_type = 'adjustment') as adj,
            (srca_show_example_data() or not (fr.is_example or p.is_example)) as in_totals,
            sum(v.value)::text as total
       from field_metric_values v
       join field_reports fr on fr.id = v.report_id and fr.status = 'approved'
       join projects p on p.id = fr.project_id
      where v.metric_definition_id = ? and ${liveProjectSql('p')}
        and (srca_show_example_data() or (not fr.is_example and not p.is_example)
             or (p.is_example and srca_show_example_projects()))
      group by 1, 2, 3, 4`,
    [metric.id],
  );
  const pid = Number(projectId);
  const list = rows.map((r) => ({ projectId: Number(r.project_id), date: r.date, adj: r.adj, inTotals: r.in_totals, value: Number(r.total), start: periodStart(metric.period, r.date) }));
  const newest = (xs) => xs.reduce((a, x) => (a === null || x > a ? x : a), null);
  const periodic = Boolean(PERIOD_MONTHS[metric.period]);
  const inWindow = (x, window) => !periodic || x.start === window;

  // The project's figure: its values in its own newest period with an entry.
  const own = list.filter((x) => x.projectId === pid);
  const hasEntry = own.some((x) => !x.adj);
  const projectWindow = periodic ? newest(own.filter((x) => !x.adj).map((x) => x.start)) : null;
  const projectRaw = sumOf(own.filter((x) => inWindow(x, projectWindow)));

  // SRCA's total: the values that may feed it, in the newest period with an entry among
  // them; each project's sum floored at 0, a project with only adjustments left out.
  const feed = list.filter((x) => x.inTotals);
  const srcaWindow = periodic ? newest(feed.filter((x) => !x.adj).map((x) => x.start)) : null;
  const perProject = new Map();
  for (const x of feed.filter((y) => inWindow(y, srcaWindow))) {
    const p = perProject.get(x.projectId) ?? { raw: 0, entries: 0 };
    p.raw = round4(p.raw + x.value);
    if (!x.adj) p.entries += 1;
    perProject.set(x.projectId, p);
  }
  const counted = [...perProject.entries()].filter(([, p]) => p.entries > 0);
  const srca = round4(counted.reduce((a, [, p]) => a + Math.max(p.raw, 0), 0));
  const srcaShare = perProject.get(pid)?.entries ? perProject.get(pid).raw : null;
  return { hasEntry, projectWindow, projectRaw, srcaWindow, srca, srcaShare, periodic };
}

/**
 * What an adjustment of `value` dated `appliesTo` changes on the website: the project's
 * figure and SRCA's total before and after, and a note when it changes no figure now
 * (dated in another period than the one the website shows) or the project is below 0.
 */
function websiteChange(fig, { metric, project, value, appliesTo, showExamples, offProjectPage = false }) {
  const start = periodStart(metric.period, appliesTo);
  const countsForProject = fig.hasEntry && (!fig.periodic || start === fig.projectWindow);
  const projectAfter = countsForProject ? round4(fig.projectRaw + value) : fig.projectRaw;
  // SRCA's total moves only when the adjustment is in its period and may feed it (an
  // example project's adjustment only while example data is shown), and the project
  // has an entry there; its share moves from its floor before to its floor after.
  const feeds = (showExamples || !project.is_example) && (!fig.periodic || start === fig.srcaWindow) && fig.srcaShare !== null;
  const srcaAfter = feeds ? round4(fig.srca - Math.max(fig.srcaShare, 0) + Math.max(fig.srcaShare + value, 0)) : fig.srca;
  const notes = [];
  if (fig.periodic && !countsForProject && fig.projectWindow) {
    const words = PERIOD_WORDS[metric.period];
    const shownFrom = formatDay(fig.projectWindow, { long: true });
    notes.push(
      start < fig.projectWindow
        ? `The website shows ${project.name} for the ${words} from ${shownFrom}, so an adjustment dated in an earlier ${words} changes no website figure. It still counts in Data → Indicators.`
        : `The website shows ${project.name} for the ${words} from ${shownFrom}. This counts there once an entry dated in the ${words} from ${formatDay(start, { long: true })} is approved.`,
    );
  }
  if (fig.projectRaw < 0) notes.push(`${project.name} is below 0 (${figureText(fig.projectRaw, metric, { unit: true })}${thePeriod(metric, fig.projectWindow)}); the website shows 0.`);
  // The preview reads the figures the website would show whether or not it shows them
  // (DECISIONS §161); it says so when it doesn't (review of c727501, §165).
  if (!(metric.isPublic && metric.isApproved)) {
    notes.push(`${metric.label} is not on the website, so these figures show only in the admin site until it is.`);
  } else if (offProjectPage) {
    notes.push(`${project.name}’s page does not show ${metric.label} (On website is off for it on the project page); SRCA’s total still counts it.`);
  }
  return { countsForProject, projectBefore: fig.projectRaw, projectAfter, srcaBefore: fig.srca, srcaAfter, note: notes.join(' ') || null };
}

/** The preview sentence: "Clinic Outreach: 120 → 114 people. SRCA total: 1,240 → 1,234 (after approval)." */
function previewText({ metric, project }, fig, change) {
  const unit = formatFigure(0, { unit: metric.unit }).unit;
  const scope = fig.periodic && fig.projectWindow ? ` for the ${PERIOD_WORDS[metric.period]} from ${formatDay(fig.projectWindow, { long: true })}` : '';
  const before = shown(change.projectBefore, metric);
  const u = unit ? ` ${unit}` : '';
  const projectPart = change.countsForProject ? `${before} → ${shown(change.projectAfter, metric)}${u}` : `${before}${u}, no change`;
  return `${project.name}${scope}: ${projectPart}. SRCA total: ${shown(change.srcaBefore, metric)} → ${shown(change.srcaAfter, metric)} (after approval).`;
}

// ---------------------------------------------------------------------------------
// Making an adjustment

/**
 * The checks that need the database, on the caller's connection: the indicator, the
 * project (with an approved entry for the indicator), whole numbers, the date on the
 * staff clock, what the website would show and the below-0 rule.
 * @returns the indicator, project, signed value, website change and below-0 problem
 */
async function check(conn, p, { lock = false } = {}) {
  const metric = await adjustableIndicator(p.metricId, conn);
  const project = await liveProject(conn, p.projectId, { lock });
  if (metric.valueType === 'integer' && !Number.isInteger(p.amount)) throw fieldError('amount', `${metric.label} is counted in whole numbers.`);
  if (p.appliesTo > (await staffToday({ trx: conn }))) throw fieldError('appliesTo', APPLIES_TO_MESSAGE);
  const value = p.direction === 'take_off' ? -p.amount : p.amount;
  const [fig, showExamples] = await Promise.all([
    websiteFigures(conn, metric, project.id),
    conn.raw('select srca_show_example_data() as on').then((r) => Boolean(r.rows[0].on)),
  ]);
  // Whether the project's own page shows this indicator: the one rule every public reader
  // uses (public-safe.js shownOnProjectSql), so an indicator unticked while Off website
  // (project_indicator_website_off, DECISIONS §164) is noted as off the page too.
  const onPage = await conn
    .raw(`select ${shownOnProjectSql('?::bigint', '?::bigint')} as shown`, [project.id, metric.id, project.id, metric.id])
    .then((r) => Boolean(r.rows[0].shown));
  // A project needs an entry to count at all (R3): an adjustment alone would never show.
  if (!fig.hasEntry) {
    throw fieldError('projectId', `${project.name} has no approved entry for ${metric.label} yet, so an adjustment would not count. Adjust it once an entry is approved.`, 'no_entry');
  }
  const change = websiteChange(fig, { metric, project, value, appliesTo: p.appliesTo, showExamples, offProjectPage: !onPage });
  const problem = await belowZeroProblem(conn, { projectId: project.id, after: [{ metricId: metric.id, value, date: p.appliesTo }], reserve: true, lock: false });
  return { metric, project, value, fig, change, problem };
}

/**
 * The live preview under the form (GET …/adjust/preview): the sentence, a note when it
 * changes no website figure now, or the first refusal for what has been typed so far.
 * Never writes. An incomplete form answers { text: null } rather than an error, since
 * the person is still typing.
 * @param {object} input the form's fields (metricId, projectId, direction, amount, appliesTo)
 * @param {{user?: object, req?: object}} opts
 * @returns {Promise<{text: string|null, note?: string|null, error: string|null, field?: string}>}
 */
export async function previewAdjustment(input, opts = {}) {
  actorOf(opts);
  // The reason is not needed for a preview.
  const parsed = adjustmentSchema.omit({ reason: true }).safeParse(input ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = String(issue?.path?.[0] ?? '');
    // Nothing chosen yet is not an error worth showing.
    const empty = (input?.[field] ?? '') === '';
    return { text: null, error: empty ? null : issue.message, field };
  }
  try {
    const out = await check(db, parsed.data);
    const refusal = adjustRefusal(out.problem, out.project);
    return { text: previewText(out, out.fig, out.change), note: out.change.note, error: refusal?.message ?? null, ...(refusal ? { field: 'amount' } : {}) };
  } catch (err) {
    if (err instanceof HttpError && err.status === 422) return { text: null, error: err.message, field: err.details?.field };
    throw err;
  }
}

/**
 * Make an adjustment (POST …/adjust). Validates, then in one transaction locks the
 * project, refuses a project with no entry and a result below 0, inserts the entry
 * (waiting for review, sent by this admin) and its one signed number, and writes the
 * audit row 'report.adjust'. `note` says when it changes no website figure now.
 * Throws a ZodError or a 422 HttpError with details.field for the form.
 * @param {{metricId: number|string, projectId: number|string, direction: 'take_off'|'add', amount: number|string, appliesTo: string, reason: string}} input
 * @param {{req?: object, user?: object}} opts
 * @returns {Promise<{id: string, value: number, projectId: number, metricId: number, note: string|null}>}
 */
export async function createAdjustment(input, opts = {}) {
  const user = actorOf(opts);
  const p = adjustmentSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    const out = await check(trx, p, { lock: true });
    const refusal = adjustRefusal(out.problem, out.project);
    if (refusal) throw refusal;
    const { metric, project, value } = out;
    const [report] = await trx('field_reports')
      .insert({
        project_id: project.id,
        entry_type: 'adjustment',
        submitted_by: user.id,
        device_created_at: trx.fn.now(),
        visit_date: p.appliesTo,
        note: p.reason,
        gps_status: 'skipped',
        client_app_version: 'admin',
        is_example: Boolean(project.is_example),
      })
      .returning(['id']);
    await trx('field_metric_values').insert({ report_id: report.id, metric_definition_id: metric.id, value });
    await audit(
      auditRequest(opts.req, user),
      {
        action: 'report.adjust',
        entityType: 'field_report',
        entityId: report.id,
        after: { projectId: Number(project.id), metricId: metric.id, value, appliesTo: p.appliesTo, reason: p.reason },
      },
      trx,
    );
    return { id: report.id, value, projectId: Number(project.id), metricId: metric.id, note: out.change.note };
  });
}

/**
 * The below-0 rule again for an adjustment that already exists, under a lock on its
 * project: when it is approved (approveEntry) and when it is corrected (staffEdit: the
 * new number and "Applies to" date; the indicator must still be adjustable and must not
 * change). Take-offs still waiting count against the total; the adjustment's own stored
 * number is replaced by the new one (it counts "now" only once approved). Throws the
 * form's 422 refusal (field `metric-<id>`).
 * @param {import('knex').Knex.Transaction} trx
 * @param {{reportId: string, projectId: number|string, metricId: number, value: number, appliesTo: string, editing?: boolean}} p
 */
export async function checkAdjustmentChange(trx, { reportId, projectId, metricId, value, appliesTo, editing = false }) {
  let field = `metric-${metricId}`;
  const relabel = (err) => {
    if (err instanceof HttpError && err.status === 422) {
      throw new HttpError(422, err.code, err.message, { field, fields: { [field]: err.message } });
    }
    throw err;
  };
  if (editing) await adjustableIndicator(metricId, trx).catch(relabel);
  else if (!(value < 0)) return;
  const current = await trx('field_metric_values as v')
    .join('field_reports as fr', 'fr.id', 'v.report_id')
    .where('v.report_id', reportId)
    .first('v.metric_definition_id', 'v.value', 'fr.status', trx.raw('fr.visit_date::text as date'));
  const before = current?.status === 'approved' ? [{ metricId: Number(current.metric_definition_id), value: Number(current.value), date: current.date }] : [];
  const problem = await belowZeroProblem(trx, { projectId, reportId, before, after: [{ metricId, value, date: appliesTo }], reserve: true });
  // Only the date moved: the refusal belongs under the date, not the number (§165).
  if (problem && current && Number(current.value) === Number(value) && current.date !== appliesTo) field = 'visitDate';
  if (problem) relabel(adjustRefusal(problem, { name: await projectName(trx, projectId) }));
}

// ---------------------------------------------------------------------------------
// The review card's project totals

/**
 * For review cards (DECISIONS §161): each number of an added-up indicator on these
 * entries with its project's signed total, all time or, for an indicator with a period,
 * within the period of the entry's date: now, and for an entry still waiting, after
 * approval. Only numbers worth a line get one: a minus number, or a total below 0 now
 * or after approval. Two queries for a whole page of cards.
 * @param {Array<{id: string, projectId: number, visitDate: string, status: string, metrics: Array<{metricId: number, value: number}>}>} entries
 * @returns {Promise<Map<string, Map<number, {now: number, after: number, belowZero: boolean, text: string}>>>}
 *   by entry id, then indicator id
 */
export async function cardTotals(entries, conn = db) {
  const out = new Map();
  const metricIds = [...new Set(entries.flatMap((e) => e.metrics.map((m) => Number(m.metricId))))];
  const projectIds = [...new Set(entries.map((e) => Number(e.projectId)))];
  if (!metricIds.length) return out;
  const defs = new Map(
    (
      await conn('metric_definitions')
        .whereIn('id', metricIds)
        .where('aggregation', 'sum')
        .whereRaw("lower(btrim(unit)) not in ('percent', '%')")
        .select('id', 'unit', 'value_type', 'period')
    ).map((d) => [Number(d.id), { id: Number(d.id), unit: d.unit, valueType: d.value_type, period: d.period }]),
  );
  if (!defs.size) return out;
  const rows = await conn('field_metric_values as v')
    .join('field_reports as fr', 'fr.id', 'v.report_id')
    .join('projects as p', 'p.id', 'fr.project_id')
    .whereIn('fr.project_id', projectIds)
    .whereRaw(COUNTS_FOR_PROJECT)
    .whereIn('v.metric_definition_id', [...defs.keys()])
    .where('fr.status', 'approved')
    .select('fr.project_id', 'v.metric_definition_id as metric_id', 'v.value', conn.raw('fr.visit_date::text as date'));
  const stored = rows.map((r) => ({ projectId: Number(r.project_id), metricId: Number(r.metric_id), value: Number(r.value), date: r.date }));
  for (const e of entries) {
    const waiting = ['pending_review', 'needs_changes'].includes(e.status);
    const lines = new Map();
    for (const m of e.metrics) {
      const metric = defs.get(Number(m.metricId));
      if (!metric) continue;
      const from = periodStart(metric.period, e.visitDate);
      const scoped = stored.filter((x) => x.projectId === Number(e.projectId) && x.metricId === metric.id && (!from || periodStart(metric.period, x.date) === from));
      const now = sumOf(scoped);
      const after = waiting ? round4(now + Number(m.value)) : now;
      if (!(Number(m.value) < 0 || now < 0 || after < 0)) continue;
      const scope = from ? ` for the ${PERIOD_WORDS[metric.period]} from ${formatDay(from)}` : '';
      const text = waiting
        ? `Project total${scope}: ${figureText(now, metric)} → ${figureText(after, metric, { unit: true })} after approval`
        : `Project total${scope}: ${figureText(now, metric, { unit: true })}`;
      lines.set(metric.id, { now, after, belowZero: waiting ? after < 0 : now < 0, text });
    }
    if (lines.size) out.set(e.id, lines);
  }
  return out;
}
