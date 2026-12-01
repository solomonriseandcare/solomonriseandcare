// Business profiles (§5.2, §6.3 "Our businesses", §9.6 "Business profile" tab): one per
// SRCA business, and every business is a job-creation project. services/projects.js
// starts the profile when such a project is created; this file is everything after.
//
// What an editor controls, and how:
//   * name, what it does and photo: the publishable record (§5.1), through
//     services/versions.js, with the same Save draft → Publish → See earlier versions
//     controls as every other publishable record (§8.5). The photo must be one the
//     public may see (v_media_public_usable): checked when it is chosen and again by
//     versions.publish, since consent can be withdrawn in between (§9.9).
//   * stage and start date: plain columns of the record, saved directly and audited.
//     They describe the business, not a version of its text, and §5.2 puts them on
//     business_profiles rather than business_profile_versions.
//   * on or off the website: is_published. Publish turns it on (with approval when the
//     setting requires it, §4 note 1); "Take off the website" turns it off.
// What nobody types: people employed and progress toward self-sustaining. They come
// only from approved field entries (§5.2, §5.3 v_business_figures; §2.2 "Editors can
// change labels and explanations, never the numbers"). No schema here accepts them,
// so a figure can't be posted in even by hand-crafting a form.

import { z } from 'zod';
import db from '../db.js';
import { audit } from './audit.js';
import { auditRequest, saveDraft, publish, discardDraft, restore, listVersions, getLive, getDraft, hasPendingDraft } from './versions.js';
import { getSetting } from './settings.js';
import { isoDate } from './checkins.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';

export const STAGES = Object.freeze(['training', 'operating', 'community_run']);

/** The same words the public business pages use by default (src/content/pages/businesses.js). */
export const STAGE_LABELS = Object.freeze({
  training: 'Training',
  operating: 'Operating',
  community_run: 'Run by the community',
});

/** What each stage means, for the stage picker's help text. */
export const STAGE_HELP = Object.freeze({
  training: 'Community members are learning the work while SRCA runs the business.',
  operating: 'The business is running with its own team.',
  community_run: 'The community runs the business itself.',
});

// ---------------------------------------------------------------------------------
// Input

const emptyToNull = (v) => (v === '' || v == null ? null : v);
const idSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** Stage and start date (§5.2 business_profiles). Strict: the figures are not fields. */
export const detailsSchema = z.strictObject({
  stage: z.enum(STAGES, { error: 'Choose the stage the business is at.' }),
  startedOn: z.string({ error: 'Enter the day the business started.' }).pipe(isoDate),
});

/** The publishable text (§5.2 business_profile_versions). Strict for the same reason. */
export const businessTextSchema = z.strictObject({
  name: z.string({ error: 'Give the business a name.' }).trim().min(1, 'Give the business a name.').max(120, 'Use at most 120 characters for the name.'),
  whatItDoes: z.preprocess(emptyToNull, z.string().trim().max(2000, 'Use at most 2000 characters for what the business does.').nullable()),
  photoMediaId: z.preprocess(emptyToNull, z.guid('Choose a photo from the list.').nullable()),
});

const sendBackSchema = z
  .string({ error: 'Write a note saying what should change.' })
  .trim()
  .min(1, 'Write a note saying what should change.')
  .max(1000, 'Use at most 1000 characters for the note.');

function parseId(value, message = 'That business profile was not found.') {
  const r = idSchema.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', message);
  return r.data;
}

const actor = (opts) => opts.user ?? opts.req?.user ?? null;

// ---------------------------------------------------------------------------------
// Reading

function toProfile(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    projectIsPublished: row.project_is_published,
    slug: row.slug,
    startedOn: row.started_on,
    stage: row.stage,
    stageLabel: STAGE_LABELS[row.stage] ?? row.stage,
    isPublished: row.is_published,
    isExample: row.is_example || row.project_is_example,
    hasLive: row.published_version_id != null,
    hasUnpublishedChanges: hasPendingDraft(row),
    publishedAt: row.published_at,
    approvalRequestedAt: row.approval_requested_at,
    approvalNote: row.approval_note,
    updatedAt: row.updated_at,
  };
}

function profileQuery(q) {
  return q('business_profiles as b')
    .join('projects as p', 'p.id', 'b.project_id')
    .select('b.*', 'p.name as project_name', 'p.is_published as project_is_published', 'p.is_example as project_is_example');
}

