// Projects → To review (brief 2.3, 2.3.6): every waiting field entry as one card
// (project, who, date, the numbers, the note, each photo with Website OK / No, People
// shown No / Yes and the consent that covers them), newest first, with Waiting / Sent
// back / Approved and project filters. The decisions themselves stay in
// services/reports.js (approveEntry, sendBack, reviewPendingPhotos); this file builds
// the cards, counts what waits and turns the card's form into a decision.
//
// What waits is one predicate everywhere (MASTER_PLAN §3.7, the sidebar badge): an
// entry waiting for review that is not a story (field stories wait for consent on the
// Stories tab instead), or an approved entry with photos nobody has decided yet.
// Example rows follow the "show example data" switch, as the badge does.
//
// Consent records name community members and children: only people with
// consent.manage get the consent pickers and names on a card (viewers see the
// photo's verdict and how many records there are, never who).
//
// Who calls it: routes/admin/projects-review.js (the To review tab, the card's form
// through parseReviewForm and reviewEntry, and the project page's Entries section
// through reviewCardsForProject), routes/admin/projects-stories.js (Stories → Confirm:
// fieldStoryToConfirm and parseReviewForm), routes/admin/entries.js (cardForEntry, the
// entry page's card) and src/admin/review-helpers.js (projectsAttention, the sidebar
// badge when the request has no cached count). The card itself is drawn by
// src/views/admin/projects/review/_card.ejs and _photo.ejs.
//
// Which entries appear: drafts' and Recently deleted projects' entries never do
// (LIVE_ENTRY_SQL, D8); example entries follow the example switch (EXAMPLE_RULE_SQL);
// stories wait on the Stories tab, not here (DECISIONS §74 and the badge rule).
//
// Tables read: field_reports (with users, projects, media, media_consents,
// consent_records through services/reports.js decorateAll), stories. Nothing is written
// here: every decision goes through services/reports.js, which locks, checks and
// audits.

import { z } from 'zod';
import db from '../db.js';
import { can } from '../middleware/roles.js';
import { HttpError } from '../middleware/errors.js';
import { ENTRIES_WAITING_WHERE, STORIES_WAITING_WHERE } from './badges.js';
import { STATUS_LABELS, approveEntry, baseSelect, decorateAll, mayApproveOwn, reviewPendingPhotos } from './reports.js';
import { REPORT_EXAMPLE_RULE_SQL, shortenForStory, storyConsentOptions } from './stories.js';
import { consentChoiceLabel, staffTimeZoneSetting } from './consent.js';
import { liveProjectSql } from './project-state.js';
import { cardTotals } from './adjustments.js';

/** D8: entries of drafts and of projects in Recently deleted leave To review. On `field_reports as fr`. */
const LIVE_ENTRY_SQL = `exists (select 1 from projects lp where lp.id = fr.project_id and ${liveProjectSql('lp')})`;

/** The To review filter's choices and their labels. */
export const REVIEW_STATUSES = Object.freeze({ waiting: 'Waiting', sent_back: 'Sent back', approved: 'Approved' });
/** Example entries only while example data is shown (stories.js owns the rule). On `fr`. */
export const EXAMPLE_RULE_SQL = REPORT_EXAMPLE_RULE_SQL;

/** Entries waiting on a reviewer: the Projects badge's "entries" rule itself (badges.js, LE C.1 #10). On `field_reports as fr`. */
export const ENTRIES_TO_REVIEW_SQL = ENTRIES_WAITING_WHERE;
// The other two filters. Stories are left out of both: their place is the Stories tab.
const SENT_BACK_SQL = `fr.status = 'needs_changes' and fr.entry_type <> 'story' and ${EXAMPLE_RULE_SQL}`;
const APPROVED_SQL = `fr.status = 'approved' and fr.entry_type <> 'story' and ${EXAMPLE_RULE_SQL}`;
// Filter name → where clause. Only these constants reach whereRaw, never request text.
const WHERE = { waiting: ENTRIES_TO_REVIEW_SQL, sent_back: SENT_BACK_SQL, approved: APPROVED_SQL };
/** Field stories waiting for consent: the Projects badge's "stories" rule (badges.js). */
export const STORIES_TO_CONFIRM_SQL = STORIES_WAITING_WHERE;

