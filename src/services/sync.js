// Field sync (§10.7, §11.2): what a phone downloads (bootstrap) and how the posts,
// revisions and photos it queued offline are accepted.
//
// Who calls it: routes/api/field.js, the HTTP layer of /api/field, and nothing else
// writes field posts. The field app (public/field/sync.js) sends its outbox in a fixed
// order: consents first (services/consent.js recordConsents), then posts and revisions,
// then photos, then pulls the bootstrap again. services/reports.js reuses
// currentSnapshot for staff edits and the entry page. In the "§" references here,
// §10-§11 are the spec's field app and sync chapters; "DECISIONS §N" (or a bare §98,
// §12) is docs/DECISIONS.md, whose §12 lists the sync protocol choices one by one.
//
// The contract with the phone is "nothing is deleted until the server confirms it
// arrived" (§10.6). Every write is therefore keyed by an id the phone made and is safe
// to repeat: a retry after a lost response gets the same 2xx and changes nothing; the
// same id from someone else gets 409 (and so does a photo id sent again with other
// bytes), and the phone keeps its copy and asks for help (§10.7 step 7) instead of
// losing it. A post or revision id sent again by the same person is acknowledged as a
// duplicate without comparing the content: ids are random UUIDs made once per post,
// so only the same post ever reuses one.
//
// Repeats are recognised BEFORE the business checks (assignment, check-in rules,
// numbers); only the zod schema parse runs first. A post that arrived but whose
// response was lost must still be acknowledged on retry even if, meanwhile, the worker
// was taken off the project or a check-in was skipped; otherwise the phone would hold
// an error for a post SRCA already has. INSERT … ON CONFLICT DO NOTHING then settles
// real races (ten copies sent at once, §21.1 #1) inside the database (createReport says
// why the posts insert names no conflict target).
//
// Data-level access (§4): field accounts see and post only to projects they are
// assigned to; admins see and may post to every project (seesAllProjects, DECISIONS
// §98), but check-ins stay the field team's work (onFieldTeam). Posts, revisions and
// photos must be their own. Drafts and projects in Recently deleted leave the phone
// (LIVE_PROJECT_SQL, D8).
//
// Nothing a phone sends reaches the public site by itself: every post and revision
// lands as pending_review and every photo as review_status 'pending', and only a
// reviewer's decision (an admin, entries.review) in Projects → To review
// (services/review.js, services/reports.js) makes them count. "Editor" in the older
// comments below means that reviewer.
//
// Tables written: field_reports (one row per post), field_report_checkins (which
// check-ins a post covers), field_metric_values (its numbers), field_report_revisions
// (Fix and resend history and conflicts), media (field photos, through
// services/media.js insertMedia), media_consents (through insertMedia),
// consent_records.report_id (linkConsentsToReport), user_preferences (setFieldPrefs).
// Tables read besides those: projects, project_assignments, checkins,
// project_checkin_rules, project_checkin_rule_metrics, project_indicators,
// metric_definitions, business_profiles and their versions, project_versions,
// v_checkins, v_project_latest_photo, users and audit_log (to forgive changes an
// offline phone could not know about).

import { createHash } from 'node:crypto';
import { z } from 'zod';
import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { assertOwnConsents, linkConsentsToReport } from './consent.js';
import { LIMITS, getMediaInfo, insertMedia, sha256Hex, validateUpload } from './media.js';
import { assertUploadReserved, lockUploads } from './field-quota.js';
// One definition of "the numbers a check-in asks for" (entry-type defaults plus its
// own, §5.2) for the admin's requirement lines, the bootstrap and the check below.
import { ENTRY_TYPES, ENTRY_TYPE_DEFAULT_METRIC_KEYS, checkinFormOf, checkinFormSql, defaultMetricIds, metricCatalog, requiredMetricIds } from './checkins.js';
import { progressFor } from './progress.js';
import { mapTilesForClient } from './location.js';
import { hasRole } from '../middleware/roles.js';
// D8: a draft or deleted project leaves the field app (bootstrap and posts); the photos
// of a post accepted before still arrive (storeFieldPhoto, field decision 13).
import { LIVE_PROJECT_SQL } from './project-state.js';
// R22 (F9): one rule for "late" (before today on the staff clock).
import { dueState } from './due-state.js';
// The preferences service (MASTER_PLAN §3.8) owns user_preferences, the field app's
// language and text size included (defaults en/normal, last write wins on changedAt).
import { FIELD_LANGUAGES, TEXT_SIZES, getPreferences, setFieldPreferences } from './preferences.js';

/**
 * Brief §2.11: the field app's photo size, quality, Wi-Fi default and To do window are
 * fixed in code (no longer on the Settings screen). The bootstrap still sends them,
 * because shells installed before the redesign read them.
 */
export const FIELD_FIXED = Object.freeze({ photoMaxPx: 1600, photoQuality: 0.7, wifiOnlyDefault: false, upcomingDays: 14 });
/** field_reports.entry_type; check-in rules keep ENTRY_TYPES (four values). */
export const FIELD_ENTRY_TYPES = Object.freeze([...ENTRY_TYPES, 'photos']);
/**
 * The forms a post may name (brief §1.4). A post without `form` is an old shell's.
 * Field app 2.2.0 sends only 'entry' and 'story' (call 23: the Photos form is gone);
 * 'photos' stays accepted for the posts and revisions 2.0.x and 2.1.x phones still hold
 * in their outboxes, and is linked to check-ins as an Entry (autoLinkCheckin).
 */
export const FORMS = Object.freeze(['entry', 'photos', 'story']);
// The entry types each form may send (assertFormFits refuses any other pairing).
const FORM_TYPES = Object.freeze({ entry: ['visit', 'business_metrics', 'people_served'], photos: ['photos'], story: ['story'] });
/** Photos in one entry (DECISIONS-OVERNIGHT: raised from 30). */
export const MAX_PHOTOS = 60;
/**
 * Entries on the phone (orchestrator amendment I4): the worker's own waiting and
 * sent-back entries are never capped; their other entries and each project's approved
 * entries are, newest first, and the answer says when older ones were left out.
 */
export const ENTRIES_CAP = 50;
/** The project's photo strip: the cover, then the newest field photos of approved entries. */
const GALLERY_PER_PROJECT = 24;

/** History on the phone is pruned after 60 days (§10.6), so a full pull goes back as far. */
const REPORT_HISTORY_DAYS = 60;
/**
 * A `since` pull reaches this far behind the given time. updated_at is stamped when a
 * row changes, not when its transaction commits, so a review committing just after the
 * previous pull could carry a time before that pull's serverTime; the overlap re-sends
 * a few rows rather than miss one.
 */
const SINCE_OVERLAP_MS = 10 * 60 * 1000;
/** Bounds the status list in one bootstrap; a worker's own posts in 60 days stay far below. */
const MAX_REPORTS = 500;

// ---------------------------------------------------------------------------
// Input schemas (§11.2). z.object, not strictObject: the outbox stores extra keys in
// its payload (revisionOf, …) and a key the server doesn't use must not leave a post
// stuck on the phone with a 400. Unknown keys are dropped.
// ---------------------------------------------------------------------------

// A bigint primary key as JSON sends it: a positive whole number that JavaScript holds
// exactly.
const dbId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
/** numeric columns arrive as strings (db.js); JSON wants numbers. */
const num = (v) => (v == null ? null : Number(v));

/**
 * The latest calendar date anywhere on Earth right now (UTC+14). A visit can't be
 * later than that, whatever the phone's time zone; anything later is a wrong clock.
 */
function latestPossibleDate() {
  return new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// Where the post was saved. The phone always says what happened to the location
// (§10.5): captured with coordinates, or why not (no fix, permission denied, or the
// worker skipped it). The exact point is staff-only (gpsColumns); it never reaches a
// public view, page or API.
const gpsSchema = z
  .object({
    status: z.enum(['captured', 'unavailable', 'denied', 'skipped']),
    lat: z.number().min(-90).max(90).nullish(),
    lon: z.number().min(-180).max(180).nullish(),
    accuracy: z.number().min(0).max(1_000_000).nullish(),
  })
  .refine((g) => g.status !== 'captured' || (g.lat != null && g.lon != null), {
    path: ['lat'],
    message: 'A saved location needs a latitude and a longitude.',
  });

// {definitionId: value}. A null value is a number box left empty, the same as leaving
// it out (requirements then report it missing). A minus number is "Removed / lost"
// (DECISIONS §160): the shape allows it here, and validateMetrics accepts it only for an
// indicator that allows removals.
const metricsSchema = z
  .record(z.string().regex(/^[1-9]\d{0,14}$/, 'Number ids are whole numbers.'), z.number().finite().min(-1e12).max(1e12).nullable())
  .refine((m) => Object.keys(m).length <= 30, 'Too many numbers in one post.')
  .default({});

// The content fields a post and a revision share (a revision is a whole new copy of the
// post's content, not a patch).
const reportFields = {
  entryType: z.enum(FIELD_ENTRY_TYPES),
  visitDate: z.iso
    .date()
    .refine((d) => d >= '2000-01-01' && d <= latestPossibleDate(), 'The visit date is not a real date for a visit.'),
  // §5.2: 2000 characters; the app's Write sheet stops at 1000 (§10.3).
  note: z.string().max(2000).nullish(),
  checkinIds: z.array(dbId).max(30).default([]),
  metrics: metricsSchema,
  gps: gpsSchema,
  consentIds: z.array(z.uuid()).max(50).default([]),
  // Added to §11.2's payload: the ids of the photos that belong to this post. Photos
  // upload after their post (§10.7 step 5.3), so a check-in's photo requirement is
  // counted from what the post declares, not from what has arrived.
  photoIds: z.array(z.uuid()).max(MAX_PHOTOS).default([]),
  // Added to §11.2's payload: the serverTime of the bootstrap whose plan the phone
  // showed when the post was saved (see assertRequirementsMet). Optional, so posts
  // queued by an app version without it still go through.
  planAsOf: z.iso.datetime({ offset: true }).nullish(),
  appVersion: z.string().trim().min(1).max(40),
  // The redesigned app (2.0.0) says which form it sent: Entry, Photos or Story (brief
  // §1.4). Without it the post is an older shell's and takes the old path unchanged.
  form: z.enum(FORMS).optional(),
  // Field app 2.1.1: true when the worker took the check-in off the form with its ×
  // ("Not for Monthly update"), or a draft from the 1.0 app ticked its own check-ins.
  // Such a post is never linked automatically (autoLinkCheckin). Optional: posts from
  // older shells, and those still queued on phones, leave it out and link as before.
  noAutoLink: z.boolean().optional(),
  // "Who is it about?" on a Story: a first name, staff only (never public, never audited).
  aboutName: z
    .string()
    .trim()
    .max(60)
    .nullish()
    .transform((s) => s || null),
};

/** POST /api/field/reports */
export const reportSchema = z.object({
  id: z.uuid(),
  projectId: dbId,
  deviceCreatedAt: z.iso.datetime({ offset: true }),
  ...reportFields,
});

/** POST /api/field/reports/:id/revisions ("Fix and resend", §10.2). */
export const revisionSchema = z.object({
  revisionId: z.uuid(),
  baseVersion: z.number().int().min(1).max(1_000_000),
  // Optional echoes of the post they revise; they must agree with it when sent.
  id: z.uuid().optional(),
  projectId: dbId.optional(),
  deviceCreatedAt: z.iso.datetime({ offset: true }).optional(),
  ...reportFields,
  // A Fix made in the new app has no GPS of the original visit: left out, the stored
  // one stays.
  gps: gpsSchema.optional(),
});

/** The `meta` part of PUT /api/field/photos/:id. */
export const photoMetaSchema = z.object({
  reportId: z.uuid(),
  sha256: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'A SHA-256 is 64 hexadecimal characters.')
    .transform((s) => s.toLowerCase()),
  // Accepted but not stored: the stored size is read from the JPEG itself, so it
  // can't disagree with what a browser decodes.
  width: z.number().int().positive().max(20_000).optional(),
  height: z.number().int().positive().max(20_000).optional(),
  takenAt: z.iso.datetime({ offset: true }).nullish(),
  peopleInPhoto: z.enum(['none', 'yes', 'unknown']),
  keepInternal: z.boolean().default(false),
  consentIds: z.array(z.uuid()).max(30).default([]),
});

