// Projects and businesses (§5.2, §9.6): the records behind the field app's to-do list,
// the Project board and the map. Every write that can move check-ins goes through
// services/checkins.js (lockProject, copyTemplateToProject, rescheduleProject), so
// the plan rules in that file's header hold whichever screen changed the project.
//
// What this file decides:
// * A project's public location is an area, never a point (§2.7): both coordinates
//   are rounded to 2 decimals here, on the server, whatever the browser sent, and
//   must fall inside the §7.12 box. The database's numeric(5,2) and CHECKs repeat it.
// * "Businesses are job-creation projects" (§5.2). A project type whose default focus
//   area is job creation (the seeded "Small business") makes a business: its
//   business_profiles row is created with the project (or when it changes to such a
//   type), with a first draft named after the project, so phase 3's profile editor
//   always has a row to open. Keying on the focus rather than the type's name keeps
//   it working if the owner renames the type.
// * Turning "Show on the website" on is publishing (§4 row "Publish website
//   changes…"): it needs website.publish, and while "Require approval before
//   publishing" is on only an admin may do it (§4 note 1).

import { z } from 'zod';
import db from '../db.js';
import { audit } from './audit.js';
import { auditRequest, saveDraft, publish, listVersions, restore, getLive, getDraft, hasPendingDraft } from './versions.js';
import { getSetting } from './settings.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { copyTemplateToProject, generateForProject, isoDate, lockProject, rescheduleProject } from './checkins.js';
import { defaultTagIds, listTags, setProjectTags, tagIdsSchema } from './projectTags.js';

export const PROJECT_STATUSES = Object.freeze(['planned', 'active', 'completed', 'paused']);

export const STATUS_LABELS = Object.freeze({
  planned: 'Planned',
  active: 'Active',
  completed: 'Completed',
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

/** The project form (§9.6), camelCase. */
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

async function uniqueSlug(trx, table, base) {
  // Slugs are [a-z0-9-] only, so the LIKE pattern has no wildcards of its own.
  const taken = new Set(await trx(table).where('slug', base).orWhere('slug', 'like', `${base}-%`).pluck('slug'));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i += 1) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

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
    hasUnpublishedText: hasPendingDraft(row),
    approvalRequestedAt: row.approval_requested_at ?? null,
    updatedAt: row.updated_at,
  };
}

function checkExpected(row, expectedUpdatedAt) {
  if (expectedUpdatedAt == null || expectedUpdatedAt === '') return;
  const expected = new Date(expectedUpdatedAt).getTime();
  if (Number.isNaN(expected) || expected !== new Date(row.updated_at).getTime()) {
    throw new HttpError(409, 'stale_update', 'Someone else changed this project while you were working. Reload the page to see their changes.');
  }
}

async function typeInfo(trx, typeId) {
  const row = await trx('project_types as t')
    .leftJoin('focus_areas as f', 'f.id', 't.default_focus_area_id')
    .where('t.id', typeId)
    .first('t.id', 't.name', 't.default_focus_area_id', 'f.key as focus_key');
  if (!row) throw new HttpError(422, 'invalid_input', 'Choose the kind of project.', { field: 'projectTypeId' });
  return { ...row, isBusiness: row.focus_key === 'jobs' };
}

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

async function checkPublishFlag(before, data, user) {
  if (!data.isPublished || before?.is_published) return;
  if (!can(user, 'website.publish')) {
    throw new HttpError(403, 'forbidden', 'You do not have permission to show projects on the website.', { field: 'isPublished' });
  }
  if ((await getSetting('require_publish_approval')) && !can(user, 'website.approve')) {
    throw new HttpError(
      403,
      'approval_required',
      'While “Require approval before publishing” is on, only an admin can show a project on the website. Save it without the tick and ask an admin.',
      { field: 'isPublished' },
    );
  }
}

/**
 * The business profile of a job-creation project (see the header). The profile editor
 * itself arrives with the review tools (phase 3); this only makes sure the row exists.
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

/** The lists the project form and filters offer. */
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

