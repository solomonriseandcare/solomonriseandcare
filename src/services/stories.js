// Stories (§5.2, §9.6, §9.7): a community member's story, told on the website only
// with their consent (§2.5). A story belongs to a project, may come from an approved
// story entry, and always names the consent record that lets it be told.
//
// Text (title, body ≤ 1500) is a publishable record handled by services/versions.js
// like every other (§8.5 "same controls everywhere"): Save draft → Publish → See earlier
// versions. What this file adds is the story's own status and its consent gate:
//   draft      not on the website (new, unpublished by an editor, or sent back)
//   in_review  an editor asked for approval of a story that is not live yet (§4 note 1)
//   published  on the website, as its published version
//   withdrawn  its consent was withdrawn (§9.9); off the website for good, kept for
//              the record, and no longer editable
// A live story whose new draft is sent for approval stays 'published' (the public keeps
// the live version meanwhile) and carries approval_requested_* like the other
// publishable records, so Approvals finds both cases by approval_requested_at.
//
// The consent gate, checked when a story is created and again at every publish:
// the consent must allow stories and must not be withdrawn. Publishing also refuses a
// story whose text names its subject when the consent does not allow the name, or
// names a parent or guardian who consented for a child (never public), and the public
// list (listPublicStories) shows a name only when allows_name is true.
//
// Locking: a consent withdrawal (People & consent, §9.9) updates the consent row and
// then its stories in one transaction. Every path here that relies on a consent being
// in force takes a share lock on the consent row FIRST and only then locks the story,
// the same order, so a withdrawal and a publish queue instead of deadlocking, and
// whichever commits second sees the other's result.
//
// Today "publish" is immediate: the approval queue is gone (brief 2.3), so in_review and
// approval_requested_* are only met on old rows; publishing and unpublishing clear them.
//
// Who calls this file: routes/admin/stories.js (a story's pages), projects-stories.js
// (the Stories tab and its On website switch), projects-review.js (a project's Stories
// section), services/reports.js (confirming a field story's consent: insertStoryIn,
// publishStoryIn, createStoryFromEntry), services/review.js (consent choices), People &
// consent's withdrawal (services/consent.js: withdrawStoriesForConsent) and the public
// pages (routes/public.js and services/public-safe.js: listPublicStories).
//
// Tables: stories and story_versions (written, the versions through services/versions.js),
// consent_records (read, share-locked), field_reports, projects, users (read), audit_log.
//
// Privacy: consent records name community members and children. Their names reach a
// page only for consent.manage (admins) on the admin side; on the public side only
// publicNameFor's name, and only when allows_name is true. A parent's or guardian's
// name is never public.

import { z } from 'zod';
import db from '../db.js';
import { liveProjectSql } from './project-state.js';
import { audit } from './audit.js';
import { auditRequest, saveDraft, publish, discardDraft, restore, listVersions, getLive, getDraft, hasPendingDraft } from './versions.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { STORIES_WAITING_WHERE } from './badges.js';

/** Plain-language status names for the admin (§2.9). */
export const STATUS_LABELS = Object.freeze({
  draft: 'Draft: not on the website',
  in_review: 'Waiting for approval',
  published: 'On the website',
  withdrawn: 'Withdrawn: consent was withdrawn',
});

export const RELATIONSHIP_LABELS = Object.freeze({ self: 'The person themselves', parent_or_guardian: 'Their parent or guardian' });
export const METHOD_LABELS = Object.freeze({
  verbal_recorded_by_staff: 'Said yes out loud, recorded by staff',
  signed_paper: 'Signed a paper form',
  other: 'Another way',
});

/** story_versions.body limit (§5.2). */
export const BODY_MAX = 1500;
export const TITLE_MAX = 120;

// ---------------------------------------------------------------------------------
// Input

const emptyToNull = (v) => (v === '' || v == null ? null : v);
// guid, not uuid: ids made on phones are any 8-4-4-4-12 hex value Postgres accepts
// (same reasoning as services/versions.js).
const storyIdSchema = z.guid();
const projectIdSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const titleSchema = z
  .string({ error: 'Give the story a title.' })
  .trim()
  .min(1, 'Give the story a title.')
  .max(TITLE_MAX, `Use at most ${TITLE_MAX} characters for the title.`);
const bodySchema = z.string({ error: 'Write the story.' }).max(BODY_MAX, `Use at most ${BODY_MAX} characters for the story.`);

/** The story text form (§5.2 story_versions: title, body). */
export const storyTextSchema = z.strictObject({ title: titleSchema, body: bodySchema });

/** Starting a story, from an approved story entry or from scratch (§9.6). */
export const createStorySchema = z.strictObject({
  reportId: z.preprocess(emptyToNull, z.guid('Choose the field entry again from the list.').nullable()).optional(),
  consentRecordId: z.preprocess(emptyToNull, z.guid('Choose whose consent covers this story.').nullable()).refine((v) => v != null, 'Choose whose consent covers this story.'),
  title: titleSchema,
  body: bodySchema,
});

/** A story id (UUID) from an address or a form, or a 404. */
function parseStoryId(value) {
  const r = storyIdSchema.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', 'That story was not found.');
  return r.data;
}

/** A project id from an address or a form, or a 404. */
function parseProjectId(value) {
  const r = projectIdSchema.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', 'That project was not found.');
  return r.data;
}

const actor = (opts) => opts.user ?? opts.req?.user ?? null;

// ---------------------------------------------------------------------------------
// Consent