export const REVIEW_PAGE_SIZE = 20;

// A project id from the query string; an empty box means "all projects".
const optionalId = z.preprocess((v) => (v === '' || v == null ? undefined : v), z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional());

/**
 * The To review query (?status=&project=&page=). Every field falls back with .catch, so
 * a hand-edited address shows the default list instead of an error page.
 */
export const reviewQuerySchema = z.object({
  status: z.enum(Object.keys(REVIEW_STATUSES)).catch('waiting'),
  project: optionalId.catch(undefined),
  page: z.coerce.number().int().min(1).max(100000).catch(1),
});

// ---------------------------------------------------------------------------------
// Consent choices

/**
 * Consents a photo of this project may be covered by: they allow photos and are in
 * force, and were given for one of this project's entries or entered without an entry
 * (a paper form). `include` adds records already linked to the card's photos, even
 * withdrawn ones, so the picker can show what is linked now. At most 100, newest first.
 * Names are in the labels: callers build these only for consent.manage.
 * @param {number} projectId
 * @param {{include?: string[]}} [opts]
 * @returns {Promise<Array<{id: string, label: string, allowsPhoto: boolean, allowsStory: boolean, withdrawn: boolean}>>}
 */
export async function photoConsentChoices(projectId, { include = [] } = {}) {
  const rows = await db('consent_records as c')
    .leftJoin('field_reports as r', 'r.id', 'c.report_id')
    .where((w) =>
      w
        .where((a) => a.where('c.allows_photo', true).whereNull('c.withdrawn_at').where((b) => b.whereNull('c.report_id').orWhere('r.project_id', projectId)))
        .modify((q) => {
          if (include.length) q.orWhereIn('c.id', include);
        }),
    )
    .orderBy([{ column: 'c.obtained_at', order: 'desc' }, { column: 'c.id' }])
    .limit(100)
    .select('c.*');
  const timeZone = await staffTimeZoneSetting();
  return rows.map((c) => ({ id: c.id, label: consentChoiceLabel(c, { timeZone }), allowsPhoto: c.allows_photo, allowsStory: c.allows_story, withdrawn: c.withdrawn_at != null }));
}

// ---------------------------------------------------------------------------------
// Cards

/** "John Kiko" → "JK" (avatar initials; the name is always written next to it). */
export function initials(name) {
  const parts = String(name ?? '')
    .replace(/@.*/, '')
    .split(/[\s._-]+/)
    .filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts.at(-1)[0] : '')).toUpperCase();
}

/**
 * One photo as the card draws it. `website` and `people` are what the radios start
 * on: Website OK only when the photo could be public as it stands (fail closed),
 * People from the phone's answer (nothing chosen when the worker did not say).
 */
function cardPhoto(ph, n, { names, timeZone }) {
  // Decided photos show their decision; an undecided one starts on OK only when the
  // reports.js suggestion is "approve" and the worker did not keep it internal.
  const website = ph.reviewStatus === 'approved' ? 'ok' : ph.reviewStatus === 'rejected' ? 'no' : ph.suggested === 'approve' && !ph.keepInternal ? 'ok' : 'no';
  return {
    id: ph.id,
    n,
    thumbUrl: ph.thumbUrl,
    fullUrl: ph.fullUrl,
    altText: ph.altText,
    reviewStatus: ph.reviewStatus,
    decided: ph.reviewStatus !== 'pending',
    keepInternal: ph.keepInternal,
    website,
    people: ph.peopleInPhoto === 'unknown' ? null : ph.peopleInPhoto,
    usable: ph.usable,
    publicText: ph.publicText,
    consentCount: ph.consentCount,
    consents: names ? ph.consents.map((c) => ({ id: c.id, label: consentChoiceLabel(c, { timeZone }), withdrawn: Boolean(c.withdrawnAt), allowsPhoto: c.allowsPhoto })) : [],
  };
}