function baseQuery(q) {
  return q('projects as p')
    .join('project_types as t', 't.id', 'p.project_type_id')
    .join('focus_areas as f', 'f.id', 'p.focus_area_id')
    .join('provinces as pr', 'pr.id', 'p.province_id')
    .leftJoin('business_profiles as b', 'b.project_id', 'p.id')
    .leftJoin('v_project_progress as g', 'g.project_id', 'p.id');
}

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
 * Projects for the list (§9.6 filters: type, focus, province, status and published).
 * @param {z.infer<typeof listFilterSchema>} [filters]
 */
export async function listProjects(filters = {}) {
  const f = listFilterSchema.parse(filters);
  const rows = await baseQuery(db)
    .modify((qb) => {
      if (f.projectTypeId) qb.where('p.project_type_id', f.projectTypeId);
      if (f.focusAreaId) qb.where('p.focus_area_id', f.focusAreaId);
      if (f.provinceId) qb.where('p.province_id', f.provinceId);
      if (f.status) qb.where('p.status', f.status);
      if (f.published) qb.where('p.is_published', f.published === 'yes');
      if (f.q) qb.where((w) => w.whereILike('p.name', `%${f.q.replace(/[\\%_]/g, '\\$&')}%`).orWhereILike('p.area_label', `%${f.q.replace(/[\\%_]/g, '\\$&')}%`));
    })
    .orderBy([{ column: 'p.name' }, { column: 'p.id' }])
    .limit(500)
    .select(LIST_COLUMNS);
  return rows.map(withNames);
}

/** One project with its names, progress and business profile, or a 404. */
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
 * Create a project: copy its type's check-in plan, create the business profile for a
 * business, and write its check-ins (back to the start date: the plan is new).
 * @param {object} input projectSchema fields
 * @param {{req?: object, user?: object}} opts
 * @returns {Promise<{project: object, copiedRules: number, generatedCheckins: number, businessProfileId: number|null}>}
 */
export async function createProject(input, opts = {}) {
  const data = projectSchema.parse(input ?? {});
  const tagIds = sentTagIds(input);
  const user = actor(opts);
  await checkPublishFlag(null, data, user);
  return db.transaction(async (trx) => {
    const type = await typeInfo(trx, data.projectTypeId);
    const focusAreaId = await checkReferences(trx, data, type);
    const slug = await uniqueSlug(trx, 'projects', slugify(data.name));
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
    const copiedRules = await copyTemplateToProject(trx, row);
    const businessProfileId = type.isBusiness ? await ensureBusinessProfile(trx, row, user) : null;
    const generatedCheckins = await generateForProject(row.id, { trx, backfill: true });
    await audit(
      auditRequest(opts.req, user),
      {
        action: 'project.create',
        entityType: 'project',
        entityId: row.id,
        after: { ...toProject(row), projectType: type.name, tagIds: tags.after, copiedRules, generatedCheckins, businessProfileId },
      },
      trx,
    );
    return { project: toProject(row), copiedRules, generatedCheckins, businessProfileId };
  });
}

const TRACKED = ['name', 'project_type_id', 'focus_area_id', 'province_id', 'area_label', 'public_lat', 'public_lon', 'status', 'start_date', 'end_date', 'is_published', 'is_example'];

/**
 * Change a project's details. Moving its dates or status re-dates upcoming check-ins,
 * and one-time check-ins nobody has sent follow their new date (services/checkins.js
 * header); other past check-ins stay as they were. planned → active sets the plan up,
 * so past dates are written then, unless the project already has some. A change of
 * type keeps the current plan: the plan tab offers to start again from the new type's
 * template.
 * @returns {Promise<{project: object, plan: {removed: number, added: number, moved: number}|null, businessProfileId: number|null}>}
 */