/** GET /api/field/bootstrap query. */
export const bootstrapQuerySchema = z.object({ since: z.iso.datetime({ offset: true }).optional() });

// ---------------------------------------------------------------------------
// Shared checks
// ---------------------------------------------------------------------------

/**
 * Admins see every project in the field app and may post to any of them (Julian,
 * 2026-12-02: "an admin should see all the projects when they open the field app").
 * Field staff see only the projects whose field team they are on (§4).
 */
export function seesAllProjects(user) {
  return hasRole(user, 'admin');
}

/**
 * Is the user on the project's field team (a project_assignments row)? An admin may post
 * to any project (seesAllProjects), but a project's check-ins are its team's work
 * (DECISIONS §98): an admin who is not on the team neither ticks nor automatically
 * covers one of them. createReport and createRevision use the answer to drop ticked
 * check-in ids and to skip autoLinkCheckin. Reads only; never throws.
 * @returns {Promise<boolean>}
 */
export async function onFieldTeam(conn, user, projectId) {
  return Boolean(await conn('project_assignments').where({ user_id: user.id, project_id: projectId }).first('project_id'));
}

/**
 * 403 `not_assigned` unless the user is on the project's field team (§4), or is an admin
 * and the project exists. An unknown project gets the same answer, so ids can't be
 * probed. A draft or deleted project (D8: not live) gets the same 403 `not_assigned`:
 * it left the phone with the next download, and the phone says the project was removed.
 * Called by createReport and createRevision; storeFieldPhoto deliberately does not
 * (see there).
 */
export async function assertAssigned(conn, user, projectId) {
  const row = seesAllProjects(user)
    ? await conn('projects as p').where('p.id', projectId).whereRaw(LIVE_PROJECT_SQL).first('p.id')
    : await conn('project_assignments as pa')
        .join('projects as p', 'p.id', 'pa.project_id')
        .where({ 'pa.user_id': user.id, 'pa.project_id': projectId })
        .whereRaw(LIVE_PROJECT_SQL)
        .first('pa.project_id');
  if (!row) throw new HttpError(403, 'not_assigned', 'You are not on the team for this project.');
}

/**
 * Check the numbers against their definitions. 422 `unknown_number` for an id that
 * isn't a metric, `below_zero` for a minus number on an indicator that does not allow
 * removals ("Removed / lost", DECISIONS §160; the same rule as the database trigger
 * field_metric_values_sign_rules: allows_removals, added up, not a percentage),
 * `invalid_number` for a fraction where whole numbers are counted or a percentage over
 * 100.
 * @param {Record<string, number|null>} metrics
 * @param {Awaited<ReturnType<typeof metricCatalog>>} catalog
 */
function validateMetrics(metrics, catalog) {
  // A null value is an empty box: nothing to check.
  const entries = Object.entries(metrics).filter(([, v]) => v !== null);
  // The catalogue holds retired metrics too, so an older phone's retired number is not
  // "unknown" here; whether the project may take it is assertNumbersOnProject's job.
  const unknown = entries.map(([k]) => Number(k)).filter((id) => !catalog.byId.has(id));
  if (unknown.length) throw new HttpError(422, 'unknown_number', 'One of the numbers is not one SRCA counts.', { metricIds: unknown });
  const belowZero = entries.map(([k, v]) => [catalog.byId.get(Number(k)), v]).filter(([def, v]) => v < 0 && !def.allowsRemovals);
  if (belowZero.length) {
    const [def] = belowZero[0];
    throw new HttpError(422, 'below_zero', `${def.label} cannot be below 0.`, { metrics: belowZero.map(([d]) => ({ metricId: d.id, label: d.label })) });
  }
  const invalid = [];
  for (const [k, value] of entries) {
    const def = catalog.byId.get(Number(k));
    // Same "is a percentage" rule as v_public_metrics (unit is free text).
    const isPercent = ['percent', '%'].includes(def.unit.trim().toLowerCase());
    if ((def.valueType === 'integer' && !Number.isInteger(value)) || (isPercent && value > 100)) {
      invalid.push({ metricId: def.id, label: def.label });
    }
  }
  if (invalid.length) throw new HttpError(422, 'invalid_number', 'One of the numbers is not valid.', { metrics: invalid });
}

/** A note counts only when it has something besides spaces. */
const hasText = (s) => typeof s === 'string' && s.trim().length > 0;

/**
 * §10.3 and §11.2 step 2: a post says something (a ticked check-in, a photo, a number
 * or a note), every ticked check-in belongs to the post's project, and every ticked
 * check-in has what it needs: enough declared photos, a note when a written report is
 * required, and a value for each number it asks for. Ticked check-ins may be in any
 * state: a phone that was offline for a week may tick one that has since been
 * submitted by a colleague or skipped, and §9.7 keeps both entries for an editor.
 * Throws 422 `empty_post`, `checkin_not_in_project` or `checkin_requirements_unmet`
 * (details list what each check-in is missing, for "Attendance check needs a number").
 *
 * Returns the ticked ids that still exist. Editing or removing a rule, or pausing a
 * project, deletes upcoming check-ins nobody has reported on yet (§9.6 "changes apply
 * to future check-ins only"), so a phone that was offline meanwhile can hold a post
 * ticking an id that is gone. Refusing it would park the post on the phone for good
 * (a 4xx never fixes itself, §10.7 rule 7) and lose the visit, so the post is kept
 * without that link: the editor still sees the entry, and the plan's new check-in for
 * that date stays open. An id that exists on another project is still refused.
 *
 * For the same reason, the requirements checked are the ones the phone was shown. Past
 * check-ins keep theirs through an edit (an earlier version of the rule), but upcoming
 * ones, and a one-time check-in nobody has sent, follow the new plan, and a phone holds
 * them for up to field_upcoming_days, often offline. A post saved under the earlier
 * plan would otherwise be refused for good. So a check-in whose rule changed after the
 * plan the phone last downloaded (`planAsOf`, server time; `deviceCreatedAt` for older
 * app versions) and that already existed then keeps its link without the check; an
 * editor reviews every post anyway (§11.2 step 5). Both conditions come from the
 * database, so a made-up time can only reach check-ins whose rule really changed after
 * they were written.
 */
async function assertRequirementsMet(conn, projectId, p, catalog) {
  const metricsGiven = givenMetricIds(p);
  if (!p.checkinIds.length && !p.photoIds.length && !metricsGiven.size && !hasText(p.note)) {
    throw new HttpError(422, 'empty_post', 'Add a photo, a number or a note, or tick a check-in.');
  }
  const { ids, byId, changedSinceShown } = await checkinsOfProject(conn, projectId, p);
  // Distinct ids, so a photo listed twice counts once.
  const photoCount = new Set(p.photoIds).size;
  const unmet = [];
  for (const id of ids) {
    const r = byId.get(id);
    const missing = [];
    if (photoCount < r.photos_required) missing.push({ kind: 'photos', needed: r.photos_required, given: photoCount });
    if (r.report_required && !hasText(p.note)) missing.push({ kind: 'report' });
    for (const metricId of requiredMetricIds({ entryType: r.entry_type, metricIds: r.own_metric_ids.map(Number) }, catalog)) {
      if (!metricsGiven.has(metricId)) missing.push({ kind: 'number', metricId, label: catalog.byId.get(metricId)?.label });
    }
    if (missing.length && !changedSinceShown(r)) unmet.push({ checkinId: id, name: r.name, missing });
  }
  if (unmet.length) {
    throw new HttpError(422, 'checkin_requirements_unmet', 'A ticked check-in is missing something it needs.', { checkins: unmet });
  }
  return ids;
}

/** The metric ids the post actually gives a value for (empty boxes left out), as numbers. */
const givenMetricIds = (p) => new Set(Object.entries(p.metrics).filter(([, v]) => v !== null).map(([k]) => Number(k)));

/**
 * A photos update (field app 2.2.0, call 23: "at least text or at least an image"): an
 * Entry that gives photos and no number, the Photos form's replacement, or a Photos post
 * an older phone still sends. Like the Photos form it replaces, it is not held to the
 * project's required numbers, unless a check-in it is linked to asks for numbers
 * (photosUpdateWaives), and without a link it covers only a check-in that asks for no
 * number (autoLinkCheckin), so it never clears a numbers check-in with none.
 * @param {{form?: string, photoIds: string[], metrics: object}} p
 */
const isPhotosUpdate = (p) => (p.form === 'entry' || p.form === 'photos') && new Set(p.photoIds).size > 0 && givenMetricIds(p).size === 0;

/** Rule entry types whose check-ins ask for no number unless the rule adds its own (checkins.js). */
const NUMBERLESS_TYPES = Object.freeze(Object.keys(ENTRY_TYPE_DEFAULT_METRIC_KEYS).filter((k) => !ENTRY_TYPE_DEFAULT_METRIC_KEYS[k].length));

/**
 * Whether a photos update is spared the project's required numbers (assertIndicatorsMet):
 * none of the check-ins it is linked to (the ones it ticks, and on a Fix the ones the
 * entry keeps) asks for a number. The phone does the same (form-rules.js entryProblems).
 * @param {number[]} [storedIds] a Fix: the check-ins the entry is linked to already
 */
async function photosUpdateWaives(conn, p, ticked, catalog, storedIds = []) {
  if (!isPhotosUpdate(p)) return false;
  const asks = (r) => requiredMetricIds({ entryType: r.entry_type, metricIds: (r.own_metric_ids ?? []).map(Number) }, catalog).length > 0;
  // A check-in whose rule changed after the plan the phone showed (its numbers, say) is
  // judged as the phone showed it: it does not make the phone's photos update wrong.
  if (ticked.ids.some((id) => asks(ticked.byId.get(id)) && !ticked.changedSinceShown?.(ticked.byId.get(id)))) return false;
  if (!storedIds.length) return true;
  const stored = await conn('checkins as c')
    .join('project_checkin_rules as r', 'r.id', 'c.rule_id')
    .whereIn('c.id', storedIds)
    .select('r.entry_type', conn.raw('array(select m.metric_definition_id from project_checkin_rule_metrics m where m.rule_id = r.id) as own_metric_ids'));
  return !stored.some(asks);
}

/**
 * The half of assertRequirementsMet both paths share: drop ticked ids that vanished
 * (kept post, see above), 422 `checkin_not_in_project` for one on another project.
 * `vanished`: the ticked ids that no longer exist (dropped, see above).
 * @returns {Promise<{ids: number[], byId: Map<number, object>, vanished: number[], changedSinceShown: (r: object) => boolean}>}
 */
async function checkinsOfProject(conn, projectId, p) {
  const ticked = [...new Set(p.checkinIds)];
  // The moment the phone's plan dates from: the bootstrap's serverTime when the app
  // sent it, else the phone's own save time (older shells). NaN when neither parses,
  // and then nothing is forgiven.
  const shownMs = Date.parse(p.planAsOf ?? p.deviceCreatedAt ?? '');
  // The check-in already existed when the phone downloaded its plan, and its rule was
  // edited after that: the phone showed the earlier requirements.
  const changedSinceShown = (r) =>
    Number.isFinite(shownMs) && r.checkin_created_at.getTime() <= shownMs && r.rule_updated_at.getTime() > shownMs;
  if (!ticked.length) return { ids: [], byId: new Map(), vanished: [], changedSinceShown };
  const rows = await conn('checkins as c')
    .join('project_checkin_rules as r', 'r.id', 'c.rule_id')
    .whereIn('c.id', ticked)
    .select(
      'c.id',
      'c.rule_id',
      'r.project_id',
      'r.name',
      'r.entry_type',
      'r.photos_required',
      'r.report_required',
      'c.created_at as checkin_created_at',
      'r.updated_at as rule_updated_at',
      conn.raw('array(select m.metric_definition_id from project_checkin_rule_metrics m where m.rule_id = r.id order by 1) as own_metric_ids'),
    );
  const byId = new Map(rows.map((r) => [r.id, r]));
  // Kept in the order the phone sent them; ids with no row (vanished) are dropped.
  const ids = ticked.filter((id) => byId.has(id));
  // A check-in of another project is never silently dropped: it means a broken or
  // hand-made client, so the post is refused.
  const foreign = ids.filter((id) => byId.get(id).project_id !== projectId);
  if (foreign.length) {
    throw new HttpError(422, 'checkin_not_in_project', 'A ticked check-in is not part of this project.', { checkinIds: foreign });
  }
  return { ids, byId, vanished: ticked.filter((id) => !byId.has(id)), changedSinceShown };
}

