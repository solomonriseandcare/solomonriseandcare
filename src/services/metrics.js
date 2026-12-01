// Metric definitions (§5.2, §9.6): what each number from the field means, how it is
// added up for the public site, and whether an admin has approved it for the public.
//
// Two separate gates decide whether a number reaches the website (v_public_metrics):
//   * its public text (label, "What this number means", "How we avoid counting
//     twice") is published through the shared versions service (§5.1), and
//   * an admin approved the definition (approved_by/at) and switched it public.
// Only admins edit or approve (§4 "Metric definitions: edit and approve"; editors and
// viewers view).
//
// Decisions this file implements (the spec leaves them open):
// * Changing how a number is counted (unit, type, currency, how entries are combined,
//   the period) clears its approval. Those settings change what the public figure is,
//   and approval is the deliberate "this is right" step; letting an edit carry an old
//   approval would publish a different figure nobody approved. Showing it publicly or
//   moving it to another pillar does not change the figure, so it keeps its approval.
// * Approval needs a published meaning that is SRCA's own: the seeds' "Needs SRCA
//   definition: …" text (§5.2) can't go public as the explanation of a number.
// * A new definition's first text is published straight away, as the seeds' are, so
//   the field app and the numbers picker show its label at once; it stays off the
//   website until approved and switched public.
// * The key is made from the first label and never changes: code resolves the
//   entry-type defaults by key (services/checkins.js).

import { z } from 'zod';
import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { audit } from './audit.js';
import { auditRequest, discardDraft, getDraft, getLive, listVersions, publish, restore, saveDraft } from './versions.js';
import { formatDay, staffToday } from './checkins.js';

export const VALUE_TYPE_LABELS = Object.freeze({
  integer: 'Whole number (for example 12 people)',
  decimal: 'Number that can have decimals (for example 7.5 hours)',
  currency: 'Amount of money',
});

export const AGGREGATION_LABELS = Object.freeze({
  sum: 'Add up every approved entry',
  latest: 'Use each project’s latest entry, then add the projects together',
  max: 'Use the highest entry',
});

export const PERIOD_LABELS = Object.freeze({
  month: 'The most recent month with entries',
  quarter: 'The most recent 3 months (quarter) with entries',
  year: 'The most recent year with entries',
  all_time: 'All time',
});

// unit is free text (§5.2): both spellings an admin might use mean a percentage, the
// same test v_public_metrics uses to average rather than add.
const isPercentUnit = (unit) => /^\s*(percent|%)\s*$/i.test(unit ?? '');

const NUMBER_FMT = [0, 1, 2].map((d) => new Intl.NumberFormat('en-US', { maximumFractionDigits: d }));

/**
 * A figure for display: "1,234" + "people", or "45%" with no separate unit. Whole
 * numbers show no decimals; averages (percentages) keep one, money two. The one number
 * format of every public figure (Our impact, project and business pages, the map's
 * cards), so it lives with the metrics rather than in a route: services/pins.js needs
 * it too, and a service importing a route made an import cycle.
 * @param {string|number} value numeric from the database (numeric arrives as a string)
 * @param {{unit?: string|null, valueType?: string}} meta
 * @returns {{number: string, unit: string|null}}
 */
export function formatFigure(value, { unit, valueType } = {}) {
  const n = Number(value);
  const digits = Number.isInteger(n) ? 0 : valueType === 'currency' ? 2 : 1;
  const number = NUMBER_FMT[digits].format(n);
  return isPercentUnit(unit) ? { number: `${number}%`, unit: null } : { number, unit: unit ?? null };
}

/** The settings whose change alters the public figure, so they clear approval. */
const COUNTING_FIELDS = ['unit', 'value_type', 'currency', 'aggregation', 'period'];

const PLACEHOLDER_PREFIX = /^\s*needs srca definition/i;

/**
 * Why this text can't be the public explanation of an approved number, or null. The
 * meaning must be SRCA's own (see the header); "How we avoid counting twice" may stay
 * empty (the public figure then shows no counting rule) but never the seed's
 * placeholder, which would otherwise appear on Our impact word for word.
 * @param {{definition_text?: string|null, dedupe_rule_text?: string|null}|undefined} v a metric_definition_versions row
 */
function notPublicReady(v) {
  if (!v?.definition_text?.trim() || PLACEHOLDER_PREFIX.test(v.definition_text)) return { field: 'definitionText', what: 'what this number means' };
  if (v.dedupe_rule_text && PLACEHOLDER_PREFIX.test(v.dedupe_rule_text)) return { field: 'dedupeRuleText', what: 'how you avoid counting twice (or leave it empty)' };
  return null;
}

const idSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

function parseId(id) {
  const r = idSchema.safeParse(id);
  if (!r.success) throw new HttpError(404, 'not_found', 'That number was not found.');
  return r.data;
}

function actorOf(opts) {
  const user = opts.user ?? opts.req?.user;
  if (!user) throw new HttpError(401, 'unauthenticated', 'Please sign in.');
  return user;
}

const bool = z.preprocess((v) => v === true || v === 'true' || v === 'on' || v === '1', z.boolean());

const settingsSchema = z
  .object({
    unit: z.string({ error: 'Say what the number counts, for example “people”.' }).trim().min(1, 'Say what the number counts, for example “people”.').max(40, 'Use at most 40 characters.'),
    valueType: z.enum(Object.keys(VALUE_TYPE_LABELS), { error: 'Choose what kind of number it is.' }),
    currency: z.preprocess(
      (v) => (typeof v === 'string' ? v.trim().toUpperCase() || null : (v ?? null)),
      z.string().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code, for example SBD or USD.').nullable(),
    ),
    aggregation: z.enum(Object.keys(AGGREGATION_LABELS), { error: 'Choose how entries are combined.' }),
    period: z.enum(Object.keys(PERIOD_LABELS), { error: 'Choose the period the website shows.' }),
    pillarId: z.preprocess((v) => (v === '' || v == null ? null : v), z.coerce.number().int().positive().nullable()),
    isPublic: bool.default(false),
    publicOrder: z.preprocess(
      (v) => (v === '' || v == null ? 0 : v),
      z.coerce.number({ error: 'Use a whole number from 0 to 999.' }).int('Use a whole number from 0 to 999.').min(0, 'Use a whole number from 0 to 999.').max(999, 'Use a whole number from 0 to 999.'),
    ),
  })
  // §5.2: currency defaults to SBD for revenue; the database requires one exactly when
  // the number is money, so the default is applied here rather than refused.
  .transform((s) => ({ ...s, currency: s.valueType === 'currency' ? (s.currency ?? 'SBD') : null }));

const textSchema = z.object({
  label: z.string().trim().min(1, 'Give the number a name.').max(80, 'Use at most 80 characters.'),
  definitionText: z.string().trim().max(2000, 'Use at most 2000 characters.').default(''),
  dedupeRuleText: z.preprocess((v) => (typeof v === 'string' && !v.trim() ? null : v), z.string().trim().max(2000, 'Use at most 2000 characters.').nullable()).default(null),
});

function rowToMetric(r) {
  return {
    id: r.id,
    key: r.key,
    label: r.label ?? r.key,
    liveLabel: r.live_label ?? null,
    definitionText: r.definition_text ?? '',
    dedupeRuleText: r.dedupe_rule_text ?? null,
    unit: r.unit,
    valueType: r.value_type,
    valueTypeLabel: VALUE_TYPE_LABELS[r.value_type] ?? r.value_type,
    currency: r.currency,
    aggregation: r.aggregation,
    aggregationLabel: AGGREGATION_LABELS[r.aggregation] ?? r.aggregation,
    period: r.period,
    periodLabel: PERIOD_LABELS[r.period] ?? r.period,
    pillarId: r.pillar_id,
    pillarName: r.pillar_name ?? null,
    isPublic: r.is_public,
    publicOrder: r.public_order ?? 0,
    isApproved: r.approved_at != null,
    approvedAt: r.approved_at,
    approvedByName: r.approved_by_name ?? null,
    isExample: r.is_example,
    hasLiveText: r.published_version_id != null,
    hasUnpublishedText: r.draft_version_id != null && r.draft_version_id !== r.published_version_id,
    needsDefinition: notPublicReady({ definition_text: r.live_definition_text, dedupe_rule_text: r.live_dedupe_rule_text }) != null,
    valueCount: r.value_count ?? 0,
    updatedAt: r.updated_at,
    // The one sentence the list shows: where this number stands on the way to the site.
    stateLabel: r.approved_at && r.is_public ? 'On the website' : r.approved_at ? 'Approved, not shown' : 'Not approved',
  };
}