/** Numbers as people read them: "8", "12.5". numeric arrives from pg as a string. */
const asNumber = (v) => (v == null ? null : Number(v));

/**
 * People employed and progress toward self-sustaining, each with its as-of date and
 * the entry it comes from (§5.3 v_business_figures; §9.7 "Where does this number come
 * from?"). Null when the view hides the business, i.e. it is example data and example
 * data is switched off (§2.3), so the admin is told rather than shown "not reported".
 * @param {number} profileId
 */
export async function businessFigures(profileId) {
  const id = parseId(profileId);
  const row = await db('v_business_figures').where({ business_profile_id: id }).first();
  if (!row) return null;
  return {
    employees: asNumber(row.employees),
    employeesAsOf: row.employees_as_of,
    employeesReportId: row.employees_report_id,
    employeesIsExample: row.employees_is_example,
    selfSustainingProgress: asNumber(row.self_sustaining_progress),
    selfSustainingProgressAsOf: row.self_sustaining_progress_as_of,
    selfSustainingProgressReportId: row.self_sustaining_progress_report_id,
    selfSustainingProgressIsExample: row.self_sustaining_progress_is_example,
  };
}

/**
 * A project's business profile with its text, versions and figures, or null when the
 * project is not a business.
 * @param {number} projectId
 */
export async function getBusinessForProject(projectId) {
  const pid = parseId(projectId, 'That project was not found.');
  const row = await profileQuery(db).where('b.project_id', pid).first();
  if (!row) return null;
  const [live, draft, versions, figures] = await Promise.all([
    getLive('business_profile', row.id),
    getDraft('business_profile', row.id),
    listVersions('business_profile', row.id),
    businessFigures(row.id),
  ]);
  const working = draft ?? live ?? (versions[0] ? { name: versions[0].name, whatItDoes: versions[0].whatItDoes, photoMediaId: versions[0].photoMediaId } : null);
  return { ...toProfile(row), live, draft, working, versions, figures };
}

/**
 * Business profiles waiting for an admin's approval (§9.3, §8.5), oldest request first.
 * @returns {Promise<Array<{id: number, projectId: number, name: string, since: Date, href: string, isExample: boolean}>>}
 */
export async function listBusinessesAwaitingApproval() {
  const rows = await profileQuery(db)
    .leftJoin('business_profile_versions as v', 'v.id', 'b.draft_version_id')
    .whereNotNull('b.approval_requested_at')
    .select('v.name')
    .orderBy('b.approval_requested_at');
  return rows.map((r) => ({
    id: r.id,
    projectId: r.project_id,
    name: r.name ?? r.project_name,
    since: r.approval_requested_at,
    href: `/admin/projects/${r.project_id}/business`,
    isExample: r.is_example || r.project_is_example,
  }));
}

// ---------------------------------------------------------------------------------
// Changing

function checkExpected(row, expectedUpdatedAt) {
  if (expectedUpdatedAt == null || expectedUpdatedAt === '') return;
  const expected = new Date(expectedUpdatedAt).getTime();
  if (Number.isNaN(expected) || expected !== new Date(row.updated_at).getTime()) {
    throw new HttpError(409, 'stale_update', 'Someone else changed this business profile while you were working. Reload the page to see their changes.');
  }
}

/** Lock a profile for a change; with `projectId`, another project's profile is a 404. */
async function lockProfile(trx, id, projectId) {
  const row = await trx('business_profiles').where({ id }).forUpdate().first();
  if (!row || (projectId != null && row.project_id !== parseId(projectId, 'That project was not found.'))) {
    throw new HttpError(404, 'not_found', 'That business profile was not found.');
  }
  return row;
}

/**
 * Save the stage and start date (§5.2). They change the public profile at once, like a
 * project's own details; only changes are audited.
 * @param {number} profileId
 * @param {z.input<typeof detailsSchema>} input
 * @param {{req?: object, user?: object, projectId?: number, expectedUpdatedAt?: string}} [opts]
 * @returns {Promise<{changed: string[]}>}
 */