/**
 * The new app's forms (brief §1.4), checked before anything else so a post that mixes
 * them is refused whatever its project: 422 `form_mismatch` (a Photos post with numbers
 * or a note, a Story with numbers or more than one photo, "Who is it about?" outside a
 * Story, an entry type the form does not send, a `photos` entry without a form),
 * `photos_needed` (a Photos post without photos), `story_text_needed`, `empty_post` (an
 * Entry with no number, note or photo). The phone checks each of these offline first.
 */
function assertFormFits(p) {
  const mismatch = (message) => new HttpError(422, 'form_mismatch', message);
  if (p.entryType === 'photos' && !p.form) throw mismatch('Photos entries come from the Photos form.');
  if (p.aboutName && p.entryType !== 'story') throw mismatch('"Who is it about?" is only for a story.');
  if (!p.form) return;
  if (!FORM_TYPES[p.form].includes(p.entryType)) throw mismatch('This kind of entry does not match its form.');
  const numbers = givenMetricIds(p).size;
  const photos = new Set(p.photoIds).size;
  if (p.form === 'photos') {
    if (numbers || hasText(p.note)) throw mismatch('A Photos entry has only a date and photos.');
    if (!photos) throw new HttpError(422, 'photos_needed', 'Add at least one photo.');
  } else if (p.form === 'story') {
    if (numbers) throw mismatch('A story has no numbers.');
    if (photos > 1) throw mismatch('A story has one photo at most.');
    if (!hasText(p.note)) throw new HttpError(422, 'story_text_needed', 'Write the story.');
  } else if (!numbers && !hasText(p.note) && !photos) {
    throw new HttpError(422, 'empty_post', 'Add a number, a note or a photo.');
  }
}

/**
 * Per-check-in indicators (2026-12-03): the indicators the post's check-ins ask for,
 * or null for all of the project's. A check-in with its own list
 * (project_checkin_rule_metrics) asks for only those; one without a list asks for all.
 * So the scope is null when no check-in is ticked, or when any ticked one has no list.
 * The phone does the same (public/field/form-rules.js narrowToCheckins).
 * @param {{ids: number[], byId: Map<number, object>}|null} ticked
 * @returns {Set<number>|null}
 */
function checkinIndicatorScope(ticked, catalog) {
  if (!ticked?.ids?.length) return null;
  const rules = ticked.ids.map((id) => ticked.byId.get(id) ?? {});
  if (rules.some((r) => !(r.own_metric_ids ?? []).length)) return null;
  // An older plan's entry type adds its own numbers (people served …) to the list.
  return new Set(rules.flatMap((r) => requiredMetricIds({ entryType: r.entry_type, metricIds: r.own_metric_ids.map(Number) }, catalog).map(Number)));
}

/**
 * Brief §1.4: every required indicator of the project has a value (checked on the phone
 * and again here). Like the check-in leniency above, an indicator added or made required
 * after the plan the phone showed (planAsOf, else deviceCreatedAt) is forgiven, so an
 * offline phone is never stuck with a permanent 422. Retired indicators never count.
 * 422 `indicators_missing` { metrics: [{ metricId, label }] }.
 *
 * Only for a post that covers a check-in (DECISIONS §162, Julian 2026-12-04: "extra
 * entries shouldn't have anything required, everything is optional"). An extra entry,
 * one that ticks no check-in (and on a Fix, whose entry covers none), is held to
 * nothing here; assertFormFits still asks it for a number, a note or a photo
 * (`empty_post`). An older phone's unlinked post is still linked to a due check-in
 * afterwards, but only to one whose required numbers it gives (autoLinkCheckin).
 */
async function assertIndicatorsMet(conn, projectId, p, catalog, ticked = null) {
  if (!ticked?.ids?.length) return;
  // A ticked check-in whose rule changed after the plan the phone showed (planAsOf, else
  // deviceCreatedAt): its list of indicators may have changed too, so the phone asked
  // for another set. Like assertRequirementsMet, the post is kept rather than left on
  // the phone with a 422 it can never fix (review M1, 2026-12-03).
  if (ticked?.changedSinceShown && ticked.ids.some((id) => ticked.changedSinceShown(ticked.byId.get(id)))) return;
  const scope = checkinIndicatorScope(ticked, catalog);
  const rows = await conn('project_indicators as pi')
    .join('metric_definitions as md', 'md.id', 'pi.metric_definition_id')
    .where({ 'pi.project_id': projectId, 'pi.required': true })
    .whereNull('md.retired_at')
    .orderBy([{ column: 'pi.sort_order' }, { column: 'pi.metric_definition_id' }])
    .select('pi.metric_definition_id as metric_id', 'pi.updated_at', 'pi.created_at');
  const shownMs = Date.parse(p.planAsOf ?? p.deviceCreatedAt ?? '');
  const given = givenMetricIds(p);
  const missing = rows
    .filter((r) => !scope || scope.has(Number(r.metric_id)))
    .filter((r) => !given.has(Number(r.metric_id)))
    // Forgiven: the indicator row changed after the plan the phone showed (any change
    // counts, a new sort order included, which errs on the side of keeping the post).
    .filter((r) => !(Number.isFinite(shownMs) && (r.updated_at ?? r.created_at).getTime() > shownMs))
    .map((r) => ({ metricId: Number(r.metric_id), label: catalog.byId.get(Number(r.metric_id))?.label ?? null }));
  if (missing.length) {
    throw new HttpError(422, 'indicators_missing', 'Fill in every number marked as needed.', { metrics: missing });
  }
}

/**
 * Final sweep FP-6: the numbers of a new-app post must be ones its project counts, or
 * the post could add a value to any indicator in the catalogue, and an approved one
 * moves the public org-wide figures (v_public_metrics pools every project). Allowed:
 * the project's indicators (retired ones included: an older phone may still show one);
 * the numbers of the ticked check-ins (the Entry form adds those, screens-forms.js); on
 * a Fix, the numbers the entry already holds (the form keeps them). Like the other
 * checks, an indicator taken off the project after the plan the phone showed (planAsOf,
 * else deviceCreatedAt) is forgiven, so an offline phone is never stuck with a 422.
 * For the same reason, so is a number a ticked check-in asked for in that plan when the
 * check-in has vanished since (removed, or its project paused) or its rule changed
 * since (another type, other numbers): see numbersAskedWhenShown. A number none of
 * those asked for is still refused.
 * 422 `indicator_not_on_project` { metricIds }.
 * @param {{ticked: {ids: number[], byId: Map<number, object>, vanished: number[], changedSinceShown: (r: object) => boolean}, reportId?: string}} ctx
 */
async function assertNumbersOnProject(conn, projectId, p, catalog, { ticked, reportId = null }) {
  const given = [...givenMetricIds(p)];
  if (!given.length) return;
  const shownMs = Date.parse(p.planAsOf ?? p.deviceCreatedAt ?? '');
  // Allowed, cheapest first: the project's indicators now, the ticked check-ins' numbers,
  // the entry's own on a Fix. Only what is left after that pays for the audit-log reads
  // (indicatorsRemovedSince, numbersAskedWhenShown).
  const allowed = new Set((await conn('project_indicators').where({ project_id: projectId }).pluck('metric_definition_id')).map(Number));
  for (const id of ticked.ids) {
    const r = ticked.byId.get(id);
    for (const m of requiredMetricIds({ entryType: r.entry_type, metricIds: r.own_metric_ids.map(Number) }, catalog)) allowed.add(Number(m));
  }
  if (reportId) {
    for (const m of await conn('field_metric_values').where({ report_id: reportId }).pluck('metric_definition_id')) allowed.add(Number(m));
  }
  let stray = given.filter((id) => !allowed.has(id));
  if (stray.length) {
    const removed = await indicatorsRemovedSince(conn, projectId, shownMs);
    stray = stray.filter((id) => !removed.has(id));
  }
  if (stray.length) {
    const asked = await numbersAskedWhenShown(conn, projectId, shownMs, catalog, ticked);
    stray = stray.filter((id) => !asked.has(id));
  }
  if (stray.length) {
    throw new HttpError(422, 'indicator_not_on_project', 'One of the numbers is not one this project counts.', { metricIds: stray });
  }
}

/**
 * The numbers the post's ticked check-ins asked for in the plan the phone showed
 * (shownMs: planAsOf, else deviceCreatedAt), for those that changed since: the Entry
 * form showed a box for each (screens-forms.js), and the phone may have been offline
 * while an admin removed the check-in, changed its type or paused the project.
 *   - A ticked check-in whose rule changed since (checkinsOfProject changedSinceShown):
 *     what its rule asked for then.
 *   - A ticked check-in that has vanished: its rule can no longer be told, so what any
 *     check-in in the project's plan then asked for.
 * "What a rule asked for then" is its entry type's numbers and its own, read from the
 * rule as it was before its first change since (services/checkins.js audits each
 * `checkin_rule.update` and `.delete` with the rule before it), else from the rule as
 * it is now, for a rule in the plan then with no audited change since. Only rules in
 * the plan then count: one added after it (its `checkin_rule.create` is audited, and
 * one still there says so itself) never does, and nor does one already out of the plan
 * by then (inactive, with no change since: an earlier version or a removed check-in).
 * A check-in only vanishes while its rule is in the plan (deleteProjectRule and
 * removeUnscheduledFuture take those nobody sent of an active rule), so a vanished one's
 * rule is one of these. Empty when nothing ticked changed, so the check stays as strict
 * as before for every other post.
 * @returns {Promise<Set<number>>}
 */
async function numbersAskedWhenShown(conn, projectId, shownMs, catalog, ticked) {
  const asked = new Set();
  if (!Number.isFinite(shownMs)) return asked;
  const changedRuleIds = ticked.ids.map((id) => ticked.byId.get(id)).filter((r) => ticked.changedSinceShown(r)).map((r) => String(r.rule_id));
  if (!changedRuleIds.length && !ticked.vanished.length) return asked;
  const shown = new Date(shownMs);
  const asksOf = (entryType, metricIds) => requiredMetricIds({ entryType, metricIds: (metricIds ?? []).map(Number) }, catalog).map(Number);
  // Every audited rule change of this project after the plan the phone showed, oldest
  // first. `before` (or `after` for a create) carries projectId, entryType and metricIds
  // as services/checkins.js wrote them. Capped at 500 rows: far more rule edits than any
  // project sees while one phone is offline.
  const audited = await conn('audit_log')
    .where({ entity_type: 'checkin_rule' })
    .whereIn('action', ['checkin_rule.create', 'checkin_rule.update', 'checkin_rule.delete', 'checkin_rule.delete_with_history'])
    .where('at', '>', shown)
    .whereRaw("coalesce(before, after)->>'projectId' = ?", [String(projectId)])
    .orderBy([{ column: 'at' }, { column: 'id' }])
    .limit(500)
    .select('action', 'entity_id', 'before');
  const rules = await conn('project_checkin_rules as r')
    .where('r.project_id', projectId)
    .select('r.id', 'r.entry_type', 'r.is_active', 'r.created_at', conn.raw('array(select m.metric_definition_id from project_checkin_rule_metrics m where m.rule_id = r.id) as own_metric_ids'));
  // Rules the plan then did not have: added since.
  const added = new Set([
    ...audited.filter((a) => a.action === 'checkin_rule.create').map((a) => String(a.entity_id)),
    ...rules.filter((r) => r.created_at > shown).map((r) => String(r.id)),
  ]);
  const byRule = new Map();
  // The first change since is the rule as the plan then had it (only an active rule
  // can be changed or removed, so it was in the plan).
  for (const a of audited) {
    const id = String(a.entity_id);
    if (a.action !== 'checkin_rule.create' && a.before && !added.has(id) && !byRule.has(id)) byRule.set(id, asksOf(a.before.entryType, a.before.metricIds));
  }
  if (ticked.vanished.length) {
    // In the plan then and still, unchanged since (rules never become active again).
    for (const r of rules) if (r.is_active && !added.has(String(r.id)) && !byRule.has(String(r.id))) byRule.set(String(r.id), asksOf(r.entry_type, r.own_metric_ids));
  }
  for (const ruleId of ticked.vanished.length ? [...byRule.keys()] : changedRuleIds) for (const m of byRule.get(ruleId) ?? []) asked.add(m);
  return asked;
}

