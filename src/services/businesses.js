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
//   * on or off the website: is_published. Publish turns it on; "Take off the website"
//     turns it off. There is no approval step (the retired require_publish_approval
//     setting is not read, LC-4); publishing clears any old approval request.
// What nobody types: people employed and progress toward self-sustaining. They come
// only from approved field entries (§5.2, §5.3 v_business_figures; §2.2 "Editors can
// change labels and explanations, never the numbers"). No schema here accepts them,
// so a figure can't be posted in even by hand-crafting a form.
//
// Callers: src/routes/admin/businesses.js (the Business profile page) and the Data →
// Tables screen, which writes through these same functions so its rules can't be
// skipped. The public business page reads its own query (loadBusinesses in
// src/routes/public.js), not this file.
//
// Tables: business_profiles (stage, started_on, is_published, the version pointers,
// updated_at for the stale-form check), business_profile_versions (name,
// what_it_does, photo_media_id, through services/versions.js), projects (name,
// is_published, is_example, deleted_at), v_business_figures and v_media_public_usable
// (read only), and audit_log (every change, inside the same transaction).
//
// Concurrency: every change locks the profile row (select ... for update) inside a
// transaction, and a form may send the updated_at it was drawn with
// (expectedUpdatedAt); a mismatch is a 409 "someone else changed this", so two editors
// can't silently overwrite each other. A project in Recently deleted refuses every
// change (409, DECISIONS §104).

import { z } from 'zod';
import db from '../db.js';
import { audit } from './audit.js';
import { auditRequest, saveDraft, publish, discardDraft, restore, listVersions, getLive, getDraft, hasPendingDraft } from './versions.js';
import { isoDate } from './checkins.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';

// The three stages, in the order a business moves through them. The same list is the
// CHECK on business_profiles.stage in db/schema.sql.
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

// An empty form box means "none", so it is stored as null rather than ''.
const emptyToNull = (v) => (v === '' || v == null ? null : v);
// A database id from a URL or form: a positive whole number that fits in a JS number.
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


/**
 * An id, or HttpError 404 with `message` when the value can't be one. A malformed id
 * is treated as "not found" so it never reaches SQL.
 */
function parseId(value, message = 'That business profile was not found.') {
  const r = idSchema.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', message);
  return r.data;
}

// Who is acting, for audit rows and permission checks: an explicit user (Data →
// Tables), else the signed-in user on the request.
const actor = (opts) => opts.user ?? opts.req?.user ?? null;

// ---------------------------------------------------------------------------------
// Reading

/**
 * A business_profiles row (joined to its project by profileQuery) as the admin page's
 * view model. The profile counts as an example when it or its project is one.
 */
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

/** The profile with its project's name and flags; `q` is db or a transaction. */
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
 * `working` is what the form starts from: the draft if there is one, else the live
 * version, else the newest saved version (a profile restored from history but never
 * published), else null for a brand-new profile. Read-only; any role that may view
 * projects may call it (the route checks projects.view).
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

// ---------------------------------------------------------------------------------
// Changing

/**
 * The stale-form check (optimistic concurrency): the form carries the updated_at it was
 * drawn with; when the locked row's updated_at differs, someone saved in between and
 * the change is refused with 409. Skipped when no value was sent (scripts, Data →
 * Tables). updated_at is timestamptz(3), so millisecond times compare exactly.
 */
function checkExpected(row, expectedUpdatedAt) {
  if (expectedUpdatedAt == null || expectedUpdatedAt === '') return;
  const expected = new Date(expectedUpdatedAt).getTime();
  if (Number.isNaN(expected) || expected !== new Date(row.updated_at).getTime()) {
    throw new HttpError(409, 'stale_update', 'Someone else changed this business profile while you were working. Reload the page to see their changes.');
  }
}

/**
 * Lock a profile for a change; with `projectId`, another project's profile is a 404.
 * The row lock (FOR UPDATE) holds until the transaction ends, so two saves of the same
 * profile run one after the other and the second sees the first's updated_at. The
 * projectId check stops a form under one project's address from changing another
 * project's business by editing a hidden id.
 * @param {import('knex').Knex.Transaction} trx
 * @param {number} id business_profiles.id
 * @param {number|string|undefined} projectId the project the request's address names
 * @returns {Promise<object>} the locked business_profiles row
 */
async function lockProfile(trx, id, projectId) {
  const row = await trx('business_profiles').where({ id }).forUpdate().first();
  if (!row || (projectId != null && row.project_id !== parseId(projectId, 'That project was not found.'))) {
    throw new HttpError(404, 'not_found', 'That business profile was not found.');
  }
  // R18 / D8 at the service, not only the routes (projects-requests 16): Data → Tables
  // writes through here too. Every service below locks the profile through this.
  const project = await trx('projects').where({ id: row.project_id }).first('deleted_at');
  if (project?.deleted_at) throw new HttpError(409, 'project_deleted', 'This project is in Recently deleted, so it can’t be changed. Restore it first.');
  return row;
}