export async function updateBusinessDetails(profileId, input, opts = {}) {
  const id = parseId(profileId);
  const data = detailsSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    const before = await lockProfile(trx, id, opts.projectId);
    checkExpected(before, opts.expectedUpdatedAt);
    const next = { stage: data.stage, started_on: data.startedOn };
    const changed = Object.keys(next).filter((k) => String(before[k]) !== String(next[k]));
    if (!changed.length) return { changed };
    await trx('business_profiles').where({ id }).update(next);
    await audit(
      auditRequest(opts.req, actor(opts)),
      {
        action: 'business.update',
        entityType: 'business_profile',
        entityId: id,
        before: Object.fromEntries(changed.map((k) => [k, before[k]])),
        after: Object.fromEntries(changed.map((k) => [k, next[k]])),
      },
      trx,
    );
    return { changed };
  });
}

/**
 * Save the name, description and photo as a new draft version ("Save draft"). A newly
 * chosen photo must be publicly usable; keeping a photo that has since lost its
 * consent is allowed, so the rest of the text can still be fixed, and Publish then
 * refuses it (versions.publish) until another is chosen.
 * @param {number} profileId
 * @param {z.input<typeof businessTextSchema>} input
 * @param {{req?: object, user?: object, projectId?: number, changeNote?: string, expectedUpdatedAt?: string}} [opts]
 */
export async function saveBusinessText(profileId, input, opts = {}) {
  const id = parseId(profileId);
  const fields = businessTextSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    const row = await lockProfile(trx, id, opts.projectId);
    checkExpected(row, opts.expectedUpdatedAt);
    if (fields.photoMediaId) {
      const working = await trx('business_profile_versions').where({ id: row.draft_version_id ?? row.published_version_id }).first('photo_media_id');
      if (fields.photoMediaId !== working?.photo_media_id) {
        const usable = await trx('v_media_public_usable').where({ media_id: fields.photoMediaId }).first('media_id');
        if (!usable) {
          throw new HttpError(422, 'media_not_usable', 'This photo can’t be used publicly: no consent recorded. Choose another photo.', { field: 'photoMediaId' });
        }
      }
    }
    return saveDraft('business_profile', id, fields, { trx, req: opts.req, user: actor(opts), changeNote: opts.changeNote });
  });
}

/**
 * Put the profile on the website (§8.5): its draft becomes the live version and
 * is_published is turned on. For an editor while approval is required (§4 note 1) it is
 * sent for approval instead. Refused (422) when the photo may not be shown publicly.
 * @param {number} profileId
 * @param {{req?: object, user?: object, projectId?: number, expectedUpdatedAt?: string}} [opts]
 * @returns {Promise<{published: boolean, sentForApproval: boolean, changed: boolean}>}
 */