/**
 * The indicators taken off a project after a moment, from the project page's saves
 * (services/projects.js audits the list before and after as `indicators`).
 * @returns {Promise<Set<number>>}
 */
async function indicatorsRemovedSince(conn, projectId, sinceMs) {
  if (!Number.isFinite(sinceMs)) return new Set();
  const rows = await conn('audit_log')
    .where({ entity_type: 'project', entity_id: String(projectId), action: 'project.update' })
    .where('at', '>', new Date(sinceMs))
    .orderBy('at', 'desc')
    .limit(100)
    .select('before', 'after');
  const removed = new Set();
  for (const r of rows) {
    const after = new Set((r.after?.indicators ?? []).map((i) => Number(i.metricId)));
    for (const i of r.before?.indicators ?? []) if (!after.has(Number(i.metricId))) removed.add(Number(i.metricId));
  }
  return removed;
}

/**
 * Final sweep FP-4: a new-app Fix lists every photo the entry keeps (photoIds), so one
 * the worker took off on the phone is taken off the entry here (soft-deleted, so staff
 * still find it under Data). Only photos the worker uploaded that still wait for review
 * and that the phone could know about (arrived before the plan it showed, planAsOf);
 * never an approved or rejected one, which staff have decided on. Not for posts without
 * a form: older shells send only their new photos.
 */
async function dropPhotosLeftOut(trx, reportId, user, p) {
  const shownMs = Date.parse(p.planAsOf ?? '');
  if (!p.form || !Number.isFinite(shownMs)) return;
  const kept = [...new Set(p.photoIds)];
  await trx('media')
    .where({ report_id: reportId, kind: 'field_photo', uploaded_by: user.id, review_status: 'pending' })
    .whereNull('deleted_at')
    .where('created_at', '<=', new Date(shownMs))
    .modify((qb) => {
      if (kept.length) qb.whereNotIn('id', kept);
    })
    .update({ deleted_at: trx.fn.now() });
}

/**
 * DECISIONS-OVERNIGHT "New Entry links itself to the due check-in", by form since a
 * project has check-ins of several types (Julian, 2026-12-02): a post sent without a
 * check-in id covers the project's earliest due or overdue check-in of its own form
 * (an Entry covers Entry check-ins, which are visits, people served and business
 * numbers; Photos covers Photos; a Story covers Story; services/checkins.js
 * checkinFormOf) at or before its visit date that nothing covers yet, so To do clears.
 * Not for a post that says `noAutoLink` (field app 2.1.1: the worker tapped the form's
 * × to say it is not for its check-in, or a 1.0 draft ticked its own check-ins).
 * Field app 2.2.0 (FE §1.3 point 9): Photos check-ins are Entry check-ins that ask for
 * photos, and a Photos post an older phone still sends links as an Entry; and a post
 * covers only a check-in whose photos it gives (photos_required at most the photos it
 * declares), so a numbers-only Entry never quietly takes "Quarterly photos" ahead of
 * the monthly update; and a photos update (photos and no number: a photo-only Entry,
 * or an older phone's Photos post, `photosOnly`) covers only a check-in that asks for
 * no number, as the Photos form only ever covered Photos check-ins, so it never clears
 * "Monthly business numbers" without a number. The phone's To do does the same
 * (todo.js localCoverage).
 * Runs inside the insert transaction; an advisory lock per project serialises
 * concurrent posts so two entries never take the same check-in. (`r.is_active or
 * c.due_date <= r.end_date` is v_checkins.is_tracked without its coverage clauses,
 * which `not exists` replaces.)
 * @param {'entry'|'photos'|'story'} form
 * @param {number} photoCount the photos the post declares
 * @param {boolean} [photosOnly] a photos update (isPhotosUpdate)
 * @returns {Promise<number|null>} the check-in linked
 */
async function autoLinkCheckin(trx, reportId, projectId, visitDate, form, photoCount, photosOnly = false, given = new Set(), catalog = null) {
  // A Photos post (older phones) is matched as an Entry; only a Story looks for Story
  // check-ins.
  const want = form === 'story' ? 'story' : 'entry';
  const numberless = NUMBERLESS_TYPES.map(() => '?').join(', ');
  // Two-key advisory lock (a fixed namespace, the project id), released when the
  // insert transaction ends: a second post to the same project waits here and then sees
  // the first one's link in the `not exists` below.
  await trx.raw('select pg_advisory_xact_lock(hashtext(?), ?)', ['srca-field-autolink', projectId]);
  // The query, line by line: the project's check-ins; only while the project is active;
  // not skipped; due by the visit date and by today (srca_today() is the staff day,
  // STAFF_TZ); tracked; of the post's form; asking for no more photos than the post
  // declares; for a photos update, of a numberless type with no numbers of its own; and
  // not yet covered by a waiting, sent-back or approved entry (rejected and withdrawn
  // ones free their check-ins). The earliest due wins.
  const candidates = (
    await trx.raw(
      `select c.id, r.entry_type,
              array(select m.metric_definition_id from project_checkin_rule_metrics m where m.rule_id = r.id) as own_metric_ids
         from checkins c
         join project_checkin_rules r on r.id = c.rule_id
         join projects p on p.id = r.project_id
        where r.project_id = ?
          and p.status = 'active'
          and c.skipped_at is null
          and c.due_date <= least(?::date, srca_today())
          and (r.is_active or c.due_date <= r.end_date)
          and (case when ${checkinFormSql('r')} = 'story' then 'story' else 'entry' end) = ?
          and r.photos_required <= ?
          and (not ?::boolean or (r.entry_type in (${numberless})
                                  and not exists (select 1 from project_checkin_rule_metrics rm where rm.rule_id = r.id)))
          and not exists (select 1 from field_report_checkins frc
                            join field_reports fr on fr.id = frc.report_id
                           where frc.checkin_id = c.id
                             and fr.status in ('pending_review', 'needs_changes', 'approved'))
        order by c.due_date, c.id
        limit 60`,
      [projectId, visitDate, want, photoCount, photosOnly, ...NUMBERLESS_TYPES],
    )
  ).rows;
  const row = await firstMetCheckin(trx, projectId, candidates, given, catalog, photosOnly);
  if (!row) return null;
  // ignore(): harmless if this post already has the link (a revision re-running it).
  await trx('field_report_checkins').insert({ report_id: reportId, checkin_id: row.id }).onConflict().ignore();
  return row.id;
}

/**
 * DECISIONS §162: the first of autoLinkCheckin's candidates (earliest first) whose
 * required numbers the post gives: the project's required indicators (not retired)
 * within the check-in's own list, or all of them for a check-in without one, as
 * assertIndicatorsMet holds a linked post. Since an extra entry is held to no number,
 * an unlinked post must never quietly clear a check-in without what it asks for. A
 * Story asks for no number, and a photos update takes the first (its candidates ask for
 * none). The phone's To do does the same (todo.js localCoverage).
 * @param {Array<{id: number, entry_type: string, own_metric_ids: number[]}>} candidates
 * @param {Set<number>} given the metric ids the post gives
 */
async function firstMetCheckin(conn, projectId, candidates, given, catalog, photosOnly = false) {
  if (!candidates.length) return null;
  // A photos update's candidates ask for no number (autoLinkCheckin's query), and a
  // linked photos update is spared the required ones (photosUpdateWaives).
  if (photosOnly) return candidates[0];
  const required = (
    await conn('project_indicators as pi')
      .join('metric_definitions as md', 'md.id', 'pi.metric_definition_id')
      .where({ 'pi.project_id': projectId, 'pi.required': true })
      .whereNull('md.retired_at')
      .pluck('pi.metric_definition_id')
  ).map(Number);
  for (const c of candidates) {
    if (c.entry_type === 'story') return c;
    const scope = checkinIndicatorScope({ ids: [c.id], byId: new Map([[c.id, c]]) }, catalog);
    if (required.every((id) => (scope && !scope.has(id)) || given.has(id))) return c;
  }
  return null;
}

/**
 * Whether a post's appVersion ("2.2.4", "2.3.0-beta") is at least `min` ([2, 2, 4]).
 * Anything that does not start with numbers (an older shell's "test") is not.
 */
export function fromVersion(appVersion, min) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(appVersion ?? ''));
  if (!m) return false;
  for (let i = 0; i < 3; i += 1) {
    const v = Number(m[i + 1]);
    if (v !== min[i]) return v > min[i];
  }
  return true;
}

/** The GPS columns of a fix (or of its absence). */
function gpsColumns(gps) {
  const captured = gps.status === 'captured';
  return {
    gps_status: gps.status,
    // Coordinates only with a fix (the field_reports_gps_matches_status check): a
    // phone that sends a stale position with status "denied" must not store it.
    gps_lat: captured ? gps.lat : null,
    gps_lon: captured ? gps.lon : null,
    gps_accuracy_m: captured ? (gps.accuracy ?? null) : null,
  };
}

/**
 * The columns a post's content sets (create and applied revision alike). A revision
 * without gps keeps the stored columns (they are left out).
 */
function contentColumns(p) {
  return {
    entry_type: p.entryType,
    visit_date: p.visitDate,
    note: hasText(p.note) ? p.note.trim() : null,
    about_name: p.entryType === 'story' ? (p.aboutName ?? null) : null,
    ...(p.gps ? gpsColumns(p.gps) : {}),
    client_app_version: p.appVersion,
  };
}

/**
 * Write a post's check-in links and numbers, replacing any that were there.
 * keepCheckins: a new-app Fix carries no check-in ids, so the links the entry already
 * has (ticked by an older app, or made by autoLinkCheckin) stay.
 */
async function writeLinks(trx, reportId, p, { replace = false, keepCheckins = false } = {}) {
  if (replace) {
    if (!keepCheckins) await trx('field_report_checkins').where({ report_id: reportId }).del();
    await trx('field_metric_values').where({ report_id: reportId }).del();
  }
  if (keepCheckins) {
    await writeMetrics(trx, reportId, p);
    return;
  }
  const checkinIds = [...new Set(p.checkinIds)];
  if (checkinIds.length) {
    await trx('field_report_checkins').insert(checkinIds.map((checkinId) => ({ report_id: reportId, checkin_id: checkinId })));
  }
  await writeMetrics(trx, reportId, p);
}

/** Insert the post's numbers (empty boxes left out) into field_metric_values. */
async function writeMetrics(trx, reportId, p) {
  const metrics = Object.entries(p.metrics).filter(([, v]) => v !== null);
  if (metrics.length) {
    await trx('field_metric_values').insert(metrics.map(([id, value]) => ({ report_id: reportId, metric_definition_id: Number(id), value })));
  }
}

/**
 * The immutable copy a revision keeps (§5.2 field_report_revisions.snapshot).
 * @param {object} p parsed post or revision
 * @param {{gps?: object, checkinIds?: number[]}} [stored] what the row keeps when the
 *   revision leaves it out (a new-app Fix has no GPS and no check-in ids)
 */
function snapshotOf(p, stored = {}) {
  const metrics = Object.fromEntries(Object.entries(p.metrics).filter(([, v]) => v !== null));
  const c = contentColumns(p);
  const gps = p.gps ? gpsColumns(p.gps) : null;
  return {
    entryType: p.entryType,
    visitDate: p.visitDate,
    note: c.note,
    checkinIds: stored.checkinIds ?? [...new Set(p.checkinIds)],
    metrics,
    gps: gps ? { status: gps.gps_status, lat: gps.gps_lat, lon: gps.gps_lon, accuracy: gps.gps_accuracy_m } : (stored.gps ?? null),
    consentIds: [...new Set(p.consentIds)],
    photoIds: [...new Set(p.photoIds)],
    appVersion: p.appVersion,
    ...(p.form ? { form: p.form } : {}),
    ...(c.about_name ? { aboutName: c.about_name } : {}),
  };
}