/**
 * The name the public may see for a story's subject, or null (§5.2: "The public site
 * shows a name only when allows_name is true"). The subject is the person shown: the
 * consenter when they agreed for themselves, else subject_name. A parent's or
 * guardian's own name is never the subject's, so it is never shown.
 * @param {{allows_name?: boolean, allowsName?: boolean, subject_name?: string|null,
 *   subjectName?: string|null, relationship: string, consenter_name?: string, consenterName?: string}} c
 */
export function publicNameFor(c) {
  const allows = c.allows_name ?? c.allowsName;
  if (!allows) return null;
  const subject = (c.subject_name ?? c.subjectName ?? '').trim();
  if (subject) return subject;
  return c.relationship === 'self' ? (c.consenter_name ?? c.consenterName ?? '').trim() || null : null;
}

/** A consent row in the shape the admin screens use. Names are staff-only (§5.2). */
export function toConsent(row) {
  if (!row) return null;
  return {
    id: row.id,
    consenterName: row.consenter_name,
    relationship: row.relationship,
    relationshipLabel: RELATIONSHIP_LABELS[row.relationship] ?? row.relationship,
    subjectKind: row.subject_kind,
    subjectKindLabel: row.subject_kind === 'child' ? 'Child' : 'Adult',
    subjectName: row.subject_name,
    allowsPhoto: row.allows_photo,
    allowsStory: row.allows_story,
    allowsName: row.allows_name,
    method: row.method,
    methodLabel: METHOD_LABELS[row.method] ?? row.method,
    language: row.language,
    obtainedAt: row.obtained_at,
    reportId: row.report_id,
    withdrawnAt: row.withdrawn_at,
    withdrawalReason: row.withdrawal_reason,
    isExample: row.is_example,
    publicName: publicNameFor(row),
  };
}

/**
 * Why a consent can't carry a story, or null when it can (§2.5).
 * @returns {{code: string, message: string}|null}
 */
export function storyConsentProblem(consent) {
  if (!consent) return { code: 'consent_not_found', message: 'Choose whose consent covers this story.' };
  if (consent.withdrawn_at ?? consent.withdrawnAt) {
    return { code: 'consent_withdrawn', message: 'This person withdrew their consent, so their story can’t be shown on the website.' };
  }
  if (!(consent.allows_story ?? consent.allowsStory)) {
    return { code: 'consent_not_for_story', message: 'This person’s consent does not allow their story to be shared. Choose a consent that does.' };
  }
  return null;
}

/**
 * The names a story may not contain (§5.2 "Names are staff-only"). allows_name speaks
 * for the subject only, so without it the subject's full name (and, when they agreed
 * for themselves, the consenter's, which is the same person) is refused; a parent's or
 * guardian's own name is refused whatever allows_name says, since they gave consent for
 * the child, not to be named themselves, and naming them points straight at the child.
 * The name publicNameFor would show is never refused, so this check and the public list
 * keep one rule. Whole names only, matched case-insensitively at word edges; a first
 * name alone is too common a word to refuse on, so the editor's own check (the page
 * says so) covers it.
 */