/**
 * The card for one decorated entry (services/reports.js decorateAll).
 * Modes: 'waiting' (the To review list, with controls), 'readonly' (Sent back and
 * Approved filters, and an entry of a deleted project), 'detail' (the entry page, posting
 * back to the entry). The can* flags only decide what the card offers; the services
 * check the same rules again when the form is posted.
 * `timeZone` dates the consent labels on the card's photos; without it they are dated
 * in UTC. Both callers (cardsFor, cardForEntry) pass the staff zone whenever the card
 * shows consent labels at all (consent.manage).
 * @param {object} e decorated entry
 * `totals` (services/adjustments.js cardTotals, by indicator id) gives a number its
 * project's signed total, now and after approval, with the "below 0" mark (DECISIONS §161).
 * @param {{user: object, mode: 'waiting'|'readonly'|'detail', choices?: object[], timeZone?: string, totals?: Map<number, object>}} opts
 */
function toCard(e, { user, mode, choices = [], timeZone, totals }) {
  const names = can(user, 'consent.manage');
  const reviewer = can(user, 'entries.review');
  const waiting = ['pending_review', 'needs_changes'].includes(e.status);
  const photosOnly = e.status === 'approved' && e.photosToReview;
  const own = e.submittedBy === user?.id;
  // R20: an admin may approve their own entry (flagged in Activity history).
  const ownAllowed = own && mayApproveOwn(user);
  const isStory = e.entryType === 'story';
  // A waiting story is decided on Stories → Confirm with its subject's consent, never
  // approved from a card.
  const canDecide = mode !== 'readonly' && reviewer && (waiting || photosOnly) && !(isStory && waiting);
  return {
    id: e.id,
    projectId: e.projectId,
    projectName: e.projectName,
    who: e.submittedByName,
    initials: initials(e.submittedByName),
    dateText: e.visitDateText,
    receivedText: e.receivedText,
    kindLabel: e.entryTypeLabel,
    entryType: e.entryType,
    status: e.status,
    statusLabel: photosOnly ? 'Approved, new photos to check' : (STATUS_LABELS[e.status] ?? e.status),
    version: e.version,
    note: e.note,
    reviewComment: e.reviewComment,
    reviewedByName: e.reviewedByName,
    reviewedText: e.reviewedText,
    isExample: e.isExample,
    // DECISIONS §160: valueText carries the sign ("−6", "+6" on an adjustment); removed
    // marks a field worker's minus number on an indicator that allows removals.
    numbers: e.metrics.map((m) => ({ value: m.value, valueText: m.valueText ?? String(m.value), label: m.label, unit: m.unit, removed: Boolean(m.removed), total: totals?.get(m.metricId) ?? null })),
    isAdjustment: Boolean(e.isAdjustment),
    photos: e.photos.map((ph, i) => cardPhoto(ph, i + 1, { names, timeZone })),
    photosOnly,
    own,
    ownAllowed,
    hasConflict: e.hasOpenConflict,
    isStory,
    mode,
    reviewer,
    // What the card offers this person.
    canApprove: canDecide && (!own || ownAllowed) && !e.hasOpenConflict,
    canSendBack: mode !== 'readonly' && reviewer && waiting,
    canConsent: names && canDecide,
    consentChoices: names ? choices : [],
    href: `/admin/entries/${e.id}`,
  };
}

/**
 * Cards for a page of baseSelect rows. Consent pickers are read once per distinct
 * project and linked-consent set (memo), not once per card.
 */
async function cardsFor(rows, { user, mode }) {
  const names = can(user, 'consent.manage');
  const decorated = await decorateAll(db, rows, { consentDetails: names });
  const memo = new Map();
  const choicesFor = (e) => {
    if (!names) return [];
    const include = e.photos.flatMap((ph) => ph.consents.map((c) => c.id)).sort();
    const key = `${e.projectId}:${include.join(',')}`;
    if (!memo.has(key)) memo.set(key, photoConsentChoices(e.projectId, { include }));
    return memo.get(key);
  };
  const timeZone = names ? await staffTimeZoneSetting() : undefined;
  const totals = await cardTotals(decorated);
  const out = [];
  for (const e of decorated) out.push(toCard(e, { user, mode, choices: await choicesFor(e), timeZone, totals: totals.get(e.id) }));
  return out;
}

/** field_reports of one filter, live projects only, optionally one project. */
function filtered(status, projectId) {
  return db('field_reports as fr').modify((q) => {
    q.whereRaw(WHERE[status]);
    q.whereRaw(LIVE_ENTRY_SQL);
    if (projectId) q.where('fr.project_id', projectId);
  });
}

