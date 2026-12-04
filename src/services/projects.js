// Projects and businesses (§5.2, §9.6): the records behind the field app's to-do list,
// the Project board and the map. Every write that can move check-ins goes through
// services/checkins.js (lockProject, saveProjectCheckins, rescheduleProject), so
// the plan rules in that file's header hold whichever screen changed the project.
//
// What this file decides:
// * A project's public location is an area, never a point (§2.7): both coordinates
//   are rounded to 2 decimals here, on the server, whatever the browser sent, and
//   must fall inside the §7.12 box. The database's numeric(5,2) and CHECKs repeat it.
// * "Businesses are job-creation projects" (§5.2). A project type whose default focus
//   area is job creation (the seeded "Small business") makes a business: its
//   business_profiles row is created with the project (or when it changes to such a
//   type), with a first draft named after the project, so the business profile editor
//   (routes/admin/businesses.js) always has a row to open. Keying on the focus rather
//   than the type's name keeps it working if the owner renames the type.
// * Turning "Show on the website" on is publishing (§4 row "Publish website
//   changes…"): it needs website.publish. There is no approval queue any more (brief
//   2.3 "publish straight away"), so the "Require approval before publishing" setting
//   is not read here (checkPublishFlag).
//
// The file has four parts:
//   1. The original project services (createProject, updateProject, the field team,
//      the public text): used today by the Data screen's table edits
//      (services/data.js), the Project board (services/board.js) and the loader script
//      scripts/load-srca-projects.mjs.
//   2. The project page (brief 2.3): All projects, + New project and one project's page,
//      read by getProjectPage and saved by saveProjectPage in ONE transaction.
//   3. Picture framing and the Website editor's "Show on website" switch, shared with
//      services/project-website.js.
//   4. Drafts, Delete, Recently deleted, Restore and Delete for good (final polish
//      R17-R19), with the nightly purge job (src/jobs/deleted.js).
//
// Tables written: projects, project_tag_links, project_indicators, project_assignments,
// project_versions (through versions.js), business_profiles, map_pins (through
// pins.js), media (framing, purge), audit_log; and through checkins.js the check-in
// rules and check-ins. Read besides: project_types, focus_areas, provinces, users,
// user_roles, invites, field_reports, consent_records, v_project_progress.
//
// Privacy: exact_lat / exact_lon and address are staff and field data (a safe-house
// address must never be public). The public point (public_lat / public_lon, 2
// decimals, about 1 km) is derived from the exact one by a database trigger, and audit
// rows never hold the exact values (see "The project page" below). Clearing the exact
// spot keeps the last public point on purpose (DECISIONS "The public point is derived
// in the database"), so emptying two boxes never drops a featured project off the map.

import { z } from 'zod';
import db from '../db.js';
import { audit } from './audit.js';
import { auditRequest, saveDraft, publish, listVersions, getLive, getDraft, hasPendingDraft } from './versions.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import {
  CHECKINS_MAX,
  CHECKIN_TYPES,
  SCHEDULE_CHOICES,
  defaultCheckinRow,
  followProjectStart,
  formatDay,
  generateForProject,
  isoDate,
  lockProject,
  projectCheckins,
  rescheduleProject,
  saveProjectCheckins,
} from './checkins.js';
// pins.js imports this file (PUBLIC_BOUNDS, roundCoord) at load time, so it is
// imported lazily here (pinsModule) rather than at the top, which would be a cycle.
const pinsModule = () => import('./pins.js');
import { goalProgressFor } from './progress.js';
import { mapTilesForClient } from './location.js';
import { createTag, defaultTagIds, listTags, setProjectTags, tagIdsSchema } from './projectTags.js';
import { createIndicator } from './metrics.js';
import { dayInZone, staffTimeZoneSetting } from './consent.js';
import { clearCache as clearCmsCache } from './cms.js';
import { ENTRIES_WAITING_WHERE, STORIES_WAITING_WHERE } from './badges.js';
import { LIVE_PROJECT_SQL } from './project-state.js';
import { countFollowers } from './project-follow.js';
import { mediaUses } from './media.js';
import logger from '../logger.js';

export const PROJECT_STATUSES = Object.freeze(['planned', 'active', 'completed', 'paused']);

export const STATUS_LABELS = Object.freeze({
  planned: 'Planned',
  active: 'Active',
  completed: 'Finished', // brief 2.3.1: Planned / Active / Finished
  paused: 'Paused',
});

/**
 * Where a public location may be (§7.12 rule 6): lon 155.0–170.5, lat −12.9 to −4.9.
 * The north edge keeps Ontong Java atoll (Malaita) inside. The prototype's BOUNDS has
 * lat0 = −13; §7.12 and the database CHECK say −12.9, and they win.
 */
export const PUBLIC_BOUNDS = Object.freeze({ latMin: -12.9, latMax: -4.9, lonMin: 155.0, lonMax: 170.5 });

/** Round a coordinate to 2 decimals (about 1 km), the only precision the public sees. */
export function roundCoord(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return Number.NaN;
  return Math.round(n * 100) / 100;
}

// ---------------------------------------------------------------------------------
// Input

const bool = z.preprocess((v) => v === true || v === 'true' || v === 'on' || v === '1', z.boolean());
const emptyToNull = (v) => (v === '' || v == null ? null : v);
const refId = (message) => z.coerce.number({ error: message }).int(message).positive(message).max(Number.MAX_SAFE_INTEGER, message);

const coordinate = (min, max) =>
  z.preprocess(
    emptyToNull,
    z.coerce
      .number({ error: 'Set a location inside the Solomon Islands.' })
      .refine(Number.isFinite, 'Set a location inside the Solomon Islands.')
      .transform(roundCoord)
      .refine((v) => v >= min && v <= max, 'Set a location inside the Solomon Islands.')
      .nullable(),
  );

/**
 * The older project form (§9.6), camelCase: used by createProject / updateProject (the
 * Data screen, the Project board, the loader script). The project page has its own,
 * projectPageSchema, below. Here the public point is typed directly and rounded.
 */
export const projectSchema = z
  .object({
    name: z.string({ error: 'Give the project a name.' }).trim().min(1, 'Give the project a name.').max(120, 'Use at most 120 characters for the name.'),
    projectTypeId: refId('Choose the kind of project.'),
    focusAreaId: z.preprocess(emptyToNull, refId('Choose the focus area.').nullable()),
    provinceId: refId('Choose the province.'),
    areaLabel: z
      .string({ error: 'Describe the area, for example “Auki area, Malaita”.' })
      .trim()
      .min(1, 'Describe the area, for example “Auki area, Malaita”.')
      .max(120, 'Use at most 120 characters for the area.'),
    publicLat: coordinate(PUBLIC_BOUNDS.latMin, PUBLIC_BOUNDS.latMax),
    publicLon: coordinate(PUBLIC_BOUNDS.lonMin, PUBLIC_BOUNDS.lonMax),
    status: z.enum(PROJECT_STATUSES, { error: 'Choose the project’s status.' }),
    startDate: z.string({ error: 'Enter the day the project starts.' }).pipe(isoDate),
    endDate: z.preprocess(emptyToNull, isoDate.nullable()),
    isPublished: bool,
    isExample: bool,
  })
  .superRefine((v, ctx) => {
    if ((v.publicLat == null) !== (v.publicLon == null)) {
      const path = v.publicLat == null ? 'publicLat' : 'publicLon';
      ctx.addIssue({ code: 'custom', path: [path], message: 'Enter both latitude and longitude, or leave both empty.' });
    }
    if (v.endDate && v.endDate < v.startDate) {
      ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'The end date must be on or after the start date.' });
    }
  });

export const listFilterSchema = z.object({
  projectTypeId: z.preprocess(emptyToNull, z.coerce.number().int().positive().nullable()).catch(null),
  focusAreaId: z.preprocess(emptyToNull, z.coerce.number().int().positive().nullable()).catch(null),
  provinceId: z.preprocess(emptyToNull, z.coerce.number().int().positive().nullable()).catch(null),
  status: z.preprocess(emptyToNull, z.enum(PROJECT_STATUSES).nullable()).catch(null),
  published: z.preprocess(emptyToNull, z.enum(['yes', 'no']).nullable()).catch(null),
  q: z.preprocess(emptyToNull, z.string().trim().max(100).nullable()).catch(null),
});

const textSchema = z.object({
  summary: z.preprocess(emptyToNull, z.string().max(4000, 'Use at most 4000 characters for the summary.').nullable()),
  goals: z.preprocess(emptyToNull, z.string().max(4000, 'Use at most 4000 characters for the goals.').nullable()),
  coverMediaId: z.preprocess(emptyToNull, z.guid('Choose an image from the list.').nullable()),
});

const idSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** A project id from an address or a form, or a 404. */
function parseProjectId(value) {
  const r = idSchema.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', 'That project was not found.');
  return r.data;
}

// ---------------------------------------------------------------------------------
// Helpers

/** "Rainwater tanks for village schools" → "rainwater-tanks-for-village-schools". */
export function slugify(name) {
  const base = String(name)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70)
    .replace(/-+$/g, '');
  return base || 'project';
}

/**
 * A slug not yet used in `table`: the base, else base-2, base-3 … The slug is the
 * public address (/projects/<slug>) and is set once, on insert. Two Saves at the same
 * instant could pick the same one; the table's unique index then refuses the second.
 */
async function uniqueSlug(trx, table, base) {
  // Slugs are [a-z0-9-] only, so the LIKE pattern has no wildcards of its own.
  const taken = new Set(await trx(table).where('slug', base).orWhere('slug', 'like', `${base}-%`).pluck('slug'));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i += 1) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** A projects row → the camelCase project the screens use (no exact spot or address: those are added by getProjectPage only). */
function toProject(row) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    projectTypeId: row.project_type_id,
    focusAreaId: row.focus_area_id,
    provinceId: row.province_id,
    areaLabel: row.area_label,
    publicLat: row.public_lat == null ? null : Number(row.public_lat),
    publicLon: row.public_lon == null ? null : Number(row.public_lon),
    status: row.status,
    startDate: row.start_date,
    endDate: row.end_date,
    isPublished: row.is_published,
    isExample: row.is_example,
    isDraft: Boolean(row.is_draft),
    deletedAt: row.deleted_at ?? null,
    hasUnpublishedText: hasPendingDraft(row),
    approvalRequestedAt: row.approval_requested_at ?? null,
    updatedAt: row.updated_at,
  };
}

const DELETED_WORDS = 'This project is in Recently deleted, so it can’t be changed. Restore it first.';

/** R18: nothing of a project in Recently deleted changes until it is restored (409). */
function refuseDeleted(row) {
  if (row?.deleted_at) throw new HttpError(409, 'project_deleted', DELETED_WORDS);
}

/**
 * R18 for the pages and forms under a project's address (business profile, stories):
 * a project in Recently deleted is "not found" for everyone but admins
 * (projects.delete), who see it read-only; any change is refused until it is restored
 * (409). A project that does not exist is left to the caller's own 404.
 * @param {number|string} projectId
 * @param {{user?: object, write?: boolean, trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<{deleted: boolean}>}
 */
export async function assertProjectOpen(projectId, { user, write = false, trx } = {}) {
  const id = parseProjectId(projectId);
  const row = await (trx ?? db)('projects').where({ id }).first('id', 'deleted_at');
  if (!row?.deleted_at) return { deleted: false };
  if (!can(user, 'projects.delete')) throw new HttpError(404, 'not_found', 'That project was not found.');
  if (write) refuseDeleted(row);
  return { deleted: true };
}

/**
 * The project row's optimistic lock: the page posts the updated_at it was drawn with;
 * any other value means someone saved in between (409 stale_update). No token skips
 * the check (scripts and the Data screen).
 */
function checkExpected(row, expectedUpdatedAt) {
  if (expectedUpdatedAt == null || expectedUpdatedAt === '') return;
  const expected = new Date(expectedUpdatedAt).getTime();
  if (Number.isNaN(expected) || expected !== new Date(row.updated_at).getTime()) {
    throw new HttpError(409, 'stale_update', 'Someone else changed this project while you were working. Reload the page to see their changes.');
  }
}

/** The project type with its default focus area, and whether it makes a business (focus 'jobs'). 422 for an unknown type. */
async function typeInfo(trx, typeId) {
  const row = await trx('project_types as t')
    .leftJoin('focus_areas as f', 'f.id', 't.default_focus_area_id')
    .where('t.id', typeId)
    .first('t.id', 't.name', 't.default_focus_area_id', 'f.key as focus_key');
  if (!row) throw new HttpError(422, 'invalid_input', 'Choose the kind of project.', { field: 'projectTypeId' });
  return { ...row, isBusiness: row.focus_key === 'jobs' };
}

/**
 * The focus area (the form's, else the type's default) and the province must exist.
 * Returns the focus area id to store. 422 on the field that is wrong.
 */
async function checkReferences(trx, data, type) {
  const focusAreaId = data.focusAreaId ?? type.default_focus_area_id;
  if (!focusAreaId) throw new HttpError(422, 'invalid_input', 'Choose the focus area.', { field: 'focusAreaId' });
  const [focus, province] = await Promise.all([
    trx('focus_areas').where({ id: focusAreaId }).first('id'),
    trx('provinces').where({ id: data.provinceId }).first('id'),
  ]);
  if (!focus) throw new HttpError(422, 'invalid_input', 'Choose the focus area.', { field: 'focusAreaId' });
  if (!province) throw new HttpError(422, 'invalid_input', 'Choose the province.', { field: 'provinceId' });
  return focusAreaId;
}

// Turning "Show on the website" on is publishing: it needs website.publish. There is
// no approval queue any more (brief 2.3 "publish straight away"), so
// require_publish_approval is not read here.
async function checkPublishFlag(before, data, user) {
  if (!data.isPublished || before?.is_published) return;
  if (!can(user, 'website.publish')) {
    throw new HttpError(403, 'forbidden', 'You do not have permission to show projects on the website.', { field: 'isPublished' });
  }
}

/**
 * The business profile of a job-creation project (see the header). The profile editor
 * (routes/admin/businesses.js) fills it in; this only makes sure the row exists, as a
 * draft named after the project, at stage 'training', example if the project is.
 * @returns {Promise<number|null>} the new profile's id, or null when one existed
 */
async function ensureBusinessProfile(trx, project, user) {
  const existing = await trx('business_profiles').where({ project_id: project.id }).first('id');
  if (existing) return null;
  const slug = await uniqueSlug(trx, 'business_profiles', project.slug);
  const [bp] = await trx('business_profiles')
    .insert({ project_id: project.id, slug, started_on: project.start_date, stage: 'training', is_example: project.is_example })
    .returning('id');
  await saveDraft('business_profile', bp.id, { name: project.name }, { trx, user, changeNote: 'Started from the project name' });
  return bp.id;
}

const actor = (opts) => opts.user ?? opts.req?.user ?? null;

/**
 * The tags a project form sent, or null when it sent none at all. The form marks its
 * tag checkboxes with tagsSent, because a form with every box unticked sends no
 * tagIds; callers that never offer tags (older forms, scripts) leave them as they are.
 */
function sentTagIds(input) {
  if (input == null || (input.tagsSent == null && input.tagIds == null)) return null;
  const r = tagIdsSchema.safeParse(input.tagIds);
  if (!r.success) throw new HttpError(422, 'invalid_input', 'Choose tags from the list.', { field: 'tagIds' });
  return r.data;
}

// ---------------------------------------------------------------------------------
// Reading

/** The lists the project form and filters offer (project types, focus areas, provinces, statuses, live tags). */
export async function referenceLists() {
  const [types, focusAreas, provinces, tags] = await Promise.all([
    db('project_types as t')
      .leftJoin('focus_areas as f', 'f.id', 't.default_focus_area_id')
      .orderBy(['t.sort_order', 't.id'])
      .select('t.id', 't.name', 't.default_focus_area_id', 'f.key as focus_key'),
    db('focus_areas as f').join('pillars as p', 'p.id', 'f.pillar_id').orderBy('f.id').select('f.id', 'f.key', 'f.name', 'p.name as pillar_name'),
    db('provinces').orderBy('name').select('id', 'name'),
    listTags(),
  ]);
  return {
    types: types.map((t) => ({ id: t.id, name: t.name, defaultFocusAreaId: t.default_focus_area_id, isBusiness: t.focus_key === 'jobs' })),
    focusAreas: focusAreas.map((f) => ({ id: f.id, key: f.key, name: f.name, pillarName: f.pillar_name })),
    provinces,
    statuses: PROJECT_STATUSES.map((s) => ({ key: s, label: STATUS_LABELS[s] })),
    tags: tags.map((t) => ({ id: t.id, name: t.name })),
  };
}