export async function publishBusinessProfile(profileId, opts = {}) {
  const id = parseId(profileId);
  const user = actor(opts);
  if (!can(user, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to publish.');
  const needsApproval = Boolean(await getSetting('require_publish_approval')) && !can(user, 'website.approve');
  return db.transaction(async (trx) => {
    const row = await lockProfile(trx, id, opts.projectId);
    checkExpected(row, opts.expectedUpdatedAt);
    if (row.is_published && !hasPendingDraft(row)) return { published: false, sentForApproval: false, changed: false };

    if (needsApproval) {
      if (row.approval_requested_at) return { published: false, sentForApproval: true, changed: false };
      await trx('business_profiles').where({ id }).update({ approval_requested_by: user.id, approval_requested_at: trx.fn.now(), approval_note: null });
      await audit(
        auditRequest(opts.req, user),
        { action: 'business.request_approval', entityType: 'business_profile', entityId: id, after: { draftVersionId: row.draft_version_id } },
        trx,
      );
      return { published: false, sentForApproval: true, changed: true };
    }

    if (!hasPendingDraft(row) && row.published_version_id == null) {
      throw new HttpError(422, 'required_empty', 'Give the business a name and save it before publishing.', { field: 'name' });
    }
    const out = await publish('business_profile', id, { trx, req: opts.req, user });
    if (!row.is_published || row.approval_requested_at) {
      await trx('business_profiles')
        .where({ id })
        .update({
          is_published: true,
          approval_requested_by: null,
          approval_requested_at: null,
          approval_note: null,
          ...(out.changed ? {} : { published_by: user.id, published_at: trx.fn.now() }),
        });
      // versions.publish audits a new version; turning the live one back on is audited here.
      if (!out.changed) {
        await audit(
          auditRequest(opts.req, user),
          { action: 'business.publish', entityType: 'business_profile', entityId: id, before: { isPublished: false }, after: { isPublished: true, versionId: row.published_version_id } },
          trx,
        );
      }
    }
    return { published: true, sentForApproval: false, changed: true };
  });
}

/**
 * "Take off the website": the profile disappears from Our businesses; its versions stay.
 * Also cancels a pending approval request; for a profile that was only waiting (not
 * live) that is all it does, so it is audited as business.cancel_approval and
 * `wasLive` is false, letting the screen say what actually happened (§9.1 plain words).
 * @param {number} profileId
 * @param {{req?: object, user?: object, projectId?: number}} [opts]
 * @returns {Promise<{changed: boolean, wasLive: boolean}>}
 */
export async function unpublishBusinessProfile(profileId, opts = {}) {
  const id = parseId(profileId);
  const user = actor(opts);
  if (!can(user, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to change what is on the website.');
  return db.transaction(async (trx) => {
    const row = await lockProfile(trx, id, opts.projectId);
    if (!row.is_published && !row.approval_requested_at) return { changed: false, wasLive: false };
    const wasLive = Boolean(row.is_published);
    await trx('business_profiles').where({ id }).update({ is_published: false, approval_requested_by: null, approval_requested_at: null });
    await audit(
      auditRequest(opts.req, user),
      {
        action: wasLive ? 'business.unpublish' : 'business.cancel_approval',
        entityType: 'business_profile',
        entityId: id,
        before: { isPublished: row.is_published },
        after: { isPublished: false },
      },
      trx,
    );
    return { changed: true, wasLive };
  });
}

/**
 * An admin's "Send back with a note" (§8.5) for a profile waiting for approval.
 * @param {number} profileId
 * @param {string} note
 * @param {{req?: object, user?: object, projectId?: number}} [opts]
 */
export async function sendBackBusinessProfile(profileId, note, opts = {}) {
  const id = parseId(profileId);
  const text = sendBackSchema.parse(note);
  const user = actor(opts);
  if (!can(user, 'website.approve')) throw new HttpError(403, 'forbidden', 'Only an admin can send a change back.');
  return db.transaction(async (trx) => {
    const row = await lockProfile(trx, id, opts.projectId);
    if (!row.approval_requested_at) throw new HttpError(409, 'not_waiting', 'This business profile is not waiting for approval any more.');
    await trx('business_profiles').where({ id }).update({ approval_requested_by: null, approval_requested_at: null, approval_note: text });
    await audit(auditRequest(opts.req, user), { action: 'business.send_back', entityType: 'business_profile', entityId: id, reason: text }, trx);
    return { changed: true };
  });
}

/**
 * "Discard draft": back to the live version. A profile never published has none, so
 * that is refused rather than leaving it without a name.
 * @param {number} profileId
 * @param {{projectId?: number}} [opts]
 */
export async function discardBusinessDraft(profileId, opts = {}) {
  const id = parseId(profileId);
  return db.transaction(async (trx) => {
    const row = await lockProfile(trx, id, opts.projectId);
    if (row.published_version_id == null) {
      throw new HttpError(409, 'never_published', 'This profile has never been published, so there is no published version to go back to. Change the text or restore an earlier version instead.');
    }
    return discardDraft('business_profile', id, { trx });
  });
}

/**
 * Copy an earlier version into a new draft ("Restore", §8.5). Only this profile's own
 * versions, so a form for one business can never restore another's text into it.
 * @param {number} profileId
 * @param {number|string} versionId
 * @param {{req?: object, user?: object, projectId?: number}} [opts]
 */
export async function restoreBusinessVersion(profileId, versionId, opts = {}) {
  const id = parseId(profileId);
  const vid = idSchema.safeParse(versionId);
  return db.transaction(async (trx) => {
    await lockProfile(trx, id, opts.projectId);
    const owned = vid.success ? await trx('business_profile_versions').where({ id: vid.data, business_profile_id: id }).first('id') : null;
    if (!owned) throw new HttpError(404, 'not_found', 'That version no longer exists.');
    return restore('business_profile', vid.data, { trx, req: opts.req, user: actor(opts) });
  });
}