/**
 * The To review tab: one page of cards for a filter, the project filter's choices and
 * the tab counts. Route: GET /admin/projects/review (entries.view; the cards carry
 * controls only for entries.review). Reads only.
 * @param {unknown} query { status, project, page }
 * @param {{user: object}} opts
 */
export async function listReviewCards(query = {}, { user } = {}) {
  const f = reviewQuerySchema.parse(query ?? {});
  const { n } = await filtered(f.status, f.project).count({ n: '*' }).first();
  const total = Number(n);
  const pages = Math.max(1, Math.ceil(total / REVIEW_PAGE_SIZE));
  // A page past the end (after decisions emptied it) shows the last page instead.
  const page = Math.min(f.page, pages);
  // Waiting: newest arrival first. The other filters: most recently decided first.
  const rows = await baseSelect(filtered(f.status, f.project))
    .orderByRaw(f.status === 'waiting' ? 'fr.received_at desc, fr.id' : 'fr.reviewed_at desc nulls last, fr.received_at desc, fr.id')
    .limit(REVIEW_PAGE_SIZE)
    .offset((page - 1) * REVIEW_PAGE_SIZE);
  const [cards, projectChoices, counts] = await Promise.all([
    cardsFor(rows, { user, mode: f.status === 'waiting' ? 'waiting' : 'readonly' }),
    // The project filter's choices: live projects that have any field entry.
    db('projects as p')
      .whereRaw(liveProjectSql('p'))
      .whereExists(db('field_reports as fr').whereRaw('fr.project_id = p.id').select(db.raw('1')))
      .orderByRaw('lower(p.name), p.id')
      .select('p.id', 'p.name'),
    countsForTabs(),
  ]);
  return { filters: { ...f, page }, cards, total, pages, projectChoices, counts };
}

/**
 * A project's Entries section: its waiting cards (newest first, at most `limit`) and
 * how many entries wait, were sent back and are approved.
 * @param {number} projectId
 * @param {{user: object, limit?: number}} opts
 */
export async function reviewCardsForProject(projectId, { user, limit = 10, readonly = false } = {}) {
  const pid = Number(projectId);
  const rows = await baseSelect(filtered('waiting', pid)).orderByRaw('fr.received_at desc, fr.id').limit(limit);
  const [cards, counts] = await Promise.all([cardsFor(rows, { user, mode: readonly ? 'readonly' : 'waiting' }), countsByProject([pid])]);
  return { cards, counts: counts.get(pid) ?? { entries: 0, stories: 0, approved: 0, sentBack: 0 } };
}

/**
 * The entry page's card (mode "detail"): the same controls, posting back to the entry.
 * Called by GET /admin/entries/:id (routes/admin/entries.js renderShow).
 * Like cardsFor, it passes the staff time zone to toCard, so the labels of the consents
 * already linked to a photo show the same day as the picker's choices
 * (photoConsentChoices), not a UTC day (FP-2: before 11:00 in Honiara the UTC day is
 * the day before).
 * @param {object} entry getEntry() result (decorated)
 * @param {{user: object}} opts
 */
export async function cardForEntry(entry, { user }) {
  const names = can(user, 'consent.manage');
  const include = entry.photos.flatMap((ph) => ph.consents.map((c) => c.id));
  const choices = names ? await photoConsentChoices(entry.projectId, { include }) : [];
  const timeZone = names ? await staffTimeZoneSetting() : undefined;
  const totals = await cardTotals([entry]);
  // R18: an entry of a project in Recently deleted is read-only until it is restored.
  return toCard(entry, { user, mode: entry.projectDeleted ? 'readonly' : 'detail', choices, timeZone, totals: totals.get(entry.id) });
}

/**
 * Waiting entries and field stories per project, plus approved and sent-back entries
 * (All projects' "Waiting" column and a project's Entries section links).
 * Unlike the tab counts, these do not apply LIVE_ENTRY_SQL: callers ask for projects
 * they are showing, and a deleted project's page shows its own entries read-only.
 * @param {number[]} [projectIds] all projects when omitted
 * @returns {Promise<Map<number, {entries: number, stories: number, approved: number, sentBack: number}>>}
 */
