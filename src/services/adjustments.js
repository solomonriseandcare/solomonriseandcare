// Indicator adjustments (DECISIONS §158; spec docs/specs/admin-adjustments.md §2–8): an
// admin's plus or minus correction to ONE indicator on ONE project, with a required
// reason. "6 households were counted twice across the October visits: take 6 off."
//
// An adjustment is a field_reports row like any entry (entry_type 'adjustment'; the
// reason in note, the "Applies to" date in visit_date, gps_status 'skipped',
// client_app_version 'admin', no check-ins, photos or consents) holding exactly one
// signed field_metric_values row. It is created waiting for review and goes through the
// normal review (Projects → To review, the entry page): an admin may approve their own,
// as with every entry (R20, DECISIONS §158 D2), and nobody else may. Once approved it
// counts toward every figure of an added-up indicator; the views' rules (R1–R3) keep it
// out of "As of" dates, entry counts and the choice of the newest period.
//
// Who may: metrics.approve (admins). Which indicators: added up (aggregation 'sum'), not
// a percentage, not removed (retired) and not example data. Which projects: live (not a
// draft, not in Recently deleted), and example projects only while example data is shown.
// The database trigger field_metric_values_sign_rules is the final guard on the number.
//
// Below 0: the project's approved total for the indicator (all time, and within the
// month, quarter or year of the "Applies to" date when the indicator has a period),
// including approved adjustments and field removals, must not go below 0. A take-off
// still waiting for review (or sent back) already counts against the total, so two
// waiting take-offs can't each pass on the same total. The check runs under a lock on
// the project row (FOR NO KEY UPDATE, one project at a time) when an adjustment is made,
// and again when one is approved (approveEntry) or corrected (staffEdit), through
// checkAdjustmentChange below.
//
// Who calls it: src/routes/admin/adjustments.js (the "Adjust an indicator" form and its
// live preview). Tables written: field_reports, field_metric_values, audit_log
// ('report.adjust'). Read: projects, business_profiles(+versions), metric_definitions
// (services/metrics.js metricBasics).

import { z } from 'zod';
import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { audit } from './audit.js';
import { auditRequest } from './versions.js';
import { staffToday, formatDay } from './checkins.js';
import { formatFigure, metricBasics } from './metrics.js';
import { liveProjectSql } from './project-state.js';

/** Take off / Add: the sign of the amount. */
export const DIRECTIONS = Object.freeze({ take_off: 'Take off', add: 'Add' });

export const REASON_MIN = 10;
export const REASON_MAX = 2000;
const AMOUNT_MAX = 1e12;

// The length of each period an indicator can count over (metric_definitions.period).
const PERIOD_STEP = Object.freeze({ month: '1 month', quarter: '3 months', year: '1 year' });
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

/**
 * The approved totals an adjustment changes: the project's and SRCA's (live projects,
 * example ones only while shown), all time and within the period of `appliesTo` when
 * the indicator has one. Approved adjustments and field removals are included, so the
 * figures are what the website adds up (before its floor at 0). The project's totals
 * also take off every take-off still waiting (pending_review or needs_changes), so a
 * waiting take-off reserves its amount; `excludeReportId` leaves out the adjustment
 * being approved or corrected (its own old value).
 */
async function approvedTotals(conn, { metric, projectId, appliesTo, excludeReportId = null }) {
  const step = PERIOD_STEP[metric.period];
  let from = null;
  let to = null;
  if (step) {
    const { rows } = await conn.raw(`select date_trunc(?, ?::date)::date::text as f, (date_trunc(?, ?::date) + ?::interval)::date::text as t`, [
      metric.period,
      appliesTo,
      metric.period,
      appliesTo,
      step,
    ]);
    ({ f: from, t: to } = rows[0]);
  }
  const inPeriod = step ? 'fr.visit_date >= ?::date and fr.visit_date < ?::date' : 'true';
  const periodBindings = step ? [from, to] : [];
  const { rows } = await conn.raw(
    `select coalesce(sum(v.value) filter (where fr.project_id = ?), 0)::text as project_all,
            coalesce(sum(v.value) filter (where fr.project_id = ? and ${inPeriod}), 0)::text as project_period,
            coalesce(sum(v.value) filter (where fr.status = 'approved' and (srca_show_example_data() or not (p.is_example or fr.is_example))), 0)::text as srca_all,
            coalesce(sum(v.value) filter (where fr.status = 'approved' and (srca_show_example_data() or not (p.is_example or fr.is_example)) and ${inPeriod}), 0)::text as srca_period
       from field_metric_values v
       join field_reports fr on fr.id = v.report_id
       join projects p on p.id = fr.project_id
      where v.metric_definition_id = ? and ${liveProjectSql('p')}
        and fr.id is distinct from ?::uuid
        and (fr.status = 'approved'
             or (fr.entry_type = 'adjustment' and fr.status in ('pending_review', 'needs_changes') and v.value < 0 and fr.project_id = ?))`,
    [projectId, projectId, ...periodBindings, ...periodBindings, metric.id, excludeReportId, projectId],
  );
  const r = rows[0];
  return {
    from,
    to,
    projectAll: Number(r.project_all),
    projectPeriod: Number(r.project_period),
    srcaAll: Number(r.srca_all),
    srcaPeriod: Number(r.srca_period),
  };
}

// A figure in words, with the indicator's own format ("1,240", "7.5"): never below 0,
// as the website shows it (R3).
const shown = (n, metric) => formatFigure(Math.max(n, 0), { unit: metric.unit, valueType: metric.valueType }).number;

/**
 * The checks that need the database, on the caller's connection: the indicator, the
 * project, whole numbers, the date on the staff clock and the below-0 rule.
 * @returns the indicator, project, signed value and totals
 */
