// The public-safe projection (D6, F9): the only source for project update emails, the
// quarterly report (template and AI) and flyers. It returns only what the public site
// already shows:
//   - published, live (not draft, not deleted), non-example projects: name, public area
//     label, province, area of work, status, start year, published summary, page URL;
//   - public indicator figures (v_project_results, v_public_results) and goal progress
//     where public_goal_shown;
//   - approved entries as the project page's updates show them: kind, date, public
//     figures and publicly usable photo ids, never the worker's note;
//   - published, consented stories as the site shows them (names only through
//     publicNameFor).
// Never: notes, GPS, about_name, review comments, exact points or addresses, consent
// records, CRM data, pending or sent-back entries, private indicators, unusable photos.
//
// Example rows are excluded by an explicit `not is_example` on projects, entries,
// metrics and media (D6), not by the views' example rule, which admits example projects
// when show_example_projects is on (D7). `includeExamples: false` is the only value
// any caller may pass.
//
// forAi (R14) is a further-reduced shape for the Claude prompt: no person's name
// anywhere (story subjects become "a community member"), no photos or media ids, and
// every figure or count as a token ([F1], [C1]) with its label, meaning, value and
// as-of date, so the model writes prose around tokens and the app fills in the numbers.
//
// The project page's update carousel (src/routes/public.js) reads the same query with
// { site: true }, which keeps the website's own example rule (as before the move):
// example entries while
// show_example_data is on, and an example project's approved entries while "Show
// example projects on the website" is on (R56, see SITE_EXAMPLE_RULE below).
//
// Who calls it today:
//   * src/services/project-follow.js (the project update emails to followers, job
//     project-updates): listApprovedUpdates with an approvedAfter/approvedThrough window.
//   * src/services/quarterly-reports.js: collectFacts (the template report) and forAi
//     (the facts sent to Claude for a draft, through services/ai-draft.js).
//   * src/routes/public.js: listApprovedUpdates({ site: true }) for a project page.
//   * src/routes/site/inquiries.js: listPublicProjects for the inquiry form's project
//     list (cached for seconds with services/shortCache.js).
// The flyers (public/js/admin/flyers.js) are drawn in the browser from the Share kit's
// own data (the three impact figures), not from this module.
//
// Everything here is read-only. Tables and views: projects, provinces, focus_areas,
// pillars, project_versions, field_reports, field_metric_values, media, stories,
// story_versions, consent_records, metric_definitions, v_public_metrics,
// v_project_results, v_public_results, v_project_goal_progress, v_media_public_usable,
// and settings (the staff time zone, through services/settings.js getSetting).
//
// Why a separate module rather than reusing the public routes' queries: the public
// pages follow the "show example data" switches (useful for a demonstration), while an
// email or a report goes to real people and must never contain example data, so these
// queries hard-code `not is_example`. The column lists are exported so a test can prove
// that no staff-only column (STAFF_ONLY_COLUMNS) is ever selected.

import config from '../config.js';
import db from '../db.js';
import { REGISTRY } from '../content/registry.js';
import { formatFigure } from './metrics.js';
import { publicNameFor } from './stories.js';
import { liveProjectSql } from './project-state.js';
import { getSetting } from './settings.js';

/**
 * SQL: the indicator is not switched to "internal only" on that project (What workers
 * report -> On website). A ticked indicator's choice is project_indicators.on_website;
 * an unticked one is Off only when project_indicator_website_off has its row (DECISIONS
 * §164: unticking an Off indicator keeps it off). When both exist (only the app before
 * §164 can leave that, it never names the second table) the project_indicators row
 * decides. An indicator with neither row, as every indicator before anyone switched
 * one off, stays shown. Org-wide totals do not use this: a project's internal
 * indicator still counts toward them.
 * `project` and `metric` are trusted column references written in code, never input.
 * @param {string} project @param {string} metric
 */
export const shownOnProjectSql = (project, metric) =>
  `coalesce((select pi_web.on_website from project_indicators pi_web where pi_web.project_id = ${project} and pi_web.metric_definition_id = ${metric}),` +
  ` not exists (select 1 from project_indicator_website_off pi_off where pi_off.project_id = ${project} and pi_off.metric_definition_id = ${metric}))`;