/**
 * Save the stage and start date (§5.2). They change the public profile at once, like a
 * project's own details; only changes are audited.
 * @param {number} profileId
 * @param {z.input<typeof detailsSchema>} input
 * @param {{req?: object, user?: object, projectId?: number, expectedUpdatedAt?: string}} [opts]
 * @returns {Promise<{changed: string[]}>}
 * Throws ZodError for a bad stage or date (the route shows it under the field), 404 for
 * an unknown profile, 409 for a stale form or a deleted project. Writes
 * business_profiles and one audit row (business.update) with only the changed fields.
 * Permission (projects.edit) is checked by the route, not here.
 */
export async function updateBusinessDetails(profileId, input, opts = {}) {
  const id = parseId(profileId);
  const data = detailsSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    const before = await lockProfile(trx, id, opts.projectId);
    checkExpected(before, opts.expectedUpdatedAt);
    const next = { stage: data.stage, started_on: data.startedOn };
    // Compared as strings: started_on arrives from pg as 'YYYY-MM-DD' (src/db.js), the
    // same shape the form sends, so an unchanged date is not reported as a change.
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
 * @returns the result of versions.saveDraft ({created, ...}; created is false when the
 *   text matches the working version, so nothing new is stored)
 * Throws ZodError for bad text, 422 media_not_usable for a newly chosen photo the public
 * may not see, 404 or 409 as lockProfile and checkExpected do. Writes a
 * business_profile_versions row and the draft pointer (versions.js audits it). The live
 * page does not change until publish.
 */
export async function saveBusinessText(profileId, input, opts = {}) {
  const id = parseId(profileId);
  const fields = businessTextSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    const row = await lockProfile(trx, id, opts.projectId);
    checkExpected(row, opts.expectedUpdatedAt);
    // Only a photo that differs from the working version's is checked here; see the
    // doc comment for why a kept photo is allowed through to publish.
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
 * is_published is turned on. Refused (422) when the photo may not be shown publicly.
 * @param {number} profileId
 * @param {{req?: object, user?: object, projectId?: number, expectedUpdatedAt?: string}} [opts]
 * @returns {Promise<{published: boolean, changed: boolean}>}
 * Who: website.publish, checked here as well as in the route, because Data → Tables
 * reaches this too. Writes business_profiles (is_published, the live version pointer,
 * published_by/at) and audit rows: versions.publish audits a new live version; turning
 * an existing version back on is audited here as business.publish. The public page
 * changes as soon as the transaction commits (no approval step, DECISIONS §77).
 */
export async function publishBusinessProfile(profileId, opts = {}) {
  const id = parseId(profileId);
  const user = actor(opts);
  if (!can(user, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to publish.');
  return db.transaction(async (trx) => {
    const row = await lockProfile(trx, id, opts.projectId);
    checkExpected(row, opts.expectedUpdatedAt);
    // Already live and nothing waiting: nothing to do.
    if (row.is_published && !hasPendingDraft(row)) return { published: false, changed: false };

    // Never saved at all: there is no text to put on the website.
    if (!hasPendingDraft(row) && row.published_version_id == null) {
      throw new HttpError(422, 'required_empty', 'Give the business a name and save it before publishing.', { field: 'name' });
    }
    // Makes the draft (if any) the live version; out.changed is false when there was no
    // draft and the existing live version is simply being shown again.
    const out = await publish('business_profile', id, { trx, req: opts.req, user });
    // Turn the profile on, and clear any approval request left from before LC-4.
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
    return { published: true, changed: true };
  });
}

/**
 * "Take off the website": the profile's page leaves the website; its versions stay. An
 * old approval request left from before the redesign is cleared with it.
 * @param {number} profileId
 * @param {{req?: object, user?: object, projectId?: number}} [opts]
 * @returns {Promise<{changed: boolean, wasLive: boolean}>}
 * Who: website.publish (checked here and in the route). Writes is_published = false and
 * a business.unpublish audit row. The public page answers 404 from the next request;
 * the project's cards lose their business link at the same moment.
 */
export async function unpublishBusinessProfile(profileId, opts = {}) {
  const id = parseId(profileId);
  const user = actor(opts);
  if (!can(user, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to change what is on the website.');
  return db.transaction(async (trx) => {
    const row = await lockProfile(trx, id, opts.projectId);
    if (!row.is_published) return { changed: false, wasLive: false };
    await trx('business_profiles').where({ id }).update({ is_published: false, approval_requested_by: null, approval_requested_at: null });
    await audit(
      auditRequest(opts.req, user),
      { action: 'business.unpublish', entityType: 'business_profile', entityId: id, before: { isPublished: true }, after: { isPublished: false } },
      trx,
    );
    return { changed: true, wasLive: true };
  });
}

/**
 * "Discard draft": back to the live version. A profile never published has none, so
 * that is refused rather than leaving it without a name.
 * @param {number} profileId
 * @param {{projectId?: number}} [opts]
 * Who: projects.edit (the route checks it). The discarded draft stays in the version
 * list. versions.discardDraft takes no request or user and writes no audit row, so a
 * discard does not appear in Activity history (nothing on the website changes).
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
 * Who: projects.edit (the route checks it). Writes a new draft version (versions.restore
 * audits it); the live page is unchanged until someone publishes. 404 when the version
 * is unknown or belongs to another profile.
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