function forbiddenNames(consent) {
  const shown = (publicNameFor(consent) ?? '').toLowerCase();
  const names = [
    consent.relationship === 'parent_or_guardian' ? consent.consenter_name : null,
    consent.allows_name ? null : consent.subject_name,
    !consent.allows_name && consent.relationship === 'self' ? consent.consenter_name : null,
  ];
  return [...new Set(names.map((n) => (n ?? '').trim()).filter((n) => n.length >= 3 && n.toLowerCase() !== shown))];
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The names that appear in `text` as whole words: not inside a longer word, any case,
 * any script (\p{L} letters and \p{N} digits count as word characters, so "Ana" is not
 * found in "Banana" but is found in "Ana's").
 */
function namesFoundIn(text, names) {
  return names.filter((n) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(n)}($|[^\\p{L}\\p{N}])`, 'iu').test(text));
}

/**
 * Everything that must hold for a story to go on the website (§2.5, §8.7): not
 * withdrawn (409), consent in force and allowing stories, a title and a text, and no
 * forbidden name in either (422 on the field to fix). `version` is the text that would
 * be published (the draft, else the published one).
 */
function assertPublishable(story, consent, version) {
  if (story.status === 'withdrawn') {
    throw new HttpError(409, 'story_withdrawn', 'This story was withdrawn because its consent was withdrawn. It can’t go back on the website.');
  }
  const problem = storyConsentProblem(consent);
  if (problem) throw new HttpError(422, problem.code, problem.message, { field: 'consentRecordId' });
  if (!version || !(version.title ?? '').trim()) {
    throw new HttpError(422, 'required_empty', 'Give the story a title before publishing.', { field: 'title' });
  }
  if (!(version.body ?? '').trim()) throw new HttpError(422, 'required_empty', 'Write the story before publishing.', { field: 'body' });
  const named = namesFoundIn(`${version.title}\n${version.body}`, forbiddenNames(consent));
  if (named.length) {
    const guardian = consent.relationship === 'parent_or_guardian' && named[0].toLowerCase() === (consent.consenter_name ?? '').trim().toLowerCase();
    throw new HttpError(
      422,
      'name_not_allowed',
      guardian
        ? `The story mentions “${named[0]}”, the parent or guardian who gave consent. Their name is never shown on the website. Take the name out, then publish.`
        : `The story mentions “${named[0]}”, but their consent does not allow their name on the website. Take the name out, then publish.`,
      { field: 'body' },
    );
  }
}

/**
 * Consents a new story of this project may use: they allow stories and are in force,
 * and they were given for one of this project's entries or entered in the admin
 * (People & consent, from a paper form) without an entry. A consent collected for
 * another project's entry is about someone in that project, so it is not offered.
 * The consents of `reportId` (when given) come first, then the newest.
 * @param {number} projectId
 * @param {{reportId?: string|null}} [opts]
 */
export async function storyConsentOptions(projectId, { reportId: wanted = null } = {}) {
  const pid = parseProjectId(projectId);
  const reportId = wanted && z.guid().safeParse(wanted).success ? wanted : null;
  const rows = await db('consent_records as c')
    .leftJoin('field_reports as r', 'r.id', 'c.report_id')
    .where('c.allows_story', true)
    .whereNull('c.withdrawn_at')
    .where((w) => w.whereNull('c.report_id').orWhere('r.project_id', pid))
    .modify((q) => {
      if (reportId) q.orderByRaw('(c.report_id = ?) desc nulls last', [reportId]);
    })
    .orderBy([{ column: 'c.obtained_at', order: 'desc' }, { column: 'c.id' }])
    .limit(200)
    .select('c.*', 'r.visit_date as entry_visit_date', 'r.entry_type as entry_type');
  return rows.map((r) => ({ ...toConsent(r), entryVisitDate: r.entry_visit_date, entryType: r.entry_type, fromThisEntry: reportId != null && r.report_id === reportId }));
}

// ---------------------------------------------------------------------------------
// Reading

const STORY_COLUMNS = [
  's.*',
  'v.title',
  'v.body',
  'c.consenter_name',
  'c.relationship',
  'c.subject_kind',
  'c.subject_name',
  'c.allows_photo',
  'c.allows_story',
  'c.allows_name',
  'c.method',
  'c.language',
  'c.obtained_at',
  'c.report_id as consent_report_id',
  'c.withdrawn_at as consent_withdrawn_at',
  'c.withdrawal_reason as consent_withdrawal_reason',
  'c.is_example as consent_is_example',
  'p.name as project_name',
  'p.is_published as project_is_published',
  'p.is_example as project_is_example',
];

/** stories with project, consent and working text joined (STORY_COLUMNS selects from it). */
function storyQuery(q) {
  // The working copy: the newest saved version (after a publish, draft = published).
  return q('stories as s')
    .join('projects as p', 'p.id', 's.project_id')
    .join('consent_records as c', 'c.id', 's.consent_record_id')
    .leftJoin('story_versions as v', 'v.id', db.raw('coalesce(s.draft_version_id, s.published_version_id)'));
}

/** A storyQuery row → the story the admin screens use, with its consent and what is wrong with it (consentProblem). */
function toStory(row) {
  const consent = toConsent({
    id: row.consent_record_id,
    consenter_name: row.consenter_name,
    relationship: row.relationship,
    subject_kind: row.subject_kind,
    subject_name: row.subject_name,
    allows_photo: row.allows_photo,
    allows_story: row.allows_story,
    allows_name: row.allows_name,
    method: row.method,
    language: row.language,
    obtained_at: row.obtained_at,
    report_id: row.consent_report_id,
    withdrawn_at: row.consent_withdrawn_at,
    withdrawal_reason: row.consent_withdrawal_reason,
    is_example: row.consent_is_example,
  });
  return {
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    projectIsPublished: row.project_is_published,
    reportId: row.report_id,
    consentRecordId: row.consent_record_id,
    status: row.status,
    statusLabel: STATUS_LABELS[row.status] ?? row.status,
    // The badge follows the data it shows (§2.3): an example project, entry or consent
    // makes the story example data whatever its own flag says.
    isExample: row.is_example || row.project_is_example || Boolean(row.consent_is_example),
    title: row.title ?? '',
    body: row.body ?? '',
    hasLive: row.published_version_id != null,
    hasUnpublishedChanges: hasPendingDraft(row),
    publishedAt: row.published_at,
    approvalRequestedAt: row.approval_requested_at,
    approvalNote: row.approval_note,
    updatedAt: row.updated_at,
    createdAt: row.created_at,
    consent,
    consentProblem: storyConsentProblem(consent),
  };
}

/**
 * One story with its consent, versions and source entry. With `projectId`, a story of
 * another project is a 404, so an address can't mix one project's page with another's
 * story.
 * @param {string} storyId
 * @param {{projectId?: number}} [opts]
 */
export async function getStory(storyId, { projectId } = {}) {
  const id = parseStoryId(storyId);
  const row = await storyQuery(db).where('s.id', id).first(STORY_COLUMNS);
  if (!row || (projectId != null && row.project_id !== parseProjectId(projectId))) {
    throw new HttpError(404, 'not_found', 'That story was not found.');
  }
  const [live, draft, versions, entry] = await Promise.all([
    getLive('story', id),
    getDraft('story', id),
    listVersions('story', id),
    row.report_id
      ? db('field_reports as r')
          .leftJoin('users as u', 'u.id', 'r.submitted_by')
          .where('r.id', row.report_id)
          .first('r.id', 'r.visit_date', 'r.note', 'r.status', 'u.display_name', 'u.email')
      : null,
  ]);
  return {
    ...toStory(row),
    live,
    draft,
    versions,
    entry: entry ? { id: entry.id, visitDate: entry.visit_date, note: entry.note, status: entry.status, sentBy: entry.display_name ?? entry.email } : null,
  };
}

/**
 * One approved story entry of a project, to start a story from (the "new story" form).
 * @param {number} projectId
 * @param {string} reportId
 */
export async function getStoryEntry(projectId, reportId) {
  const pid = parseProjectId(projectId);
  const rid = z.guid().safeParse(reportId);
  if (!rid.success) throw new HttpError(404, 'not_found', 'That field entry was not found.');
  const row = await db('field_reports').where({ id: rid.data, project_id: pid }).first('id', 'entry_type', 'status', 'visit_date', 'note', 'is_example');
  if (!row) throw new HttpError(404, 'not_found', 'That field entry was not found.');
  return { id: row.id, entryType: row.entry_type, status: row.status, visitDate: row.visit_date, note: row.note ?? '', isExample: row.is_example };
}

// ---------------------------------------------------------------------------------
// Creating

/** Shorten an entry's note (up to 2000 characters, §5.2) to the story limit at a word. */
export function shortenForStory(text) {
  const t = (text ?? '').trim();
  if (t.length <= BODY_MAX) return { body: t, shortened: false };
  const cut = t.slice(0, BODY_MAX - 1);
  const atSpace = cut.lastIndexOf(' ');
  return { body: `${(atSpace > BODY_MAX * 0.8 ? cut.slice(0, atSpace) : cut).trimEnd()}…`, shortened: true };
}

/**
 * Read a consent row with a share lock (FOR SHARE): others may read it, but a
 * withdrawal (an UPDATE) waits until this transaction ends. Always taken before the
 * story's lock (see the header).
 */
async function lockConsentForShare(trx, consentId) {
  return trx('consent_records').where({ id: consentId }).forShare().first();
}

/**
 * Write a new story row and its first version inside `trx`. The caller has checked the
 * project, entry and consent (and holds the consent's share lock).
 */
export async function insertStoryIn(trx, { project, report, consent, title, body, changeNote }, opts = {}) {
  const [story] = await trx('stories')
    .insert({
      project_id: project.id,
      report_id: report?.id ?? null,
      consent_record_id: consent.id,
      status: 'draft',
      is_example: Boolean(project.is_example || report?.is_example || consent.is_example),
    })
    .returning('*');
  await saveDraft('story', story.id, { title, body }, { trx, req: opts.req, user: actor(opts), changeNote });
  await audit(
    auditRequest(opts.req, actor(opts)),
    {
      action: 'story.create',
      entityType: 'story',
      entityId: story.id,
      after: { projectId: project.id, reportId: report?.id ?? null, consentRecordId: consent.id, title },
    },
    trx,
  );
  return story;
}

/**
 * Start a story (§9.6): from an approved story entry of this project, or from scratch,
 * always with a consent that allows the story (§2.5). It starts as a draft.
 * @param {number} projectId
 * @param {z.input<typeof createStorySchema>} input
 * @param {{req?: object, user?: object}} [opts]
 * @returns {Promise<{id: string}>}
 */
export async function createStory(projectId, input, opts = {}) {
  const pid = parseProjectId(projectId);
  const data = createStorySchema.parse(input ?? {});
  // One transaction: the entry is share-locked (its status can't change under us), then
  // the consent (share lock, before the story exists: see the header), then the insert.
  return db.transaction(async (trx) => {
    const project = await trx('projects').where({ id: pid }).first('id', 'is_example');
    if (!project) throw new HttpError(404, 'not_found', 'That project was not found.');
    await refuseDeletedProject(trx, pid);

    let report = null;
    if (data.reportId) {
      report = await trx('field_reports').where({ id: data.reportId }).forShare().first('id', 'project_id', 'entry_type', 'status', 'is_example');
      if (!report || report.project_id !== pid) throw new HttpError(404, 'not_found', 'That field entry was not found.');
      if (report.entry_type !== 'story' || report.status !== 'approved') {
        throw new HttpError(422, 'entry_not_usable', 'Only an approved story entry can become a story.', { field: 'reportId' });
      }
      const existing = await trx('stories').where({ report_id: report.id }).first('id');
      if (existing) throw new HttpError(409, 'story_exists', 'This entry already has a story. Open it from the list of stories.', { storyId: existing.id });
    }

    const consent = await lockConsentForShare(trx, data.consentRecordId);
    const problem = storyConsentProblem(consent);
    if (problem) throw new HttpError(422, problem.code, problem.message, { field: 'consentRecordId' });
    if (consent.report_id) {
      const owner = await trx('field_reports').where({ id: consent.report_id }).first('project_id');
      if (owner?.project_id !== pid) {
        throw new HttpError(422, 'consent_other_project', 'That consent was given for another project’s entry. Choose one for this project.', { field: 'consentRecordId' });
      }
    }

    const story = await insertStoryIn(
      trx,
      { project, report, consent, title: data.title, body: data.body, changeNote: report ? 'Started from the field entry' : 'Written in the admin' },
      opts,
    );
    return { id: story.id };
  });
}

/**
 * The draft story an approved story entry makes (§9.7 "A story entry with a consent
 * that allows stories creates a draft story for an editor to polish and publish"). For
 * the review screen's Approve: call it with the approval's own transaction, after the
 * entry's status is 'approved', so both commit together.
 *
 * Idempotent: an entry that already has a story returns that story. The consent is
 * the entry's own that allows a story and is in force; when there are several, the
 * one not attached to a photo (the story subject's, §10.3) wins, then the earliest.
 * The title is a plain starting point and the note is shortened to 1500 characters at
 * a word if needed; the change note says so, for the editor polishing it.
 * @param {string} reportId
 * @param {{trx?: import('knex').Knex.Transaction, req?: object, user?: object}} [opts]
 * @returns {Promise<{storyId: string|null, created: boolean, reason?: 'not_a_story'|'not_approved'|'no_story_consent'}>}
 */
export async function createStoryFromEntry(reportId, opts = {}) {
  const rid = z.guid().safeParse(reportId);
  if (!rid.success) throw new HttpError(404, 'not_found', 'That field entry was not found.');
  const run = async (trx) => {
    const report = await trx('field_reports').where({ id: rid.data }).forShare().first('id', 'project_id', 'entry_type', 'status', 'note', 'is_example');
    if (!report) throw new HttpError(404, 'not_found', 'That field entry was not found.');
    if (report.entry_type !== 'story') return { storyId: null, created: false, reason: 'not_a_story' };
    if (report.status !== 'approved') return { storyId: null, created: false, reason: 'not_approved' };
    const existing = await trx('stories').where({ report_id: report.id }).first('id');
    if (existing) return { storyId: existing.id, created: false };

    const candidate = await trx('consent_records as c')
      .where({ 'c.report_id': report.id, 'c.allows_story': true })
      .whereNull('c.withdrawn_at')
      .orderByRaw('exists (select 1 from media_consents mc where mc.consent_record_id = c.id), c.obtained_at, c.id')
      .first('c.id');
    if (!candidate) return { storyId: null, created: false, reason: 'no_story_consent' };
    const consent = await lockConsentForShare(trx, candidate.id);
    if (storyConsentProblem(consent)) return { storyId: null, created: false, reason: 'no_story_consent' };

    const project = await trx('projects').where({ id: report.project_id }).first('id', 'name', 'is_example');
    const { body, shortened } = shortenForStory(report.note);
    const title = `Story from ${project.name}`.slice(0, TITLE_MAX);
    const story = await insertStoryIn(
      trx,
      {
        project,
        report,
        consent,
        title,
        body,
        changeNote: shortened ? `Started from the field entry, shortened to ${BODY_MAX} characters: check the ending` : 'Started from the field entry',
      },
      opts,
    );
    return { storyId: story.id, created: true };
  };
  return opts.trx ? run(opts.trx) : db.transaction(run);
}

// ---------------------------------------------------------------------------------
// Editing and publishing

/** The story's optimistic lock: a different updated_at than the page was drawn with is 409 stale_update. */
function checkExpected(row, expectedUpdatedAt) {
  if (expectedUpdatedAt == null || expectedUpdatedAt === '') return;
  const expected = new Date(expectedUpdatedAt).getTime();
  if (Number.isNaN(expected) || expected !== new Date(row.updated_at).getTime()) {
    throw new HttpError(409, 'stale_update', 'Someone else changed this story while you were working. Reload the page to see their changes.');
  }
}

/**
 * Lock a story for a change (and, with `withConsent`, share-lock its consent first:
 * see the header on lock order). With `projectId`, a story of another project is a 404.
 * `projectShown` is whether the story's project is on the website (projects.is_published),
 * read in the same transaction: a published story of a hidden project is not public
 * (listPublicStories), so the publish paths say so.
 */
async function lockStory(trx, id, { projectId, withConsent = false } = {}) {
  let consent = null;
  if (withConsent) {
    // consent_record_id never changes after insert, so reading it unlocked is safe.
    const peek = await trx('stories').where({ id }).first('consent_record_id');
    if (peek) consent = await lockConsentForShare(trx, peek.consent_record_id);
  }
  const story = await trx('stories').where({ id }).forUpdate().first();
  if (!story || (projectId != null && story.project_id !== parseProjectId(projectId))) {
    throw new HttpError(404, 'not_found', 'That story was not found.');
  }
  const project = await refuseDeletedProject(trx, story.project_id);
  return { story, consent, projectShown: Boolean(project?.is_published) };
}

/**
 * R18: a story of a project in Recently deleted is not changed, started or put on the
 * website until the project is restored (409). Returns the project's deleted_at and
 * is_published (lockStory passes the latter on as projectShown).
 */
async function refuseDeletedProject(trx, projectId) {
  const p = await trx('projects').where({ id: projectId }).first('deleted_at', 'is_published');
  if (p?.deleted_at) throw new HttpError(409, 'project_deleted', 'This story’s project is in Recently deleted. Restore the project first.');
  return p;
}

/** A withdrawn story is kept for the record and never changes again (409). */
function refuseWithdrawn(story) {
  if (story.status === 'withdrawn') {
    throw new HttpError(409, 'story_withdrawn', 'This story was withdrawn because its consent was withdrawn, so it can’t be changed.');
  }
}

/**
 * Save the title and text as a new draft version ("Save draft", §8.5). The website keeps
 * the published version until Publish.
 * @param {string} storyId
 * @param {{title: string, body: string}} input
 * @param {{req?: object, user?: object, projectId?: number, changeNote?: string, expectedUpdatedAt?: string}} [opts]
 */
export async function saveStoryText(storyId, input, opts = {}) {
  const id = parseStoryId(storyId);
  const fields = storyTextSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    const { story } = await lockStory(trx, id, { projectId: opts.projectId });
    refuseWithdrawn(story);
    checkExpected(story, opts.expectedUpdatedAt);
    return saveDraft('story', id, fields, { trx, req: opts.req, user: actor(opts), changeNote: opts.changeNote });
  });
}

/**
 * Said when a story is published while its project is hidden from the website (the
 * public sees it once the project is shown: listPublicStories). Shared by the story's
 * page, the Stories tab's switch and the field story confirm page.
 */
export const HIDDEN_PROJECT_PUBLISHED = 'Published. It will show on the website once the project is shown there.';

/**
 * Put the story on the website (§8.5). Publishing is straight away (brief 2.3 "publish
 * straight away": no approval queue any more, so require_publish_approval is not read).
 * Refused (422) unless the consent allows the story and is in force, the title and text
 * are filled in, and a name the consent does not allow is absent. Publishing again
 * after "Take off the website" puts the same version back without a new one.
 * `projectShown` is false when the story's project is hidden from the website: the
 * story is published, but the public sees it only once the project is shown there
 * (listPublicStories), so the screens word their message from it.
 * @param {string} storyId
 * @param {{req?: object, user?: object, projectId?: number, expectedUpdatedAt?: string}} [opts]
 * @returns {Promise<{published: boolean, sentForApproval: boolean, changed: boolean, projectShown: boolean}>}
 */
export async function publishStory(storyId, opts = {}) {
  const user = actor(opts);
  if (!can(user, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to publish stories.');
  return db.transaction((trx) => publishStoryIn(trx, storyId, opts));
}

/**
 * publishStory inside the caller's transaction (the field story confirm page publishes
 * in the same transaction that creates the story). The caller checks website.publish.
 * @param {import('knex').Knex.Transaction} trx
 * @param {string} storyId
 * @param {{req?: object, user?: object, projectId?: number, expectedUpdatedAt?: string}} [opts]
 */
export async function publishStoryIn(trx, storyId, opts = {}) {
  const id = parseStoryId(storyId);
  const user = actor(opts);
  const { story, consent, projectShown } = await lockStory(trx, id, { projectId: opts.projectId, withConsent: true });
  checkExpected(story, opts.expectedUpdatedAt);
  const working = await trx('story_versions').where({ id: story.draft_version_id ?? story.published_version_id }).first();
  assertPublishable(story, consent, working);

  // Already live with no newer draft: nothing to do (no audit row, no new version).
  const nothingNew = story.status === 'published' && !hasPendingDraft(story);
  if (nothingNew) return { published: false, sentForApproval: false, changed: false, projectShown };

  const out = await publish('story', id, { trx, req: opts.req, user });
  // versions.publish moved the pointer (and audited story.publish) when there was a
  // new draft; re-publishing the same version is only a status change, recorded here.
  await trx('stories')
    .where({ id })
    .update({
      status: 'published',
      approval_requested_by: null,
      approval_requested_at: null,
      approval_note: null,
      ...(out.changed ? {} : { published_by: user.id, published_at: trx.fn.now() }),
    });
  if (!out.changed) {
    await audit(
      auditRequest(opts.req, user),
      { action: 'story.publish', entityType: 'story', entityId: id, before: { status: story.status }, after: { status: 'published', versionId: story.published_version_id } },
      trx,
    );
  }
  return { published: true, sentForApproval: false, changed: true, projectShown };
}

/**
 * "Take off the website" (§9.6 "publish or unpublish"): back to a draft, keeping every
 * version. Also cancels a pending approval request; for a story that was only waiting
 * (never live) that is all it does, so it is audited as story.cancel_approval and
 * `wasLive` is false, letting the screen say what actually happened (§9.1 plain words)
 * even when someone else published or cancelled it after the page was drawn.
 * @param {string} storyId
 * @param {{req?: object, user?: object, projectId?: number}} [opts]
 * @returns {Promise<{changed: boolean, wasLive: boolean}>}
 */
export async function unpublishStory(storyId, opts = {}) {
  const user = actor(opts);
  if (!can(user, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to change what is on the website.');
  return db.transaction((trx) => unpublishStoryIn(trx, storyId, opts));
}

/** unpublishStory inside the caller's transaction (the caller checks website.publish). */
export async function unpublishStoryIn(trx, storyId, opts = {}) {
  const id = parseStoryId(storyId);
  const user = actor(opts);
  const { story } = await lockStory(trx, id, { projectId: opts.projectId });
  if (story.status !== 'published' && story.status !== 'in_review' && !story.approval_requested_at) return { changed: false, wasLive: false };
  refuseWithdrawn(story);
  const wasLive = story.status === 'published';
  await trx('stories').where({ id }).update({ status: 'draft', approval_requested_by: null, approval_requested_at: null });
  await audit(
    auditRequest(opts.req, user),
    { action: wasLive ? 'story.unpublish' : 'story.cancel_approval', entityType: 'story', entityId: id, before: { status: story.status }, after: { status: 'draft' } },
    trx,
  );
  return { changed: true, wasLive };
}

/**
 * The Stories tab's "On website" switch (brief 2.3 Stories): on publishes (the consent
 * gate applies: only possible once consent is on file), off takes it off the website.
 * `projectShown` (on only): false when the project is hidden from the website, so the
 * story is published but not public yet (see publishStoryIn).
 * @param {string} storyId
 * @param {boolean} on
 * @param {{req?: object, user?: object}} [opts]
 * @returns {Promise<{onWebsite: boolean, changed: boolean, projectShown?: boolean}>}
 */
export async function setStoryOnWebsite(storyId, on, opts = {}) {
  const user = actor(opts);
  if (!can(user, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to change what is on the website.');
  return db.transaction(async (trx) => {
    if (on) {
      const out = await publishStoryIn(trx, storyId, opts);
      return { onWebsite: true, changed: out.changed, projectShown: out.projectShown };
    }
    const out = await unpublishStoryIn(trx, storyId, opts);
    return { onWebsite: false, changed: out.changed };
  });
}

/**
 * "Discard draft": back to the published text. A story never published has nothing to
 * go back to, so that is refused rather than leaving it with no text at all.
 * Not audited (versions.discardDraft writes no audit row): the website does not change,
 * and the discarded text stays in the versions list.
 * @param {string} storyId
 * @param {{projectId?: number}} [opts]
 */
export async function discardStoryDraft(storyId, opts = {}) {
  const id = parseStoryId(storyId);
  return db.transaction(async (trx) => {
    const { story } = await lockStory(trx, id, { projectId: opts.projectId });
    refuseWithdrawn(story);
    if (story.published_version_id == null) {
      throw new HttpError(409, 'never_published', 'This story has never been published, so there is no published text to go back to. Change the text or restore an earlier version instead.');
    }
    return discardDraft('story', id, { trx });
  });
}

/**
 * Copy an earlier version into a new draft ("Restore", §8.5). The version must be this
 * story's own, so a form for one story can never restore another's text into it.
 * @param {string} storyId
 * @param {number|string} versionId
 * @param {{req?: object, user?: object, projectId?: number}} [opts]
 */
export async function restoreStoryVersion(storyId, versionId, opts = {}) {
  const id = parseStoryId(storyId);
  const vid = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).safeParse(versionId);
  return db.transaction(async (trx) => {
    const { story } = await lockStory(trx, id, { projectId: opts.projectId });
    refuseWithdrawn(story);
    const owned = vid.success ? await trx('story_versions').where({ id: vid.data, story_id: id }).first('id') : null;
    if (!owned) throw new HttpError(404, 'not_found', 'That version no longer exists.');
    return restore('story', vid.data, { trx, req: opts.req, user: actor(opts) });
  });
}

/**
 * The stories side of a consent withdrawal (§9.9 "Linked stories → withdrawn"), for
 * People & consent to call inside its withdrawal transaction after it has marked the
 * consent withdrawn (so the lock order matches the rest of this file). Each story is
 * audited as story.withdraw with the withdrawal reason.
 * @param {import('knex').Knex.Transaction} trx
 * @param {string} consentRecordId
 * @param {{req?: object, user?: object, reason?: string}} [opts]
 * @returns {Promise<string[]>} the ids of the stories withdrawn now
 */
export async function withdrawStoriesForConsent(trx, consentRecordId, opts = {}) {
  // Every story on this consent that is not withdrawn yet, published or not: a published
  // one leaves the website at once (listPublicStories reads the status and the consent).
  const rows = await trx('stories')
    .where({ consent_record_id: consentRecordId })
    .whereNot('status', 'withdrawn')
    .forUpdate()
    .select('id', 'status');
  for (const row of rows) {
    await trx('stories').where({ id: row.id }).update({ status: 'withdrawn', approval_requested_by: null, approval_requested_at: null });
    await audit(
      auditRequest(opts.req, actor(opts)),
      { action: 'story.withdraw', entityType: 'story', entityId: row.id, before: { status: row.status }, after: { status: 'withdrawn', consentRecordId }, reason: opts.reason },
      trx,
    );
  }
  return rows.map((r) => r.id);
}

// ---------------------------------------------------------------------------------
// For other screens

/** The example-data rule on `field_reports as fr`, as the sidebar badges count (MASTER_PLAN §3.7). */
export const REPORT_EXAMPLE_RULE_SQL = '(srca_show_example_data() or not fr.is_example)';

/**
 * A story sent from the field app that waits for staff to confirm consent (the
 * Projects badge's "stories" half, MASTER_PLAN §3.7): a story entry waiting for review
 * that has no story yet. Condition on `field_reports as fr`.
 */
// One definition with the sidebar badge (src/services/badges.js; LE C.1 #10, final polish F10).
export const STORIES_TO_CONFIRM_SQL = STORIES_WAITING_WHERE;

/** A field story the reviewer sent back (shown as "Sent back" on the Stories tab). */
const STORIES_SENT_BACK_SQL = `fr.entry_type = 'story' and fr.status = 'needs_changes' and not exists (select 1 from stories s where s.report_id = fr.id) and ${REPORT_EXAMPLE_RULE_SQL}`;

const excerptOf = (text, max = 80) => {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
};

/**
 * Every story for the Stories tab (brief 2.3 "every story, its project, where it came
 * from, consent (On file / To confirm) and an On website switch"), and a project's
 * Stories section with `projectId`. Field stories waiting for consent come first (the
 * work to do), then those sent back, then the stories themselves, newest first.
 * Who a story is about and who gave consent are names: only people with
 * consent.manage get them (viewers see "To confirm" / "On file" without names).
 * onWebsite is the story's own state (status published: the switch shows On and posts
 * on=0); projectHidden says its project is hidden from the website, so the public does
 * not see it yet (listPublicStories also needs a published project) and the row says so.
 * @param {{projectId?: number|string|null}} [filter]
 * @param {{user?: object}} [opts]
 */
export async function listAllStories({ projectId = null } = {}, { user = null } = {}) {
  const pid = projectId == null || projectId === '' ? null : projectIdSchema.safeParse(projectId).data ?? null;
  const names = can(user, 'consent.manage');
  const mayPublish = can(user, 'website.publish');
  // R18: one project's stories, when it is in Recently deleted, are for admins only.
  const onlyOpenProject = (q) => {
    if (!can(user, 'projects.delete')) q.whereNull('p.deleted_at');
  };
  // Two reads at once: field story entries that are not stories yet (waiting for consent,
  // or sent back), and the stories themselves with their consent and source entry.
  // Without a project filter, only live projects (D8). Waiting field stories follow the
  // sidebar badge's example rule (example entries only while example data is on);
  // stories themselves are listed whatever the switch, with their Example badge.
  const [waiting, stories] = await Promise.all([
    db('field_reports as fr')
      .join('projects as p', 'p.id', 'fr.project_id')
      .leftJoin('users as u', 'u.id', 'fr.submitted_by')
      .whereRaw(`((${STORIES_TO_CONFIRM_SQL}) or (${STORIES_SENT_BACK_SQL}))`)
      .modify((q) => {
        if (pid) q.where('fr.project_id', pid).modify(onlyOpenProject);
        else q.whereRaw(liveProjectSql('p')); // D8: drafts and deleted projects leave the Stories tab
      })
      .orderByRaw("(fr.status = 'pending_review') desc, fr.received_at desc, fr.id")
      .limit(200)
      .select(
        'fr.*',
        'p.name as project_name',
        'p.is_example as project_is_example',
        db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as sent_by_name"),
      ),
    storyQuery(db)
      .leftJoin('field_reports as fr', 'fr.id', 's.report_id')
      .leftJoin('users as fu', 'fu.id', 'fr.submitted_by')
      .modify((q) => {
        if (pid) q.where('s.project_id', pid).modify(onlyOpenProject);
        else q.whereRaw(liveProjectSql('p'));
      })
      .orderBy([{ column: 's.created_at', order: 'desc' }, { column: 's.id' }])
      .limit(300)
      // One array: knex drops every argument after a first array argument (FA-3), which
      // left both names unselected and every row "Unknown".
      .select([
        ...STORY_COLUMNS,
        db.raw("coalesce(nullif(fu.display_name, ''), fu.email::text) as field_sender_name"),
        db.raw(
          "(select coalesce(nullif(cu.display_name, ''), cu.email::text) from story_versions fv join users cu on cu.id = fv.created_by where fv.story_id = s.id order by fv.version_no limit 1) as first_author_name",
        ),
      ]),
  ]);
  const rows = [];
  for (const r of waiting) {
    const toConfirm = r.status === 'pending_review';
    // A field story's about_name (added by the redesign's migration) is a person's name.
    const about = names ? (r.about_name ?? null) : null;
    rows.push({
      kind: toConfirm ? 'to_confirm' : 'sent_back',
      id: r.id,
      reportId: r.id,
      href: toConfirm ? `/admin/projects/stories/confirm/${r.id}` : `/admin/entries/${r.id}`,
      projectId: r.project_id,
      projectName: r.project_name,
      title: about ? `Story about ${about}` : 'Story from Rise On The Go',
      excerpt: excerptOf(r.note),
      from: { source: 'field', name: r.sent_by_name ?? 'Unknown' },
      aboutName: about,
      consent: 'to_confirm',
      consentId: null,
      onWebsite: false,
      canSwitch: false,
      statusLabel: toConfirm ? 'To confirm' : 'Sent back',
      reviewComment: toConfirm ? null : r.review_comment,
      isExample: Boolean(r.is_example || r.project_is_example),
    });
  }
  for (const r of stories) {
    const st = toStory(r);
    const consentOk = !st.consentProblem;
    rows.push({
      kind: 'story',
      id: st.id,
      reportId: st.reportId,
      href: `/admin/projects/${st.projectId}/stories/${st.id}`,
      projectId: st.projectId,
      projectName: st.projectName,
      title: st.title || 'Untitled story',
      excerpt: excerptOf(st.body),
      from: st.reportId ? { source: 'field', name: r.field_sender_name ?? 'Unknown' } : { source: 'admin', name: r.first_author_name ?? 'Unknown' },
      aboutName: null,
      consent: st.status === 'withdrawn' || st.consent?.withdrawnAt ? 'withdrawn' : consentOk ? 'on_file' : 'problem',
      consentId: names ? st.consentRecordId : null,
      onWebsite: st.status === 'published',
      projectHidden: !st.projectIsPublished,
      // The switch is only possible once consent is on file (brief 2.3 Stories).
      canSwitch: mayPublish && st.status !== 'withdrawn' && (st.status === 'published' || consentOk),
      statusLabel: st.statusLabel,
      reviewComment: null,
      isExample: st.isExample,
    });
  }
  return rows;
}

/**
 * Stories the public may read, newest first (§6.3: Our impact, Our work, project and
 * business pages). One definition of "public" for every page: status published, its
 * published version, a consent that allows stories and is in force (checked here too,
 * so a withdrawal shows the same instant even before its cascade has run), a published
 * project, and example data only while show_example_data is on (§2.3). `name` is the
 * subject's name only when the consent allows it (§5.2), else null.
 * @param {{projectId?: number, pillarKey?: string, limit?: number}} [filters]
 */
export async function listPublicStories({ projectId, pillarKey, limit = 6 } = {}) {
  const rows = await db('stories as s')
    .join('story_versions as v', 'v.id', 's.published_version_id')
    .join('consent_records as c', 'c.id', 's.consent_record_id')
    .join('projects as p', 'p.id', 's.project_id')
    .join('focus_areas as f', 'f.id', 'p.focus_area_id')
    .join('pillars as pl', 'pl.id', 'f.pillar_id')
    // A published project is never a draft or deleted (database CHECKs), so this is also
    // the live rule (D8). Example stories follow show_example_data only, not the
    // "Show example projects" switch.
    .where({ 's.status': 'published', 'c.allows_story': true, 'p.is_published': true })
    .whereNull('c.withdrawn_at')
    .whereRaw('(srca_show_example_data() or not (s.is_example or p.is_example or c.is_example))')
    .modify((q) => {
      if (projectId != null) q.where('s.project_id', parseProjectId(projectId));
      if (pillarKey) q.where('pl.key', String(pillarKey));
    })
    .orderBy([{ column: 's.published_at', order: 'desc' }, { column: 's.id' }])
    .limit(Math.min(Math.max(Number(limit) || 6, 1), 50))
    .select(
      's.id',
      's.published_at',
      'v.title',
      'v.body',
      'p.id as project_id',
      'p.slug as project_slug',
      'p.name as project_name',
      'pl.key as pillar_key',
      'c.allows_name',
      'c.subject_name',
      'c.relationship',
      'c.consenter_name',
      db.raw('(s.is_example or p.is_example or c.is_example) as is_example'),
    );
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    body: r.body,
    name: publicNameFor(r),
    publishedAt: r.published_at,
    projectId: r.project_id,
    projectSlug: r.project_slug,
    projectName: r.project_name,
    pillarKey: r.pillar_key,
    isExample: r.is_example,
  }));
}