/**
 * The same snapshot, read from what is stored now. Used to keep the original post in
 * the history before a revision overwrites it, and reusable by staff edits (§9.7).
 * @param {import('knex').Knex|import('knex').Knex.Transaction} conn
 * @param {string} reportId
 */
export async function currentSnapshot(conn, reportId) {
  const r = await conn('field_reports').where({ id: reportId }).first();
  if (!r) return null;
  // One after another: inside a transaction they share a single connection, which
  // runs one query at a time anyway (pg deprecates queueing them concurrently).
  const checkinIds = await conn('field_report_checkins').where({ report_id: reportId }).orderBy('checkin_id').pluck('checkin_id');
  const metricRows = await conn('field_metric_values').where({ report_id: reportId }).orderBy('metric_definition_id').select('metric_definition_id', 'value');
  const consentIds = await conn('consent_records').where({ report_id: reportId }).orderBy('id').pluck('id');
  const photoIds = await conn('media').where({ report_id: reportId, kind: 'field_photo' }).orderBy('id').pluck('id');
  return {
    entryType: r.entry_type,
    visitDate: r.visit_date,
    note: r.note,
    checkinIds,
    metrics: Object.fromEntries(metricRows.map((m) => [String(m.metric_definition_id), Number(m.value)])),
    gps: { status: r.gps_status, lat: num(r.gps_lat), lon: num(r.gps_lon), accuracy: num(r.gps_accuracy_m) },
    consentIds,
    photoIds,
    appVersion: r.client_app_version,
    ...(r.about_name ? { aboutName: r.about_name } : {}),
  };
}

// ---------------------------------------------------------------------------
// POST /api/field/reports
// ---------------------------------------------------------------------------

/**
 * The answer to a post id SRCA already has: 200 `duplicate` with its current status when
 * the same person sent it (a retry after a lost response), 409 `id_conflict` otherwise.
 * The other person's status is never echoed, so ids can't be used to probe.
 */
function reportRepeat(row, user, id) {
  if (row.submitted_by === user.id) return { status: 200, body: { id, duplicate: true, status: row.status } };
  throw new HttpError(409, 'id_conflict', 'This post could not be sent. Contact support.');
}

/**
 * Accept a post (§11.2). New posts always wait for review (status pending_review,
 * step 5): nothing from a phone reaches the public site without an editor.
 *
 * Called by POST /api/field/reports (field.use: field staff and admins). Steps:
 *   1. schema parse (400 on a malformed body, through the error handler's ZodError);
 *   2. repeat check: an id already stored answers 200 duplicate or 409 (reportRepeat);
 *   3. form fit, assignment (403 not_assigned), the numbers against the catalogue;
 *   4. a new-app post (`form`) is checked against the project's indicators; an older
 *      shell's against the ticked check-ins' rules (assertRequirementsMet);
 *   5. every consent id named must be one this user recorded (422 consent_not_found);
 *   6. one transaction inserts the post, its check-in links and numbers, links a due
 *      check-in automatically when none was ticked, and points the consents at it.
 * Writes field_reports, field_report_checkins, field_metric_values and
 * consent_records.report_id. Not audited: arriving entries are the field worker's own
 * record, and the review that follows is audited.
 * @param {{id: number}} user
 * @param {unknown} input
 * @returns {Promise<{status: 200|201, body: object}>}
 */
export async function createReport(user, input) {
  const p = reportSchema.parse(input);
  // Repeats first, before any business check (see the file header).
  const existing = await db('field_reports').where({ id: p.id }).first('submitted_by', 'status');
  if (existing) return reportRepeat(existing, user, p.id);

  assertFormFits(p);
  await assertAssigned(db, user, p.projectId);
  // An admin posting to a project whose team they are not on links no check-in (§98).
  const onTeam = await onFieldTeam(db, user, p.projectId);
  if (!onTeam) p.checkinIds = [];
  const catalog = await metricCatalog();
  validateMetrics(p.metrics, catalog);
  // The new app's forms are checked against the project's indicators (brief §1.4), not
  // against check-in rules, which its Entry form no longer shows; old shells keep the
  // check-in requirement path unchanged.
  if (p.form) {
    const ticked = await checkinsOfProject(db, p.projectId, p);
    // Vanished check-in ids are dropped here, so the links written below are all real.
    p.checkinIds = ticked.ids;
    await assertNumbersOnProject(db, p.projectId, p, catalog, { ticked });
    // Only the Entry form is held to the required indicators; a photos update (photos,
    // no number) is spared unless a check-in it ticks asks for numbers.
    if (p.form === 'entry' && !(await photosUpdateWaives(db, p, ticked, catalog))) await assertIndicatorsMet(db, p.projectId, p, catalog, ticked);
  } else {
    p.checkinIds = await assertRequirementsMet(db, p.projectId, p, catalog);
  }
  await assertOwnConsents(db, user, p.consentIds);

  // The checks above ran outside the transaction (reads only). What can change between
  // them and the insert (a racing copy of the same post) is settled by ON CONFLICT
  // below; a plan edit in that gap is the same case as a phone that was offline.
  return db.transaction(async (trx) => {
    const inserted = await trx('field_reports')
      .insert({
        id: p.id,
        project_id: p.projectId,
        submitted_by: user.id,
        device_created_at: p.deviceCreatedAt,
        status: 'pending_review',
        ...contentColumns(p),
      })
      // No conflict target on purpose: field_reports also has UNIQUE (project_id, id)
      // for a composite foreign key, and with ON CONFLICT (id) a racing copy can trip
      // that index before the id one and fail with 23505 (a 500 to the phone) instead of
      // standing down. That index can only clash when the id does, so leaving the
      // target out means exactly §11.2's ON CONFLICT (id), minus the race.
      .onConflict()
      .ignore()
      .returning('id');
    if (!inserted.length) {
      // Another copy of this post committed between the check above and this insert.
      return reportRepeat(await trx('field_reports').where({ id: p.id }).first('submitted_by', 'status'), user, p.id);
    }
    await writeLinks(trx, p.id, p);
    // New-app posts only: older shells always ticked their check-ins themselves.
    if (p.form && !p.checkinIds.length && onTeam && !p.noAutoLink) await autoLinkCheckin(trx, p.id, p.projectId, p.visitDate, p.form, new Set(p.photoIds).size, isPhotosUpdate(p), givenMetricIds(p), catalog);
    await linkConsentsToReport(trx, user, p.id, p.consentIds);
    return { status: 201, body: { id: p.id, status: 'pending_review' } };
  });
}

// ---------------------------------------------------------------------------
// POST /api/field/reports/:id/revisions
// ---------------------------------------------------------------------------

/**
 * The answer to a revisionId SRCA already stored: 200 `duplicate` with whether it was
 * applied or kept as a conflict, and the post's version and status now, when the same
 * person sent it for the same post; 409 `id_conflict` for another post or person.
 */
async function revisionRepeat(conn, prior, user, reportId, revisionId) {
  if (prior.report_id !== reportId || prior.created_by !== user.id) {
    throw new HttpError(409, 'id_conflict', 'This change could not be sent. Contact support.');
  }
  const report = await conn('field_reports').where({ id: reportId }).first('version', 'status');
  return {
    status: 200,
    body: { id: reportId, revisionId, duplicate: true, applied: !prior.is_conflict, conflict: prior.is_conflict, version: report.version, status: report.status },
  };
}

/**
 * Accept a revision of the user's own post (§11.2, §9.7). Idempotent on revisionId.
 *   baseVersion is the post's current version → applied: the content is replaced, the
 *     version goes up by one and the post goes back to pending_review, because changed
 *     content must be reviewed again before it can count publicly.
 *   otherwise (staff or another device changed it since the phone last saw it) →
 *     stored as a conflict revision with its own snapshot; the live post is untouched
 *     and an editor picks a version (§9.7 "Keep this version"). Nothing is lost.
 *   the post was rejected or withdrawn (closed, §15) → whatever the version, stored as
 *     a conflict revision already marked 'discarded' ("Not used"), and answered like a
 *     conflict (201, applied false); the post stays closed and nobody is asked to choose.
 * A conflict revision's `version` is the one it would have become (baseVersion + 1).
 * Before the first revision is applied, the original post is copied into the history
 * as version 1, so every version an editor might compare stays available.
 *
 * Called by POST /api/field/reports/:id/revisions (field.use). Only the post's own
 * author may revise it (403 not_your_report), and only on a project they may still
 * post to (403 not_assigned). An applied revision moves an approved entry back to
 * pending_review (DECISIONS §12); a rejected or withdrawn one is never reopened, as
 * staff edits refuse them (services/reports.js staffEdit). The field app offers Fix
 * only on sent-back entries, so a Fix reaches a closed entry only when it was queued
 * offline before staff closed it.
 * Writes field_report_revisions, field_reports, its links and numbers, consent links,
 * and may soft-delete photos the Fix left out (dropPhotosLeftOut). Not audited, like a
 * new post.
 * @param {{id: number}} user
 * @param {string} reportId
 * @param {unknown} input
 * @returns {Promise<{status: 200|201, body: object}>}
 */