const LIST_COLUMNS = [
  'p.*',
  't.name as type_name',
  'f.name as focus_name',
  'f.key as focus_key',
  'pr.name as province_name',
  'b.id as business_profile_id',
  'g.progress_kind',
  'g.progress_pct',
  'g.progress_pct_with_submitted',
  'g.next_due_date',
  'g.overdue_count',
];

/** projects with its type, focus area, province, business profile and v_project_progress joined (getProject). */
function baseQuery(q) {
  return q('projects as p')
    .join('project_types as t', 't.id', 'p.project_type_id')
    .join('focus_areas as f', 'f.id', 'p.focus_area_id')
    .join('provinces as pr', 'pr.id', 'p.province_id')
    .leftJoin('business_profiles as b', 'b.project_id', 'p.id')
    .leftJoin('v_project_progress as g', 'g.project_id', 'p.id');
}

/** A baseQuery row → the project with its names, status words and progress. */
function withNames(row) {
  return {
    ...toProject(row),
    typeName: row.type_name,
    focusName: row.focus_name,
    focusKey: row.focus_key,
    provinceName: row.province_name,
    statusLabel: STATUS_LABELS[row.status] ?? row.status,
    businessProfileId: row.business_profile_id ?? null,
    progress: {
      kind: row.progress_kind,
      pct: row.progress_pct,
      pctWithSubmitted: row.progress_pct_with_submitted,
      nextDue: row.next_due_date,
      overdueCount: row.overdue_count ?? 0,
    },
  };
}

/**
 * One project with its names, progress and business profile, or a 404. Any project,
 * drafts and deleted ones included: callers (the story and business pages, via
 * assertProjectOpen) decide what a deleted project may show.
 */
export async function getProject(projectId, { trx } = {}) {
  const id = parseProjectId(projectId);
  const row = await baseQuery(trx ?? db).where('p.id', id).first(LIST_COLUMNS);
  if (!row) throw new HttpError(404, 'not_found', 'That project was not found.');
  const tags = await (trx ?? db)('project_tag_links as l')
    .join('project_tags as t', 't.id', 'l.tag_id')
    .where('l.project_id', id)
    .orderBy([{ column: 't.sort_order' }, { column: 't.name' }])
    .select('t.id', 't.name');
  return { ...withNames(row), tags };
}

// ---------------------------------------------------------------------------------
// Creating and changing

/**
 * Create a project: one check-in (a Monthly update Entry from the start, unless the
 * caller says how often), the business profile for a business, and its check-ins
 * (back to the start date: the plan is new). Callers: the Data screen, the Project
 * board's "make a project from an application" (board.js) and the loader script; the
 * project page uses saveProjectPage. Publishing at creation needs website.publish.
 * One transaction; audited project.create.
 * @param {object} input projectSchema fields
 * @param {{req?: object, user?: object, trx?: import('knex').Knex.Transaction, slug?: string}} opts
 *   trx: run inside the caller's transaction (as a savepoint), so the project and
 *   what the caller does with it commit together (board.createProjectForApplication).
 *   slug: the address to use instead of one made from the name
 *   (scripts/load-srca-projects.mjs gives each programme its fixed address in the same
 *   transaction as the insert); it is passed through slugify and made unique like a
 *   name-based one
 * @returns {Promise<{project: object, scheduleRuleId: number, generatedCheckins: number, businessProfileId: number|null}>}
 */
export async function createProject(input, opts = {}) {
  const data = projectSchema.parse(input ?? {});
  const tagIds = sentTagIds(input);
  const user = actor(opts);
  await checkPublishFlag(null, data, user);
  return (opts.trx ?? db).transaction(async (trx) => {
    const type = await typeInfo(trx, data.projectTypeId);
    const focusAreaId = await checkReferences(trx, data, type);
    const slug = await uniqueSlug(trx, 'projects', slugify(opts.slug ?? data.name));
    const [row] = await trx('projects')
      .insert({
        slug,
        name: data.name,
        project_type_id: type.id,
        focus_area_id: focusAreaId,
        province_id: data.provinceId,
        area_label: data.areaLabel,
        public_lat: data.publicLat,
        public_lon: data.publicLon,
        status: data.status,
        start_date: data.startDate,
        end_date: data.endDate,
        is_published: data.isPublished,
        is_example: data.isExample,
      })
      .returning('*');
    // No tag ticked (or a form without tags): the pillar's tag, so the project shows
    // under its area in Our impact's filter.
    const tags = await setProjectTags(trx, row.id, tagIds?.length ? tagIds : await defaultTagIds(trx, focusAreaId));
    // No plan templates (brief 2.3.6): one Monthly update from the start. The caller
    // may say how often (scheduleEvery: once, week, two_weeks, month, three_months) and
    // from when (scheduleStart).
    const first = await saveProjectCheckins(
      trx,
      row.id,
      [{ ...defaultCheckinRow(input?.scheduleStart ?? row.start_date, { every: input?.scheduleEvery ?? 'month' }) }],
      // The plan is new: its past days are written below (backfill).
      { req: opts.req, user, backfill: true },
    );
    const scheduleRuleId = first.created[0] ?? null;
    const businessProfileId = type.isBusiness ? await ensureBusinessProfile(trx, row, user) : null;
    const generatedCheckins = await generateForProject(row.id, { trx, backfill: true });
    await audit(
      auditRequest(opts.req, user),
      {
        action: 'project.create',
        entityType: 'project',
        entityId: row.id,
        after: { ...toProject(row), projectType: type.name, tagIds: tags.after, scheduleRuleId, generatedCheckins, businessProfileId },
      },
      trx,
    );
    return { project: toProject(row), scheduleRuleId, generatedCheckins, businessProfileId };
  });
}

// The columns whose before/after values go into updateProject's audit row.
const TRACKED = ['name', 'project_type_id', 'focus_area_id', 'province_id', 'area_label', 'public_lat', 'public_lon', 'status', 'start_date', 'end_date', 'is_published', 'is_example'];

/**
 * Change a project's details. Moving its dates or status re-dates upcoming check-ins,
 * and one-time check-ins nobody has sent follow their new date (services/checkins.js
 * header); other past check-ins stay as they were. planned → active sets the plan up,
 * so past dates are written then, unless the project already has some. A change of
 * type keeps the current plan (plan templates are no longer offered, brief 2.3.6).
 * Callers: the Data screen's table edits (services/data.js); the project page uses
 * saveProjectPage instead. Refused (409) for a project in Recently deleted.
 * @returns {Promise<{project: object, plan: {removed: number, added: number, moved: number}|null, businessProfileId: number|null}>}
 */
export async function updateProject(projectId, input, opts = {}) {
  const id = parseProjectId(projectId);
  const data = projectSchema.parse(input ?? {});
  const tagIds = sentTagIds(input);
  const user = actor(opts);
  return db.transaction(async (trx) => {
    const before = await lockProject(trx, id);
    refuseDeleted(before);
    checkExpected(before, opts.expectedUpdatedAt);
    await checkPublishFlag(before, data, user);
    const type = await typeInfo(trx, data.projectTypeId);
    const focusAreaId = await checkReferences(trx, data, type);

    if (data.startDate !== before.start_date) {
      const blocking = await trx('project_checkin_rules')
        .where({ project_id: id, is_active: true })
        .whereNotNull('end_date')
        .where('end_date', '<', data.startDate)
        .first('name');
      if (blocking) {
        throw new HttpError(422, 'invalid_input', `The check-in “${blocking.name}” stops before the new start date. Change or remove it in the check-in plan first.`, { field: 'startDate' });
      }
    }

    const [after] = await trx('projects')
      .where({ id })
      .update({
        name: data.name,
        project_type_id: type.id,
        focus_area_id: focusAreaId,
        province_id: data.provinceId,
        area_label: data.areaLabel,
        public_lat: data.publicLat,
        public_lon: data.publicLon,
        status: data.status,
        start_date: data.startDate,
        end_date: data.endDate,
        is_published: data.isPublished,
        is_example: data.isExample,
      })
      .returning('*');

    // A plan's "N days after the project starts" counts from the project's start, and
    // rules that stopped with the project keep stopping with it. Active rules only: an
    // earlier version of a rule (is_active false) keeps the dates its past check-ins had,
    // and a sent one-time check-in keeps the day it was due (followProjectStart).
    if (after.start_date !== before.start_date) {
      await followProjectStart(trx, id, { from: before.start_date, to: after.start_date });
    }
    if (after.end_date && before.end_date && after.end_date !== before.end_date) {
      await trx('project_checkin_rules').where({ project_id: id, is_active: true, end_date: before.end_date }).update({ end_date: after.end_date });
    }

    let plan = null;
    if (after.start_date !== before.start_date || after.end_date !== before.end_date || after.status !== before.status) {
      plan = await rescheduleProject(trx, id, { backfill: before.status === 'planned' && after.status === 'active' });
    }
    const businessProfileId = type.isBusiness ? await ensureBusinessProfile(trx, after, user) : null;
    // The profile was created as an example or not with the project; the flag follows it.
    if (after.is_example !== before.is_example) {
      await trx('business_profiles').where({ project_id: id }).update({ is_example: after.is_example });
    }

    const changedBefore = {};
    const changedAfter = {};
    for (const col of TRACKED) {
      if (String(before[col]) !== String(after[col])) {
        changedBefore[col] = before[col];
        changedAfter[col] = after[col];
      }
    }
    if (tagIds) {
      const tags = await setProjectTags(trx, id, tagIds);
      if (tags.before.join() !== tags.after.join()) {
        changedBefore.tag_ids = tags.before;
        changedAfter.tag_ids = tags.after;
      }
    }
    if (Object.keys(changedAfter).length || businessProfileId) {
      await audit(
        auditRequest(opts.req, user),
        { action: 'project.update', entityType: 'project', entityId: id, before: changedBefore, after: { ...changedAfter, plan, businessProfileId } },
        trx,
      );
    }
    return { project: toProject(after), plan, businessProfileId, changed: Object.keys(changedAfter) };
  });
}

// ---------------------------------------------------------------------------------
// Field team (§9.6 "Field team: assign field staff"; §4 field accounts see only these)

/**
 * Accounts that can use the field app: field staff, and admins (§4: "admin ✓ (for
 * testing)"). Disabled accounts are left out; invited ones are included so a team can
 * be set up before the person has signed up.
 */
export async function listFieldStaff() {
  const rows = await db('users as u')
    .whereNot('u.status', 'disabled')
    .whereExists(
      db('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').whereRaw('ur.user_id = u.id').whereIn('r.key', ['field', 'admin']),
    )
    .orderByRaw('lower(coalesce(u.display_name, u.email::text))')
    .select(
      'u.id',
      'u.email',
      'u.display_name',
      'u.status',
      db.raw(`exists (select 1 from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id and r.key = 'field') as is_field`),
    );
  return rows.map((r) => ({ id: r.id, email: r.email, name: r.display_name ?? r.email, status: r.status, isField: r.is_field }));
}

/**
 * Invited people have no roles until they accept (roles ride on the invite), so the
 * field team picker also offers anyone whose open invite grants the field role.
 */
async function invitedFieldStaff() {
  const rows = await db('users as u')
    .where('u.status', 'invited')
    .whereExists(
      db('invites as i')
        .join('invite_roles as ir', 'ir.invite_id', 'i.id')
        .join('roles as r', 'r.id', 'ir.role_id')
        .whereRaw('i.email = u.email')
        .whereNull('i.accepted_at')
        .where('r.key', 'field'),
    )
    .select('u.id', 'u.email', 'u.display_name', 'u.status');
  return rows.map((r) => ({ id: r.id, email: r.email, name: r.display_name ?? r.email, status: r.status, isField: true }));
}

/** Everyone the field team picker may offer, without duplicates. */
export async function fieldTeamCandidates() {
  const [staff, invited] = await Promise.all([listFieldStaff(), invitedFieldStaff()]);
  const seen = new Set(staff.map((s) => s.id));
  return [...staff, ...invited.filter((i) => !seen.has(i.id))];
}

/** Add someone to a project's field team. Idempotent; audited when it changes something. */
export async function assignFieldStaff(projectId, userId, opts = {}) {
  const id = parseProjectId(projectId);
  const uid = idSchema.safeParse(userId);
  if (!uid.success) throw new HttpError(422, 'invalid_input', 'Choose someone from the list.', { field: 'userId' });
  const candidates = await fieldTeamCandidates();
  const person = candidates.find((c) => c.id === uid.data);
  if (!person) {
    throw new HttpError(422, 'invalid_input', 'Only people who can use Rise OnTheGo can join a field team. Give them the Field staff role in Team first.', { field: 'userId' });
  }
  return db.transaction(async (trx) => {
    refuseDeleted(await lockProject(trx, id));
    const inserted = await trx('project_assignments').insert({ project_id: id, user_id: person.id }).onConflict(['project_id', 'user_id']).ignore().returning('user_id');
    if (inserted.length) {
      await audit(auditRequest(opts.req, actor(opts)), { action: 'project.assign', entityType: 'project', entityId: id, after: { userId: person.id, email: person.email } }, trx);
    }
    return { added: inserted.length > 0, person };
  });
}

/** Take someone off a project's field team. Their past entries stay. Audited. */
export async function unassignFieldStaff(projectId, userId, opts = {}) {
  const id = parseProjectId(projectId);
  const uid = idSchema.safeParse(userId);
  if (!uid.success) throw new HttpError(404, 'not_found', 'That person is not on this field team.');
  return db.transaction(async (trx) => {
    refuseDeleted(await lockProject(trx, id));
    const removed = await trx('project_assignments').where({ project_id: id, user_id: uid.data }).del();
    if (removed) {
      const person = await trx('users').where({ id: uid.data }).first('email');
      await audit(auditRequest(opts.req, actor(opts)), { action: 'project.unassign', entityType: 'project', entityId: id, before: { userId: uid.data, email: person?.email } }, trx);
    }
    return { removed: removed > 0 };
  });
}

// ---------------------------------------------------------------------------------
// Public text (§5.1 publishable record: summary, goals, cover image)

/** Images that may appear publicly (§8.4), newest first, for the cover picker. */
export async function coverImageOptions() {
  const rows = await db('media as m')
    .join('v_media_public_usable as u', 'u.media_id', 'm.id')
    .whereIn('m.kind', ['site_image', 'field_photo'])
    .whereLike('m.mime_type', 'image/%')
    .whereNull('m.deleted_at')
    .orderBy('m.created_at', 'desc')
    .limit(200)
    .select('m.id', 'm.alt_text', 'm.caption', 'm.kind', 'm.created_at');
  // The day it was added, in the staff time zone (FP-2: toISOString gave the UTC day,
  // the day before for a photo added before 11:00 Honiara time).
  const timeZone = await staffTimeZoneSetting();
  return rows.map((r) => ({
    id: r.id,
    label: r.alt_text || r.caption || `${r.kind === 'field_photo' ? 'Field photo' : 'Website image'} added ${dayInZone(r.created_at, timeZone)}`,
  }));
}

// The summary and cover are a "publishable record" (services/versions.js): each Save
// adds a project_versions row; publishing moves published_version_id to it. The public
// project page reads the published version only.

/** The text the editor works on: the pending draft, else the live version. */
export async function getProjectText(projectId) {
  const id = parseProjectId(projectId);
  const [live, draft, versions] = await Promise.all([getLive('project', id), getDraft('project', id), listVersions('project', id)]);
  const working = draft ?? live ?? { summary: null, goals: null, coverMediaId: null };
  return { live, draft, working, versions };
}