/**
 * Columns that must never be selected by this module (DX §6 "Staff-only"); the test
 * checks every exported column list against it.
 */
export const STAFF_ONLY_COLUMNS = Object.freeze([
  'note',
  'about_name',
  'review_comment',
  'gps_lat',
  'gps_lon',
  'gps_accuracy_m',
  'gps_status',
  'exact_lat',
  'exact_lon',
  'address',
  'submitted_by',
  'reviewed_by',
  'keep_internal',
  'people_in_photo',
  'consent_record_id',
  'email',
  'phone',
  'message',
  'ip_hash',
]);

/** Published, live, non-example: the projects this projection may name. */
const safeProjectSql = (alias) => `(${alias}.is_published and ${liveProjectSql(alias)} and not ${alias}.is_example)`;

// The entry kinds the project page's carousel can name: each has a
// project.updates.type.<kind> block (src/content/pages/project.js).
const UPDATE_TYPE_PREFIX = 'project.updates.type.';
export const UPDATE_TYPES = Object.freeze(REGISTRY.filter((d) => d.key.startsWith(UPDATE_TYPE_PREFIX)).map((d) => d.key.slice(UPDATE_TYPE_PREFIX.length)));

/** The selected columns, exported so the test can prove none is staff-only. */
export const SELECTED_COLUMNS = Object.freeze({
  projects: Object.freeze(['p.id', 'p.slug', 'p.name', 'p.area_label', 'p.status', 'p.start_date', 'pr.name', 'f.name', 'pl.key', 'pl.name', 'pv.summary']),
  updates: Object.freeze(['r.id', 'r.project_id', 'r.entry_type', 'r.visit_date', 'r.reviewed_at', 'r.is_example']),
  updateFigures: Object.freeze(['v.report_id', 'v.value', 'pm.id', 'pm.unit', 'pm.value_type', 'pm.label', 'pm.is_example']),
  updatePhotos: Object.freeze(['m.id', 'm.report_id', 'm.width', 'm.height', 'm.alt_text', 'm.caption', 'm.is_example']),
  figures: Object.freeze(['r.project_id', 'r.metric_definition_id', 'r.key', 'r.label', 'pm.definition_text', 'r.value', 'r.unit', 'r.value_type', 'r.as_of_date']),
  goals: Object.freeze(['g.project_id', 'g.public_goal_label', 'g.public_goal_total', 'g.public_goal_pct', 'g.goal_target', 'g.goal_date', 'g.goal_unit', 'g.goal_value_type']),
  stories: Object.freeze(['s.id', 's.published_at', 'v.title', 'v.body', 'p.id', 'p.name', 'c.allows_name', 'c.subject_name', 'c.relationship', 'c.consenter_name']),
});

// The guard behind "includeExamples: false is the only value": a caller that tries to
// ask for example rows gets a TypeError at once instead of a quietly wider answer.
function noExamples(includeExamples) {
  if (includeExamples !== false) throw new TypeError('public-safe: includeExamples must be false (D6)');
}