export async function createRevision(user, reportId, input) {
  const p = revisionSchema.parse(input);
  if (p.id && p.id !== reportId) throw new HttpError(422, 'report_mismatch', 'This change is for a different post.');

  const prior = await db('field_report_revisions').where({ revision_client_id: p.revisionId }).first('report_id', 'created_by', 'is_conflict');
  if (prior) return revisionRepeat(db, prior, user, reportId, p.revisionId);

  const report = await db('field_reports').where({ id: reportId }).first('project_id', 'submitted_by', 'entry_type');
  if (!report) throw new HttpError(404, 'report_not_found', 'That post has not reached SRCA.');
  if (report.submitted_by !== user.id) throw new HttpError(403, 'not_your_report', 'You can only change your own posts.');
  // An admin's adjustment (DECISIONS §160) is never sent to a phone and is changed only
  // on the admin site.
  if (report.entry_type === 'adjustment') {
    throw new HttpError(422, 'adjustment_not_editable', 'Adjustments are changed on the admin site, not in Rise OnTheGo.');
  }
  if (p.projectId != null && p.projectId !== report.project_id) {
    throw new HttpError(422, 'report_mismatch', 'A post cannot move to another project.');
  }
  assertFormFits(p);
  await assertAssigned(db, user, report.project_id);
  // As in createReport: no check-in links from someone not on the team (§98).
  const onTeam = await onFieldTeam(db, user, report.project_id);
  if (!onTeam) p.checkinIds = [];
  const catalog = await metricCatalog();
  validateMetrics(p.metrics, catalog);
  if (p.form) {
    const ticked = await checkinsOfProject(db, report.project_id, p);
    p.checkinIds = ticked.ids;
    await assertNumbersOnProject(db, report.project_id, p, catalog, { ticked, reportId });
    if (p.form === 'entry') {
      const stored = await db('field_report_checkins').where({ report_id: reportId }).pluck('checkin_id');
      if (!(await photosUpdateWaives(db, p, ticked, catalog, stored))) {
        // A Fix is held to the indicators of the check-ins it covers: the ones it
        // ticks now and the ones the entry already covers.
        const ids = [...new Set([...ticked.ids, ...stored.map(Number)])];
        const lists = ids.length
          ? await db('checkins as c')
              .join('project_checkin_rules as r', 'r.id', 'c.rule_id')
              .whereIn('c.id', ids)
              .select('c.id', 'r.entry_type', db.raw('array(select m.metric_definition_id from project_checkin_rule_metrics m where m.rule_id = r.id) as own_metric_ids'))
          : [];
        const covered = { ids: lists.map((r) => Number(r.id)), byId: new Map(lists.map((r) => [Number(r.id), r])) };
        await assertIndicatorsMet(db, report.project_id, p, catalog, covered);
      }
    }
  } else {
    if (!p.gps) throw new HttpError(400, 'invalid_input', 'The location status is missing.');
    p.checkinIds = await assertRequirementsMet(db, report.project_id, p, catalog);
  }
  await assertOwnConsents(db, user, p.consentIds);
  // A new-app Fix sends no check-in ids: the entry keeps the links it has.
  const keepCheckins = Boolean(p.form) && !p.checkinIds.length;

  return db.transaction(async (trx) => {
    // The row lock serialises revisions of one post, so two copies of the same
    // revision can't both see "not stored yet" and the version check can't race.
    const current = await trx('field_reports')
      .where({ id: reportId })
      .forUpdate()
      .first('id', 'version', 'status', 'submitted_by', 'gps_status', 'gps_lat', 'gps_lon', 'gps_accuracy_m');
    const again = await trx('field_report_revisions').where({ revision_client_id: p.revisionId }).first('report_id', 'created_by', 'is_conflict');
    if (again) return revisionRepeat(trx, again, user, reportId, p.revisionId);

    // What the snapshot keeps when the revision leaves it out: the stored location (a
    // new-app Fix sends no GPS) and, for keepCheckins, the stored check-in links.
    const storedGps = { status: current.gps_status, lat: num(current.gps_lat), lon: num(current.gps_lon), accuracy: num(current.gps_accuracy_m) };
    const storedCheckins = keepCheckins
      ? await trx('field_report_checkins').where({ report_id: reportId }).orderBy('checkin_id').pluck('checkin_id')
      : undefined;
    const snapshot = snapshotOf(p, { gps: storedGps, checkinIds: storedCheckins });
    const base = { report_id: reportId, revision_client_id: p.revisionId, source: 'device', base_version: p.baseVersion, created_by: user.id };

    // A rejected or withdrawn entry is closed (DECISIONS §15: a decision is final), so
    // a Fix queued offline before staff closed it must not reopen it. Reject and
    // withdraw do not bump the version, so the version check alone would let it in.
    // The phone's copy is kept for the record already marked "Not used", as reject and
    // withdraw do to a phone version that was waiting (reports.js closeOpenConflicts):
    // an open conflict would offer "Keep this version", which would reopen the entry.
    // resolved_by stays null: no person chose. The answer is the conflict answer, a
    // 201, so the phone settles the Fix instead of parking it as an error.
    const closed = ['rejected', 'withdrawn'].includes(current.status);

    // Someone (staff, or this worker's other phone) changed the post after the phone
    // last saw it: keep the phone's copy as a conflict for an editor to choose.
    if (closed || current.version !== p.baseVersion) {
      const stored = await trx('field_report_revisions')
        .insert({
          ...base,
          version: p.baseVersion + 1,
          snapshot,
          is_conflict: true,
          ...(closed ? { resolution: 'discarded', resolved_at: trx.fn.now() } : {}),
        })
        .onConflict('revision_client_id')
        .ignore()
        .returning('id');
      // The same revisionId already used on another post (only by replay).
      if (!stored.length) throw new HttpError(409, 'id_conflict', 'This change could not be sent. Contact support.');
      return {
        status: 201,
        body: { id: reportId, revisionId: p.revisionId, applied: false, conflict: true, version: current.version, status: current.status },
      };
    }

    // First applied change: copy the post as it arrived into the history as version 1
    // (base 0, no client id), so the editor can compare against the original.
    if (current.version === 1) {
      const hasOriginal = await trx('field_report_revisions').where({ report_id: reportId, version: 1, is_conflict: false }).first('id');
      if (!hasOriginal) {
        await trx('field_report_revisions').insert({
          report_id: reportId,
          version: 1,
          source: 'device',
          base_version: 0,
          snapshot: await currentSnapshot(trx, reportId),
          is_conflict: false,
          created_by: current.submitted_by,
        });
      }
    }
    const version = current.version + 1;
    const stored = await trx('field_report_revisions')
      .insert({ ...base, version, snapshot, is_conflict: false })
      .onConflict('revision_client_id')
      .ignore()
      .returning('id');
    if (!stored.length) throw new HttpError(409, 'id_conflict', 'This change could not be sent. Contact support.');
    // Review fields stay: they describe the last review, which still happened. The
    // status alone says it is waiting again.
    await trx('field_reports').where({ id: reportId }).update({ ...contentColumns(p), version, status: 'pending_review' });
    await writeLinks(trx, reportId, p, { replace: true, keepCheckins });
    // A Fix that leaves the entry with no check-in link may take the earliest due one,
    // as a new post does (the visit date or photos may have changed). Not a Fix from field
    // app 2.2.4 on (§162): an entry it sent with no link is an extra entry, and its Fix
    // (which carries no check-in ids) must not turn it into a check-in's entry, also when
    // the phone no longer has the post in its history to say noAutoLink.
    if (p.form && onTeam && !p.noAutoLink && !fromVersion(p.appVersion, [2, 2, 4]) && !(await trx('field_report_checkins').where({ report_id: reportId }).first('checkin_id'))) {
      await autoLinkCheckin(trx, reportId, report.project_id, p.visitDate, p.form, new Set(p.photoIds).size, isPhotosUpdate(p), givenMetricIds(p), catalog);
    }
    await linkConsentsToReport(trx, user, reportId, p.consentIds);
    await dropPhotosLeftOut(trx, reportId, user, p);
    return {
      status: 201,
      body: { id: reportId, revisionId: p.revisionId, applied: true, conflict: false, version, status: 'pending_review' },
    };
  });
}

// ---------------------------------------------------------------------------
// PUT /api/field/photos/:id
// ---------------------------------------------------------------------------

/**
 * The answer to a photo id SRCA already holds: 200 `duplicate` only when it is a field
 * photo this person uploaded with the same bytes (SHA-256); anything else, another
 * kind, another uploader or other bytes, is 409 `id_conflict`.
 */
function photoRepeat(existing, user, sha256, id) {
  if (existing.kind === 'field_photo' && existing.uploadedBy === user.id && existing.sha256 === sha256) {
    return { status: 200, body: { id, duplicate: true, reviewStatus: existing.reviewStatus } };
  }
  throw new HttpError(409, 'id_conflict', 'This photo could not be sent. Contact support.');
}

/**
 * Store one field photo under the id the phone gave it (§10.4, §11.2). Checks, in
 * order: the post exists and is the user's; the photo (and thumbnail) are JPEGs by
 * their bytes with no EXIF, XMP or IPTC block and nothing hidden after the image's
 * end (422 `exif_present`, see media.js); the SHA-256 matches what the phone
 * computed (422 `sha256_mismatch`: the bytes changed on the way); a photo with people
 * in it has a consent or is kept internal (422 `consent_required`), and only a photo
 * with people in it lists consents (422 `consent_without_people`). Photos start
 * pending review (§5.2) whatever their consents say.
 *
 * Assignment is not re-checked: the photo completes a post that was accepted while the
 * worker was on the team, and refusing it later would strand part of that post.
 * The declared Content-Type of each part is not trusted or required; the bytes decide.
 *
 * Called by PUT /api/field/photos/:id after routes/api/field.js has run the cheap quota
 * check and multer has read the parts into memory. The binding daily allowance check
 * (429 upload_quota) runs inside the transaction under the account's upload lock
 * (services/field-quota.js). Writes one media row with its bytes and thumbnail, its
 * media_consents rows (insertMedia) and consent_records.report_id. The photo is
 * staff-only until a reviewer approves it and v_media_public_usable agrees.
 * @param {{id: number}} user
 * @param {string} photoId
 * @param {{ meta: unknown, photo?: {buffer: Buffer}, thumb?: {buffer: Buffer} }} parts
 * @returns {Promise<{status: 200|201, body: object}>}
 */
export async function storeFieldPhoto(user, photoId, { meta: rawMeta, photo, thumb }) {
  const meta = photoMetaSchema.parse(rawMeta);
  if (!photo?.buffer?.length) throw new HttpError(400, 'file_missing', 'The photo is missing.');
  // Hashed by the server from the bytes received; compared with the phone's below.
  const sha256 = sha256Hex(photo.buffer);

  // Repeat check before the byte checks, as for posts.
  const existing = await getMediaInfo(db, photoId);
  if (existing) return photoRepeat(existing, user, sha256, photoId);

  const report = await db('field_reports').where({ id: meta.reportId }).first('id', 'submitted_by');
  if (!report) throw new HttpError(404, 'report_not_found', 'The post for this photo has not reached SRCA yet.');
  if (report.submitted_by !== user.id) throw new HttpError(403, 'not_your_report', 'You can only add photos to your own posts.');

  // media.js validateUpload: JPEG by magic bytes, size limit, decodable, and no EXIF,
  // XMP or IPTC block (the phone strips them so no GPS or camera data is stored).
  const info = validateUpload(photo.buffer, { allowed: ['image/jpeg'], maxBytes: LIMITS.fieldPhoto, label: 'photo' });
  const thumbBytes = thumb?.buffer?.length ? thumb.buffer : null;
  if (thumbBytes) validateUpload(thumbBytes, { allowed: ['image/jpeg'], maxBytes: LIMITS.fieldThumb, label: 'thumbnail' });
  if (sha256 !== meta.sha256) {
    throw new HttpError(422, 'sha256_mismatch', 'The photo changed on the way. Send it again.');
  }
  if (meta.peopleInPhoto === 'yes' && !meta.consentIds.length && !meta.keepInternal) {
    throw new HttpError(422, 'consent_required', 'A photo with people in it needs their consent, or must be kept internal.');
  }
  // Consents name people shown, so they contradict "no people" (or "didn't say"). Stored
  // together, the photo would read as showing nobody and skip its consents' answers,
  // a refusal of photos included (§2.5). The field app clears them when "No people" is
  // chosen, so only a broken or hand-made client sends this.
  if (meta.peopleInPhoto !== 'yes' && meta.consentIds.length) {
    throw new HttpError(422, 'consent_without_people', 'Consents can only be linked to a photo with people in it.');
  }
  await assertOwnConsents(db, user, meta.consentIds);

  return db.transaction(async (trx) => {
    // The daily allowance, checked again under a per-account lock with this photo's
    // bytes (services/field-quota.js reserveUpload): parallel uploads can't pass the
    // cap together. A copy of this very photo that committed while this one waited is
    // a repeat, not a new upload.
    await lockUploads(trx, user.id);
    if (await trx('media').where({ id: photoId }).first('id')) return photoRepeat(await getMediaInfo(trx, photoId), user, sha256, photoId);
    await assertUploadReserved(trx, user.id, info.byteSize);
    const result = await insertMedia(
      trx,
      {
        id: photoId,
        kind: 'field_photo',
        mime_type: info.mimeType,
        width: info.width,
        height: info.height,
        byte_size: info.byteSize,
        sha256,
        people_in_photo: meta.peopleInPhoto,
        keep_internal: meta.keepInternal,
        report_id: report.id,
        taken_at: meta.takenAt ?? null,
        review_status: 'pending',
        uploaded_by: user.id,
      },
      { data: photo.buffer, thumb: thumbBytes, consentIds: meta.consentIds },
    );
    // insertMedia's own ON CONFLICT lost a race: answer as for a repeat.
    if (!result.inserted) return photoRepeat(await getMediaInfo(trx, photoId), user, sha256, photoId);
    // The people in a post's photos are consents of that post too (§9.7 lists them).
    await linkConsentsToReport(trx, user, report.id, meta.consentIds);
    return { status: 201, body: { id: photoId, reviewStatus: 'pending' } };
  });
}

// ---------------------------------------------------------------------------
// GET /api/field/bootstrap
// ---------------------------------------------------------------------------

/**
 * §11.2's progress object. The bar's words stay on the phone (public/field/strings.js),
 * ready for translation, so progress.js's English label is not sent.
 */
function progressOf(p) {
  return p ? { kind: p.kind, pct: p.pct, pctWithSubmitted: p.pctWithSubmitted } : { kind: 'on_schedule', pct: null, pctWithSubmitted: null };
}

/** "Mere Example Worker" → "MW"; one word → one letter. */
export function initialsOf(name) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const first = [...words[0]][0] ?? '';
  const last = words.length > 1 ? ([...words.at(-1)][0] ?? '') : '';
  return `${first}${last}`.toUpperCase();
}

/** dueState's words as the bootstrap has always sent them (§11.2). */
const DUE_WORDS = Object.freeze({ late: 'overdue', due: 'due', upcoming: 'upcoming' });