async function check(conn, p, { lock = false } = {}) {
  const metric = await adjustableIndicator(p.metricId, conn);
  const project = await liveProject(conn, p.projectId, { lock });
  if (metric.valueType === 'integer' && !Number.isInteger(p.amount)) throw fieldError('amount', `${metric.label} is counted in whole numbers.`);
  if (p.appliesTo > (await staffToday({ trx: conn }))) throw fieldError('appliesTo', APPLIES_TO_MESSAGE);
  const value = p.direction === 'take_off' ? -p.amount : p.amount;
  const totals = await approvedTotals(conn, { metric, projectId: project.id, appliesTo: p.appliesTo });
  return { metric, project, value, totals };
}

/** The below-0 refusal (spec §4.2), or nothing. */
function belowZero({ metric, project, value, totals }) {
  const has = (n) => formatFigure(n, { unit: metric.unit, valueType: metric.valueType }).number;
  if (totals.projectAll + value < 0) {
    return fieldError('amount', `That would take ${project.name} below 0 (it has ${has(totals.projectAll)}).`, 'below_zero');
  }
  if (totals.from && totals.projectPeriod + value < 0) {
    return fieldError('amount', `That would take ${project.name} below 0 (it has ${has(totals.projectPeriod)} for this ${PERIOD_WORDS[metric.period]}).`, 'below_zero');
  }
  return null;
}

/** The preview sentence: "Clinic Outreach: 120 → 114 people. SRCA total: 1,240 → 1,234 (after approval)." */
function previewText({ metric, project, value, totals }) {
  const periodic = Boolean(totals.from);
  const before = periodic ? totals.projectPeriod : totals.projectAll;
  const srca = periodic ? totals.srcaPeriod : totals.srcaAll;
  const unit = formatFigure(0, { unit: metric.unit }).unit;
  const scope = periodic ? ` for the ${PERIOD_WORDS[metric.period]} from ${formatDay(totals.from, { long: true })}` : '';
  return `${project.name}${scope}: ${shown(before, metric)} → ${shown(before + value, metric)}${unit ? ` ${unit}` : ''}. SRCA total: ${shown(srca, metric)} → ${shown(srca + value, metric)} (after approval).`;
}

/**
 * The live preview under the form (GET …/adjust/preview): the sentence, or the first
 * refusal for what has been typed so far. Never writes. An incomplete form answers
 * { text: null } rather than an error, since the person is still typing.
 * @param {object} input the form's fields (metricId, projectId, direction, amount, appliesTo)
 * @param {{user?: object, req?: object}} opts
 * @returns {Promise<{text: string|null, error: string|null, field?: string}>}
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
    const refusal = belowZero(out);
    return { text: previewText(out), error: refusal?.message ?? null, ...(refusal ? { field: 'amount' } : {}) };
  } catch (err) {
    if (err instanceof HttpError && err.status === 422) return { text: null, error: err.message, field: err.details?.field };
    throw err;
  }
}

/**
 * Make an adjustment (POST …/adjust). Validates, then in one transaction locks the
 * project, refuses a result below 0, inserts the entry (waiting for review, sent by
 * this admin) and its one signed number, and writes the audit row 'report.adjust'.
 * Throws a ZodError or a 422 HttpError with details.field for the form.
 * @param {{metricId: number|string, projectId: number|string, direction: 'take_off'|'add', amount: number|string, appliesTo: string, reason: string}} input
 * @param {{req?: object, user?: object}} opts
 * @returns {Promise<{id: string, value: number, projectId: number, metricId: number}>}
 */
export async function createAdjustment(input, opts = {}) {
  const user = actorOf(opts);
  const p = adjustmentSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    const out = await check(trx, p, { lock: true });
    const refusal = belowZero(out);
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
    return { id: report.id, value, projectId: Number(project.id), metricId: metric.id };
  });
}

/**
 * The below-0 rule again for an adjustment that already exists, under a lock on its
 * project: when it is approved (approveEntry: only a take-off can lower the total) and
 * when it is corrected (staffEdit: the new number and "Applies to" date; the indicator
 * must still be adjustable and must not change). Its own current value is left out of
 * the totals. Throws the form's 422 refusal (field `metric-<id>`).
 * @param {import('knex').Knex.Transaction} trx
 * @param {{reportId: string, projectId: number|string, metricId: number, value: number, appliesTo: string, editing?: boolean}} p
 */
export async function checkAdjustmentChange(trx, { reportId, projectId, metricId, value, appliesTo, editing = false }) {
  const field = `metric-${metricId}`;
  const relabel = (err) => {
    if (err instanceof HttpError && err.status === 422) {
      throw new HttpError(422, err.code, err.message, { field, fields: { [field]: err.message } });
    }
    throw err;
  };
  let metric;
  if (editing) {
    metric = await adjustableIndicator(metricId, trx).catch(relabel);
  } else {
    if (!(value < 0)) return;
    metric = await metricBasics(metricId, trx);
  }
  await trx('projects').where({ id: projectId }).forNoKeyUpdate().first('id');
  const project = await trx('projects as p')
    .leftJoin('business_profiles as bp', 'bp.project_id', 'p.id')
    .leftJoin('business_profile_versions as bpv', 'bpv.id', trx.raw('coalesce(bp.draft_version_id, bp.published_version_id)'))
    .where('p.id', projectId)
    .first('p.id', trx.raw('coalesce(bpv.name, p.name) as name'));
  const totals = await approvedTotals(trx, { metric, projectId, appliesTo, excludeReportId: reportId });
  const refusal = belowZero({ metric, project, value, totals });
  if (refusal) relabel(refusal);
}