// One id or a list of ids, as unique positive integers (anything else dropped), so a
// whereIn never receives a bad value.
const ids = (list) => [...new Set((Array.isArray(list) ? list : [list]).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];

// "1,234 people" or "45%": the public site's own number format (metrics.formatFigure).
const figureText = (value, unit, valueType) => {
  if (value == null) return null;
  const f = formatFigure(value, { unit, valueType });
  return f.unit ? `${f.number} ${f.unit}` : f.number;
};

// ---------------------------------------------------------------------------------
// Projects and figures

/**
 * Published, live, non-example projects, by name. The joins are inner on province and
 * focus area (every project has both) and left on the published version (a project
 * published before it had a summary still appears, with summary null). The url is
 * absolute (PUBLIC_BASE_URL) because emails and reports are read outside the site.
 * @param {{projectIds?: number[]|null, includeExamples?: false, trx?: import('knex').Knex}} [opts]
 */
export async function listPublicProjects({ projectIds = null, includeExamples = false, trx } = {}) {
  noExamples(includeExamples);
  const conn = trx ?? db;
  const rows = await conn('projects as p')
    .join('provinces as pr', 'pr.id', 'p.province_id')
    .join('focus_areas as f', 'f.id', 'p.focus_area_id')
    .join('pillars as pl', 'pl.id', 'f.pillar_id')
    .leftJoin('project_versions as pv', 'pv.id', 'p.published_version_id')
    .whereRaw(safeProjectSql('p'))
    .modify((q) => {
      if (projectIds) q.whereIn('p.id', ids(projectIds));
    })
    .orderBy([{ column: 'p.name' }, { column: 'p.id' }])
    .select(
      'p.id',
      'p.slug',
      'p.name',
      'p.area_label',
      'p.status',
      conn.raw('extract(year from p.start_date)::int as start_year'),
      'pr.name as province',
      'f.name as area_of_work',
      'pl.key as pillar_key',
      'pl.name as pillar_name',
      'pv.summary',
    );
  return rows.map((r) => ({
    id: Number(r.id),
    slug: r.slug,
    name: r.name,
    areaLabel: r.area_label,
    province: r.province,
    areaOfWork: r.area_of_work,
    pillarKey: r.pillar_key,
    pillarName: r.pillar_name,
    status: r.status,
    startYear: r.start_year,
    summary: r.summary ?? null,
    url: `${config.publicBaseUrl}/projects/${r.slug}`,
  }));
}

/**
 * Each project's public indicator figures (v_project_results), only for projects this
 * projection may name, without any figure that includes example data.
 * @param {number[]} projectIds
 * @returns {Promise<Map<number, Array<{metricId: number, key: string, label: string, meaning: string|null, value: number, unit: string|null, valueType: string, asOf: string|null, display: string}>>>}
 */
export async function projectFigures(projectIds, { includeExamples = false, trx } = {}) {
  noExamples(includeExamples);
  const conn = trx ?? db;
  const list = ids(projectIds);
  const out = new Map(list.map((id) => [id, []]));
  if (!list.length) return out;
  // v_project_results holds each project's figure per indicator; joining
  // v_public_metrics keeps only indicators that are public, approved and not retired,
  // and the two is_example tests drop any figure that includes example data.
  const rows = await conn('v_project_results as r')
    .join('projects as p', 'p.id', 'r.project_id')
    .join('v_public_metrics as pm', 'pm.id', 'r.metric_definition_id')
    .whereIn('r.project_id', list)
    .whereRaw(safeProjectSql('p'))
    .whereRaw(shownOnProjectSql('r.project_id', 'r.metric_definition_id'))
    .where('r.is_example', false)
    .where('pm.is_example', false)
    .whereNotNull('r.value')
    .orderBy([{ column: 'r.project_id' }, { column: 'r.metric_definition_id' }])
    .select('r.project_id', 'r.metric_definition_id', 'r.key', 'r.label', 'pm.definition_text', 'r.value', 'r.unit', 'r.value_type', conn.raw('r.as_of_date::text as as_of_date'));
  for (const r of rows) {
    out.get(Number(r.project_id))?.push({
      metricId: Number(r.metric_definition_id),
      key: r.key,
      label: r.label,
      meaning: r.definition_text ?? null,
      value: Number(r.value),
      unit: r.unit ?? null,
      valueType: r.value_type,
      asOf: r.as_of_date ?? null,
      display: figureText(r.value, r.unit, r.value_type),
    });
  }
  return out;
}

/**
 * Organisation-wide public figures (v_public_results) with a value, real data only.
 * v_public_results is already limited to public, approved indicators; a figure with no
 * source entries is left out so a report never states "0" for something not measured.
 * @returns {Promise<Array<{metricId: number, key: string, label: string, meaning: string|null, value: number, unit: string|null, valueType: string, asOf: string|null, display: string}>>}
 */
export async function organisationFigures({ includeExamples = false, trx } = {}) {
  noExamples(includeExamples);
  const conn = trx ?? db;
  const rows = await conn('v_public_results as r')
    .where('r.is_example', false)
    .whereNotNull('r.value')
    .where('r.source_report_count', '>', 0)
    .orderBy('r.metric_definition_id')
    .select('r.metric_definition_id', 'r.key', 'r.label', 'r.definition_text', 'r.value', 'r.unit', 'r.value_type', conn.raw('r.as_of_date::text as as_of_date'));
  return rows.map((r) => ({
    metricId: Number(r.metric_definition_id),
    key: r.key,
    label: r.label,
    meaning: r.definition_text ?? null,
    value: Number(r.value),
    unit: r.unit ?? null,
    valueType: r.value_type,
    asOf: r.as_of_date ?? null,
    display: figureText(r.value, r.unit, r.value_type),
  }));
}

/**
 * Goal progress where the site shows it (public_goal_shown), never when example data
 * is in it.
 * @param {number[]} projectIds
 */
export async function goalProgress(projectIds, { includeExamples = false, trx } = {}) {
  noExamples(includeExamples);
  const conn = trx ?? db;
  const list = ids(projectIds);
  if (!list.length) return new Map();
  const rows = await conn('v_project_goal_progress as g')
    .join('projects as p', 'p.id', 'g.project_id')
    .whereIn('g.project_id', list)
    .whereRaw(safeProjectSql('p'))
    .where('g.public_goal_shown', true)
    .where('g.public_goal_is_example', false)
    .select('g.project_id', 'g.public_goal_label', 'g.public_goal_total', 'g.public_goal_pct', 'g.goal_target', conn.raw('g.goal_date::text as goal_date'), 'g.goal_unit', 'g.goal_value_type');
  return new Map(
    rows.map((g) => [
      Number(g.project_id),
      {
        label: g.public_goal_label,
        total: Number(g.public_goal_total),
        pct: g.public_goal_pct,
        target: Number(g.goal_target),
        goalDate: g.goal_date ?? null,
        display: figureText(g.public_goal_total, g.goal_unit, g.goal_value_type),
        targetDisplay: figureText(g.goal_target, g.goal_unit, g.goal_value_type),
      },
    ]),
  );
}

// ---------------------------------------------------------------------------------
// Approved entries (the project page's updates)

/**
 * Approved field updates, newest first, as the project page's carousel shows them:
 * kind, date, the figures the site publishes and the photos the website may show.
 * Never the note. Stories are left out (they have their own consent and pages), and
 * an entry with neither a usable photo nor a public figure is no update at all.
 *
 * { site: true } is the project page (src/routes/public.js): its own example rule
 * (show_example_data) and no project check (the page already found a published
 * project). Otherwise (emails, flyers, the report) the project must be published,
 * live and real, and every entry, figure and photo real.
 *
 * @param {number|number[]} projectIds
 * @param {{limit?: number, site?: boolean, approvedAfter?: Date|null, approvedThrough?: Date|null,
 *   includeExamples?: false, trx?: import('knex').Knex}} [opts] approvedAfter/approvedThrough:
 *   the reviewed_at window (the project-update job's watermark)
 * @returns {Promise<Array<{id: string, projectId: number, type: string, visitDate: string|null, approvedAt: Date|null,
 *   isExample: boolean, figures: Array<{metricId: number, label: string, isExample: boolean, value: number, unit: string|null, valueType: string}>,
 *   photos: Array<{id: string, width: number|null, height: number|null, alt: string|null, caption: string|null, isExample: boolean}>}>>}
 */
export async function listApprovedUpdates(projectIds, { limit = 24, site = false, approvedAfter = null, approvedThrough = null, includeExamples = false, trx } = {}) {
  if (!site) noExamples(includeExamples);
  const conn = trx ?? db;
  const list = ids(projectIds);
  if (!list.length) return [];
  // The website (site: true) follows the views' rule (v_public_metric_entries, D7): example
  // entries and projects while example data is on, and an example project's approved
  // entries while "Show example projects on the website" is on (R56). Everything else
  // (update emails, the report, flyers) is real-only.
  // In words: show the entry if example data is on; or if neither the entry nor its
  // project is an example; or if the project is an example and example projects are on.
  const SITE_EXAMPLE_RULE =
    'exists (select 1 from projects ep where ep.id = r.project_id and (srca_show_example_data() or (not r.is_example and not ep.is_example) or (ep.is_example and srca_show_example_projects())))';
  // `??` is knex's identifier placeholder: the column name is quoted, never pasted raw.
  const exampleRule = (column) => (site ? conn.raw(SITE_EXAMPLE_RULE) : conn.raw('not ??', [column]));
  const reports = await conn('field_reports as r')
    .whereIn('r.project_id', list)
    .where('r.status', 'approved')
    // Kinds with a public name (project.updates.type.<kind>) only: an entry of any
    // other kind is left out rather than breaking the page, and stories (no such
    // block) have their own consent and pages.
    .whereIn('r.entry_type', UPDATE_TYPES)
    // A photos-only entry is worth a card only with a photo the website may show.
    .where((q) =>
      q.whereNot('r.entry_type', 'photos').orWhereExists(
        conn('media as m').join('v_media_public_usable as u', 'u.media_id', 'm.id').whereRaw('m.report_id = r.id').andWhere('m.kind', 'field_photo'),
      ),
    )
    .andWhere(exampleRule('r.is_example'))
    .modify((q) => {
      if (!site) q.whereExists(conn('projects as p').whereRaw('p.id = r.project_id').andWhereRaw(safeProjectSql('p')));
      // The window is on reviewed_at, the moment of approval. Photos decided later
      // (setPhotoDecision, reviewPendingPhotos) do not move reviewed_at, so a photo that
      // arrives after its entry's window has passed does not make the entry new again.
      if (approvedAfter) q.where('r.reviewed_at', '>', approvedAfter);
      if (approvedThrough) q.where('r.reviewed_at', '<=', approvedThrough);
    })
    .orderBy([{ column: 'r.visit_date', order: 'desc' }, { column: 'r.reviewed_at', order: 'desc' }])
    .limit(limit)
    .select('r.id', 'r.project_id', 'r.entry_type', 'r.visit_date', 'r.reviewed_at', 'r.is_example');
  if (!reports.length) return [];
  const reportIds = reports.map((r) => r.id);
  const [values, media] = await Promise.all([
    // Through v_public_metrics, like every other public number: public, approved, and
    // hidden with the rest of the example data when it is off (§2.3). metric_definitions
    // only supplies the order.
    conn('field_metric_values as v')
      .join('v_public_metrics as pm', 'pm.id', 'v.metric_definition_id')
      .join('metric_definitions as md', 'md.id', 'pm.id')
      .join('field_reports as fr', 'fr.id', 'v.report_id')
      .whereIn('v.report_id', reportIds)
      .whereRaw(shownOnProjectSql('fr.project_id', 'v.metric_definition_id'))
      .modify((q) => {
        if (!site) q.where('pm.is_example', false);
      })
      .orderByRaw('md.public_order, md.id')
      .select('v.report_id', 'v.value', 'pm.id as metric_id', 'pm.unit', 'pm.value_type', 'pm.label', 'pm.is_example'),
    conn('media as m')
      .join('v_media_public_usable as u', 'u.media_id', 'm.id')
      .whereIn('m.report_id', reportIds)
      .andWhere('m.kind', 'field_photo')
      .modify((q) => {
        if (!site) q.where('m.is_example', false);
      })
      .orderByRaw('coalesce(m.taken_at, m.created_at), m.id')
      .select('m.id', 'm.report_id', 'm.width', 'm.height', 'm.alt_text', 'm.caption', 'm.is_example'),
  ]);
  return (
    reports
      .map((r) => ({
        id: r.id,
        projectId: Number(r.project_id),
        type: r.entry_type,
        visitDate: r.visit_date ?? null,
        approvedAt: r.reviewed_at ?? null,
        isExample: Boolean(r.is_example),
        figures: values
          .filter((v) => v.report_id === r.id)
          .map((v) => ({ metricId: Number(v.metric_id), label: v.label, isExample: Boolean(v.is_example), value: Number(v.value), unit: v.unit ?? null, valueType: v.value_type })),
        photos: media
          .filter((m) => m.report_id === r.id)
          .map((m) => ({ id: m.id, width: m.width ?? null, height: m.height ?? null, alt: m.alt_text ?? null, caption: m.caption ?? null, isExample: Boolean(m.is_example) })),
      }))
      // An update is worth a card only with a photo the website may show or a public
      // figure (final sweep DP-7): an entry whose numbers are all private would
      // otherwise be an empty card whose label promises numbers.
      .filter((u) => u.photos.length > 0 || u.figures.length > 0)
  );
}

// ---------------------------------------------------------------------------------
// Stories

/**
 * The raw story rows behind listPublicStories and forAi: published stories whose
 * consent allows a story and was not withdrawn, on nameable projects, real only. The
 * consent's names are selected here (staff-only data) so publicNameFor can decide what
 * the public may see and forAi can scrub them; neither returns them as such. The limit
 * is clamped to 1–200. publishedTo is exclusive.
 */
async function storyRows({ projectIds = null, publishedFrom = null, publishedTo = null, limit = 50, trx } = {}) {
  const conn = trx ?? db;
  return conn('stories as s')
    .join('story_versions as v', 'v.id', 's.published_version_id')
    .join('consent_records as c', 'c.id', 's.consent_record_id')
    .join('projects as p', 'p.id', 's.project_id')
    .where({ 's.status': 'published', 'c.allows_story': true })
    .whereNull('c.withdrawn_at')
    .whereRaw(safeProjectSql('p'))
    .whereRaw('not (s.is_example or c.is_example)')
    .modify((q) => {
      if (projectIds) q.whereIn('s.project_id', ids(projectIds));
      if (publishedFrom) q.where('s.published_at', '>=', publishedFrom);
      if (publishedTo) q.where('s.published_at', '<', publishedTo);
    })
    .orderBy([{ column: 's.published_at', order: 'desc' }, { column: 's.id' }])
    .limit(Math.min(Math.max(Number(limit) || 50, 1), 200))
    .select('s.id', 's.published_at', 'v.title', 'v.body', 'p.id as project_id', 'p.name as project_name', 'c.allows_name', 'c.subject_name', 'c.relationship', 'c.consenter_name');
}

/**
 * Published, consented stories of projects this projection may name, as the site shows
 * them: the subject's name only through publicNameFor.
 * @param {{projectIds?: number[]|null, publishedFrom?: Date|string|null, publishedTo?: Date|string|null, limit?: number,
 *   includeExamples?: false, trx?: import('knex').Knex}} [opts]
 */
export async function listPublicStories({ includeExamples = false, ...opts } = {}) {
  noExamples(includeExamples);
  const rows = await storyRows(opts);
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    body: r.body,
    name: publicNameFor(r),
    projectId: Number(r.project_id),
    projectName: r.project_name,
    publishedAt: r.published_at,
  }));
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Remove every form of the given names from a text: the whole name and each part of
 * three letters or more, as whole words, case-insensitive. Possessives go with them
 * ("Mary's" → "a community member's").
 *
 * Whole word means "not touching another letter or digit in any script" (the \p{L}\p{N}
 * look-arounds), so "Ann" does not cut "Annual". Limits, known and accepted
 * (docs/REDESIGN_HANDOVER.md): no Unicode normalisation (an accent typed as a separate
 * mark won't match the stored name), a name part of one or two letters stays, a
 * nickname or misspelling the consent record doesn't hold stays, and an ordinary word
 * that is also a name part ("Rose", "Hope") is replaced wherever it appears.
 * ai-draft.js prepareFacts adds a second guard (it redacts capitalised words in story
 * text, DECISIONS §148).
 */
export function scrubNames(text, names, replacement = 'a community member') {
  if (!text) return text ?? '';
  const parts = new Set();
  for (const n of names) {
    const full = String(n ?? '').trim();
    if (!full) continue;
    parts.add(full);
    for (const w of full.split(/[\s,.;:()'"-]+/)) if (w.length >= 3) parts.add(w);
  }
  let out = text;
  // Longest first, so "Mary Tobo" goes as one before "Mary" and "Tobo".
  for (const p of [...parts].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(p)}(?![\\p{L}\\p{N}])`, 'giu'), replacement);
  }
  // "a community member a community member" from a first and last name side by side.
  return out.replace(new RegExp(`(${escapeRe(replacement)})(\\s+${escapeRe(replacement)})+`, 'gi'), '$1');
}

// ---------------------------------------------------------------------------------
// The report's facts and the AI shape

/**
 * The publish-time window of a report period, for storyRows: from midnight at the start
 * of periodStart to midnight at the end of periodEnd (exclusive), both on the staff
 * clock (the staff_time_zone setting, else STAFF_TZ, the zone srca_today() reads).
 * Report periods are staff calendar days; compared with a bare 'YYYY-MM-DD',
 * published_at (timestamptz) would be cut at midnight in the database session's time
 * zone (UTC), 11 hours off Honiara's day. Also used by quarterly-reports.js
 * (notOnWebsite), so Send checks the same stories the draft was written from. Inside a
 * transaction (`conn` is not the pool) the setting is read on that connection, as
 * staffToday does, never on a second pooled one.
 */
export async function storyWindow(conn, periodStart, periodEnd) {
  const tz = (await getSetting('staff_time_zone', conn === db ? undefined : { trx: conn })) || config.staffTz;
  return {
    publishedFrom: conn.raw('(?::date)::timestamp at time zone ?', [periodStart, tz]),
    publishedTo: conn.raw('(?::date + 1)::timestamp at time zone ?', [periodEnd, tz]),
  };
}

/**
 * Everything the quarterly report may say about a period, from the projection above:
 * each nameable project with its figures, goal, approved updates in the period and
 * stories published in the period, plus the organisation-wide figures.
 * @param {{periodStart: string, periodEnd: string, includeExamples?: false, trx?: import('knex').Knex}} opts
 *   'YYYY-MM-DD' days, both inclusive
 */
export async function collectFacts({ periodStart, periodEnd, includeExamples = false, trx } = {}) {
  noExamples(includeExamples);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd ?? '')) {
    throw new TypeError('collectFacts needs periodStart and periodEnd as YYYY-MM-DD');
  }
  const conn = trx ?? db;
  const projects = await listPublicProjects({ trx });
  const pids = projects.map((p) => p.id);
  // Figures and goals are as of now (the site's current numbers); the update count is
  // by visit date inside the period, and stories by publish date inside the period
  // (periodEnd + 1 day, exclusive, so the whole last day counts). The period's days are
  // staff calendar days, like visit_date, so the story window runs from midnight on the
  // staff clock (storyWindow), not midnight UTC.
  // On the pool the five reads run at once. Inside a transaction (trx) they share its
  // one connection, where pg must not be sent a query while another is still running
  // (a deprecation warning in pg 8, an error from pg 9), so there they run in turn.
  const reads = [
    () => projectFigures(pids, { trx }),
    () => goalProgress(pids, { trx }),
    () => organisationFigures({ trx }),
    async () =>
      pids.length
        ? conn('field_reports as r')
            .whereIn('r.project_id', pids)
            .where({ 'r.status': 'approved', 'r.is_example': false })
            // An adjustment (DECISIONS §160) is a correction, not an update.
            .whereNotIn('r.entry_type', ['story', 'adjustment'])
            .whereBetween('r.visit_date', [periodStart, periodEnd])
            .groupBy('r.project_id')
            .select('r.project_id', conn.raw('count(*)::int as n'))
        : [],
    async () => (pids.length ? listPublicStories({ projectIds: pids, ...(await storyWindow(conn, periodStart, periodEnd)), trx }) : []),
  ];
  const results = [];
  if (trx) for (const read of reads) results.push(await read());
  const [figures, goals, org, counts, stories] = trx ? results : await Promise.all(reads.map((read) => read()));
  const updateCount = new Map(counts.map((c) => [Number(c.project_id), c.n]));
  return {
    period: { start: periodStart, end: periodEnd },
    projects: projects.map((p) => ({
      ...p,
      figures: figures.get(p.id) ?? [],
      goal: goals.get(p.id) ?? null,
      approvedUpdates: updateCount.get(p.id) ?? 0,
      stories: stories.filter((s) => s.projectId === p.id).map(({ id, title, body, name, publishedAt }) => ({ id, title, body, name, publishedAt })),
    })),
    organisationFigures: org,
  };
}

/**
 * The facts reduced for the Claude prompt (R14, AI_PLAN Feature 3): no person's name,
 * no photo, no media or entry id; numbers only as tokens. Story text is scrubbed of
 * every name its consent record holds, so a name typed into the story body never
 * reaches the model either.
 * @param {{periodStart: string, periodEnd: string, trx?: import('knex').Knex}} opts
 * @returns {Promise<{period: {start: string, end: string},
 *   figures: Array<{token: string, label: string, meaning: string|null, value: string, asOf: string|null}>,
 *   counts: Array<{token: string, label: string, value: number}>,
 *   organisationFigureTokens: string[],
 *   projects: Array<{name: string, area: string, province: string, areaOfWork: string, status: string, startYear: number,
 *     summary: string|null, figureTokens: string[], goal: {label: string, token: string, targetToken: string}|null,
 *     updatesToken: string, stories: Array<{title: string, body: string}>}>}>}
 */
export async function forAi({ periodStart, periodEnd, trx } = {}) {
  const facts = await collectFacts({ periodStart, periodEnd, trx });
  const pids = facts.projects.map((p) => p.id);
  // Names to scrub come straight from the consent rows, used here and dropped.
  const raw = pids.length ? await storyRows({ projectIds: pids, ...(await storyWindow(trx ?? db, periodStart, periodEnd)), trx }) : [];
  const scrubbed = new Map(
    raw.map((r) => {
      const names = [r.subject_name, r.consenter_name, publicNameFor(r)];
      return [r.id, { title: scrubNames(r.title, names), body: scrubNames(r.body, names) }];
    }),
  );

  // Tokens are numbered in the order they are made, [F1], [F2] … for figures and [C1] …
  // for counts. The model is asked to write the tokens, never digits; the app then
  // replaces each token with its value, so a number in the report can only be one the
  // site itself shows (ai-draft.js refuses a draft with a number outside a token).
  const figures = [];
  const counts = [];
  const figureToken = (label, meaning, value, asOf) => {
    const token = `[F${figures.length + 1}]`;
    figures.push({ token, label, meaning: meaning ?? null, value, asOf: asOf ?? null });
    return token;
  };
  const countToken = (label, value) => {
    const token = `[C${counts.length + 1}]`;
    counts.push({ token, label, value });
    return token;
  };

  const organisationFigureTokens = facts.organisationFigures.map((f) => figureToken(`${f.label} (all SRCA projects)`, f.meaning, f.display, f.asOf));
  countToken('Projects with approved updates in the period', facts.projects.filter((p) => p.approvedUpdates > 0).length);
  const projects = facts.projects.map((p) => ({
    name: p.name,
    area: p.areaLabel,
    province: p.province,
    areaOfWork: p.areaOfWork,
    status: p.status,
    startYear: p.startYear,
    summary: p.summary,
    figureTokens: p.figures.map((f) => figureToken(`${f.label} (${p.name})`, f.meaning, f.display, f.asOf)),
    goal: p.goal
      ? {
          label: p.goal.label,
          token: figureToken(`${p.goal.label}: progress so far (${p.name})`, null, p.goal.display, null),
          targetToken: figureToken(`${p.goal.label}: goal (${p.name})`, null, p.goal.targetDisplay, p.goal.goalDate),
        }
      : null,
    updatesToken: countToken(`Approved updates in the period (${p.name})`, p.approvedUpdates),
    stories: p.stories.map((s) => scrubbed.get(s.id)).filter(Boolean),
  }));
  return { period: facts.period, figures, counts, organisationFigureTokens, projects };
}