/**
 * Everything the phone caches (§10.6 `projects`, §11.2), for the projects the user may
 * see: their field team's, or every project for an admin (seesAllProjects; example ones
 * only while example data is shown). Check-ins and To do are the team's only. Check-ins are those overdue, due, or upcoming within FIELD_FIXED's
 * window, overdue first, then by due date (§10.2); laterCheckins (field app 2.2.4,
 * DECISIONS §162) are the open ones after the window, every one written so far. Read in one REPEATABLE READ snapshot
 * so progress, states, entries and statuses agree with each other.
 *
 * The answer is a SUPERSET of the one shells before the redesign read (DECISIONS-
 * OVERNIGHT): every old key keeps its name and meaning (myReports, entryTypeDefaults,
 * checkins[].metricIds, settings.photoMaxPx …), and the redesign adds user email, phone,
 * initials and prefs; settings.mapTiles; per metric `retired`; per project the exact
 * point and address (every listed project; staff-only data), indicators with their
 * required flags, the photo strip and `olderEntries`; per check-in schedule and every;
 * `entries` (the worker's own, any status, plus the approved entries of their projects,
 * with others' carrying no GPS, aboutName or reviewComment) and `olderOwnEntries`.
 * Documented in routes/api/field.js.
 *
 * Field app 2.2.0 (R46): the server-built `todo` list the 2.0 redesign added (2f8b997)
 * is gone. No shell ever read it (2.0.x, 2.1.x and 2.2.0 build To do on the phone from
 * `projects[].checkins`, which stay), so the superset rule holds for every key a shell
 * reads. R22: each check-in's `state` (and `nextDue.state`) follows dueState, the one
 * rule for "late" (before today on the staff clock: 'overdue'), "due" (today) and
 * "upcoming", in the words shells have always read; the window a rule gives before it
 * counts as overdue in Projects no longer makes the phone say "due".
 * A draft or deleted project (D8) is not sent, and its check-ins are not asked for.
 *
 * Called by GET /api/field/bootstrap (field.use). Reads only: the transaction is
 * READ ONLY. Steps: (1) the SQL reads below, all inside one snapshot; (2) plain
 * JavaScript groups them per project and per entry; (3) the body is built and hashed
 * into the ETag the route compares with If-None-Match.
 * Privacy: exact spots, addresses, notes and the map tile key go only to staff phones
 * (field.use); another worker's entry never carries its GPS, aboutName or review comment.
 *
 * @param {{id: number, displayName: string, roles: string[]}} user
 * @param {{ since?: string }} [query] ISO time; myReports then lists only posts changed since then
 * @returns {Promise<{ body: object, etag: string }>} etag covers everything but serverTime
 */