function baseQuery(conn = db) {
  return conn('metric_definitions as md')
    .leftJoin('metric_definition_versions as lv', 'lv.id', 'md.published_version_id')
    .leftJoin('metric_definition_versions as dv', 'dv.id', db.raw('coalesce(md.draft_version_id, md.published_version_id)'))
    .leftJoin('pillars as pl', 'pl.id', 'md.pillar_id')
    .leftJoin('users as au', 'au.id', 'md.approved_by')
    .select(
      'md.*',
      // Staff see the working copy, as in the numbers picker (checkins.js metricCatalog).
      db.raw('coalesce(dv.label, lv.label) as label'),
      'dv.definition_text',
      'dv.dedupe_rule_text',
      'lv.label as live_label',
      'lv.definition_text as live_definition_text',
      'lv.dedupe_rule_text as live_dedupe_rule_text',
      'pl.name as pillar_name',
      db.raw("coalesce(nullif(au.display_name, ''), au.email::text) as approved_by_name"),
      db.raw('(select count(*) from field_metric_values v where v.metric_definition_id = md.id)::int as value_count'),
    );
}

/** Every definition, by label, for the list screen. */
export async function listMetrics() {
  const rows = await baseQuery().orderByRaw('lower(coalesce(dv.label, lv.label, md.key)), md.id');
  return rows.map(rowToMetric);
}

/** One definition with its text versions, or 404. */
export async function getMetric(id) {
  const metricId = parseId(id);
  const row = await baseQuery().where('md.id', metricId).first();
  if (!row) throw new HttpError(404, 'not_found', 'That number was not found.');
  const [live, draft, versions] = await Promise.all([getLive('metric_definition', metricId), getDraft('metric_definition', metricId), listVersions('metric_definition', metricId)]);
  return { ...rowToMetric(row), live, draft, versions };
}

/** Pillars for the form's "Which pillar is it about?" choice. */
export async function pillarChoices() {
  return db('pillars').orderBy('sort_order').select('id', 'name');
}

/** lower_snake key from a label, made unique with a number when needed. */
async function keyFor(trx, label) {
  let base = label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50);
  if (!/^[a-z]/.test(base)) base = `number_${base}`.replace(/_+$/, '');
  let key = base;
  for (let n = 2; await trx('metric_definitions').where({ key }).first('id'); n += 1) key = `${base}_${n}`;
  return key;
}

/**
 * "+ New number" (§9.6): a definition with its first text, not public and not approved.
 * @param {unknown} input settings and text fields together
 * @returns {Promise<{id: number, key: string}>}
 */
export async function createMetric(input, opts = {}) {
  const user = actorOf(opts);
  // Both halves are checked before either is reported, so the form marks every
  // problem at once instead of one per submit.
  const settingsResult = settingsSchema.safeParse({ ...input, isPublic: false });
  const textResult = textSchema.safeParse(input ?? {});
  if (!settingsResult.success || !textResult.success) {
    throw new z.ZodError([...(textResult.error?.issues ?? []), ...(settingsResult.error?.issues ?? [])]);
  }
  const settings = settingsResult.data;
  const text = textResult.data;
  return db.transaction(async (trx) => {
    if (settings.pillarId && !(await trx('pillars').where({ id: settings.pillarId }).first('id'))) {
      throw new HttpError(422, 'unknown_pillar', 'Choose one of the pillars.', { field: 'pillarId' });
    }
    const key = await keyFor(trx, text.label);
    const [row] = await trx('metric_definitions')
      .insert({
        key,
        unit: settings.unit,
        value_type: settings.valueType,
        currency: settings.currency,
        aggregation: settings.aggregation,
        period: settings.period,
        pillar_id: settings.pillarId,
        is_public: false,
        public_order: settings.publicOrder,
      })
      .returning('*');
    await saveDraft('metric_definition', row.id, text, { trx, user, changeNote: 'First version' });
    await publish('metric_definition', row.id, { trx, user });
    await audit(
      auditRequest(opts.req, user),
      { action: 'metric.create', entityType: 'metric_definition', entityId: row.id, after: { key, ...settings, label: text.label } },
      trx,
    );
    return { id: row.id, key };
  });
}

/**
 * Save how a number is counted and whether it is public (§9.6). Optimistic locking on
 * updated_at like every other admin form (§9.5), and approval cleared when the way the
 * figure is counted changes (see the header).
 * @returns {Promise<{changed: string[], approvalCleared: boolean}>}
 */