/** Save the editor's text as a new draft version ("Save draft"). Data screen and loader script; 409 for a deleted project. */
export async function saveProjectText(projectId, input, opts = {}) {
  const id = parseProjectId(projectId);
  const fields = textSchema.parse(input ?? {});
  refuseDeleted(await db('projects').where({ id }).first('deleted_at'));
  return saveDraft('project', id, fields, { req: opts.req, user: actor(opts), changeNote: opts.changeNote, expectedUpdatedAt: opts.expectedUpdatedAt });
}

/**
 * Publish the draft text. There is no approval queue any more (brief 2.3 "publish
 * straight away"), so it always publishes; the result keeps its old shape.
 * @returns {Promise<{published: boolean, sentForApproval: boolean, changed: boolean}>}
 */
export async function publishProjectText(projectId, opts = {}) {
  const id = parseProjectId(projectId);
  const user = actor(opts);
  if (!can(user, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to publish.');
  refuseDeleted(await db('projects').where({ id }).first('deleted_at'));
  const out = await publish('project', id, { req: opts.req, user, expectedUpdatedAt: opts.expectedUpdatedAt });
  return { published: out.changed, sentForApproval: false, changed: out.changed };
}

// =================================================================================
// The project page (brief 2.3): All projects, + New project and one project's page
// with its sections, saved by ONE Save = one POST = one transaction (overnight
// decision "Project page Save at the bottom"). Every section writes inside that
// transaction, with the project row's optimistic lock (updated_at): two people saving
// any part of the same project conflict (409) instead of one silently undoing the
// other. If any step fails nothing is saved and the page comes back with the input.
//
// Privacy: the exact spot (exact_lat/exact_lon, 6 decimals) and the address are staff
// and field data. The public point is derived from the exact one by the database
// trigger projects_public_point (2 decimals, about 1 km), so this file never writes
// public_lat/public_lon from the page. The audit row says only that the spot was set,
// moved or cleared and that the address changed, never the values: audit_log is
// append-only and a safe-house address must not live there for ever.
// =================================================================================

export const PROGRESS_MODES = Object.freeze(['goal', 'ongoing']);
export const ADDRESS_MAX = 300;
const NEW_TAGS_MAX = 10;
const NEW_INDICATORS_MAX = 10;

// Form helpers. A checkbox group posts nothing, one string, or an array: `list` makes
// it an array. `flag` reads a checkbox or hidden "1" as a boolean.
const list = (v) => (v == null || v === '' ? [] : [v].flat().filter((x) => x !== '' && x != null));
const trimmed = (v) => (typeof v === 'string' ? v.trim() : v);
const idList = (max, message) => z.array(z.coerce.number({ error: message }).int(message).positive(message).max(Number.MAX_SAFE_INTEGER, message)).max(max, message);
const flag = z.preprocess((v) => v === true || v === '1' || v === 'on' || v === 'true', z.boolean());

/**
 * An exact coordinate from the page: '' → null; a typographic minus is accepted; a
 * comma is refused with a hint; at most 6 decimals are kept; it must lie inside the
 * Solomon Islands box (the database repeats the check).
 */
function exactCoordinate(min, max, name, example) {
  return z.preprocess(
    (v) => {
      if (v == null) return null;
      const t = String(v).trim().replace(/−/g, '-');
      return t === '' ? null : t;
    },
    z
      .string()
      .refine((t) => !t.includes(','), `Use a point for decimals, like ${example}.`)
      .refine((t) => t.includes(',') || /^-?\d{1,3}(\.\d+)?$/.test(t), `Enter the ${name} as a number, like ${example}.`)
      .transform((t) => Math.round(Number(t) * 1e6) / 1e6)
      .refine((n) => n >= min && n <= max, 'Set a location inside the Solomon Islands.')
      .nullable(),
  );
}

const requiredId = (message) => z.coerce.number({ error: message }).int(message).positive(message).max(Number.MAX_SAFE_INTEGER, message);

// A cover's framing number from the page: '' is the usual framing (null). One message
// for every way it can be wrong (not a number, a fraction, below 0, above 100), the
// words the Photos & files API uses (media.js libraryUpdateSchema), never Zod's own.
const FOCAL_MESSAGE = 'Use a whole number from 0 to 100.';
const focalNumber = z.preprocess(
  (v) => (v == null || String(v).trim() === '' ? null : Number(String(v).trim())),
  z.number(FOCAL_MESSAGE).int(FOCAL_MESSAGE).min(0, FOCAL_MESSAGE).max(100, FOCAL_MESSAGE).nullable(),
);
// The framing as the page drew it (coverFocalXWas): a hidden copy, compared with what is
// posted to tell a reframe from an untouched picture. Anything odd counts as not sent.
const focalWas = z.preprocess((v) => (v === undefined ? undefined : v == null || String(v).trim() === '' ? null : Number(String(v).trim())), z.number().int().min(0).max(100).nullable().optional().catch(undefined));

const CHECKIN_EVERY = Object.freeze([...Object.keys(SCHEDULE_CHOICES), 'current']);

/** One check-in row of the page (parseProjectPageForm), its words checked in projectPageSchema. */
const checkinRowSchema = z.object({
  n: z.number().int().min(1).max(999),
  id: z.string().nullable(),
  name: z.string().max(1000),
  type: z.string().max(40),
  every: z.string().max(40),
  startOn: z.string().max(40),
  remove: z.boolean(),
  // A one-time check-in field staff already sent: only its name is taken.
  done: z.boolean().default(false),
  // R21: Photos needed on an Entry check-in (null: the page did not send it, keep the
  // saved number); legacyPhotos: a page from before R21 posted ckType=photos.
  photosNeeded: z.number().nullable().default(null),
  legacyPhotos: z.boolean().default(false),
  // Per-check-in indicators (2026-12-03): null when the page did not send the picker
  // (keep the saved list); all = every indicator in What workers report (no list of
  // its own); otherwise only `ids`.
  indicators: z.object({ all: z.boolean(), auto: z.boolean().default(false), offered: z.array(z.number().int().positive()).max(200).nullable().default(null), ids: z.array(z.number().int().positive()).max(60) }).nullable().default(null),
});

/**
 * The project page's fields after parseProjectPageForm, camelCase.
 * The "…Sent" flags (teamSent, indicatorsSent, checkinsSent, websiteSent,
 * coverFramingSent) are hidden inputs those sections post. A section whose flag is
 * missing (an older page) is left exactly as saved, so a checkbox group that posts
 * nothing is never mistaken for "untick everything". Tags have no flag: they sit in
 * Basics, which every page posts, so no tag ticked means no tags.
 */
export const projectPageSchema = z
  .object({
    name: z.string({ error: 'Give the project a name.' }).trim().min(1, 'Give the project a name.').max(120, 'Use at most 120 characters for the name.'),
    summary: z.preprocess((v) => (typeof v === 'string' && !v.trim() ? null : v), z.string().max(4000, 'Use at most 4000 characters for the summary.').nullable().default(null)),
    projectTypeId: requiredId('Choose the kind of project.'),
    focusAreaId: z.preprocess((v) => (v === '' || v == null ? null : v), requiredId('Choose the focus area.').nullable()),
    provinceId: requiredId('Choose the province.'),
    areaLabel: z
      .string({ error: 'Describe the area, for example “Auki area, Malaita”.' })
      .trim()
      .min(1, 'Describe the area, for example “Auki area, Malaita”.')
      .max(120, 'Use at most 120 characters for the area.'),
    status: z.enum(PROJECT_STATUSES, { error: 'Choose Planned, Active or Finished.' }),
    startDate: z.string({ error: 'Enter the day the project starts.' }).pipe(isoDate),
    endDate: z.preprocess((v) => (v === '' || v == null ? null : v), isoDate.nullable()),
    tagIds: idList(50, 'Choose tags from the list.').default([]),
    newTags: z.array(z.string().trim().min(1).max(40, 'Use at most 40 characters for a tag.')).max(NEW_TAGS_MAX, `Add at most ${NEW_TAGS_MAX} new tags at a time.`).default([]),
    exactLat: exactCoordinate(PUBLIC_BOUNDS.latMin, PUBLIC_BOUNDS.latMax, 'latitude', '-9.431234'),
    exactLon: exactCoordinate(PUBLIC_BOUNDS.lonMin, PUBLIC_BOUNDS.lonMax, 'longitude', '159.955678'),
    address: z.preprocess(
      (v) => (v == null ? null : String(v).replace(/[\r\n\t]+/g, ' ').trim() || null),
      z.string().max(ADDRESS_MAX, `Use at most ${ADDRESS_MAX} characters for the address.`).nullable(),
    ),
    teamSent: flag.default(false),
    teamUserIds: idList(100, 'Choose people from the list.').default([]),
    indicatorsSent: flag.default(false),
    indicatorIds: idList(60, 'Choose indicators from the list.').default([]),
    requiredIds: idList(60, 'Choose indicators from the list.').default([]),
    // "On website" switches (project_indicators.on_website). Read only when the form
    // says it sent them (indWebSent), so an older page keeps what is saved. Every row
    // of the list has a switch, ticked or not, so these follow the catalog (not the
    // 60 ticked): webRow names the rows whose switch the page drew (DECISIONS §164), so
    // an unticked indicator the page did not show is never read as switched off.
    indWebSent: flag.default(false),
    websiteIds: idList(500, 'Choose indicators from the list.').default([]),
    websiteRowIds: idList(500, 'Choose indicators from the list.').default([]),
    newIndicators: z
      .array(
        z.object({
          label: z.string().trim().min(1, 'Give the new indicator a name.').max(80, 'Use at most 80 characters for the name.'),
          unit: z.string().trim().min(1, 'Say what it is counted in, for example “people”.').max(40, 'Use at most 40 characters.'),
          // How it counts (services/metrics.js COUNTING_STYLES); createIndicator checks the value.
          counting: z.string().trim().max(40).optional(),
          required: flag.default(false),
        }),
      )
      .max(NEW_INDICATORS_MAX, `Add at most ${NEW_INDICATORS_MAX} new indicators at a time.`)
      .default([]),
    progressMode: z.enum(PROGRESS_MODES, { error: 'Choose “Working toward a goal” or “Ongoing”.' }).default('ongoing'),
    goalMetricId: z.preprocess((v) => (v === '' || v == null ? null : v), requiredId('Choose the indicator the goal counts.').nullable()),
    goalTarget: z.preprocess(
      (v) => (v == null || String(v).trim() === '' ? null : String(v).trim().replace(/,/g, '')),
      z.coerce.number({ error: 'Enter the target as a number, like 150.' }).refine(Number.isFinite, 'Enter the target as a number, like 150.').gt(0, 'The target must be more than 0.').max(999999999999, 'That target is too large.').nullable(),
    ),
    goalDate: z.preprocess((v) => (v === '' || v == null ? null : v), isoDate.nullable()),
    // Check-ins (services/checkins.js saveProjectCheckins): numbered rows, checked
    // below so each message names its row's field (ckStart-2 …).
    checkinsSent: flag.default(false),
    checkins: z.array(checkinRowSchema).max(CHECKINS_MAX + 40, `A project can have at most ${CHECKINS_MAX} check-ins.`).default([]),
    websiteSent: flag.default(false),
    isPublished: flag.default(false),
    featured: flag.default(false),
    cardText: z.preprocess((v) => (v == null ? '' : String(v).trim()), z.string().max(280, 'Use at most 280 characters for the map card.')),
    // The cover radio group: '' (or 'none') is the explicit "No cover"; a group that
    // posts nothing (no radio checked, an older page) leaves the cover as it is.
    coverMediaId: z.preprocess((v) => (v === undefined ? undefined : v === '' || v == null || v === 'none' ? null : v), z.guid('Choose a picture from the list.').nullable().optional()),
    coverFocalX: focalNumber.optional(),
    coverFocalY: focalNumber.optional(),
    coverFocalXWas: focalWas,
    coverFocalYWas: focalWas,
    coverFramingSent: flag.default(false),
    // The picture the framing fields were drawn for (the page's script follows the
    // picture chosen); the framing is saved only onto that picture.
    coverFramingFor: z.preprocess((v) => (v === '' || v == null ? undefined : v), z.guid('Choose a picture from the list.').optional()),
    // R19: which button saved the page: Save as draft / Save draft ('draft'), Add
    // project on a draft ('add'), or the usual Add project / Save ('live').
    saveAs: z.preprocess((v) => (v === '' || v == null ? 'live' : Array.isArray(v) ? v.at(-1) : v), z.enum(['live', 'draft', 'add']).catch('live')),
  })
  .superRefine((v, ctx) => {
    const issue = (path, message) => ctx.addIssue({ code: 'custom', path: [path], message });
    // A draft keeps only the database's rules (R19): the page-only ones wait for Add project.
    const draft = v.saveAs === 'draft';
    if (v.endDate && v.endDate < v.startDate) issue('endDate', 'The end date must be on or after the start date.');
    if ((v.exactLat == null) !== (v.exactLon == null)) issue(v.exactLat == null ? 'exactLat' : 'exactLon', 'Enter both latitude and longitude, or leave both empty.');
    if (v.progressMode === 'goal' && !draft) {
      if (v.goalMetricId == null) issue('goalMetricId', 'Choose the indicator the goal counts.');
      if (v.goalTarget == null) issue('goalTarget', 'Enter the target, a number above 0.');
      if (v.goalMetricId != null && v.indicatorsSent && !v.indicatorIds.includes(v.goalMetricId)) {
        issue('goalMetricId', 'Choose one of the indicators ticked in What workers report.');
      }
    }
    if (v.checkins.filter((r) => !r.remove).length > CHECKINS_MAX) issue('checkins', `A project can have at most ${CHECKINS_MAX} check-ins.`);
    for (const r of v.checkins) {
      if (r.id != null && !/^\d{1,15}$/.test(r.id)) issue(`ckName-${r.n}`, 'This check-in is not one of the project’s. Reload the page.');
      if (r.remove) continue;
      if (r.name.length > 80) issue(`ckName-${r.n}`, 'Use at most 80 characters for the name.');
      if (r.done && r.id) continue;
      if (!CHECKIN_TYPES.includes(r.type)) issue(`ckType-${r.n}`, 'Choose Entry or Story.');
      if (r.type === 'entry' && r.photosNeeded != null && !(Number.isInteger(r.photosNeeded) && r.photosNeeded >= 0 && r.photosNeeded <= 20)) {
        issue(`ckPhotos-${r.n}`, 'Photos needed: enter a whole number from 0 to 20.');
      }
      // An auto (checkbox-only) picker with nothing ticked is fine while the project has
      // no indicators to tick: it is saved as "all" (services/checkins.js).
      const noneToTick = r.indicators?.auto && v.indicatorsSent && !v.indicatorIds.length && !v.newIndicators.length;
      if (r.type === 'entry' && r.indicators && !r.indicators.all && !r.indicators.ids.length && !noneToTick) {
        issue(`ckInd-${r.n}`, 'Tick at least one indicator for this check-in.');
      }
      if (!CHECKIN_EVERY.includes(r.every)) issue(`ckEvery-${r.n}`, 'Choose how often.');
      if (!isoDate.safeParse(r.startOn).success) issue(`ckStart-${r.n}`, 'Choose a day, like 2026-12-05.');
      // A saved one-time check-in may keep its own day before the start (a sent one, and
      // the same one once its entry is rejected: services/checkins.js followProjectStart);
      // saveProjectCheckins checks its day against its rule.
      else if (r.startOn < v.startDate && !(r.id != null && r.every === 'once')) issue(`ckStart-${r.n}`, `Choose a day on or after the project's start, ${formatDay(v.startDate)}.`);
    }
    if (v.websiteSent && v.featured && !v.cardText && !draft) issue('cardText', 'Write one short sentence for the map card.');
    const seen = new Set();
    v.newIndicators.forEach((n, i) => {
      const key = n.label.toLowerCase();
      if (seen.has(key)) issue('newIndicators', `“${n.label}” is listed twice.`);
      seen.add(key);
      void i;
    });
  });

/**
 * The page's flat urlencoded body → projectPageSchema input. Checkbox groups (tag,
 * team, ind, req) arrive as a string or an array; new indicators come in numbered
 * rows (newIndLabel-1, newIndUnit-1, newIndCount-1, newIndReq-1 …) so a row's fields stay
 * together whatever the browser sends.
 */
export function parseProjectPageForm(body = {}) {
  const b = body ?? {};
  const newIndicators = [];
  for (let i = 1; i <= NEW_INDICATORS_MAX + 5; i += 1) {
    const label = trimmed(b[`newIndLabel-${i}`]) ?? '';
    const unit = trimmed(b[`newIndUnit-${i}`]) ?? '';
    if (!label && !unit) continue;
    newIndicators.push({ label, unit, counting: trimmed(b[`newIndCount-${i}`]) ?? '', required: b[`newIndReq-${i}`] === '1' });
  }
  const seenTags = new Set();
  const newTags = [];
  for (const t of list(b.newTag).map((x) => String(x).trim()).filter(Boolean)) {
    if (seenTags.has(t.toLowerCase())) continue;
    seenTags.add(t.toLowerCase());
    newTags.push(t);
  }
  return {
    name: b.name,
    summary: b.summary,
    projectTypeId: b.projectTypeId,
    focusAreaId: b.focusAreaId,
    provinceId: b.provinceId,
    areaLabel: b.areaLabel,
    status: b.status,
    startDate: b.startDate,
    endDate: b.endDate,
    tagIds: list(b.tag),
    newTags,
    exactLat: b.exactLat,
    exactLon: b.exactLon,
    address: b.address,
    teamSent: b.teamSent,
    teamUserIds: list(b.team),
    indicatorsSent: b.indicatorsSent,
    indicatorIds: list(b.ind),
    requiredIds: list(b.req),
    indWebSent: b.indWebSent,
    websiteIds: list(b.web),
    websiteRowIds: list(b.webRow),
    newIndicators,
    progressMode: b.progressMode || undefined,
    goalMetricId: b.goalMetricId,
    goalTarget: b.goalTarget,
    goalDate: b.goalDate,
    checkinsSent: b.checkinsSent,
    checkins: checkinRows(b),
    websiteSent: b.websiteSent,
    isPublished: b.isPublished,
    featured: b.featured,
    cardText: b.cardText,
    coverMediaId: b.coverMediaId,
    coverFocalX: b.coverFramingUsual === '1' ? '' : b.coverFocalX,
    coverFocalY: b.coverFramingUsual === '1' ? '' : b.coverFocalY,
    coverFocalXWas: b.coverFocalXWas,
    coverFocalYWas: b.coverFocalYWas,
    coverFramingSent: b.coverFramingSent,
    coverFramingFor: b.coverFramingFor,
    saveAs: b.saveAs,
  };
}

/**
 * The Check-ins section's numbered rows (ckId-1, ckName-1, ckType-1, ckEvery-1,
 * ckStart-1, ckRemove-1, ckAdd-1, ckDone-1 …). A row without an id is a new check-in when it is
 * marked to add (ckAdd, the rows the page or its script adds) or has a name (the blank
 * row offered without JavaScript); otherwise it is left out.
 */
function checkinRows(b) {
  const rows = [];
  const str = (v) => (Array.isArray(v) ? String(v.at(-1) ?? '') : v == null ? '' : String(v));
  for (let n = 1; n <= 200; n += 1) {
    if (b[`ckType-${n}`] === undefined && b[`ckId-${n}`] === undefined && b[`ckName-${n}`] === undefined) continue;
    const id = str(b[`ckId-${n}`]).trim() || null;
    const name = str(b[`ckName-${n}`]).trim().replace(/\s+/g, ' ');
    if (!id && str(b[`ckAdd-${n}`]) !== '1' && !name) continue;
    // R21: a page loaded before the deploy may post the old Photos type: an Entry that
    // asks for at least one photo.
    const rawType = str(b[`ckType-${n}`]).trim();
    const legacyPhotos = rawType === 'photos';
    const photosText = str(b[`ckPhotos-${n}`]).trim();
    // The indicator picker (ckIndSent, ckIndMode, ckInd = metric ids). ckIndMode is
    // auto from the checkbox-only picker (2026-12-03): every offered box ticked means
    // "all", decided in services/checkins.js where the project's list is known. A page
    // loaded before that still posts all | pick.
    const indIds = [].concat(b[`ckInd-${n}`] ?? []).map((v) => String(v).trim()).filter((v) => /^\d{1,15}$/.test(v)).map(Number);
    const indMode = str(b[`ckIndMode-${n}`]);
    // ckIndOffer: the ids of the boxes the picker showed, comma-separated (auto only).
    const offerText = b[`ckIndOffer-${n}`];
    const offered =
      indMode === 'auto' && typeof offerText === 'string'
        ? [...new Set(offerText.split(',').map((v) => v.trim()).filter((v) => /^\d{1,15}$/.test(v)).map(Number))].slice(0, 200)
        : null;
    const indicators = str(b[`ckIndSent-${n}`]) === '1' ? { all: indMode !== 'pick' && indMode !== 'auto', auto: indMode === 'auto', offered, ids: [...new Set(indIds)] } : null;
    rows.push({
      n,
      id,
      name,
      type: legacyPhotos ? 'entry' : rawType,
      photosNeeded: photosText === '' ? null : /^\d{1,3}$/.test(photosText) ? Number(photosText) : -1,
      legacyPhotos,
      every: str(b[`ckEvery-${n}`]).trim(),
      startOn: str(b[`ckStart-${n}`]).trim(),
      remove: str(b[`ckRemove-${n}`]) === '1',
      done: str(b[`ckDone-${n}`]) === '1',
      indicators,
    });
  }
  return rows;
}

/** Two letters for an avatar: "John Kiko" → "JK", "mary@x.org" → "MA". "?" when there is nothing to use. */
export function initialsOf(name) {
  const words = String(name ?? '')
    .replace(/@.*$/, '')
    .split(/[\s._-]+/)
    .filter(Boolean);
  if (!words.length) return '?';
  const letters = words.length === 1 ? words[0].slice(0, 2) : `${words[0][0]}${words[words.length - 1][0]}`;
  return letters.toUpperCase();
}

const ROLE_WORDS = { field: 'Field staff', admin: 'Admin', editor: 'Website editor', viewer: 'View only' };

/** Each user's role keys, in one query, for the team list's role words. */
async function rolesByUser(conn, userIds) {
  if (!userIds.length) return new Map();
  const rows = await conn('user_roles as ur').join('roles as r', 'r.id', 'ur.role_id').whereIn('ur.user_id', userIds).select('ur.user_id', 'r.key');
  const out = new Map();
  for (const r of rows) out.set(r.user_id, [...(out.get(r.user_id) ?? []), r.key]);
  return out;
}

/** The word shown beside a person on the team: their most relevant role, field staff first. */
function roleLabelOf(roles = [], invited = false) {
  if (invited) return 'Invited (field staff)';
  for (const k of ['field', 'admin', 'editor', 'viewer']) if (roles.includes(k)) return ROLE_WORDS[k];
  return 'Staff';
}

// ---------------------------------------------------------------------------------
// Tags and indicators the page offers (not retired)

/** Tags the page offers: not retired, in list order. */
async function liveTags(conn) {
  return conn('project_tags').whereNull('retired_at').orderBy([{ column: 'sort_order' }, { column: 'name' }]).select('id', 'name');
}

/** Every indicator SRCA tracks that is not retired, alphabetical by its name. */
export async function indicatorChoices({ trx } = {}) {
  const conn = trx ?? db;
  const rows = await conn('metric_definitions as md')
    .leftJoin('metric_definition_versions as pv', 'pv.id', 'md.published_version_id')
    .leftJoin('metric_definition_versions as dv', 'dv.id', 'md.draft_version_id')
    .whereNull('md.retired_at')
    .modify((qb) => qb.whereRaw('(srca_show_example_data() or not md.is_example)'))
    .select(
      'md.id',
      'md.key',
      'md.unit',
      'md.value_type',
      'md.aggregation',
      conn.raw('coalesce(pv.label, dv.label, md.key) as label'),
      // Approved for the public site (v_public_metrics): only these can show on a project page.
      conn.raw('exists (select 1 from v_public_metrics pm where pm.id = md.id) as public_ok'),
    );
  return rows
    .map((r) => ({ id: Number(r.id), key: r.key, label: r.label, unit: r.unit, valueType: r.value_type, aggregation: r.aggregation, publicOk: Boolean(r.public_ok) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }));
}

/** A project's indicators in order (retired ones left out), for the page. */
async function projectIndicatorRows(conn, projectId) {
  return conn('project_indicators as pi')
    .join('metric_definitions as md', 'md.id', 'pi.metric_definition_id')
    .where('pi.project_id', projectId)
    .whereNull('md.retired_at')
    .orderBy([{ column: 'pi.sort_order' }, { column: 'pi.metric_definition_id' }])
    .select('pi.metric_definition_id as metric_id', 'pi.required', 'pi.sort_order', 'pi.on_website');
}

/**
 * Replace a project's indicators inside the caller's transaction (brief 2.3.4): the
 * ticked ones in the order given, sort_order 10, 20, 30…, Required only for ticked
 * ones. Links to retired indicators are left alone (past choices; not offered). Ids
 * that are missing or retired are refused: someone removed one while the page was open.
 * onWebsite (project_indicators.on_website) is written only when every row gives it;
 * otherwise a new row gets the column default (shown) and a kept row keeps its value.
 *
 * Off website for an unticked indicator (DECISIONS §164): an indicator the project
 * does not tick keeps an Off choice in project_indicator_website_off, so its past
 * figures stay off the project's public page (public-safe.js shownOnProjectSql).
 * - A ticked indicator's choice is its project_indicators row, so its remembered row
 *   goes. Ticked again from a page without the switches (no `website`), it comes back
 *   Off when it was remembered Off; with the switches the page showed the choice.
 * - An unticked indicator whose switch the page drew (`website.rows`) is Off when the
 *   switch was not sent (`website.on`). One the page did not draw keeps what it had:
 *   Off if this Save unticks it while its row was Off, else its remembered choice.
 * Retired indicators' remembered choices are left alone, like their links.
 * @param {Array<{metricId: number, required: boolean, onWebsite?: boolean}>} rows
 * @param {{rows: Set<number>, on: Set<number>}} [website] the switches the page drew
 *   (webRow) and those it sent on (web); only from a page that sent them (indWebSent)
 * @returns {Promise<{before: Array<{metricId, required, onWebsite}>, after: Array<{metricId, required, onWebsite?}>,
 *   offBefore: number[], offAfter: number[]}>} offBefore/offAfter: the unticked
 *   indicators remembered Off, sorted
 */
export async function setProjectIndicators(trx, projectId, rows, website = null) {
  const wanted = [];
  const seen = new Set();
  for (const r of rows) {
    if (seen.has(r.metricId)) continue;
    seen.add(r.metricId);
    wanted.push({ metricId: r.metricId, required: Boolean(r.required), ...(r.onWebsite === undefined ? {} : { onWebsite: Boolean(r.onWebsite) }) });
  }
  if (wanted.length) {
    const found = await trx('metric_definitions').whereIn('id', [...seen]).whereNull('retired_at').pluck('id');
    if (found.length !== seen.size) {
      throw new HttpError(422, 'invalid_input', 'One of the indicators was removed while you were working. Reload the page.', { field: 'indicatorIds' });
    }
  }
  const before = (await projectIndicatorRows(trx, projectId)).map((r) => ({ metricId: Number(r.metric_id), required: r.required, onWebsite: r.on_website }));
  const offBefore = new Set((await trx('project_indicator_website_off').where({ project_id: projectId }).pluck('metric_definition_id')).map(Number));
  const withWebsite = wanted.length > 0 && wanted.every((w) => w.onWebsite !== undefined);
  const retiredIds = trx('metric_definitions').whereNotNull('retired_at').select('id');
  await trx('project_indicators')
    .where({ project_id: projectId })
    .whereNotIn('metric_definition_id', retiredIds)
    .modify((qb) => {
      if (wanted.length) qb.whereNotIn('metric_definition_id', [...seen]);
    })
    .del();
  if (wanted.length) {
    await trx('project_indicators')
      .insert(
        wanted.map((w, i) => ({
          project_id: projectId,
          metric_definition_id: w.metricId,
          required: w.required,
          sort_order: Math.min(999, (i + 1) * 10),
          // Without the switches a kept row keeps its value (merge below) and a newly
          // ticked one is shown unless it was remembered Off.
          on_website: withWebsite ? w.onWebsite : !offBefore.has(w.metricId),
        })),
      )
      .onConflict(['project_id', 'metric_definition_id'])
      .merge(withWebsite ? ['required', 'sort_order', 'on_website'] : ['required', 'sort_order']);
  }

  // The unticked indicators' choices (see above).
  const wasOff = new Map(before.map((b) => [b.metricId, b.onWebsite === false]));
  const offAfter = new Set();
  for (const m of new Set([...offBefore, ...wasOff.keys(), ...(website?.rows ?? [])])) {
    if (seen.has(m)) continue;
    const off = website?.rows.has(m) ? !website.on.has(m) : wasOff.has(m) ? wasOff.get(m) : offBefore.has(m);
    if (off) offAfter.add(m);
  }
  const dropped = [...offBefore].filter((m) => !offAfter.has(m));
  // Only indicators that exist: one deleted while the page was open (or a made-up id)
  // has nothing to hide.
  let added = [...offAfter].filter((m) => !offBefore.has(m));
  if (added.length) {
    const exist = new Set((await trx('metric_definitions').whereIn('id', added).pluck('id')).map(Number));
    added = added.filter((m) => exist.has(m));
    for (const m of offAfter) if (!offBefore.has(m) && !exist.has(m)) offAfter.delete(m);
  }
  if (dropped.length) await trx('project_indicator_website_off').where({ project_id: projectId }).whereIn('metric_definition_id', dropped).del();
  if (added.length) {
    await trx('project_indicator_website_off')
      .insert(added.map((m) => ({ project_id: projectId, metric_definition_id: m })))
      .onConflict(['project_id', 'metric_definition_id'])
      .ignore();
  }
  const sorted = (xs) => [...xs].sort((a, b) => a - b);
  return { before, after: wanted, offBefore: sorted(offBefore), offAfter: sorted(offAfter) };
}

// "+ Add a new indicator" and "+ New tag" on the page use the Tags & indicators
// services (metrics.createIndicator, projectTags.createTag with reuse) inside this
// transaction, so a name that exists (any case) gives that one back, a removed one is
// brought back, and both screens write the same audit rows.

/**
 * Replace the project's live tags (removed tags keep their links: past choices).
 * The project page's own copy of projectTags.setProjectTags (same rules), used inside
 * saveProjectPage's transaction. Returns the tag ids before and after, sorted, for the
 * audit row.
 */
async function writeProjectTags(trx, projectId, tagIds) {
  const wanted = [...new Set(tagIds)];
  if (wanted.length) {
    const found = await trx('project_tags').whereIn('id', wanted).whereNull('retired_at').pluck('id');
    if (found.length !== wanted.length) {
      throw new HttpError(422, 'invalid_input', 'One of the tags was removed while you were working. Check the tags and save again.', { field: 'tagIds' });
    }
  }
  const before = (await trx('project_tag_links').where({ project_id: projectId }).pluck('tag_id')).map(Number);
  const retired = trx('project_tags').whereNotNull('retired_at').select('id');
  await trx('project_tag_links')
    .where({ project_id: projectId })
    .whereNotIn('tag_id', retired)
    .modify((qb) => {
      if (wanted.length) qb.whereNotIn('tag_id', wanted);
    })
    .del();
  if (wanted.length) {
    await trx('project_tag_links')
      .insert(wanted.map((tagId) => ({ project_id: projectId, tag_id: tagId })))
      .onConflict(['project_id', 'tag_id'])
      .ignore();
  }
  const after = (await trx('project_tag_links').where({ project_id: projectId }).pluck('tag_id')).map(Number);
  return { before: before.sort((a, b) => a - b), after: after.sort((a, b) => a - b) };
}

// ---------------------------------------------------------------------------------
// Field team inside a transaction (the page's Field team section)

/** Add someone to the team inside the caller's transaction. Audited (project.assign). */
export async function assignFieldStaffIn(trx, projectId, person, opts = {}) {
  const inserted = await trx('project_assignments').insert({ project_id: projectId, user_id: person.id }).onConflict(['project_id', 'user_id']).ignore().returning('user_id');
  if (inserted.length) {
    await audit(auditRequest(opts.req, actor(opts)), { action: 'project.assign', entityType: 'project', entityId: projectId, after: { userId: person.id, email: person.email } }, trx);
  }
  return inserted.length > 0;
}

/** Take someone off the team inside the caller's transaction. Audited (project.unassign). */
export async function unassignFieldStaffIn(trx, projectId, userId, opts = {}) {
  const removed = await trx('project_assignments').where({ project_id: projectId, user_id: userId }).del();
  if (removed) {
    const person = await trx('users').where({ id: userId }).first('email');
    await audit(auditRequest(opts.req, actor(opts)), { action: 'project.unassign', entityType: 'project', entityId: projectId, before: { userId, email: person?.email } }, trx);
  }
  return removed > 0;
}

// ---------------------------------------------------------------------------------
// Cover picture (Website section)

/**
 * Pictures the cover can be: this project's photos the public may see (field photos
 * of its approved entries, v_media_public_usable), and the current cover whatever it
 * is, newest first. Uploads are added by the page (media picker) and become the cover
 * on Save; after a refused Save the page asks for the one chosen again (`extraId`),
 * offered last (where the page had added it) when the public may see it.
 * @param {number|null} projectId null: a new project (no photos yet)
 * @param {{currentId?: string|null, extraId?: string|null, trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<Array<{id: string, thumbUrl: string, alt: string, current: boolean, focalX: number|null, focalY: number|null}>>}
 */
export async function projectCoverChoices(projectId, { currentId = null, extraId = null, trx } = {}) {
  const conn = trx ?? db;
  const out = projectId == null ? [] : await projectPhotoChoices(conn, projectId, currentId);
  if (currentId && !out.some((c) => c.id === currentId)) {
    const cur = await conn('media').where({ id: currentId }).whereNull('deleted_at').first('id', 'alt_text', 'focal_x', 'focal_y');
    if (cur) out.unshift({ id: cur.id, thumbUrl: `/media/${cur.id}?size=thumb`, fullUrl: `/media/${cur.id}?size=full`, alt: cur.alt_text || 'The current cover picture', current: true, focalX: cur.focal_x ?? null, focalY: cur.focal_y ?? null });
  }
  if (extraId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(extraId) && !out.some((c) => c.id === extraId)) {
    const extra = await conn('media as m')
      .join('v_media_public_usable as u', 'u.media_id', 'm.id')
      .where('m.id', extraId)
      .whereNull('m.deleted_at')
      .whereIn('m.kind', ['site_image', 'field_photo'])
      .first('m.id', 'm.alt_text', 'm.focal_x', 'm.focal_y');
    if (extra) out.push({ id: extra.id, thumbUrl: `/media/${extra.id}?size=thumb`, fullUrl: `/media/${extra.id}?size=full`, alt: extra.alt_text || 'The new cover picture', current: false, focalX: extra.focal_x ?? null, focalY: extra.focal_y ?? null });
  }
  return out;
}

/**
 * The project's own photos that may be a cover: field photos of its approved entries
 * that the public may see (v_media_public_usable: approved for the website, consent in
 * force, not deleted), newest taken first, at most 24.
 */
async function projectPhotoChoices(conn, projectId, currentId) {
  const rows = await conn('media as m')
    .join('v_media_public_usable as u', 'u.media_id', 'm.id')
    .join('field_reports as r', 'r.id', 'm.report_id')
    .where('r.project_id', projectId)
    .where('r.status', 'approved')
    .where('m.kind', 'field_photo')
    .whereNull('m.deleted_at')
    .orderByRaw('coalesce(m.taken_at, m.created_at) desc, m.id desc')
    .limit(24)
    .select('m.id', 'm.alt_text', 'm.focal_x', 'm.focal_y');
  return rows.map((r) => ({ id: r.id, thumbUrl: `/media/${r.id}?size=thumb`, fullUrl: `/media/${r.id}?size=full`, alt: r.alt_text || 'Photo from a field entry', current: r.id === currentId, focalX: r.focal_x ?? null, focalY: r.focal_y ?? null }));
}

// ---------------------------------------------------------------------------------
// All projects (brief 2.3: photo, name and address, tags, field team, progress, on the
// website, ★ Featured, waiting for review). Batched by project ids: no query per row.

// The sidebar badge's own rules (badges.js: every list showing the same number shares
// the predicate; LC-2, LE C.1 #10). Each carries the entry's example rule; the WHERE
// below applies it once more so the approved and sent-back counts follow it too.
const WAITING_ENTRIES_SQL = ENTRIES_WAITING_WHERE;
const WAITING_STORIES_SQL = STORIES_WAITING_WHERE;
const EXAMPLE_VISIBLE_SQL = '(srca_show_example_data() or not fr.is_example)';

/**
 * What waits for review per project: entries (the To review predicate, MASTER_PLAN
 * §3.7) and field stories waiting for consent.
 * @returns {Promise<Map<number, {entries: number, stories: number, approved: number, sentBack: number}>>}
 */
export async function waitingByProject(projectIds = null, { trx } = {}) {
  const conn = trx ?? db;
  const { rows } = await conn.raw(
    `select fr.project_id,
            count(*) filter (where ${WAITING_ENTRIES_SQL})::int as entries,
            count(*) filter (where ${WAITING_STORIES_SQL})::int as stories,
            count(*) filter (where fr.status = 'approved' and fr.entry_type <> 'story')::int as approved,
            count(*) filter (where fr.status = 'needs_changes')::int as sent_back
       from field_reports fr
      where ${EXAMPLE_VISIBLE_SQL}
        ${projectIds ? 'and fr.project_id = any(?::bigint[])' : ''}
      group by fr.project_id`,
    projectIds ? [projectIds] : [],
  );
  return new Map(rows.map((r) => [Number(r.project_id), { entries: r.entries, stories: r.stories, approved: r.approved, sentBack: r.sent_back }]));
}

// A search term inside LIKE: "%", "_" and "\" are matched as typed, not as wildcards.
const escapeLike = (s) => s.replace(/[\\%_]/g, '\\$&');

/** Today in the staff time zone, 'YYYY-MM-DD' (srca_today()). */
async function staffDay(conn = db) {
  const { rows } = await conn.raw('select srca_today()::text as d');
  return rows[0].d;
}

/** All projects' website filter (R17, call 2): All / On the website / Hidden from the website. */
export const WEBSITE_FILTERS = Object.freeze({ all: 'All', on: 'On the website', hidden: 'Hidden from the website' });

/**
 * The All projects table: live projects only (D8; drafts have their own tab, deleted
 * ones are in Recently deleted). Example projects are listed with their Example badge
 * (isExample) whatever the example switches say: staff manage them here. At most 500
 * rows, by name. The photo is the cover of the newest text version, else the newest
 * approved photo (v_project_latest_photo). Tags, team, goal progress, Featured and
 * the waiting counts are each read in one batched query for all the rows.
 * @param {{q?: string|null, website?: 'all'|'on'|'hidden'}} [filters]
 */
export async function listProjectsTable({ q = null, website = 'all' } = {}) {
  const term = typeof q === 'string' ? q.trim().slice(0, 100) : '';
  const rows = await db('projects as p')
    .join('focus_areas as f', 'f.id', 'p.focus_area_id')
    .leftJoin('project_versions as wv', 'wv.id', db.raw('coalesce(p.draft_version_id, p.published_version_id)'))
    .leftJoin('v_project_latest_photo as lp', 'lp.project_id', 'p.id')
    .whereRaw(LIVE_PROJECT_SQL)
    .modify((qb) => {
      if (website === 'on') qb.where('p.is_published', true);
      else if (website === 'hidden') qb.where('p.is_published', false);
      if (term) {
        const like = `%${escapeLike(term)}%`;
        qb.where((w) => w.whereILike('p.name', like).orWhereILike('p.area_label', like).orWhereILike('p.address', like));
      }
    })
    .orderBy([{ column: 'p.name' }, { column: 'p.id' }])
    .limit(500)
    .select('p.id', 'p.name', 'p.address', 'p.area_label', 'p.status', 'p.is_published', 'p.is_example', 'p.start_date', 'f.key as focus_key', 'wv.cover_media_id', 'lp.media_id as latest_photo_id');
  const ids = rows.map((r) => Number(r.id));
  if (!ids.length) return [];
  const [tagRows, teamRows, goals, featured, waiting] = await Promise.all([
    db('project_tag_links as l')
      .join('project_tags as t', 't.id', 'l.tag_id')
      .whereIn('l.project_id', ids)
      .whereNull('t.retired_at')
      .orderBy([{ column: 't.sort_order' }, { column: 't.name' }])
      .select('l.project_id', 't.id', 't.name'),
    db('project_assignments as a')
      .join('users as u', 'u.id', 'a.user_id')
      .whereIn('a.project_id', ids)
      .whereNot('u.status', 'disabled')
      .orderByRaw('lower(coalesce(u.display_name, u.email::text))')
      .select('a.project_id', 'u.id', 'u.email', 'u.display_name'),
    goalProgressFor(ids),
    (await pinsModule()).featuredProjectIds(),
    waitingByProject(ids),
  ]);
  const group = (items) => {
    const m = new Map();
    for (const it of items) m.set(Number(it.project_id), [...(m.get(Number(it.project_id)) ?? []), it]);
    return m;
  };
  const tagsBy = group(tagRows);
  const teamBy = group(teamRows);
  return rows.map((r) => {
    const id = Number(r.id);
    const photoId = r.cover_media_id ?? r.latest_photo_id ?? null;
    const g = goals.get(id);
    const w = waiting.get(id) ?? { entries: 0, stories: 0 };
    return {
      id,
      name: r.name,
      address: r.address ?? null,
      areaLabel: r.area_label,
      focusKey: r.focus_key,
      thumbUrl: photoId ? `/media/${photoId}?size=thumb` : null,
      tags: (tagsBy.get(id) ?? []).map((t) => ({ id: Number(t.id), name: t.name })),
      team: (teamBy.get(id) ?? []).map((u) => {
        const name = u.display_name ?? u.email;
        return { id: Number(u.id), name, initials: initialsOf(name) };
      }),
      progress: g ?? { hasGoal: false, text: `Ongoing since ${String(r.start_date).slice(0, 4)}`, sinceYear: Number(String(r.start_date).slice(0, 4)) },
      isPublished: r.is_published,
      featured: featured.has(id),
      waiting: { entries: w.entries, stories: w.stories, total: w.entries + w.stories },
      isExample: r.is_example,
      status: r.status,
      statusLabel: STATUS_LABELS[r.status] ?? r.status,
    };
  });
}

// ---------------------------------------------------------------------------------
// One project's page

/**
 * The defaults of + New project: planned, starting today (staff day), asked every
 * month from the start, ongoing, not on the website, nobody on the team.
 */
export async function newProjectDefaults({ user } = {}) {
  const { rows } = await db.raw('select srca_today()::text as d');
  const today = rows[0].d;
  const [refs, tags, indicators, candidates] = await Promise.all([referenceLists(), liveTags(db), indicatorChoices(), fieldTeamCandidates()]);
  const roles = await rolesByUser(db, candidates.map((c) => c.id));
  return {
    isNew: true,
    project: {
      id: null,
      name: '',
      summary: '',
      projectTypeId: null,
      focusAreaId: null,
      provinceId: null,
      areaLabel: '',
      status: 'planned',
      startDate: today,
      endDate: null,
      exactLat: null,
      exactLon: null,
      address: null,
      publicLat: null,
      publicLon: null,
      progressMode: 'ongoing',
      goalMetricId: null,
      goalTarget: null,
      goalDate: null,
      isPublished: false,
      updatedAt: null,
    },
    refs,
    tags: tags.map((t) => ({ id: Number(t.id), name: t.name, checked: false })),
    team: [],
    candidates: candidates.map((c) => ({ id: c.id, name: c.name, initials: initialsOf(c.name), roleLabel: roleLabelOf(roles.get(c.id), c.status === 'invited') })),
    indicators: indicators.map((i) => ({ ...i, used: false, required: false, onWebsite: true })),
    progress: null,
    // One Monthly update Entry from the start (the rows are values.checkins).
    checkins: { rows: [], asked: [], projectStatus: 'planned', today },
    website: { isPublished: false, featured: false, cardText: '', pinId: null, coverId: null, coverChoices: [] },
    mapTiles: mapTilesForClient(),
    waiting: { entries: 0, stories: 0, approved: 0, sentBack: 0 },
    businessProfileId: null,
    can: canFlags(user),
  };
}

/** What this person may do on the page: the view hides controls they can't use (the routes and services check again). */
function canFlags(user) {
  return {
    edit: can(user, 'projects.edit'),
    publish: can(user, 'website.publish'),
    consent: can(user, 'consent.manage'),
    review: can(user, 'entries.review'),
    newIndicator: can(user, 'metrics.edit'),
  };
}

const num = (v) => (v == null ? null : Number(v));

/**
 * Everything one project's page shows (sections 1-7; Entries and Stories bring their
 * own lists). Viewers get it too (read-only page). The exact spot and address are
 * included: this page is staff-only (projects.view), never a public view. About 14
 * reads run at once; none writes anything.
 * @returns {Promise<object>} { isNew, project, refs, tags, team, candidates,
 *   indicators, progress, checkins, website, waiting, businessProfileId, mapTiles,
 *   can, followers, isDraft, deleted }
 */
export async function getProjectPage(projectId, { user } = {}) {
  const id = parseProjectId(projectId);
  const row = await db('projects as p')
    .leftJoin('business_profiles as b', 'b.project_id', 'p.id')
    .leftJoin('focus_areas as f', 'f.id', 'p.focus_area_id')
    .where('p.id', id)
    .first('p.*', 'b.id as business_profile_id', 'f.key as focus_key');
  if (!row) throw new HttpError(404, 'not_found', 'That project was not found.');
  // R18: a project in Recently deleted opens read-only for admins only; 404 for others.
  if (row.deleted_at && !can(user, 'projects.delete')) throw new HttpError(404, 'not_found', 'That project was not found.');
  const pins = await pinsModule();
  const [refs, tags, linkedTags, indicators, chosen, team, candidates, goals, checkins, text, pin, waiting, followers, deletedBy, keptOff] = await Promise.all([
    referenceLists(),
    liveTags(db),
    db('project_tag_links').where({ project_id: id }).pluck('tag_id'),
    indicatorChoices(),
    projectIndicatorRows(db, id),
    db('project_assignments as a')
      .join('users as u', 'u.id', 'a.user_id')
      .where('a.project_id', id)
      .orderByRaw('lower(coalesce(u.display_name, u.email::text))')
      .select('u.id', 'u.email', 'u.display_name', 'u.status'),
    fieldTeamCandidates(),
    goalProgressFor([id]),
    projectCheckins(id),
    getProjectText(id),
    pins.projectPin(id),
    waitingByProject([id]),
    countFollowers(id),
    row.deleted_by ? db('users').where({ id: row.deleted_by }).first('display_name', 'email') : null,
    // Unticked indicators kept Off website (DECISIONS §164): their switch shows Off.
    db('project_indicator_website_off').where({ project_id: id }).pluck('metric_definition_id'),
  ]);
  const roles = await rolesByUser(db, [...new Set([...team.map((t) => t.id), ...candidates.map((c) => c.id)])]);
  const onTeam = new Set(team.map((t) => Number(t.id)));
  const chosenBy = new Map(chosen.map((c) => [Number(c.metric_id), c]));
  const offUnticked = new Set(keptOff.map(Number));
  const linked = new Set(linkedTags.map(Number));
  const coverId = text.working?.coverMediaId ?? null;
  const usedOrder = (i) => (chosenBy.has(i.id) ? Number(chosenBy.get(i.id).sort_order) : 100000);
  return {
    isNew: false,
    project: {
      ...toProject(row),
      focusKey: row.focus_key,
      exactLat: num(row.exact_lat),
      exactLon: num(row.exact_lon),
      address: row.address ?? null,
      progressMode: row.progress_mode ?? 'ongoing',
      goalMetricId: num(row.goal_metric_id),
      goalTarget: num(row.goal_target),
      goalDate: row.goal_date ?? null,
      summary: text.working?.summary ?? '',
      statusLabel: STATUS_LABELS[row.status] ?? row.status,
    },
    refs,
    tags: tags.map((t) => ({ id: Number(t.id), name: t.name, checked: linked.has(Number(t.id)) })),
    team: team.map((t) => {
      const name = t.display_name ?? t.email;
      return { id: Number(t.id), name, initials: initialsOf(name), roleLabel: roleLabelOf(roles.get(t.id), t.status === 'invited'), disabled: t.status === 'disabled' };
    }),
    candidates: candidates
      .filter((c) => !onTeam.has(Number(c.id)))
      .map((c) => ({ id: c.id, name: c.name, initials: initialsOf(c.name), roleLabel: roleLabelOf(roles.get(c.id), c.status === 'invited') })),
    // Used ones first in their saved order, then the rest alphabetically.
    indicators: indicators
      .map((i) => ({ ...i, used: chosenBy.has(i.id), required: Boolean(chosenBy.get(i.id)?.required), onWebsite: chosenBy.has(i.id) ? chosenBy.get(i.id).on_website !== false : !offUnticked.has(i.id) }))
      .sort((a, b) => usedOrder(a) - usedOrder(b) || a.label.localeCompare(b.label, 'en', { sensitivity: 'base' })),
    progress: goals.get(id) ?? null,
    checkins,
    website: {
      isPublished: row.is_published,
      featured: Boolean(pin?.live),
      cardText: pin?.cardText ?? '',
      pinId: pin?.id ?? null,
      coverId,
      coverChoices: await projectCoverChoices(id, { currentId: coverId }),
    },
    waiting: waiting.get(id) ?? { entries: 0, stories: 0, approved: 0, sentBack: 0 },
    businessProfileId: row.business_profile_id ?? null,
    // The tile template may carry the provider's key: staff pages only, never app.locals.
    mapTiles: mapTilesForClient(),
    can: canFlags(user),
    // R17: "N people follow this project" (stopped followers not counted).
    followers,
    // R19 and R18: a draft, or a project in Recently deleted (read-only).
    isDraft: Boolean(row.is_draft),
    deleted: row.deleted_at
      ? {
          at: row.deleted_at,
          byName: deletedBy ? (deletedBy.display_name ?? deletedBy.email) : 'Someone',
          wasPublished: Boolean(row.deleted_was_published),
        }
      : null,
  };
}

// ---------------------------------------------------------------------------------
// Saving the page

// The project row's columns whose change is listed in the Save's audit row and in
// `changed` (exact_lat/exact_lon and address are handled apart: never their values).
const PAGE_TRACKED = ['name', 'project_type_id', 'focus_area_id', 'province_id', 'area_label', 'status', 'start_date', 'end_date', 'is_published', 'progress_mode', 'goal_metric_id', 'goal_target', 'goal_date'];

/**
 * Whether a column kept its value, comparing like with like: dates as instants, numbers
 * as numbers (so numeric "150.00" from the database equals 150 from the form), anything
 * else as text. Used to tell a real change from a re-save of the same values.
 */
function sameValue(a, b) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (a instanceof Date || b instanceof Date) return new Date(a).getTime() === new Date(b).getTime();
  const na = Number(a);
  const nb = Number(b);
  if (typeof a !== 'boolean' && typeof b !== 'boolean' && String(a).trim() !== '' && String(b).trim() !== '' && Number.isFinite(na) && Number.isFinite(nb)) return na === nb;
  return String(a) === String(b);
}

/**
 * Save the whole project page: one transaction (see this part's header).
 *
 * Order inside the transaction: type and references checked; the project row locked
 * (FOR NO KEY UPDATE), refused if deleted (409) or stale (409); new tags and indicators
 * typed on the page created; the projects row inserted or updated (a moved start date
 * first moves the check-in rules, followProjectStart); tags; indicators; field team;
 * check-in rows (saveProjectCheckins); check-ins generated or rescheduled; summary and
 * cover saved as a new version and published at once when the person may publish;
 * the cover's framing; the Featured map pin; the business profile; then one audit row
 * for the Save (project.create / save_draft / add_draft / update). The CMS cache is
 * cleared after commit when the framing changed.
 *
 * Callers: routes/admin/projects.js only (POST /projects and POST /projects/:id), with
 * projects.edit already checked; publishing parts check website.publish here.
 * @param {number|string|null} projectId null for + New project
 * @param {object} input projectPageSchema input (parseProjectPageForm(req.body))
 * @param {{req?: object, user?: object, expectedUpdatedAt?: string|null}} opts
 * @returns {Promise<{project: object, created: boolean, changed: string[], notes: string[]}>}
 */
export async function saveProjectPage(projectId, input, opts = {}) {
  const user = actor(opts);
  // R19: a draft needs only the database's fields; the status starts as Planned and the
  // start date as today when the page sent none.
  // Only for a new project or a real draft: a `saveAs=draft` posted for a live project
  // is not a draft (checked again under the lock below).
  const raw = { ...(input ?? {}) };
  const askedDraft = (Array.isArray(raw.saveAs) ? raw.saveAs.at(-1) : raw.saveAs) === 'draft';
  const mayBeDraft = askedDraft && (projectId == null || Boolean((await db('projects').where({ id: parseProjectId(projectId) }).first('is_draft'))?.is_draft));
  if (mayBeDraft) {
    if (raw.status == null || raw.status === '') raw.status = 'planned';
    if (raw.startDate == null || raw.startDate === '') raw.startDate = await staffDay();
  }
  const parsed = projectPageSchema.safeParse(raw);
  if (!parsed.success) throw parsed.error;
  const data = parsed.data;
  let framingChanged = false;
  const isNew = projectId == null;
  const id0 = isNew ? null : parseProjectId(projectId);
  if (data.newIndicators.length && !can(user, 'metrics.edit')) {
    throw new HttpError(403, 'forbidden', 'Only an admin can add a new indicator. Tick one from the list, or ask an admin to add it.', { field: 'newIndicators' });
  }
  // Read before the transaction (users and invites, not locked): who may join a team.
  const candidates = data.teamSent ? await fieldTeamCandidates() : [];
  // Sentences the route adds to the flash ("“X” was removed; its past check-ins are kept.").
  const notes = [];

  const result = await db.transaction(async (trx) => {
    const type = await typeInfo(trx, data.projectTypeId);
    const focusAreaId = await checkReferences(trx, data, type);
    let before = null;
    let id = id0;
    if (!isNew) {
      before = await lockProject(trx, id);
      refuseDeleted(before);
      checkExpected(before, opts.expectedUpdatedAt);
    }
    // Paused is no longer offered (brief 2.3.1: Planned / Active / Finished); a project
    // already paused may keep it, but nothing new is set to it.
    if (data.status === 'paused' && before?.status !== 'paused') {
      throw new HttpError(422, 'invalid_input', 'Choose Planned, Active or Finished.', { field: 'status' });
    }
    // R19: a draft stays a draft until Add project ("Back to draft" is not offered).
    const wasDraft = Boolean(before?.is_draft);
    const isDraft = isNew ? data.saveAs === 'draft' : wasDraft && data.saveAs !== 'add';
    const addingDraft = wasDraft && !isDraft;
    // The relaxed draft rules were used for a project that is not a draft (a forged or
    // stale `saveAs=draft`): it is saved as the live project it is, so the page's full
    // rules apply (422 with the field messages, never the database's CHECK as a 500).
    if (!isNew && !wasDraft && data.saveAs === 'draft') {
      const strict = projectPageSchema.safeParse({ ...raw, saveAs: 'live' });
      if (!strict.success) throw strict.error;
    }
    // A draft is never on the website (the CHECK projects_draft_not_published): its
    // Website switches wait for Add project.
    const isPublished = isDraft ? false : data.websiteSent ? data.isPublished : Boolean(before?.is_published);
    if (!isDraft && data.websiteSent && isPublished !== Boolean(before?.is_published) && !can(user, 'website.publish')) {
      throw new HttpError(403, 'forbidden', 'You do not have permission to change what the website shows.', { field: 'isPublished' });
    }
    // A draft keeps an unfinished goal as Ongoing until it is added (the database needs
    // both the indicator and the target for a goal).
    const goalReady = data.goalMetricId != null && data.goalTarget != null;
    const progressMode = isDraft && data.progressMode === 'goal' && !goalReady ? 'ongoing' : data.progressMode;

    // Tags and indicators typed on the page exist before the project row needs them.
    const tagIds = [...data.tagIds];
    for (const name of data.newTags) {
      const tag = await createTag({ name }, { trx, user, req: opts.req, reuse: true });
      const tid = Number(tag.id);
      if (!tagIds.includes(tid)) tagIds.push(tid);
    }
    const indicatorIds = [...data.indicatorIds];
    const requiredIds = new Set(data.requiredIds);
    const websiteIds = new Set(data.websiteIds);
    for (const n of data.newIndicators) {
      const out = await createIndicator({ label: n.label, unit: n.unit, counting: n.counting }, { trx, user, req: opts.req });
      const mid = Number(out.id);
      if (!indicatorIds.includes(mid)) indicatorIds.push(mid);
      if (n.required) requiredIds.add(mid);
      // A new indicator starts on the website, like the column default. A name that
      // already exists gives that indicator back (reused): its switch on this page, if the
      // page drew one, already says what to do; otherwise it keeps this project's saved
      // choice, so an indicator kept Off while unticked does not go public (DECISIONS §164).
      if (!out.reused || isNew) websiteIds.add(mid);
      else if (!data.websiteRowIds.includes(mid)) {
        const saved = await trx('project_indicators').where({ project_id: id, metric_definition_id: mid }).first('on_website');
        const keptOff = await trx('project_indicator_website_off').where({ project_id: id, metric_definition_id: mid }).first('metric_definition_id');
        if (saved ? saved.on_website : !keptOff) websiteIds.add(mid);
      }
    }

    const columns = {
      name: data.name,
      project_type_id: type.id,
      focus_area_id: focusAreaId,
      province_id: data.provinceId,
      area_label: data.areaLabel,
      status: data.status,
      start_date: data.startDate,
      end_date: data.endDate,
      is_published: isPublished,
      is_draft: isDraft,
      exact_lat: data.exactLat,
      exact_lon: data.exactLon,
      address: data.address,
      progress_mode: progressMode,
      // "Ongoing" keeps the goal stored, so switching back restores it.
      goal_metric_id: data.progressMode === 'goal' ? (data.goalMetricId ?? before?.goal_metric_id ?? null) : (before?.goal_metric_id ?? null),
      goal_target: data.progressMode === 'goal' ? (data.goalTarget ?? before?.goal_target ?? null) : (before?.goal_target ?? null),
      goal_date: data.progressMode === 'goal' ? data.goalDate : (before?.goal_date ?? null),
    };

    let after;
    let daysBefore = null;
    if (isNew) {
      const slug = await uniqueSlug(trx, 'projects', slugify(data.name));
      try {
        [after] = await trx('projects').insert({ slug, ...columns, is_example: false }).returning('*');
      } catch (err) {
        // Two new projects with the same name saved at the same instant both find the
        // slug free (uniqueSlug cannot see the other's uncommitted row); the second
        // insert is refused by projects.slug's unique key. A message, not a 500: saving
        // again picks the next free slug.
        if (err?.code === '23505') throw new HttpError(409, 'name_taken', 'Another project with this name was just added. Save again.', { field: 'name' });
        throw err;
      }
      id = after.id;
    } else {
      if (data.startDate !== before.start_date) {
        // Check-ins count their days from the project's start, so they follow it before
        // the rows below are saved. One that stops before the new start can't (an old
        // plan's stop date): it must be removed in this Save, or the start kept.
        const removing = new Set(data.checkinsSent ? data.checkins.filter((r) => r.remove && r.id).map((r) => Number(r.id)) : []);
        const stops = await trx('project_checkin_rules')
          .where({ project_id: id, is_active: true })
          .whereNotNull('end_date')
          .where('end_date', '<', data.startDate)
          .orderBy(['sort_order', 'id'])
          .select('id', 'name', 'end_date');
        const blocking = stops.find((r) => !removing.has(Number(r.id)));
        if (blocking) {
          const row = data.checkins.find((r) => Number(r.id) === Number(blocking.id));
          throw new HttpError(
            422,
            'invalid_input',
            `The check-in “${blocking.name}” stops on ${formatDay(blocking.end_date)}, before the new start date. Remove it, or keep the old start date.`,
            { field: row ? `ckRemove-${row.n}` : 'startDate' },
          );
        }
        // A sent one-time check-in keeps the day it was due; the days the page showed
        // tell saveProjectCheckins which rows were left as they were.
        daysBefore = await followProjectStart(trx, id, { from: before.start_date, to: data.startDate });
      }
      [after] = await trx('projects').where({ id }).update(columns).returning('*');
      if (after.end_date && before.end_date && after.end_date !== before.end_date) {
        await trx('project_checkin_rules').where({ project_id: id, is_active: true, end_date: before.end_date }).update({ end_date: after.end_date });
      }
    }
    const changed = [];
    const changedBefore = {};
    const changedAfter = {};
    for (const col of PAGE_TRACKED) {
      if (!before || !sameValue(before[col], after[col])) {
        if (before) changedBefore[col] = before[col];
        changedAfter[col] = after[col];
        if (before) changed.push(col);
      }
    }
    // Privacy: the audit row records only that the exact spot was set, moved or cleared
    // and that the address changed, never the values (audit_log is kept for ever).
    const pointBefore = before && before.exact_lat != null;
    const pointAfter = after.exact_lat != null;
    let exactPoint = null;
    if (!pointBefore && pointAfter) exactPoint = 'set';
    else if (pointBefore && !pointAfter) exactPoint = 'cleared';
    else if (pointBefore && pointAfter && (!sameValue(before.exact_lat, after.exact_lat) || !sameValue(before.exact_lon, after.exact_lon))) exactPoint = 'moved';
    if (exactPoint && before) changed.push('exact_point');
    const addressChanged = (before?.address ?? null) !== (after.address ?? null);
    if (addressChanged && before) changed.push('address');

    // Tags: none ticked on a new project → its pillar's tag (Our impact's filter).
    let tagsOut;
    if (isNew) {
      const ids = tagIds.length ? tagIds : (await defaultTagIds(trx, focusAreaId)).map(Number);
      const live = ids.length ? (await trx('project_tags').whereIn('id', ids).whereNull('retired_at').pluck('id')).map(Number) : [];
      tagsOut = await writeProjectTags(trx, id, tagIds.length ? tagIds : live);
    } else {
      tagsOut = await writeProjectTags(trx, id, tagIds);
    }
    if (tagsOut.before.join() !== tagsOut.after.join()) {
      changedBefore.tag_ids = tagsOut.before;
      changedAfter.tag_ids = tagsOut.after;
      if (before) changed.push('tags');
    }

    // What workers report.
    let indicatorsOut = null;
    if (data.indicatorsSent || isNew) {
      indicatorsOut = await setProjectIndicators(
        trx,
        id,
        indicatorIds.map((m) => ({ metricId: m, required: requiredIds.has(m), ...(data.indWebSent ? { onWebsite: websiteIds.has(m) } : {}) })),
        // The unticked rows' switches (DECISIONS §164), from a page that drew them.
        data.indWebSent ? { rows: new Set(data.websiteRowIds), on: websiteIds } : null,
      );
      // A row whose on_website was not sent keeps its saved value, so compare it only
      // when the form sent the switches.
      const key = (rows) => rows.map((r) => `${r.metricId}:${r.required ? 1 : 0}${data.indWebSent ? `:${r.onWebsite === false ? 0 : 1}` : ''}`).join();
      const offChanged = indicatorsOut.offBefore.join() !== indicatorsOut.offAfter.join();
      if (key(indicatorsOut.before) !== key(indicatorsOut.after) || offChanged) {
        changedBefore.indicators = indicatorsOut.before;
        changedAfter.indicators = indicatorsOut.after;
        if (before) changed.push('indicators');
      }
      // Unticked indicators kept Off website (DECISIONS §164), in the same audit row.
      if (offChanged) {
        changedBefore.offWebsiteUnticked = indicatorsOut.offBefore;
        changedAfter.offWebsiteUnticked = indicatorsOut.offAfter;
      }
    }
    // A goal must count one of the project's own indicators (not retired), read back
    // from the rows just written. A draft whose goal indicator is not ticked yet waits.
    if (progressMode === 'goal' && !(isDraft && !data.indicatorIds.includes(data.goalMetricId))) {
      const usable = await trx('project_indicators as pi')
        .join('metric_definitions as md', 'md.id', 'pi.metric_definition_id')
        .where({ 'pi.project_id': id, 'pi.metric_definition_id': data.goalMetricId })
        .whereNull('md.retired_at')
        .first('pi.metric_definition_id');
      if (!usable) throw new HttpError(422, 'invalid_input', 'Choose one of the indicators ticked in What workers report.', { field: 'goalMetricId' });
    }

    // Field team. Only people who can use the field app (field or admin role, or an
    // open invite with the field role) may be added; each add and removal is its own
    // audit row (project.assign / project.unassign). Being on the team is what lets a
    // field worker's phone download this project (services/sync.js).
    if (data.teamSent) {
      const wanted = new Set(data.teamUserIds);
      const current = new Set((await trx('project_assignments').where({ project_id: id }).pluck('user_id')).map(Number));
      const byId = new Map(candidates.map((c) => [Number(c.id), c]));
      let teamChanged = false;
      for (const uid of wanted) {
        if (current.has(uid)) continue;
        const person = byId.get(uid);
        if (!person) {
          throw new HttpError(422, 'invalid_input', 'Only people who can use Rise OnTheGo can join a field team. Give them the Field staff role in Team first.', { field: 'teamUserIds' });
        }
        teamChanged = (await assignFieldStaffIn(trx, id, person, opts)) || teamChanged;
      }
      for (const uid of current) {
        if (!wanted.has(uid)) teamChanged = (await unassignFieldStaffIn(trx, id, uid, opts)) || teamChanged;
      }
      if (teamChanged && before) changed.push('team');
    }

    // Check-ins (Julian, 2026-12-02): the section's rows, every one in this Save; the
    // project's other check-ins stay as they are. A new project the page did not send
    // them for starts with one Monthly update from its start.
    let checkinsOut = null;
    let checkinsGenerated = 0;
    // Add project (a new project or a draft added) says how many check-ins it wrote. The
    // rows' own saves (createProjectRule / updateProjectRule) already write the upcoming
    // days of a live Active project, and the backfill below only the past ones, so the
    // number is the project's check-ins after minus before, not the backfill's rowCount.
    const countCheckins = async () =>
      Number(
        (await trx('checkins as c').join('project_checkin_rules as r', 'r.id', 'c.rule_id').where('r.project_id', id).count({ n: '*' }).first())?.n ?? 0,
      );
    const checkinsBefore = isNew || addingDraft ? await countCheckins() : 0;
    if (data.checkinsSent || isNew) {
      const rows = data.checkinsSent ? data.checkins : [defaultCheckinRow(data.startDate)];
      // A new project, or a planned one starting now, writes its plan's past days below
      // (backfill), so a new one-time check-in may be on a day already past, as long as
      // the project has no check-in before today yet (saveProjectCheckins asks the
      // generator's own condition). A draft writes no check-ins until Add project, which
      // backfills (R19).
      const backfill = isNew || isDraft || addingDraft || (before.status === 'planned' && after.status === 'active');
      checkinsOut = await saveProjectCheckins(trx, id, rows, { req: opts.req, user, backfill, daysBefore });
      if (checkinsOut.changed && before) changed.push('checkins');
      for (const r of checkinsOut.removed) notes.push(`“${r.name}” was removed; its past check-ins are kept.`);
      if (checkinsOut.skippedLate) notes.push(`${checkinsOut.skippedLate === 1 ? 'Its late check-in nobody sent was' : `${checkinsOut.skippedLate} late check-ins nobody sent were`} skipped, so workers are no longer asked for ${checkinsOut.skippedLate === 1 ? 'it' : 'them'}.`);
    }
    // A one-time check-in kept on its own day before the start (followProjectStart)
    // counts from the project's start again once its row moves it on or after the start,
    // or makes it repeat (updateProjectRule does it as it saves the row).
    if (isNew || addingDraft) {
      // Drafts get no check-ins (generateForProject skips them); Add project writes the
      // plan's past and upcoming days (R19).
      await generateForProject(id, { trx, backfill: true });
      checkinsGenerated = (await countCheckins()) - checkinsBefore;
    } else if (after.start_date !== before.start_date || after.end_date !== before.end_date || after.status !== before.status) {
      await rescheduleProject(trx, id, { backfill: before.status === 'planned' && after.status === 'active' });
    }

    // Summary and cover: a new version, published at once (no approval queue).
    const working = isNew ? null : (await getDraft('project', id, { trx })) ?? (await getLive('project', id, { trx }));
    const summaryBefore = working?.summary ?? null;
    const coverBefore = working?.coverMediaId ?? null;
    // A cover radio group that posts nothing (no radio checked) changes nothing; only
    // the explicit "No cover" (an empty value) clears the cover.
    const coverAfter = data.websiteSent && data.coverMediaId !== undefined ? data.coverMediaId : coverBefore;
    if ((data.summary ?? null) !== summaryBefore || coverAfter !== coverBefore || (isNew && (data.summary || coverAfter))) {
      await saveDraft('project', id, { summary: data.summary ?? null, coverMediaId: coverAfter }, { trx, user, req: opts.req, changeNote: 'Saved on the project page' });
      if (can(user, 'website.publish')) {
        try {
          await publish('project', id, { trx, user, req: opts.req });
        } catch (err) {
          if (err instanceof HttpError && err.status === 422) throw new HttpError(422, err.code, 'That picture can’t be shown on the website. Choose another, or no cover.', { field: 'coverMediaId' });
          throw err;
        }
      }
      if (before) changed.push(coverAfter !== coverBefore ? 'cover' : 'summary');
    }

    // The cover's framing (PR #8): the picture's own focal point, used wherever it is cropped.
    // Only onto the picture the framing was drawn for: the page's script follows the
    // picture chosen, a new cover included (coverFramingFor); without it, the saved cover.
    // The page also posts the framing as it drew it (coverFocalXWas/YWas): a Save puts
    // the framing on the picture only when the person changed it, so an untouched one
    // never undoes framing set elsewhere since the page was opened (Projects on the
    // website, another person's Save). Changed here and there too: refused as stale.
    // A page that sends no copy (an older one) saves the numbers as before.
    const framedPicture = data.coverFramingFor ?? coverBefore;
    const wanted = framingPoint(data.coverFocalX ?? null, data.coverFocalY ?? null);
    const drawn = data.coverFocalXWas === undefined ? undefined : framingPoint(data.coverFocalXWas, data.coverFocalYWas ?? null);
    const reframed = drawn === undefined || !sameFraming(wanted, drawn);
    if (data.websiteSent && data.coverFramingSent && coverAfter && coverAfter === framedPicture && data.coverFocalX !== undefined && reframed) {
      const framingOpts = { req: opts.req, user, reason: 'Framing set on a project page', expected: drawn };
      if (await setPictureFraming(trx, coverAfter, wanted?.x ?? null, wanted?.y ?? null, framingOpts)) {
        framingChanged = true;
        if (before) changed.push('framing');
      }
    }

    // Featured on the home page map (never for a draft: its Website switches wait).
    // setProjectFeature (pins.js) needs website.publish itself; a pin goes live at once
    // but the public map hides it until the project has an approved entry.
    if (data.websiteSent && !isDraft) {
      const pins = await pinsModule();
      const hasPin = await trx('map_pins').where({ project_id: id }).whereNull('deleted_at').first('id');
      if (data.featured || hasPin) {
        const f = await pins.setProjectFeature(trx, id, { featured: data.featured, cardText: data.cardText }, { req: opts.req, user });
        if (f.changed && before) changed.push('featured');
        if (data.featured && f.waitingForEntry) notes.push('Featured: it appears on the map once the project has an approved entry.');
      }
    }

    // A small business makes a business profile (see the file header).
    const businessProfileId = type.isBusiness ? await ensureBusinessProfile(trx, after, user) : null;

    // Child rows changed but not the row itself: the lock must still move.
    // (Postgres's trigger only stamps updated_at when the projects row changes; a Save
    // that only moved tags or team must still make an open copy of the page stale.)
    if (!isNew && changed.length && sameValue(before.updated_at, after.updated_at)) {
      await trx('projects').where({ id }).update({ updated_at: trx.raw('clock_timestamp()') });
    }
    const latest = await trx('projects').where({ id }).first();

    const auditAfter = {
      ...changedAfter,
      ...(data.teamSent ? { team: [...new Set(data.teamUserIds)].sort((a, b) => a - b) } : {}),
      ...(exactPoint ? { exactPoint } : {}),
      ...(addressChanged ? { address: 'changed' } : {}),
      // Each check-in change has its own audit row too (checkin_rule.create/update/delete).
      ...(checkinsOut?.created.length ? { checkinsAdded: checkinsOut.created } : {}),
      ...(checkinsOut?.updated.length ? { checkinsChanged: checkinsOut.updated } : {}),
      ...(checkinsOut?.removed.length ? { checkinsRemoved: checkinsOut.removed.map((r) => r.id) } : {}),
      ...(businessProfileId ? { businessProfileId } : {}),
    };
    if (isNew && isDraft) {
      await audit(auditRequest(opts.req, user), { action: 'project.save_draft', entityType: 'project', entityId: id, after: { slug: after.slug, ...auditAfter } }, trx);
    } else if (isNew) {
      await audit(auditRequest(opts.req, user), { action: 'project.create', entityType: 'project', entityId: id, after: { slug: after.slug, ...auditAfter } }, trx);
    } else if (addingDraft) {
      await audit(auditRequest(opts.req, user), { action: 'project.add_draft', entityType: 'project', entityId: id, before: { is_draft: true, ...changedBefore }, after: { is_draft: false, ...auditAfter }, reason: 'Added from Drafts' }, trx);
    } else if (changed.length && isDraft) {
      await audit(auditRequest(opts.req, user), { action: 'project.save_draft', entityType: 'project', entityId: id, before: changedBefore, after: auditAfter }, trx);
    } else if (changed.length) {
      await audit(auditRequest(opts.req, user), { action: 'project.update', entityType: 'project', entityId: id, before: changedBefore, after: auditAfter, reason: 'Saved on the project page' }, trx);
    }
    if (addingDraft) changed.push('added');
    return { project: toProject(latest), created: isNew, changed: [...new Set(changed)], isDraft, added: addingDraft, checkinsAdded: checkinsGenerated };
  });
  // The public pages read pictures' own framing from the CMS snapshot (cms.framed).
  if (framingChanged) clearCmsCache();
  return { ...result, notes };
}

/**
 * A framing point as a picture stores it: null for the usual framing (both empty), else
 * {x, y} with an empty one on the other's centre line (50), as setPictureFraming saves.
 * @param {number|null|undefined} x
 * @param {number|null|undefined} y
 * @returns {{x: number, y: number}|null}
 */
export function framingPoint(x, y) {
  if (x == null && y == null) return null;
  return { x: x ?? 50, y: y ?? 50 };
}

/** Whether two framing points (framingPoint's shape) are the same. */
export const sameFraming = (a, b) => (a == null ? b == null : b != null && a.x === b.x && a.y === b.y);

/**
 * A picture's own framing (DECISIONS §62: media.focal_x / focal_y, used wherever the
 * picture appears: project cards, the map tour, the project's banner, and website
 * images with no framing of their own), set from a project screen inside the caller's
 * transaction and audited as media.update, like Photos & files did. Both null = the
 * usual framing; one alone sits on the other's centre line. The caller clears the CMS
 * snapshot after commit (cms.clearCache), as saveProjectPage does.
 *
 * `expected` (framingPoint's shape, null for the usual framing) is the framing the
 * screen showed: when the picture's framing is no longer that (someone set it elsewhere
 * since), nothing is saved and a 409 `stale_update` says so (`staleMessage`).
 * @param {import('knex').Knex.Transaction} trx
 * @param {string} mediaId
 * @param {number|null} focalX % from the left, 0-100
 * @param {number|null} focalY % from the top, 0-100
 * @param {{req?: object, user?: object, reason?: string, expected?: {x: number, y: number}|null, staleMessage?: string}} [opts]
 * @returns {Promise<boolean>} whether it changed
 */
export async function setPictureFraming(trx, mediaId, focalX, focalY, { req, user, reason, expected, staleMessage } = {}) {
  const ok = (v) => v == null || (Number.isInteger(v) && v >= 0 && v <= 100);
  if (!ok(focalX) || !ok(focalY)) throw new HttpError(422, 'invalid_input', 'Use a whole number from 0 to 100.', { field: 'focalX' });
  const fx = focalX == null && focalY == null ? null : (focalX ?? 50);
  const fy = fx == null ? null : (focalY ?? 50);
  const m = await trx('media').where({ id: mediaId }).whereNull('deleted_at').forUpdate().first('id', 'focal_x', 'focal_y', 'kind');
  if (!m || m.kind === 'document' || (m.focal_x === fx && m.focal_y === fy)) return false;
  if (expected !== undefined && !sameFraming(framingPoint(m.focal_x, m.focal_y), expected)) {
    throw new HttpError(409, 'stale_update', staleMessage ?? 'Someone else changed this picture’s framing while you were working. Reload the page to see it.', { field: 'coverFocalX' });
  }
  await trx('media').where({ id: m.id }).update({ focal_x: fx, focal_y: fy });
  await audit(
    auditRequest(req, user),
    { action: 'media.update', entityType: 'media', entityId: m.id, before: { focal_x: m.focal_x, focal_y: m.focal_y }, after: { focal_x: fx, focal_y: fy }, reason: reason ?? 'Framing set on a project screen' },
    trx,
  );
  return true;
}

/**
 * The Website editor's "Show on website" switch (Projects on the website): the same
 * column as the project page's switch, with the same permission and audit. With
 * `opts.trx` it runs in the caller's transaction (project-website.js saves a project's
 * framing, this switch and its map pin as one change), else in its own.
 * @param {number|string} projectId
 * @param {boolean} on
 * @param {{req?: object, user?: object, trx?: import('knex').Knex.Transaction}} [opts]
 * @returns {Promise<{changed: boolean}>}
 */
export async function setProjectShown(projectId, on, opts = {}) {
  const id = parseProjectId(projectId);
  const user = actor(opts);
  if (!can(user, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to change what the website shows.');
  const run = async (trx) => {
    const before = await lockProject(trx, id);
    if (Boolean(before.is_published) === Boolean(on)) return { changed: false };
    // A draft or a project in Recently deleted is never on the website (R18, R19; the
    // CHECKs projects_draft_not_published and projects_deleted_not_published).
    if (on && before.deleted_at) throw new HttpError(409, 'project_deleted', 'This project is in Recently deleted. Restore it first.');
    if (on && before.is_draft) throw new HttpError(409, 'project_draft', 'This project is a draft. Add it first (Projects → Drafts).');
    await trx('projects').where({ id }).update({ is_published: Boolean(on) });
    await audit(auditRequest(opts.req, user), { action: 'project.update', entityType: 'project', entityId: id, before: { is_published: before.is_published }, after: { is_published: Boolean(on) } }, trx);
    return { changed: true };
  };
  return opts.trx ? run(opts.trx) : db.transaction(run);
}


// =================================================================================
// Final polish: Drafts (R19), Delete, Recently deleted, Restore and Delete for good
// (R17, R18). Delete is projects.delete (admins). A deleted project leaves every reader
// (D8: LIVE_PROJECT_SQL), its approved figures leave the public totals (the D7 views),
// it is unpublished and its map pin removed; what Delete took is recorded
// (deleted_was_published, deleted_pin_id) so Restore can put it back. After 30 days
// the deleted.purge job (src/jobs/deleted.js) deletes it for good, except a project
// with approved field entries, which is "kept for the record" until an admin deletes
// it for good.
// =================================================================================

/** Days a deleted project stays in Recently deleted before the purge job (R18). */
export const DELETED_KEEP_DAYS = 30;

// A project with approved entries is "kept for the record": the purge job never deletes
// it by itself (its figures are part of what SRCA reported); only an admin's Delete for
// good does. On `projects as p`.
const APPROVED_ENTRIES_SQL = `exists (select 1 from field_reports fr where fr.project_id = p.id and fr.status = 'approved')`;

// A person's display name, else their email, from a row with <prefix>_name and <prefix>_email.
const personName = (r, prefix) => r[`${prefix}_name`] ?? r[`${prefix}_email`] ?? null;

/** How many drafts and deleted projects there are (the Projects tabs' counts). */
export async function projectStateCounts({ trx } = {}) {
  const { rows } = await (trx ?? db).raw(
    `select count(*) filter (where is_draft and deleted_at is null)::int as drafts,
            count(*) filter (where deleted_at is not null)::int as deleted
       from projects`,
  );
  return { drafts: rows[0].drafts, deleted: rows[0].deleted };
}

/**
 * Projects → Drafts (R19): name, kind, last saved by and when (the latest audit row on
 * the project; the project row records no editor), newest first.
 */
export async function listDrafts() {
  const rows = await db('projects as p')
    .join('project_types as t', 't.id', 'p.project_type_id')
    .where('p.is_draft', true)
    .whereNull('p.deleted_at')
    .orderBy([{ column: 'p.updated_at', order: 'desc' }, { column: 'p.id' }])
    .limit(500)
    .select(
      'p.id',
      'p.name',
      'p.updated_at',
      't.name as kind',
      db.raw(`(select coalesce(u.display_name, u.email::text) from audit_log a join users u on u.id = a.actor_user_id
                where a.entity_type = 'project' and a.entity_id = p.id::text order by a.id desc limit 1) as saved_by`),
    );
  return rows.map((r) => ({ id: Number(r.id), name: r.name, kind: r.kind, savedBy: r.saved_by ?? null, savedAt: r.updated_at }));
}

/**
 * Projects → Recently deleted (R18): who deleted each and when, and when it goes for
 * good ("Deleted for good on {date}"), or that it is kept for the record because it has
 * approved field entries.
 */
export async function listDeleted() {
  const rows = await db('projects as p')
    .leftJoin('users as u', 'u.id', 'p.deleted_by')
    .whereNotNull('p.deleted_at')
    .orderBy([{ column: 'p.deleted_at', order: 'desc' }, { column: 'p.id' }])
    .limit(500)
    .select(
      'p.id',
      'p.name',
      'p.is_draft',
      'p.deleted_at',
      'p.deleted_was_published',
      'u.display_name as by_name',
      'u.email as by_email',
      db.raw(`${APPROVED_ENTRIES_SQL} as kept_for_record`),
    );
  return rows.map((r) => ({
    id: Number(r.id),
    name: r.name,
    isDraft: r.is_draft,
    deletedAt: r.deleted_at,
    deletedBy: personName(r, 'by') ?? 'Someone',
    wasPublished: Boolean(r.deleted_was_published),
    keptForRecord: Boolean(r.kept_for_record),
    purgeOn: purgeDateFor(r.deleted_at),
  }));
}

/** When the deleted.purge job runs: daily at 03:30 UTC (src/jobs/deleted.js). */
export const PURGE_AT_UTC = Object.freeze({ hour: 3, minute: 30 });

/**
 * When a project deleted at `deletedAt` is deleted for good: the first run of the
 * deleted.purge job after the 30 days are over ("Deleted for good on {date}").
 * @param {Date|string} deletedAt
 * @returns {Date}
 */
export function purgeDateFor(deletedAt) {
  const due = new Date(deletedAt).getTime() + DELETED_KEEP_DAYS * 86400e3;
  const d = new Date(due);
  let run = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), PURGE_AT_UTC.hour, PURGE_AT_UTC.minute);
  // The job deletes what was deleted before now - 30 days (strictly), so a run at the
  // very moment the 30 days end leaves it for the next day's.
  if (run <= due) run += 86400e3;
  return new Date(run);
}

/** The names of some projects, in the order given (the bulk confirmation page). */
export async function projectNames(ids) {
  const nums = ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  if (!nums.length) return [];
  const rows = await db('projects').whereIn('id', nums).select('id', 'name');
  const by = new Map(rows.map((r) => [Number(r.id), r.name]));
  return nums.map((n) => by.get(n)).filter(Boolean);
}

/**
 * Whether any of these projects is on the website (bulk Delete's fresh-code rule, R17).
 * No caller in the app today: All projects now asks for a fresh code on every Delete
 * that is not drafts only (allDrafts, routes/admin/projects.js), so the policy's
 * "more than one, or any published" rule in src/admin/bulk.js is fed `needed` directly.
 */
export async function anyPublished(ids) {
  const nums = ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  if (!nums.length) return false;
  return Boolean(await db('projects').whereIn('id', nums).where('is_published', true).first('id'));
}

/**
 * Whether every one of these projects is a draft that is not deleted yet: the only
 * Delete that needs no fresh sign-in code (R17 as changed by the review: a draft was
 * never on the website, the map or the field app). Unknown ids count as not drafts.
 */
export async function allDrafts(ids) {
  const nums = [...new Set(ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!nums.length || nums.length !== ids.length) return false;
  const { n } = await db('projects').whereIn('id', nums).where('is_draft', true).whereNull('deleted_at').count({ n: '*' }).first();
  return Number(n) === nums.length;
}

/** 403 unless the person holds projects.delete (admins). Checked in each service, not only at the route. */
function requireDeleter(user) {
  if (!can(user, 'projects.delete')) throw new HttpError(403, 'forbidden', 'Only an admin can delete, restore or delete projects for good.');
}

/**
 * Delete a project (R18): to Recently deleted. Records what Restore puts back, takes
 * it off the website and the map. A refusal names its reason (bulk: "already deleted").
 * Nothing else is removed: entries, stories, check-ins and the team stay, and every
 * reader that applies the live rule (D8) stops seeing the project at once (field app,
 * badges, Data, emails, public totals). The CMS snapshot is cleared afterwards, since
 * public pages may have shown the project. Audited project.delete.
 * @returns {Promise<{wasPublished: boolean, pinId: number|null}>}
 */
export async function deleteProject(projectId, opts = {}) {
  const id = parseProjectId(projectId);
  const user = actor(opts);
  requireDeleter(user);
  return db.transaction(async (trx) => {
    const before = await lockProject(trx, id);
    if (before.deleted_at) throw new HttpError(409, 'already_deleted', 'This project is already in Recently deleted.', { reason: 'already deleted' });
    const pinId = await (await pinsModule()).removeProjectPin(trx, id);
    await trx('projects')
      .where({ id })
      .update({ deleted_at: trx.fn.now(), deleted_by: user.id, deleted_was_published: Boolean(before.is_published), deleted_pin_id: pinId, is_published: false });
    await audit(
      auditRequest(opts.req, user),
      {
        action: 'project.delete',
        entityType: 'project',
        entityId: id,
        before: { is_published: before.is_published, is_draft: before.is_draft, status: before.status, pinId },
        after: { deleted: true, is_published: false },
      },
      trx,
    );
    return { wasPublished: Boolean(before.is_published), pinId };
  }).finally(() => clearCmsCache());
}

/**
 * Restore a deleted project (R18): it comes back as it was. Republished when it was on
 * the website and the person may publish (otherwise it stays hidden and `hiddenWhy`
 * says why), its map pin put back when it had one and has no other, and its upcoming
 * check-ins written again (generateForProject without backfill: the nightly job skipped
 * the project while it was deleted, so its 60-day window may be short; dates that fell
 * while it was deleted are not added). A draft stays a draft and gets no check-ins.
 * Audited project.restore.
 * @returns {Promise<{republished: boolean, hiddenWhy: string|null, pinRestored: boolean, checkinsAdded: number, name: string}>}
 */
export async function restoreProject(projectId, opts = {}) {
  const id = parseProjectId(projectId);
  const user = actor(opts);
  requireDeleter(user);
  return db.transaction(async (trx) => {
    const before = await lockProject(trx, id);
    if (!before.deleted_at) throw new HttpError(409, 'not_deleted', 'This project is not in Recently deleted.', { reason: 'not in Recently deleted' });
    let republish = false;
    let hiddenWhy = null;
    if (before.deleted_was_published) {
      if (before.is_draft) hiddenWhy = 'It is a draft, so it stays off the website until it is added.';
      else if (!can(user, 'website.publish')) hiddenWhy = 'You can’t show projects on the website, so it stays hidden until someone who can turns it on.';
      else republish = true;
    }
    await trx('projects')
      .where({ id })
      .update({ deleted_at: null, deleted_by: null, deleted_was_published: null, deleted_pin_id: null, is_published: republish });
    const pinRestored = before.deleted_pin_id ? (await (await pinsModule()).restoreProjectPin(trx, before.deleted_pin_id)) != null : false;
    const checkinsAdded = before.is_draft ? 0 : await generateForProject(id, { trx });
    await audit(
      auditRequest(opts.req, user),
      {
        action: 'project.restore',
        entityType: 'project',
        entityId: id,
        before: { deletedAt: before.deleted_at, deletedBy: before.deleted_by, wasPublished: before.deleted_was_published, pinId: before.deleted_pin_id },
        after: { is_published: republish, pinRestored, checkinsAdded },
      },
      trx,
    );
    return { republished: republish, hiddenWhy, pinRestored, checkinsAdded, name: before.name };
  }).finally(() => clearCmsCache());
}

/**
 * Delete a project for good, inside the caller's transaction with the project row
 * locked (PR §7.4's order): its entries' photos that nothing else uses are deleted (a
 * photo used elsewhere is kept, unlinked); consent records are kept (their report_id is
 * cleared); its stories, map pins and business profile (with their versions) go;
 * inquiries and university applications keep their records without the link; then
 * the project, whose tags, team, check-ins, indicators, versions and followers go
 * with it. The audit log keeps everything (project.purge).
 */
async function purgeIn(trx, project, { req, user, system = false } = {}) {
  const id = Number(project.id);
  // Order matters for the foreign keys: unlink consents and photos from the entries,
  // delete stories (they point at entries and consents), then the entries, the pin
  // reference and pins, the business profile, unlink inquiries and applications, and
  // finally the project row, whose remaining children cascade.
  const reportIds = await trx('field_reports').where({ project_id: id }).pluck('id');
  const photoIds = reportIds.length ? await trx('media').whereIn('report_id', reportIds).pluck('id') : [];
  let consentsKept = 0;
  if (reportIds.length) {
    consentsKept = await trx('consent_records').whereIn('report_id', reportIds).update({ report_id: null });
    await trx('media').whereIn('report_id', reportIds).update({ report_id: null });
  }
  const stories = await trx('stories').where({ project_id: id }).del();
  const entries = reportIds.length ? await trx('field_reports').whereIn('id', reportIds).del() : 0;
  await trx('projects').where({ id }).update({ deleted_pin_id: null });
  const pins = await trx('map_pins').where({ project_id: id }).del();
  const businessProfiles = await trx('business_profiles').where({ project_id: id }).del();
  const inquiries = await trx('inquiries').where({ project_id: id }).update({ project_id: null });
  const applications = await trx('applications').where({ project_id: id }).update({ project_id: null });
  await trx('projects').where({ id }).del();
  // The entries' photos: deleted (as Photos & files deletes) unless something else uses them.
  let photosDeleted = 0;
  for (const mid of photoIds) {
    // Used somewhere else (a website page, another project's cover): kept, now
    // unlinked from any entry. Its GPS is kept with it (staff-only, never public).
    if ((await mediaUses(trx, mid)).length) continue;
    // The exact spot a field photo was taken (staff-only, house rule 9) goes with it:
    // a photo deleted here keeps no GPS.
    photosDeleted += await trx('media').where({ id: mid }).whereNull('deleted_at').update({ deleted_at: trx.fn.now() });
    await trx('media').where({ id: mid }).update({ gps_lat: null, gps_lon: null });
  }
  const counts = { entries, stories, pins, businessProfiles, inquiriesUnlinked: inquiries, applicationsUnlinked: applications, photosDeleted, photosKept: photoIds.length - photosDeleted, consentsKept };
  await audit(
    system ? null : auditRequest(req, user),
    { ...(system ? { actorLabel: 'system' } : {}), action: 'project.purge', entityType: 'project', entityId: id, before: { name: project.name, deletedAt: project.deleted_at }, after: counts, reason: system ? `In Recently deleted for more than ${DELETED_KEEP_DAYS} days` : 'Deleted for good' },
    trx,
  );
  return counts;
}

/**
 * Delete for good (R18, admin, a fresh sign-in code at the route): a project in
 * Recently deleted, entries and all (see purgeIn).
 */
export async function purgeProject(projectId, opts = {}) {
  const id = parseProjectId(projectId);
  const user = actor(opts);
  requireDeleter(user);
  const out = await db.transaction(async (trx) => {
    const row = await trx('projects').where({ id }).forUpdate().first('id', 'name', 'deleted_at');
    if (!row) throw new HttpError(404, 'not_found', 'That project was not found.', { reason: 'already deleted for good' });
    if (!row.deleted_at) throw new HttpError(409, 'not_deleted', 'Only a project in Recently deleted can be deleted for good.', { reason: 'not in Recently deleted' });
    return purgeIn(trx, row, { req: opts.req, user });
  });
  clearCmsCache();
  return out;
}

/**
 * The deleted.purge job (R18): projects deleted more than 30 days ago, a batch at a
 * time, one transaction each. Selected by exactly `deleted_at is not null and
 * deleted_at < now - 30 days`; each is locked (FOR UPDATE) and checked again with the
 * same predicates plus "no approved field entries", so a Restore or an approval that
 * gets there first wins. Projects never deleted (drafts and hidden ones included) are
 * never touched, however old.
 * @param {{now?: Date, batch?: number}} [opts] now: the clock (tests inject it)
 * @returns {Promise<{purged: number, kept: number, failed: number}>}
 */
export async function purgeDeletedProjects({ now = new Date(), batch = 50 } = {}) {
  const cutoff = new Date(now.getTime() - DELETED_KEEP_DAYS * 86400e3);
  let purged = 0;
  let kept = 0;
  let failed = 0;
  let seen = 0;
  // Batches by id after the last one seen, until a batch comes back empty: projects
  // kept for the record (or one that failed) stay in the selection, so a run that only
  // read the first batch would read them again every night and never reach the rest.
  for (let lastId = 0; ; ) {
    const ids = await db('projects').whereNotNull('deleted_at').where('deleted_at', '<', cutoff).where('id', '>', lastId).orderBy('id').limit(batch).pluck('id');
    if (!ids.length) break;
    lastId = Number(ids.at(-1));
    seen += ids.length;
    for (const id of ids) {
      try {
        const done = await db.transaction(async (trx) => {
          const row = await trx('projects as p')
            .where('p.id', id)
            .whereNotNull('p.deleted_at')
            .where('p.deleted_at', '<', cutoff)
            .whereRaw(`not ${APPROVED_ENTRIES_SQL}`)
            .forUpdate()
            .first('p.id', 'p.name', 'p.deleted_at');
          if (!row) return false;
          // Checked again under the lock: an approval that committed while we waited.
          const approved = await trx('field_reports').where({ project_id: id, status: 'approved' }).first('id');
          if (approved) return false;
          await purgeIn(trx, row, { system: true });
          return true;
        });
        if (done) purged += 1;
        else kept += 1;
      } catch (err) {
        failed += 1;
        logger.error({ err, projectId: id }, 'deleted.purge: a project could not be deleted for good');
      }
    }
  }
  if (purged || failed) clearCmsCache();
  if (failed) throw new Error(`deleted.purge failed for ${failed} of ${seen} projects (see the log).`);
  return { purged, kept, failed };
}