export async function getBootstrap(user, query = {}) {
  const { since } = bootstrapQuerySchema.parse(query);
  const upcomingDays = FIELD_FIXED.upcomingDays;
  // Where myReports starts: 10 minutes before the previous pull, or 60 days back.
  const reportsFrom = since
    ? new Date(new Date(since).getTime() - SINCE_OVERLAP_MS)
    : new Date(Date.now() - REPORT_HISTORY_DAYS * 24 * 60 * 60 * 1000);

  const data = await db.transaction(
    async (trx) => {
      const catalog = await metricCatalog({ trx });
      // The same helpers the views use, so "today" and the example switch agree with
      // the check-in states read below.
      const { today, show_examples: showExamples } = (
        await trx.raw('select srca_today()::text as today, srca_show_example_data() as show_examples')
      ).rows[0];
      const profile = await trx('users').where({ id: user.id }).first('email', 'phone');
      const prefs = await fieldPrefsOf(user, { trx });
      const retired = new Set(await trx('metric_definitions').whereNotNull('retired_at').pluck('id'));
      // Names: a business shows its profile's name (§10.2 "project or business name"),
      // the working copy rather than the published one, since staff see current text.
      // Cover: the project's chosen cover image, else its newest usable photo.
      // Field staff get the projects whose field team they are on; an admin gets every
      // project (seesAllProjects), example ones only while example data is shown, plus any
      // example project they were put on. Check-ins (To do, Due and Late) stay
      // team-only below, so an admin's To do lists only the projects they work on.
      const projects = await trx.raw(
        `select p.id, coalesce(bpv.name, p.name) as name, (bp.id is not null) as is_business,
                p.area_label, p.public_lat, p.public_lon, p.is_example,
                p.exact_lat, p.exact_lon, p.address,
                fa.key as focus_key, fa.name as focus_name, pl.key as pillar_key, pl.name as pillar_name,
                coalesce(cover.id, lp.media_id) as cover_media_id, cover.id as chosen_cover_id
           from projects p
           join focus_areas fa on fa.id = p.focus_area_id
           join pillars pl on pl.id = fa.pillar_id
           left join business_profiles bp on bp.project_id = p.id
           left join business_profile_versions bpv on bpv.id = coalesce(bp.draft_version_id, bp.published_version_id)
           left join project_versions pv on pv.id = coalesce(p.draft_version_id, p.published_version_id)
           left join media cover on cover.id = pv.cover_media_id and cover.deleted_at is null
           left join v_project_latest_photo lp on lp.project_id = p.id
          where ${LIVE_PROJECT_SQL}
            and (exists (select 1 from project_assignments pa where pa.project_id = p.id and pa.user_id = ?)
                 or (? and (? or not p.is_example)))
          order by lower(coalesce(bpv.name, p.name)), p.id`,
        [user.id, seesAllProjects(user), showExamples],
      );
      // Every list below is limited to these projects (an array literal, so an empty
      // list still binds as one value).
      const projectIdsLiteral = `{${projects.rows.map((p) => Number(p.id)).join(',')}}`;
      // Check-ins stay limited to the projects the person is on the field team of, also
      // for an admin who sees every project: To do and the Due and Late tags are their
      // own work, not every project's.
      // Every open check-in (the generator writes at most 60 days ahead, §12): the
      // window's ones are sent, and the earliest per project is its "Next". Only on
      // active projects: pausing or completing one keeps its past check-ins for the
      // record, and field staff should not be asked for updates on paused work.
      // is_tracked rather than rule_is_active: an edit moves the past check-ins onto an
      // inactive earlier version of the rule, and a missed one there is still owed (it
      // counts as overdue in progress and in Projects → Check-ins), so the phone must
      // list it too.
      const checkins = await trx.raw(
        `select c.id, c.rule_id, c.project_id, c.rule_name, c.due_date, c.due_by, c.state, c.entry_type,
                c.photos_required, c.report_required, c.metric_definition_ids, c.today,
                c.schedule, c.interval_count,
                (c.due_date <= c.today + ?::int) as in_window
           from v_checkins c
          where c.project_id in (select pa.project_id from project_assignments pa
                                   join projects p on p.id = pa.project_id
                                  where pa.user_id = ? and ${LIVE_PROJECT_SQL})
            and c.is_tracked
            and c.project_status = 'active'
            and c.state in ('overdue', 'due', 'upcoming')
          order by c.due_date, c.id`,
        [upcomingDays, user.id],
      );
      const indicators = await trx.raw(
        `select pi.project_id, pi.metric_definition_id, pi.required
           from project_indicators pi
           join metric_definitions md on md.id = pi.metric_definition_id and md.retired_at is null
          where pi.project_id = any(cast(? as bigint[]))
          order by pi.project_id, pi.sort_order, pi.metric_definition_id`,
        [projectIdsLiteral],
      );
      // The photo strip (brief §1.3): the newest field photos of the project's approved
      // entries, whatever their review (field staff may open these, routes/media.js).
      const gallery = await trx.raw(
        `select project_id, id from (
           select r.project_id, m.id,
                  row_number() over (partition by r.project_id
                                     order by coalesce(m.taken_at, m.created_at) desc, m.id) as n
             from media m
             join field_reports r on r.id = m.report_id
            where m.kind = 'field_photo' and m.deleted_at is null and r.status = 'approved'
              and r.project_id = any(cast(? as bigint[]))
              and (? or not (m.is_example or r.is_example))
         ) x
         where n <= ?
         order by project_id, n`,
        [projectIdsLiteral, showExamples, GALLERY_PER_PROJECT],
      );
      // Admin adjustments (entry_type 'adjustment', DECISIONS §160) never reach a phone:
      // every list below leaves them out, also an admin's own.
      // Entries (brief §1.3, §1.5): the worker's own waiting and sent-back ones, all of
      // them; their other own entries and each project's approved ones, newest first,
      // one more than the cap so the phone can say older ones were left out.
      // CTEs: `assigned` unpacks the project list; `mine_open` and `mine_done` are the
      // worker's own, on any project, also one no longer listed (the phone then shows the
      // entry but offers no Fix, screens-projects.js canFix); `approved` numbers each listed project's approved entries,
      // hiding example ones while example data is off. The final select returns each
      // entry once with its rank in whichever group it came from.
      const entryRows = await trx.raw(
        `with assigned as (select unnest(cast(:projectIds as bigint[])) as project_id),
         mine_open as (
           select id from field_reports
            where submitted_by = :user and status in ('pending_review', 'needs_changes')
              and entry_type <> 'adjustment'),
         mine_done as (
           select id, n from (
             select id, row_number() over (order by visit_date desc, received_at desc, id) as n
               from field_reports
              where submitted_by = :user and status not in ('pending_review', 'needs_changes')
                and entry_type <> 'adjustment') d
            where n <= :capPlus),
         approved as (
           select id, project_id, n from (
             select r.id, r.project_id,
                    row_number() over (partition by r.project_id
                                       order by r.visit_date desc, r.reviewed_at desc nulls last, r.id) as n
               from field_reports r
              where r.status = 'approved' and r.project_id in (select project_id from assigned)
                and r.entry_type <> 'adjustment'
                and (:showExamples or not r.is_example)) a
            where n <= :capPlus)
         select r.id, r.project_id, r.entry_type, r.visit_date, r.status, r.version, r.received_at,
                r.note, r.about_name, r.review_comment, r.submitted_by, u.display_name,
                (r.id in (select id from mine_open)) as is_open,
                (select n from mine_done d where d.id = r.id) as mine_n,
                (select n from approved a where a.id = r.id) as approved_n
           from field_reports r
           join users u on u.id = r.submitted_by
          where r.id in (select id from mine_open union select id from mine_done union select id from approved)
          order by r.visit_date desc, r.received_at desc, r.id`,
        { user: user.id, capPlus: ENTRIES_CAP + 1, showExamples, projectIds: projectIdsLiteral },
      );
      const entryIds = entryRows.rows.map((r) => r.id);
      const values = entryIds.length
        ? await trx('field_metric_values').whereIn('report_id', entryIds).orderBy([{ column: 'report_id' }, { column: 'metric_definition_id' }]).select('report_id', 'metric_definition_id', 'value')
        : [];
      // A photo staff rejected is left out (final sweep FP-4): it is not shown, and it
      // must not fill a Story's one photo when the worker fixes the entry.
      const photos = entryIds.length
        ? await trx('media')
            .whereIn('report_id', entryIds)
            .where({ kind: 'field_photo' })
            .whereNull('deleted_at')
            .whereNot('review_status', 'rejected')
            .orderByRaw('coalesce(taken_at, created_at), id')
            .select('id', 'report_id', 'review_status')
        : [];
      // The check-ins each of the worker's own entries covers (DECISIONS §162 follow-up):
      // a Fix of an entry that covers none is an extra entry with nothing required, as the
      // server judges it (createRevision), so the phone must know, also for an entry the
      // server linked by itself or one no longer in the phone's history.
      const ownIds = entryRows.rows.filter((r) => r.submitted_by === user.id).map((r) => r.id);
      const links = ownIds.length ? await trx('field_report_checkins').whereIn('report_id', ownIds).orderBy(['report_id', 'checkin_id']).select('report_id', 'checkin_id') : [];
      const progress = await progressFor(projects.rows.map((p) => p.id), { trx });
      const myReports = await trx('field_reports')
        .where({ submitted_by: user.id })
        .whereNot('entry_type', 'adjustment')
        .where('updated_at', '>=', reportsFrom)
        .orderBy([{ column: 'updated_at', order: 'desc' }, { column: 'id' }])
        .limit(MAX_REPORTS)
        .select('id', 'status', 'review_comment', 'version');
      return {
        catalog, showExamples, today, profile, prefs, retired, projects: projects.rows, progress, checkins: checkins.rows,
        indicators: indicators.rows, gallery: gallery.rows, entryRows: entryRows.rows, values, photos, links, myReports,
      };
    },
    { isolationLevel: 'repeatable read', readOnly: true },
  );

  // From here on, plain JavaScript over the snapshot: no more database reads.
  const nextDue = new Map();
  const checkinsByProject = new Map();
  // Field app 2.2.4 (DECISIONS §162): the check-ins past the window, every one the
  // generator has written (about 60 days ahead), so a project's screen can show its whole
  // schedule and a worker can send an entry for any of them. A key of its own, so
  // `checkins` keeps the meaning every older shell reads (the window's ones only).
  const laterByProject = new Map();
  // R22: late, due or upcoming by dueState against the snapshot's staff day, sent in the
  // words shells read ('overdue' for late).
  const stateOf = (c) => DUE_WORDS[dueState(c.due_date, data.today)];
  for (const c of data.checkins) {
    const form = checkinFormOf(c);
    c.state = stateOf(c);
    // Rows come ordered by due date, so the first one seen per project is its Next.
    if (!nextDue.has(c.project_id)) nextDue.set(c.project_id, { id: c.id, name: c.rule_name, dueDate: c.due_date, state: c.state, form });
    // Beyond the 14-day window: Next, and laterCheckins (2.2.4), never `checkins`.
    const list = c.state === 'upcoming' && !c.in_window ? laterByProject : checkinsByProject;
    if (!list.has(c.project_id)) list.set(c.project_id, []);
    list.get(c.project_id).push({
      id: c.id,
      // The check-in (rule) it is an occurrence of, its name and the form it opens
      // (Entry, Photos or Story; services/checkins.js checkinFormOf). entryType stays
      // the rule's own (visit for a Photos check-in), as older shells read it.
      ruleId: c.rule_id,
      name: c.rule_name,
      ruleName: c.rule_name,
      form,
      dueDate: c.due_date,
      dueBy: c.due_by,
      state: c.state,
      entryType: c.entry_type,
      photosRequired: c.photos_required,
      reportRequired: c.report_required,
      metricIds: requiredMetricIds({ entryType: c.entry_type, metricIds: (c.metric_definition_ids ?? []).map(Number) }, data.catalog),
      // Per-check-in indicators (2026-12-03): the check-in's own list. Empty = it asks
      // for all of the project's indicators; otherwise the form shows only metricIds
      // (public/field/form-rules.js narrowToCheckins).
      indicatorIds: (c.metric_definition_ids ?? []).map(Number),
      schedule: c.schedule,
      every: c.interval_count,
    });
  }
  // Overdue first, then by due date, then id (§10.2).
  for (const list of checkinsByProject.values()) {
    list.sort((a, b) => (b.state === 'overdue') - (a.state === 'overdue') || a.dueDate.localeCompare(b.dueDate) || a.id - b.id);
  }

  const metricOf = (id) => data.catalog.byId.get(Number(id));
  const indicatorsByProject = new Map();
  for (const i of data.indicators) {
    const m = metricOf(i.metric_definition_id);
    if (!m) continue;
    if (!indicatorsByProject.has(i.project_id)) indicatorsByProject.set(i.project_id, []);
    indicatorsByProject.get(i.project_id).push({ metricId: m.id, label: m.label, unit: m.unit, valueType: m.valueType, required: i.required, allowsRemovals: m.allowsRemovals });
  }
  const galleryByProject = new Map();
  for (const g of data.gallery) {
    if (!galleryByProject.has(g.project_id)) galleryByProject.set(g.project_id, []);
    galleryByProject.get(g.project_id).push(g.id);
  }

  // Entries: keep every open one of the worker's, and the capped kinds up to the cap;
  // a row past the cap only says that older entries were left out.
  const olderProjects = new Set();
  let olderOwn = false;
  const kept = [];
  for (const r of data.entryRows) {
    const mineN = r.mine_n == null ? null : Number(r.mine_n);
    const approvedN = r.approved_n == null ? null : Number(r.approved_n);
    if (mineN != null && mineN > ENTRIES_CAP) olderOwn = true;
    if (approvedN != null && approvedN > ENTRIES_CAP) olderProjects.add(r.project_id);
    if (r.is_open || (mineN != null && mineN <= ENTRIES_CAP) || (approvedN != null && approvedN <= ENTRIES_CAP)) kept.push(r);
  }
  const valuesByReport = new Map();
  for (const v of data.values) {
    if (!valuesByReport.has(v.report_id)) valuesByReport.set(v.report_id, []);
    valuesByReport.get(v.report_id).push(v);
  }
  const photosByReport = new Map();
  const approvedByReport = new Map();
  for (const ph of data.photos) {
    if (!photosByReport.has(ph.report_id)) photosByReport.set(ph.report_id, []);
    photosByReport.get(ph.report_id).push(ph.id);
    if (ph.review_status === 'approved') {
      if (!approvedByReport.has(ph.report_id)) approvedByReport.set(ph.report_id, []);
      approvedByReport.get(ph.report_id).push(ph.id);
    }
  }
  const linksByReport = new Map();
  for (const l of data.links) {
    if (!linksByReport.has(l.report_id)) linksByReport.set(l.report_id, []);
    linksByReport.get(l.report_id).push(Number(l.checkin_id));
  }
  const entries = kept.map((r) => {
    const mine = r.submitted_by === user.id;
    // Numbers are listed in the project's indicator order; others go last by id.
    const order = new Map((indicatorsByProject.get(r.project_id) ?? []).map((i, n) => [i.metricId, n]));
    const numbers = (valuesByReport.get(r.id) ?? [])
      .map((v) => {
        const m = metricOf(v.metric_definition_id);
        return { metricId: Number(v.metric_definition_id), label: m?.label ?? m?.key ?? '', unit: m?.unit ?? '', valueType: m?.valueType ?? 'decimal', value: Number(v.value) };
      })
      .sort((a, b) => (order.get(a.metricId) ?? 1e9) - (order.get(b.metricId) ?? 1e9) || a.metricId - b.metricId);
    return {
      id: r.id,
      projectId: r.project_id,
      entryType: r.entry_type,
      visitDate: r.visit_date,
      status: r.status,
      version: r.version,
      receivedAt: r.received_at instanceof Date ? r.received_at.toISOString() : r.received_at,
      mine,
      by: { name: r.display_name, initials: initialsOf(r.display_name) },
      note: r.note,
      // Staff-only words reach only their author: the story's subject, and the reason
      // while the entry is sent back (a resend keeps the old comment in the row).
      ...(mine ? { aboutName: r.about_name ?? null } : {}),
      ...(mine && r.status === 'needs_changes' ? { reviewComment: r.review_comment } : {}),
      numbers,
      photoIds: photosByReport.get(r.id) ?? [],
      // Own entries: the photos staff already approved, which a Fix keeps (FP-4).
      ...(mine ? { approvedPhotoIds: approvedByReport.get(r.id) ?? [] } : {}),
      // Own entries: the check-ins it covers (field app 2.2.4 follow-up, §162). Empty: an
      // extra entry, whose Fix has nothing required.
      ...(mine ? { checkinIds: linksByReport.get(r.id) ?? [] } : {}),
    };
  });

  const projectsOut = data.projects.map((p) => {
    const strip = galleryByProject.get(p.id) ?? [];
    return {
      id: p.id,
      name: p.name,
      kind: p.is_business ? 'business' : 'project',
      area: p.area_label,
      focus: p.focus_key,
      focusName: p.focus_name,
      pillar: p.pillar_key,
      pillarName: p.pillar_name,
      publicLat: num(p.public_lat),
      publicLon: num(p.public_lon),
      coverThumbUrl: p.cover_media_id ? `/media/${p.cover_media_id}?size=thumb` : null,
      isExample: p.is_example,
      progress: progressOf(data.progress.get(p.id)),
      nextDue: nextDue.get(p.id) ?? null,
      checkins: checkinsByProject.get(p.id) ?? [],
      // Already in due-date order (the query's), all upcoming.
      laterCheckins: laterByProject.get(p.id) ?? [],
      // Brief §1.3: the exact spot and address go to the project's field team.
      exactLat: num(p.exact_lat),
      exactLon: num(p.exact_lon),
      address: p.address ?? null,
      indicators: indicatorsByProject.get(p.id) ?? [],
      // The chosen cover leads the strip once (it may also be one of the field photos).
      photoIds: p.chosen_cover_id ? [p.chosen_cover_id, ...strip.filter((id) => id !== p.chosen_cover_id)] : strip,
      olderEntries: olderProjects.has(p.id),
    };
  });

  const firstName = (user.displayName ?? '').trim().split(/\s+/)[0] || '';
  const body = {
    serverTime: new Date().toISOString(),
    today: data.today,
    user: {
      id: user.id,
      displayName: user.displayName,
      firstName,
      roles: user.roles,
      email: data.profile?.email ?? null,
      phone: data.profile?.phone ?? null,
      initials: initialsOf(user.displayName),
      prefs: data.prefs,
    },
    settings: { ...FIELD_FIXED, mapTiles: mapTilesForClient() },
    metricDefinitions: data.catalog.list
      .filter((m) => data.showExamples || !m.isExample)
      // allowsRemovals (DECISIONS §160): the Entry form offers "Removed / lost" for it.
      .map((m) => ({ id: m.id, key: m.key, label: m.label, unit: m.unit, valueType: m.valueType, retired: data.retired.has(m.id), allowsRemovals: m.allowsRemovals })),
    entryTypeDefaults: {
      people_served: defaultMetricIds('people_served', data.catalog),
      business_metrics: defaultMetricIds('business_metrics', data.catalog),
    },
    projects: projectsOut,
    myReports: data.myReports.map((r) => ({ id: r.id, status: r.status, reviewComment: r.review_comment, version: r.version })),
    entries,
    olderOwnEntries: olderOwn,
  };
  const { serverTime, ...stable } = body;
  // Strong validator over the content (§11.2). serverTime is left out so an unchanged
  // answer gets the same tag and the phone's next pull is a bodiless 304.
  const etag = `"${createHash('sha256').update(JSON.stringify(stable)).digest('base64url')}"`;
  return { body, etag };
}

// ---------------------------------------------------------------------------
// Field preferences: language and text size follow the account (brief §1.6)
// ---------------------------------------------------------------------------

/** PUT /api/field/prefs. changedAt: when the worker changed it on the phone (offline queue). */
export const fieldPrefsSchema = z.object({
  language: z.enum(FIELD_LANGUAGES),
  textSize: z.enum(TEXT_SIZES),
  changedAt: z.iso.datetime({ offset: true }).optional(),
});

/** A timestamp column as ISO text for JSON, or null. */
const isoOrNull = (d) => (d == null ? null : new Date(d).toISOString());

/**
 * The account's field language and text size, with the defaults (English, normal).
 * @param {{id: number, roles: string[]}} user
 * @returns {Promise<{language: 'en'|'pis', textSize: 'small'|'normal'|'large', updatedAt: string|null}>}
 */
async function fieldPrefsOf(user, { trx } = {}) {
  const { field } = await getPreferences(user, { trx });
  return { language: field.language, textSize: field.textSize, updatedAt: isoOrNull(field.updatedAt) };
}

/**
 * Store the phone's choice. Last write wins on changedAt: a change queued offline that
 * is older than the stored one (made on another phone meanwhile) is not applied, and
 * the answer carries the stored values so the phone adopts them. A changedAt in the
 * future (a wrong clock) counts as now. Not audited (a personal UI choice).
 * Called by PUT /api/field/prefs; the rule itself lives in services/preferences.js
 * setFieldPreferences (user_preferences).
 * @returns {Promise<{language, textSize, updatedAt: string|null, applied: boolean}>}
 */
export async function setFieldPrefs(user, input) {
  const p = fieldPrefsSchema.parse(input);
  const r = await setFieldPreferences(user, { language: p.language, textSize: p.textSize, changedAt: p.changedAt ? new Date(p.changedAt) : undefined });
  return { language: r.language, textSize: r.textSize, updatedAt: isoOrNull(r.updatedAt), applied: Boolean(r.applied) };
}