export async function countsByProject(projectIds) {
  const rows = await db('field_reports as fr')
    .modify((q) => {
      if (projectIds) q.whereIn('fr.project_id', projectIds.map(Number));
    })
    .groupBy('fr.project_id')
    .select(
      'fr.project_id',
      db.raw(`(count(*) filter (where ${ENTRIES_TO_REVIEW_SQL}))::int as entries`),
      db.raw(`(count(*) filter (where ${STORIES_TO_CONFIRM_SQL}))::int as stories`),
      db.raw(`(count(*) filter (where ${APPROVED_SQL}))::int as approved`),
      db.raw(`(count(*) filter (where ${SENT_BACK_SQL}))::int as sent_back`),
    );
  return new Map(rows.map((r) => [Number(r.project_id), { entries: r.entries, stories: r.stories, approved: r.approved, sentBack: r.sent_back }]));
}

/** The To review and Stories tab counts (the same predicates as the sidebar badge). */
export async function countsForTabs() {
  const { rows } = await db.raw(
    `select (select count(*)::int from field_reports fr where ${ENTRIES_TO_REVIEW_SQL} and ${LIVE_ENTRY_SQL}) as entries,
            (select count(*)::int from field_reports fr where ${STORIES_TO_CONFIRM_SQL} and ${LIVE_ENTRY_SQL}) as stories`,
  );
  return { entries: rows[0].entries, stories: rows[0].stories };
}

/**
 * The Projects badge for one person (overnight decision: entries waiting for review +
 * field stories waiting for consent). Viewers can't act, so they get 0.
 * @param {object} user
 */
export async function projectsAttention(user) {
  const c = await countsForTabs();
  const entries = can(user, 'entries.review') ? c.entries : 0;
  const stories = can(user, 'consent.manage') ? c.stories : 0;
  return { entries, stories, total: entries + stories };
}

// ---------------------------------------------------------------------------------
// The card's form

// Form field names carry the photo id: website-<uuid>, people-<uuid>, consent-<uuid>,
// photo-<uuid>. Anything else in the body is ignored (except checkin-<id>).
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const FIELD = new RegExp(`^(website|people|consent|photo)-(${UUID})$`);

/**
 * The card's flat form → decisionSchema input. Names: website-<photo> = ok | no,
 * people-<photo> = no | yes, consent-<photo> = a consent id (or empty / "__new"),
 * checkin-<id> = this | other (the entry page's "which entry completes it"), and the
 * older photo-<photo> = approve | internal. Values are validated by the service.
 * @param {object} body
 */
export function parseReviewForm(body = {}) {
  const photoDecisions = {};
  const photoPeople = {};
  const photoConsents = {};
  const checkinChoices = {};
  for (const [k, raw] of Object.entries(body ?? {})) {
    // A repeated name (a radio and a hidden fallback) keeps the last value posted.
    const v = Array.isArray(raw) ? raw.at(-1) : raw;
    const m = FIELD.exec(k);
    if (m) {
      const id = m[2].toLowerCase();
      if (m[1] === 'website') photoDecisions[id] = v === 'ok' ? 'approve' : v === 'no' ? 'internal' : v;
      else if (m[1] === 'photo') photoDecisions[id] = v;
      else if (m[1] === 'people') photoPeople[id] = v === 'no' ? 'none' : v;
      else if (m[1] === 'consent' && v && v !== '__new') photoConsents[id] = v;
      continue;
    }
    const c = /^checkin-(\d{1,16})$/.exec(k);
    if (c) checkinChoices[c[1]] = v;
  }
  // A photo kept off the website, or with nobody in it, needs no consent.
  for (const id of Object.keys(photoConsents)) if (photoDecisions[id] === 'internal' || photoPeople[id] === 'none') delete photoConsents[id];
  return { expectedVersion: body?.expectedVersion, photoDecisions, photoPeople, photoConsents, checkinChoices };
}

/**
 * Approve from a card: a waiting or sent-back entry is approved with its photo
 * decisions; an approved entry with new photos gets only those photos decided.
 * Called by the card's POST in routes/admin/projects-review.js (entries.review). The
 * status read here is only to pick the path: approveEntry and reviewPendingPhotos lock
 * the row and check everything again (own entry, version, open conflict, deleted
 * project). 404 for a bad id, 409 for a waiting story or an entry already decided.
 * @param {string} reportId
 * @param {ReturnType<typeof parseReviewForm>} form
 * @param {{req?: object, user?: object}} opts
 */