export async function updateMetricSettings(id, input, opts = {}) {
  const metricId = parseId(id);
  const user = actorOf(opts);
  const s = settingsSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    const row = await trx('metric_definitions').where({ id: metricId }).forUpdate().first();
    if (!row) throw new HttpError(404, 'not_found', 'That number was not found.');
    if (opts.expectedUpdatedAt != null && new Date(opts.expectedUpdatedAt).getTime() !== row.updated_at.getTime()) {
      throw new HttpError(409, 'stale_update', 'Someone else changed this number. Reload the page to see their version.');
    }
    if (s.pillarId && !(await trx('pillars').where({ id: s.pillarId }).first('id'))) {
      throw new HttpError(422, 'unknown_pillar', 'Choose one of the pillars.', { field: 'pillarId' });
    }
    const next = { unit: s.unit, value_type: s.valueType, currency: s.currency, aggregation: s.aggregation, period: s.period, pillar_id: s.pillarId, is_public: s.isPublic, public_order: s.publicOrder };
    const changed = Object.keys(next).filter((k) => (row[k] ?? null) !== (next[k] ?? null));
    if (!changed.length) return { changed: [], approvalCleared: false };
    const approvalCleared = row.approved_at != null && changed.some((k) => COUNTING_FIELDS.includes(k));
    const patch = { ...next, ...(approvalCleared ? { approved_by: null, approved_at: null } : {}) };
    await trx('metric_definitions').where({ id: metricId }).update(patch);
    const pick = (src) => Object.fromEntries([...changed, ...(approvalCleared ? ['approved_at'] : [])].map((k) => [k, src[k] ?? null]));
    await audit(
      auditRequest(opts.req, user),
      { action: 'metric.update', entityType: 'metric_definition', entityId: metricId, before: pick(row), after: pick(patch) },
      trx,
    );
    return { changed, approvalCleared };
  });
}

/**
 * "Approve for the public site" (§9.6). Sets approved_by and approved_at; the number
 * reaches v_public_results once it is also switched public.
 */
export async function approveMetric(id, opts = {}) {
  const metricId = parseId(id);
  const user = actorOf(opts);
  return db.transaction(async (trx) => {
    const row = await trx('metric_definitions').where({ id: metricId }).forUpdate().first();
    if (!row) throw new HttpError(404, 'not_found', 'That number was not found.');
    if (row.approved_at) return { changed: false };
    const live = row.published_version_id ? await trx('metric_definition_versions').where({ id: row.published_version_id }).first() : null;
    if (!live) throw new HttpError(422, 'text_not_published', 'Publish what this number means before approving it.');
    const problem = notPublicReady(live);
    if (problem) {
      throw new HttpError(422, 'needs_definition', `Write and publish ${problem.what} in SRCA’s own words before approving it.`, { field: problem.field });
    }
    await trx('metric_definitions').where({ id: metricId }).update({ approved_by: user.id, approved_at: trx.fn.now() });
    await audit(
      auditRequest(opts.req, user),
      { action: 'metric.approve', entityType: 'metric_definition', entityId: metricId, after: { approvedBy: user.id, isPublic: row.is_public, label: live.label } },
      trx,
    );
    return { changed: true, isPublic: row.is_public };
  });
}

/** Take back an approval: the number leaves the website at once. */
export async function removeMetricApproval(id, opts = {}) {
  const metricId = parseId(id);
  const user = actorOf(opts);
  return db.transaction(async (trx) => {
    const row = await trx('metric_definitions').where({ id: metricId }).forUpdate().first();
    if (!row) throw new HttpError(404, 'not_found', 'That number was not found.');
    if (!row.approved_at) return { changed: false };
    await trx('metric_definitions').where({ id: metricId }).update({ approved_by: null, approved_at: null });
    await audit(
      auditRequest(opts.req, user),
      { action: 'metric.unapprove', entityType: 'metric_definition', entityId: metricId, before: { approvedBy: row.approved_by, approvedAt: row.approved_at }, after: { approvedAt: null } },
      trx,
    );
    return { changed: true };
  });
}

// ---------------------------------------------------------------------------------
// Public text through the shared versions service (§5.1, §8.5 "Same controls everywhere")

/** "Save draft" of the label and explanations. */
export async function saveMetricText(id, input, opts = {}) {
  const metricId = parseId(id);
  const user = actorOf(opts);
  const text = textSchema.parse(input ?? {});
  return saveDraft('metric_definition', metricId, text, { req: opts.req, user, changeNote: opts.changeNote, expectedUpdatedAt: opts.expectedUpdatedAt });
}

/**
 * "Publish": the draft text becomes what the website and the field app show. An
 * approved number's live text is on the website at once, so the rule approveMetric
 * checks holds here too: otherwise a restored seed version, or an emptied meaning,
 * would go public under an approval given to other words. A number not yet approved
 * publishes anything (the field app shows its label); approval checks it later.
 */