export async function updateProject(projectId, input, opts = {}) {
  const id = parseProjectId(projectId);
  const data = projectSchema.parse(input ?? {});
  const tagIds = sentTagIds(input);
  const user = actor(opts);
  return db.transaction(async (trx) => {
    const before = await lockProject(trx, id);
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
    // earlier version of a rule (is_active false) keeps the dates its past check-ins had.
    if (after.start_date !== before.start_date) {
      await trx('project_checkin_rules').where({ project_id: id, is_active: true }).update({ start_date: after.start_date });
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

/** The project's field team. */
export async function listAssignments(projectId) {
  const id = parseProjectId(projectId);
  const rows = await db('project_assignments as a')
    .join('users as u', 'u.id', 'a.user_id')
    .where('a.project_id', id)
    .orderByRaw('lower(coalesce(u.display_name, u.email::text))')
    .select('u.id', 'u.email', 'u.display_name', 'u.status', 'a.created_at');
  return rows.map((r) => ({ id: r.id, email: r.email, name: r.display_name ?? r.email, status: r.status, addedAt: r.created_at }));
}

/** Add someone to a project's field team. Idempotent; audited when it changes something. */
export async function assignFieldStaff(projectId, userId, opts = {}) {
  const id = parseProjectId(projectId);
  const uid = idSchema.safeParse(userId);
  if (!uid.success) throw new HttpError(422, 'invalid_input', 'Choose someone from the list.', { field: 'userId' });
  const candidates = await fieldTeamCandidates();
  const person = candidates.find((c) => c.id === uid.data);
  if (!person) {
    throw new HttpError(422, 'invalid_input', 'Only people who can use the field app can join a field team. Give them the Field staff role in Team first.', { field: 'userId' });
  }
  return db.transaction(async (trx) => {
    await lockProject(trx, id);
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
    await lockProject(trx, id);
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
  return rows.map((r) => ({ id: r.id, label: r.alt_text || r.caption || `${r.kind === 'field_photo' ? 'Field photo' : 'Website image'} added ${r.created_at.toISOString().slice(0, 10)}` }));
}

/** The text the editor works on: the pending draft, else the live version. */
export async function getProjectText(projectId) {
  const id = parseProjectId(projectId);
  const [live, draft, versions] = await Promise.all([getLive('project', id), getDraft('project', id), listVersions('project', id)]);
  const working = draft ?? live ?? { summary: null, goals: null, coverMediaId: null };
  return { live, draft, working, versions };
}

/** Save the editor's text as a new draft version ("Save draft"). */
export async function saveProjectText(projectId, input, opts = {}) {
  const id = parseProjectId(projectId);
  const fields = textSchema.parse(input ?? {});
  return saveDraft('project', id, fields, { req: opts.req, user: actor(opts), changeNote: opts.changeNote, expectedUpdatedAt: opts.expectedUpdatedAt });
}

/**
 * Publish the draft text, or, for an editor while approval is required (§4 note 1),
 * send it for approval instead. Returns which of the two happened.
 * @returns {Promise<{published: boolean, sentForApproval: boolean, changed: boolean}>}
 */
export async function publishProjectText(projectId, opts = {}) {
  const id = parseProjectId(projectId);
  const user = actor(opts);
  if (!can(user, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to publish.');
  if ((await getSetting('require_publish_approval')) && !can(user, 'website.approve')) {
    return db.transaction(async (trx) => {
      const row = await lockProject(trx, id);
      if (!hasPendingDraft(row)) return { published: false, sentForApproval: false, changed: false };
      await trx('projects').where({ id }).update({ approval_requested_by: user.id, approval_requested_at: trx.fn.now(), approval_note: null });
      await audit(auditRequest(opts.req, user), { action: 'project.request_approval', entityType: 'project', entityId: id, after: { draftVersionId: row.draft_version_id } }, trx);
      return { published: false, sentForApproval: true, changed: true };
    });
  }
  const out = await publish('project', id, { req: opts.req, user, expectedUpdatedAt: opts.expectedUpdatedAt });
  return { published: out.changed, sentForApproval: false, changed: out.changed };
}

/** Copy an earlier version into a new draft ("Restore", §8.5). */
export async function restoreProjectText(projectId, versionId, opts = {}) {
  const id = parseProjectId(projectId);
  const vid = idSchema.safeParse(versionId);
  // The version must belong to this project, so a form for one project can never
  // restore another project's text into it.
  const owned = vid.success ? await db('project_versions').where({ id: vid.data, project_id: id }).first('id') : null;
  if (!owned) throw new HttpError(404, 'not_found', 'That version no longer exists.');
  return restore('project', vid.data, { req: opts.req, user: actor(opts) });
}