export async function reviewEntry(reportId, form, opts = {}) {
  const rid = z.guid().safeParse(reportId);
  if (!rid.success) throw new HttpError(404, 'not_found', 'That field entry was not found.');
  const row = await db('field_reports').where({ id: rid.data.toLowerCase() }).first('status', 'entry_type');
  if (!row) throw new HttpError(404, 'not_found', 'That field entry was not found.');
  if (row.status === 'pending_review' || row.status === 'needs_changes') {
    if (row.entry_type === 'story') {
      throw new HttpError(409, 'story_needs_consent', 'A story from Rise OnTheGo is confirmed on the Stories tab, with the consent of the person it is about.');
    }
    return { kind: 'approved', ...(await approveEntry(rid.data, form, opts)) };
  }
  if (row.status === 'approved') {
    // Only photos that arrived after the approval are still to decide here.
    const pending = await db('media').where({ report_id: rid.data.toLowerCase(), kind: 'field_photo', review_status: 'pending' }).whereNull('deleted_at').first('id');
    if (pending) return { kind: 'photos', ...(await reviewPendingPhotos(rid.data, form, opts)) };
  }
  throw new HttpError(409, 'already_decided', `This entry was already ${String(STATUS_LABELS[row.status] ?? row.status).toLowerCase()}. Reload the page to see it.`);
}

// ---------------------------------------------------------------------------------
// A field story waiting for consent (Stories → Confirm)

/**
 * Everything the confirm page shows for one field story: the entry, its photos as
 * card photos, the story consents of its project (this entry's first) and the
 * starting title and text. 404 unless it is a story entry waiting or sent back with
 * no story yet. Called by GET /admin/projects/stories/confirm/:id
 * (routes/admin/projects-stories.js). The subject's first name (aboutName) and the
 * consent choices are given only to consent.manage.
 * @param {string} reportId
 * @param {{user: object}} opts
 */
export async function fieldStoryToConfirm(reportId, { user } = {}) {
  const rid = z.guid().safeParse(reportId);
  if (!rid.success) throw new HttpError(404, 'not_found', 'That story was not found.');
  const row = await baseSelect(db('field_reports as fr').where('fr.id', rid.data.toLowerCase())).first();
  if (!row || row.entry_type !== 'story' || !['pending_review', 'needs_changes'].includes(row.status)) {
    throw new HttpError(404, 'not_found', 'That story is not waiting for consent.');
  }
  // R18: a story entry of a project in Recently deleted waits until the project is restored.
  if (row.project_deleted_at) throw new HttpError(404, 'not_found', 'That story is not waiting for consent: its project is in Recently deleted.');
  if (await db('stories').where({ report_id: row.id }).first('id')) throw new HttpError(404, 'not_found', 'That story was already confirmed.');
  const [card] = await cardsFor([row], { user, mode: 'detail' });
  // The confirm page decides the photo itself (the card refuses story entries).
  const names = can(user, 'consent.manage');
  Object.assign(card, { canApprove: false, canConsent: names && can(user, 'entries.review') });
  const consentOptions = names ? await storyConsentOptions(row.project_id, { reportId: row.id }) : [];
  const timeZone = await staffTimeZoneSetting();
  return {
    report: {
      id: row.id,
      version: row.version,
      status: row.status,
      projectId: row.project_id,
      projectName: row.project_name,
      sentBy: row.submitted_by_name ?? 'Unknown',
      own: row.submitted_by === user?.id,
      ownAllowed: row.submitted_by === user?.id && mayApproveOwn(user),
      visitDateText: card.dateText,
      receivedText: card.receivedText,
      aboutName: names ? (row.about_name ?? null) : null,
      note: row.note ?? '',
      reviewComment: row.review_comment,
      hasConflict: row.has_open_conflict,
      isExample: Boolean(row.is_example || row.project_is_example),
    },
    card,
    consentOptions: consentOptions.map((c) => ({
      id: c.id,
      label: consentChoiceLabel(c, { timeZone }),
      fromThisEntry: c.fromThisEntry,
    })),
    defaults: { title: `Story from ${row.project_name}`.slice(0, 120), body: shortenForStory(row.note).body },
  };
}