export async function publishMetricText(id, opts = {}) {
  const metricId = parseId(id);
  const user = actorOf(opts);
  return db.transaction(async (trx) => {
    // Locked first (versions.publish locks it again in this transaction) so an
    // approval can't land between this check and the publish.
    const row = await trx('metric_definitions').where({ id: metricId }).forUpdate().first('approved_at', 'draft_version_id', 'published_version_id');
    if (row?.approved_at && row.draft_version_id && row.draft_version_id !== row.published_version_id) {
      const problem = notPublicReady(await trx('metric_definition_versions').where({ id: row.draft_version_id }).first('definition_text', 'dedupe_rule_text'));
      if (problem) {
        throw new HttpError(
          422,
          'needs_definition',
          `This number is approved, so its text is on the website. Write ${problem.what} in SRCA’s own words before publishing. Your draft is saved.`,
          { field: problem.field },
        );
      }
    }
    return publish('metric_definition', metricId, { trx, req: opts.req, user, expectedUpdatedAt: opts.expectedUpdatedAt });
  });
}

/** "Discard draft": back to the published text. */
export async function discardMetricText(id, opts = {}) {
  return discardDraft('metric_definition', parseId(id), { expectedUpdatedAt: opts.expectedUpdatedAt });
}

/** "Restore": copy an earlier version of this number's text into a new draft. */
export async function restoreMetricText(id, versionId, opts = {}) {
  const metricId = parseId(id);
  const vid = idSchema.safeParse(versionId);
  // The version must belong to this number, so a form for one can't restore another's text.
  const owned = vid.success ? await db('metric_definition_versions').where({ id: vid.data, metric_definition_id: metricId }).first('id') : null;
  if (!owned) throw new HttpError(404, 'not_found', 'That version no longer exists.');
  return restore('metric_definition', vid.data, { req: opts.req, user: actorOf(opts) });
}

// ---------------------------------------------------------------------------------
// Provenance (§9.7 "Where does this number come from?")

/**
 * The entries behind a public figure: the rows v_public_metric_entries marks as counted
 * for Our impact, or, with `projectId`, for that project's own figure, or, with
 * `pillarId`, the rows v_pillar_metric_entries counts for that pillar's share on its
 * Our work page. The view that makes the number also lists its entries, so this list
 * can't disagree with the number on the page. projectId wins if both are given.
 * @param {number|string} id
 * @param {{projectId?: number|string, pillarId?: number|string}} [opts]
 */
export async function metricSources(id, { projectId, pillarId } = {}) {
  const metricId = parseId(id);
  const optionalId = (v) => (v == null || v === '' ? null : (idSchema.safeParse(v).data ?? null));
  const pid = optionalId(projectId);
  const pillarIdNum = pid ? null : optionalId(pillarId);
  const metric = await baseQuery().where('md.id', metricId).first();
  if (!metric) throw new HttpError(404, 'not_found', 'That number was not found.');
  const figure = pid
    ? await db('v_project_results').where({ metric_definition_id: metricId, project_id: pid }).first()
    : pillarIdNum
      ? await db('v_pillar_results').where({ metric_definition_id: metricId, pillar_id: pillarIdNum }).first()
      : await db('v_public_results').where({ metric_definition_id: metricId }).first();
  const project = pid ? await db('projects').where({ id: pid }).first('id', 'name') : null;
  const pillar = pillarIdNum ? await db('pillars').where({ id: pillarIdNum }).first('id', 'name') : null;
  const rows = await (pillarIdNum
    ? db('v_pillar_metric_entries as e').where('e.pillar_id', pillarIdNum)
    : db('v_public_metric_entries as e').whereRaw(pid ? 'e.counts_in_project_result' : 'e.counts_in_public_result'))
    .join('field_reports as fr', 'fr.id', 'e.report_id')
    .join('projects as p', 'p.id', 'e.project_id')
    .leftJoin('users as u', 'u.id', 'fr.submitted_by')
    .where('e.metric_definition_id', metricId)
    .modify((qb) => {
      if (pid) qb.where('e.project_id', pid);
    })
    .orderBy([{ column: 'e.visit_date', order: 'desc' }, { column: 'e.received_at', order: 'desc' }])
    .select('e.report_id', 'e.value', 'e.visit_date', 'e.is_example', 'p.id as project_id', 'p.name as project_name', db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as submitted_by_name"));
  const today = await staffToday();
  return {
    metric: rowToMetric(metric),
    project,
    pillar,
    figure: figure
      ? { value: figure.value == null ? null : Number(figure.value), asOf: figure.as_of_date, asOfText: figure.as_of_date ? formatDay(figure.as_of_date, { today }) : null, sourceCount: figure.source_report_count, isExample: figure.is_example }
      : null,
    entries: rows.map((r) => ({
      reportId: r.report_id,
      value: Number(r.value),
      visitDate: r.visit_date,
      visitDateText: formatDay(r.visit_date, { today }),
      projectId: r.project_id,
      projectName: r.project_name,
      submittedByName: r.submitted_by_name,
      isExample: r.is_example,
    })),
  };
}
