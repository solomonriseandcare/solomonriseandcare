// Field entries review (§9.7): the queue, one entry with everything a reviewer needs to
// decide, and the decisions themselves (approve, needs changes, reject, withdraw),
// staff edits and "Keep this version" for conflicting revisions.
//
// What a decision changes is mostly nothing stored: check-in states, progress and
// public results are views over field_reports.status (§5.3), so approving is one
// status change and everything public follows on the next request. The exceptions are
// written here, in the same transaction as the status change:
//   * photo review_status (§9.7 "Photos are approved per the choices above"),
//   * a draft story for an approved story entry with a story consent,
//   * the "same check-in" choice, which removes a check-in link from the entry that
//     does not complete it (it stays a regular approved entry, §9.7),
//   * moving covers, business photos, pins and image blocks off a photo the website
//     showed until a reviewer kept it internal (consent.js fallBackFromMedia, §9.9),
//   * a phone version still waiting for a choice when Reject or Withdraw closes the
//     entry, which is marked not used (closeOpenConflicts),
//   * the audit row (§15 "report decisions").
//
// Photo decisions: "Approve photo" sets review_status 'approved'; "Keep internal only"
// sets 'rejected', which here means "reviewed, not for the website" (staff still see
// it). The field worker's own "Keep this photo internal" (media.keep_internal) is never
// touched by a reviewer: v_media_public_usable refuses those photos whatever their
// review status, so a reviewer can neither override a refusal given on the doorstep nor
// get stuck with an irreversible choice of their own.
//
// Every decision locks the entry row first (SELECT … FOR UPDATE). A phone's "Fix and
// resend" (services/sync.js createRevision) takes the same lock, so a decision and a
// revision can't interleave, and the form carries the version it was opened at: an
// approval of content the reviewer never saw is refused (409 stale_entry).
//
// The name is historical: "reports" are field reports (field_reports rows), what the
// screens now call field entries. Public documents and the quarterly report live in
// other files (content/pages/reports.js, services/quarterly-reports.js).
//
// Who calls it (every caller checks the capability first; this file checks the rules
// that depend on the entry itself):
//   * src/services/review.js (Projects → To review cards): approveEntry,
//     reviewPendingPhotos, and the loaders baseSelect and decorateAll.
//   * src/routes/admin/projects-review.js: sendBack ("Send back" on a card).
//   * src/routes/admin/entries.js (/admin/entries/:id, one entry): getEntry, rejectEntry,
//     withdrawEntry, staffEdit, resolveConflict, setPhotoDecision. Viewing needs
//     entries.view (admins and View only); deciding needs entries.review (admins).
//   * src/routes/admin/projects-stories.js: confirmFieldStory (Stories → Confirm).
//   * src/services/data.js (Data → Tables, admins): staffEdit, withdrawEntry, rejectEntry.
//
// Tables written: field_reports (status, reviewed_by/at, review_comment, version and
// the content columns), field_report_checkins (which entry completes a check-in),
// field_metric_values (on a staff edit or a kept phone version), field_report_revisions
// (history and conflicts), media (review_status, people_in_photo), media_consents,
// stories and story_versions (through services/stories.js), audit_log. Read besides:
// projects, business_profiles(+versions), users, v_checkins, project_checkin_rules,
// consent_records, v_media_public_usable, metric definitions (checkins.js metricCatalog).
//
// Privacy: an entry's GPS point, note and consent names are staff-only. GPS is shown to
// staff with its distance from the project's public point; consent names only to people
// with consent.manage (consentsFor). Nothing in this file feeds a public page directly:
// the public site reads its own views, which only see approved entries and usable photos.
//
// Status flow of an entry (field_reports.status):
//   * pending_review → approved (approveEntry, confirmFieldStory), needs_changes
//     (sendBack) or rejected (rejectEntry).
//   * needs_changes → back to pending_review when the phone sends its fix
//     (services/sync.js), or straight to approved or rejected if the reviewer changes
//     their mind.
//   * approved → withdrawn (withdrawEntry), or pending_review again when a phone
//     version is kept (resolveConflict 'phone').
//   * rejected and withdrawn are closed: no edit, no decision.

import { z } from 'zod';
import db from '../db.js';
import config from '../config.js';
import { HttpError } from '../middleware/errors.js';
import { audit } from './audit.js';
import { auditRequest } from './versions.js';
import { BODY_MAX as STORY_BODY_MAX, createStoryFromEntry, insertStoryIn, publishStoryIn, storyConsentProblem } from './stories.js';
import { can, hasRole } from '../middleware/roles.js';
import { getSetting } from './settings.js';
import { currentSnapshot } from './sync.js';
import { fallBackFromMedia, linkConsentsToReport } from './consent.js';
import { clearCache } from './cms.js';
import { ENTRY_TYPE_LABELS, formatDay, metricCatalog, requiredMetricIds, staffToday } from './checkins.js';
import { assertNotBelowZero, belowZeroNotice, belowZeroProblem, checkAdjustmentChange } from './adjustments.js';
import { dateTimeFormat } from '../admin/format.js';

// ---------------------------------------------------------------------------------
// Words (§2.9: plain language; the field app has its own copy in public/field/strings.js)

export const STATUS_LABELS = Object.freeze({
  pending_review: 'Waiting for review',
  needs_changes: 'Sent back',
  approved: 'Approved',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
});

const RELATIONSHIP_LABELS = { self: 'Themselves', parent_or_guardian: 'Parent or guardian' };
const SUBJECT_LABELS = { adult: 'Adult', child: 'Child' };
const METHOD_LABELS = { verbal_recorded_by_staff: 'Said yes out loud, recorded by staff', signed_paper: 'Signed a paper form', other: 'Other' };
const PEOPLE_LABELS = { none: 'No people in it', yes: 'People in it', unknown: 'Field staff did not say' };
const PHOTO_REVIEW_LABELS = { pending: 'Not reviewed yet', approved: 'Approved', rejected: 'Internal only' };
const GPS_LABELS = {
  denied: 'No location: the phone was not allowed to use its location.',
  unavailable: 'No location: the phone could not find one.',
  skipped: 'No location: none was taken for this entry.',
};

// Conditions on `field_reports as fr`, shared by Projects → To review, the Dashboard and
// the sidebar badge so they always count the same entries.

/** A phone version and a current version still waiting for "Keep this version" (§9.7). */
export const OPEN_CONFLICT_SQL = 'exists (select 1 from field_report_revisions x where x.report_id = fr.id and x.is_conflict and x.resolution is null)';

/**
 * An approved entry with photos nobody has reviewed. Photos upload after their report
 * (§10.7), so on a slow link a reviewer can approve the entry before they arrive; until
 * someone approves each one or keeps it internal, it can never reach the website
 * (v_media_public_usable needs review_status 'approved'), so the entry still waits.
 */
export const PHOTOS_TO_REVIEW_SQL =
  "(fr.status = 'approved' and exists (select 1 from media m where m.report_id = fr.id and m.kind = 'field_photo' and m.deleted_at is null and m.review_status = 'pending'))";

/** Waiting on a reviewer's decision (the badge's rule, before its story and example filters). */
export const WAITING_SQL = `(fr.status = 'pending_review' or ${PHOTOS_TO_REVIEW_SQL})`;

// ---------------------------------------------------------------------------------
// Small helpers

// A non-empty string after trimming.
const hasText = (s) => typeof s === 'string' && s.trim().length > 0;
// A numeric column (numeric arrives from pg as a string) as a number, keeping null.
const num = (v) => (v == null ? null : Number(v));
// "1 photo", "2 photos".
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// An int array column as numbers (null → []).
const idList = (arr) => (arr ?? []).map(Number);

/**
 * A number with its sign for the entry screens (DECISIONS §160): "−6" with a true minus
 * sign, and "+6" for a positive adjustment so it reads as a change, not a count.
 * Exported for services/adjustments.js and metrics.js (the sources page).
 */
export function signedText(value, plus = false) {
  const n = Number(value);
  if (n < 0) return `\u2212${String(-n)}`;
  return plus && n > 0 ? `+${String(n)}` : String(n);
}

// Metric labels are titles ("Attendance"); inside "✓ attendance" they read lower-case
// unless they start with an abbreviation ("SBD sales"). Same rule as checkins.js.
function inSentence(label) {
  if (!label) return '';
  if (label.length > 1 && /[A-Z]/.test(label[1])) return label;
  return label[0].toLowerCase() + label.slice(1);
}

const idSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
// Field entries have UUID ids made on the phone (so an offline phone can name its own
// entry before the server has seen it).
const reportIdSchema = z.guid();

/** An entry id from a URL or form, lower-cased, or a 404 (never a 500 for a bad id). */
function parseReportId(id) {
  const r = reportIdSchema.safeParse(id);
  if (!r.success) throw new HttpError(404, 'not_found', 'That field entry was not found.');
  return r.data.toLowerCase();
}

/** The person deciding (opts.user or the request's user), or 401: every decision is audited by name. */
function actorOf(opts) {
  const user = opts.user ?? opts.req?.user;
  if (!user) throw new HttpError(401, 'unauthenticated', 'Please sign in.');
  return user;
}

/** The staff time zone (§9.13), for "received" times; a bad setting falls back to config. */
async function staffZone() {
  try {
    return (await getSetting('staff_time_zone')) || config.staffTz;
  } catch {
    return config.staffTz;
  }
}

/** An instant as staff read it ("3 Mar 2026, 2:15 pm"), in the staff zone; '' for none. */
function formatWhen(date, tz) {
  if (!date) return '';
  try {
    return dateTimeFormat(tz).format(date);
  } catch {
    return dateTimeFormat('UTC').format(date);
  }
}

/** Great-circle distance in km, for "about 3 km from the project's public location". */
function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** The latest calendar date anywhere on Earth now (UTC+14), as sync.js bounds a phone's visit dates. */
function latestPossibleDate() {
  return new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * The entry's location for the review screen (staff only): the exact point to five
 * decimals (about a metre), its accuracy, and how far it is from the project's public
 * point, which helps a reviewer spot an entry sent from the wrong place. Without a
 * point, the reason the phone gave (denied, unavailable, skipped).
 */
function gpsView(g, projectPoint) {
  if (g.status !== 'captured' || g.lat == null || g.lon == null) {
    return { status: g.status, captured: false, text: GPS_LABELS[g.status] ?? 'No location.' };
  }
  const acc = g.accuracy != null ? Math.round(g.accuracy) : null;
  const out = {
    status: 'captured',
    captured: true,
    lat: g.lat,
    lon: g.lon,
    accuracy: acc,
    text: `${g.lat.toFixed(5)}, ${g.lon.toFixed(5)}${acc != null ? ` (accurate to about ${acc} m)` : ''}`,
  };
  if (projectPoint) {
    const km = distanceKm(g, projectPoint);
    out.distanceText = km < 1 ? 'Within about 1 km of the project’s public location.' : `About ${Math.round(km)} km from the project’s public location.`;
  }
  return out;
}

// ---------------------------------------------------------------------------------
// Loading entries (shared by the queue and the detail page)

/**
 * Add the joins and columns every entry screen needs to a `field_reports as fr` query:
 * the project (its name, or its business's name for a business project), the project's
 * public point (for the distance), whether it is an example or in Recently deleted,
 * the sender's and reviewer's names, and whether a phone version waits for a choice.
 * Used by getEntry here and by review.js for the To review cards.
 */
export function baseSelect(q) {
  return q
    .join('projects as p', 'p.id', 'fr.project_id')
    .leftJoin('business_profiles as bp', 'bp.project_id', 'p.id')
    .leftJoin('business_profile_versions as bpv', 'bpv.id', db.raw('coalesce(bp.draft_version_id, bp.published_version_id)'))
    .leftJoin('users as su', 'su.id', 'fr.submitted_by')
    .leftJoin('users as ru', 'ru.id', 'fr.reviewed_by')
    .select(
      'fr.*',
      // A business is known by its business name (§10.2), as in the field app.
      db.raw('coalesce(bpv.name, p.name) as project_name'),
      'p.public_lat as project_lat',
      'p.public_lon as project_lon',
      'p.is_example as project_is_example',
      'p.deleted_at as project_deleted_at',
      db.raw("coalesce(nullif(su.display_name, ''), su.email::text) as submitted_by_name"),
      db.raw("coalesce(nullif(ru.display_name, ''), ru.email::text) as reviewed_by_name"),
      db.raw(`${OPEN_CONFLICT_SQL} as has_open_conflict`),
    );
}

/** Check-ins each entry covers, with the other entries that cover them too (§9.7). */
async function loadCheckins(conn, reportIds) {
  const map = new Map(reportIds.map((id) => [id, []]));
  if (!reportIds.length) return map;
  const rows = await conn('field_report_checkins as frc')
    .join('v_checkins as c', 'c.id', 'frc.checkin_id')
    // When the check-in's rule last changed, for "Sent under the earlier plan" (decorate).
    .join('project_checkin_rules as pr', 'pr.id', 'c.rule_id')
    .whereIn('frc.report_id', reportIds)
    .orderBy(['c.due_date', 'c.id'])
    .select('frc.report_id', 'c.*', 'pr.updated_at as rule_updated_at');
  const checkinIds = [...new Set(rows.map((r) => r.id))];
  const covering = checkinIds.length
    ? await conn('field_report_checkins as frc')
        .join('field_reports as fr', 'fr.id', 'frc.report_id')
        .leftJoin('users as u', 'u.id', 'fr.submitted_by')
        .whereIn('frc.checkin_id', checkinIds)
        .whereIn('fr.status', ['pending_review', 'needs_changes', 'approved'])
        .select('frc.checkin_id', 'fr.id', 'fr.status', 'fr.received_at', db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as submitted_by_name"))
    : [];
  for (const r of rows) {
    const others = covering
      .filter((o) => o.checkin_id === r.id && o.id !== r.report_id)
      .map((o) => ({ id: o.id, status: o.status, statusLabel: STATUS_LABELS[o.status], submittedByName: o.submitted_by_name, receivedAt: o.received_at }));
    map.get(r.report_id).push({ row: r, others });
  }
  return map;
}

/** Each entry's numbers: Map(reportId → [{ metricId, value }]), one query for all. */
async function loadMetrics(conn, reportIds) {
  const map = new Map(reportIds.map((id) => [id, []]));
  if (!reportIds.length) return map;
  const rows = await conn('field_metric_values').whereIn('report_id', reportIds).orderBy(['report_id', 'metric_definition_id']).select('report_id', 'metric_definition_id', 'value');
  for (const r of rows) map.get(r.report_id).push({ metricId: r.metric_definition_id, value: Number(r.value) });
  return map;
}

/**
 * Each entry's photos (not deleted), in the order taken, each with its consents and the
 * "could it go on the website?" verdict (photoView). Two queries for all entries: the
 * photos, then every consent linked to any of them. Consent names are dropped for a
 * viewer without consent.manage (consentDetails false).
 */
async function loadPhotos(conn, reportIds, tz, { consentDetails }) {
  const map = new Map(reportIds.map((id) => [id, []]));
  if (!reportIds.length) return map;
  const photos = await conn('media')
    .whereIn('report_id', reportIds)
    .where({ kind: 'field_photo' })
    .whereNull('deleted_at')
    .orderBy([{ column: 'taken_at', order: 'asc', nulls: 'last' }, 'created_at', 'id'])
    .select('id', 'report_id', 'width', 'height', 'people_in_photo', 'keep_internal', 'review_status', 'taken_at', 'alt_text', 'is_example');
  const consents = photos.length
    ? await conn('media_consents as mc')
        .join('consent_records as cr', 'cr.id', 'mc.consent_record_id')
        .whereIn('mc.media_id', photos.map((p) => p.id))
        .orderBy(['mc.media_id', 'cr.obtained_at'])
        .select('mc.media_id', 'cr.*')
    : [];
  for (const p of photos) {
    const own = consents.filter((c) => c.media_id === p.id).map((c) => consentView(c, tz));
    map.get(p.report_id).push(photoView(p, own, { consentDetails }));
  }
  return map;
}

/**
 * Consent records are for admins and editors only (§4 "Consent records: view, add, and
 * record a withdrawal"; viewers have no access, and §5.2 keeps names staff-only). A
 * viewer may still follow a review (§4 "Review field entries: view"), so they get how
 * many records there are and the photo's website verdict, which is computed before
 * this point from the full records, but never who agreed to what. The records are
 * dropped here rather than in the template, so the names never reach a viewer's page.
 */
function consentsFor(views, consentDetails) {
  return consentDetails ? { consents: views, consentCount: views.length, consentsHidden: false } : { consents: [], consentCount: views.length, consentsHidden: true };
}

/** A consent_records row in the words the review screen uses (staff only). */
function consentView(c, tz) {
  const allows = [c.allows_photo && 'photos', c.allows_story && 'their story', c.allows_name && 'their name'].filter(Boolean);
  return {
    id: c.id,
    consenterName: c.consenter_name,
    relationship: c.relationship,
    relationshipLabel: RELATIONSHIP_LABELS[c.relationship] ?? c.relationship,
    subjectKind: c.subject_kind,
    subjectLabel: SUBJECT_LABELS[c.subject_kind] ?? c.subject_kind,
    subjectName: c.subject_name,
    allowsPhoto: c.allows_photo,
    allowsStory: c.allows_story,
    allowsName: c.allows_name,
    allowsText: allows.length ? `Allows ${allows.join(', ')}` : 'Allows nothing to be shown',
    method: c.method,
    methodLabel: METHOD_LABELS[c.method] ?? c.method,
    obtainedAt: c.obtained_at,
    obtainedText: formatWhen(c.obtained_at, tz),
    withdrawnAt: c.withdrawn_at,
    withdrawnText: formatWhen(c.withdrawn_at, tz),
    isExample: c.is_example,
  };
}

/**
 * Whether a photo could appear on the website once approved, by the same rules as
 * v_media_public_usable (§5.3), so the reviewer knows what "Approve photo" will do.
 */
function publicNote(p, consents) {
  if (p.keep_internal) return { usable: false, text: 'Field staff chose to keep it internal, so it never appears on the website.' };
  // A linked consent means someone is shown, whatever the field worker answered, so
  // such a photo falls through to the consent checks below (as in the view).
  if (p.people_in_photo === 'none' && !consents.length) return { usable: true, text: 'No people in it, so it can appear on the website once approved.' };
  if (p.people_in_photo === 'unknown') return { usable: false, text: 'Field staff did not say whether people are in it, so it cannot appear on the website.' };
  if (!consents.length) return { usable: false, text: 'People are in it but no consent is recorded, so it cannot appear on the website.' };
  if (consents.some((c) => !c.allowsPhoto || c.withdrawnAt)) {
    return { usable: false, text: 'Someone in it has not agreed to photos, or withdrew consent, so it cannot appear on the website.' };
  }
  return { usable: true, text: 'Everyone in it agreed to photos, so it can appear on the website once approved.' };
}

/** One photo for the review screen; the URLs go through /media, which checks access. */
function photoView(p, consents, { consentDetails }) {
  const note = publicNote(p, consents);
  return {
    id: p.id,
    thumbUrl: `/media/${p.id}?size=thumb`,
    fullUrl: `/media/${p.id}`,
    width: p.width,
    height: p.height,
    peopleInPhoto: p.people_in_photo,
    peopleLabel: PEOPLE_LABELS[p.people_in_photo] ?? p.people_in_photo,
    keepInternal: p.keep_internal,
    reviewStatus: p.review_status,
    reviewLabel: PHOTO_REVIEW_LABELS[p.review_status] ?? p.review_status,
    takenAt: p.taken_at,
    altText: p.alt_text,
    isExample: p.is_example,
    ...consentsFor(consents, consentDetails),
    usable: note.usable,
    publicText: note.text,
    // What the approve form preselects: approve what could be public, keep the rest
    // internal, so a hurried click never approves a photo nobody may see anyway.
    suggested: note.usable ? 'approve' : 'internal',
  };
}

/**
 * "✓ 1 photo ✓ attendance ✗ report" (§9.7): each requirement of a covered check-in
 * against what the entry holds. Photos count those that have arrived; a post's photos
 * upload after it (§10.7), so a missing one may still be on its way.
 */
function requirementItems(c, { photoCount, metricIds, hasNote, catalog }) {
  const items = [];
  if (c.photos_required > 0) {
    const ok = photoCount >= c.photos_required;
    items.push({ ok, text: plural(c.photos_required, 'photo') + (ok ? '' : ` (${photoCount} arrived so far)`) });
  }
  for (const id of requiredMetricIds({ entryType: c.entry_type, metricIds: idList(c.metric_definition_ids) }, catalog)) {
    items.push({ ok: metricIds.has(id), text: inSentence(catalog.byId.get(id)?.label ?? 'a number') });
  }
  if (c.report_required) items.push({ ok: hasNote, text: 'report' });
  return items;
}

/**
 * "Sent under the earlier plan" (§9.7 with §9.6 "Changes apply to future check-ins
 * only"). A phone keeps upcoming check-ins for days, often offline, and a plan edit
 * changes what those ask for; the field API then keeps the link of a post saved under
 * the plan the phone had, without checking the new requirements (services/sync.js
 * assertRequirementsMet, planAsOf). Nothing stores that this happened (planAsOf is not
 * kept, and version 1.0 adds no column), so the review works it out from what is
 * stored: the check-in is linked, something it asks for now is missing, and its rule
 * changed after the post was saved on the phone (device_created_at).
 *
 * What it can't see: a post saved after the edit on a phone that had not downloaded
 * the new plan yet (device_created_at is later than the edit, but the phone's plan was
 * older). Its missing requirement still shows as ✗, without the explanation. A rule
 * renamed while the post's photos are still uploading shows it too, which is why the
 * sentence says "may".
 * @param {{rule_updated_at: Date|null}} c the v_checkins row with its rule's updated_at
 * @param {{device_created_at: Date|null}} r the entry
 * @param {{ok: boolean}[]} requirements requirementItems(c, …)
 */
function keptUnderEarlierPlan(c, r, requirements) {
  if (!c.rule_updated_at || !r.device_created_at) return false;
  return requirements.some((i) => !i.ok) && new Date(c.rule_updated_at).getTime() > new Date(r.device_created_at).getTime();
}

/**
 * One entry row (baseSelect) plus its loaded check-ins, numbers and photos, in the
 * shape the review views use: labels in plain words, dates formatted on the staff
 * clock, the GPS view, and for each covered check-in a ✓/✗ list of what it asks for.
 * Pure: no database access.
 */
function decorate(r, { checkins, metrics, photos, catalog, tz, today }) {
  const metricIds = new Set(metrics.map((m) => m.metricId));
  const projectPoint = r.project_lat != null && r.project_lon != null ? { lat: Number(r.project_lat), lon: Number(r.project_lon) } : null;
  const gps = gpsView({ status: r.gps_status, lat: num(r.gps_lat), lon: num(r.gps_lon), accuracy: num(r.gps_accuracy_m) }, projectPoint);
  return {
    id: r.id,
    projectId: r.project_id,
    projectName: r.project_name,
    projectDeleted: Boolean(r.project_deleted_at),
    projectPoint,
    entryType: r.entry_type,
    entryTypeLabel: ENTRY_TYPE_LABELS[r.entry_type] ?? r.entry_type,
    status: r.status,
    statusLabel: STATUS_LABELS[r.status] ?? r.status,
    submittedBy: r.submitted_by,
    submittedByName: r.submitted_by_name ?? 'Unknown',
    visitDate: r.visit_date,
    visitDateText: formatDay(r.visit_date, { today }),
    receivedAt: r.received_at,
    receivedText: formatWhen(r.received_at, tz),
    reviewedBy: r.reviewed_by,
    reviewedByName: r.reviewed_by_name,
    reviewedAt: r.reviewed_at,
    reviewedText: formatWhen(r.reviewed_at, tz),
    reviewComment: r.review_comment,
    version: r.version,
    isExample: r.is_example || r.project_is_example,
    note: r.note,
    gps,
    appVersion: r.client_app_version,
    hasOpenConflict: r.has_open_conflict,
    // Same rule as PHOTOS_TO_REVIEW_SQL, from the photos already loaded.
    photosToReview: r.status === 'approved' && photos.some((p) => p.reviewStatus === 'pending'),
    isAdjustment: r.entry_type === 'adjustment',
    metrics: metrics.map((m) => {
      const def = catalog.byId.get(m.metricId);
      return {
        metricId: m.metricId,
        label: def?.label ?? 'A number no longer in use',
        unit: def?.unit ?? '',
        value: m.value,
        // DECISIONS §160: a minus number always shows its sign (a true minus, U+2212),
        // and an adjustment's plus shows "+". A field worker's minus number is a
        // "removal" (an indicator with allows_removals): the words say so.
        valueText: signedText(m.value, r.entry_type === 'adjustment'),
        removed: m.value < 0 && r.entry_type !== 'adjustment',
      };
    }),
    photos,
    checkins: checkins.map(({ row: c, others }) => {
      const requirements = requirementItems(c, { photoCount: photos.length, metricIds, hasNote: hasText(r.note), catalog });
      const earlierPlan = keptUnderEarlierPlan(c, r, requirements);
      return {
        id: c.id,
        name: c.rule_name,
        dueDate: c.due_date,
        dueText: formatDay(c.due_date, { today }),
        state: c.state,
        requirements,
        metricIds: requiredMetricIds({ entryType: c.entry_type, metricIds: idList(c.metric_definition_ids) }, catalog),
        others,
        // §9.7 "Another entry also covers this check-in". Only an approved one completes it.
        otherApproved: others.some((o) => o.status === 'approved'),
        keptUnderEarlierPlan: earlierPlan,
        planChangedText: earlierPlan ? formatWhen(c.rule_updated_at, tz) : null,
      };
    }),
  };
}

/**
 * Decorate many entries at once (the To review list, one entry's page). The extra data
 * is loaded in a fixed number of queries whatever the number of entries (no query per
 * row), in parallel, then joined in memory.
 * @param {import('knex').Knex} conn the connection or transaction to read on
 * @param {object[]} rows baseSelect rows
 * @param {{consentDetails?: boolean}} [opts] pass can(user, 'consent.manage')
 */
export async function decorateAll(conn, rows, { consentDetails = false } = {}) {
  const ids = rows.map((r) => r.id);
  const tz = await staffZone();
  const [catalog, today, checkins, metrics, photos] = await Promise.all([
    metricCatalog(),
    staffToday(),
    loadCheckins(conn, ids),
    loadMetrics(conn, ids),
    loadPhotos(conn, ids, tz, { consentDetails }),
  ]);
  return rows.map((r) => decorate(r, { checkins: checkins.get(r.id), metrics: metrics.get(r.id), photos: photos.get(r.id), catalog, tz, today }));
}

// ---------------------------------------------------------------------------------
// One entry

/** Labels for a snapshot's check-in ids; ids an edit of the plan removed say so. */
async function checkinNames(ids, today) {
  if (!ids.length) return new Map();
  const rows = await db('v_checkins').whereIn('id', ids).select('id', 'rule_name', 'due_date');
  return new Map(rows.map((r) => [r.id, `${r.rule_name} (due ${formatDay(r.due_date, { today })})`]));
}

/**
 * A revision snapshot (the JSON the phone sent, or a staff edit) as labelled lines for
 * the history and the side-by-side table. GPS here is the exact point: staff only.
 */
function snapshotLines(s, { names, catalog }) {
  const metrics = Object.entries(s.metrics ?? {}).map(([id, v]) => {
    const def = catalog.byId.get(Number(id));
    return { key: `metric:${id}`, label: def?.label ?? 'A number no longer in use', value: `${v}${def?.unit ? ` ${def.unit}` : ''}` };
  });
  const gps = s.gps ?? {};
  return [
    { key: 'entryType', label: 'Type of entry', value: ENTRY_TYPE_LABELS[s.entryType] ?? s.entryType ?? '' },
    { key: 'visitDate', label: 'Visit date', value: s.visitDate ? formatDay(s.visitDate) : '' },
    { key: 'note', label: s.entryType === 'story' ? 'Story' : 'Note', value: s.note ?? '' },
    {
      key: 'checkins',
      label: 'Check-ins it covers',
      value: (s.checkinIds ?? []).map((id) => names.get(Number(id)) ?? 'A check-in no longer in the plan').join('; '),
    },
    ...metrics,
    {
      key: 'gps',
      label: 'Location',
      value: gps.status === 'captured' && gps.lat != null ? `${Number(gps.lat).toFixed(5)}, ${Number(gps.lon).toFixed(5)}` : (GPS_LABELS[gps.status] ?? 'No location.'),
    },
    { key: 'photos', label: 'Photos', value: plural((s.photoIds ?? []).length, 'photo') },
  ];
}

/**
 * Two snapshots as rows for a side-by-side table: every line either has, with the
 * ones that differ marked, so the reviewer sees at a glance what the two disagree on.
 */
function compareRows(a, b, ctx) {
  const left = snapshotLines(a, ctx);
  const right = snapshotLines(b, ctx);
  const keys = [...new Set([...left.map((l) => l.key), ...right.map((l) => l.key)])];
  return keys.map((key) => {
    const l = left.find((x) => x.key === key);
    const r = right.find((x) => x.key === key);
    return { key, label: (l ?? r).label, current: l?.value ?? '', phone: r?.value ?? '', differs: (l?.value ?? '') !== (r?.value ?? '') };
  });
}

/**
 * Everything the review screen shows for one entry (§9.7): the entry as in the queue,
 * plus every consent linked to it, the revision history, open conflicts side by side
 * and the draft story made from it.
 * @param {string} id
 * @param {{consentDetails?: boolean}} [opts] include who gave each consent: pass
 *   can(user, 'consent.manage'); without it only the number of records is returned
 *   (see consentsFor)
 */
export async function getEntry(id, { consentDetails = false, user } = {}) {
  // Read-only: no lock and no transaction (a decision re-reads the row under its lock).
  const reportId = parseReportId(id);
  const row = await baseSelect(db('field_reports as fr').where('fr.id', reportId)).first();
  if (!row) throw new HttpError(404, 'not_found', 'That field entry was not found.');
  // R18: an entry of a project in Recently deleted is shown to admins only (read-only);
  // everyone else is told it was not found. Callers that pass no user are services.
  if (row.project_deleted_at && user !== undefined && !can(user, 'projects.delete')) throw new HttpError(404, 'not_found', 'That field entry was not found.');
  const [entry] = await decorateAll(db, [row], { consentDetails });
  const [catalog, tz, today] = await Promise.all([metricCatalog(), staffZone(), staffToday()]);

  // Consents of the entry itself (a story's subject) and of the people in its photos.
  const consentRows = await db('consent_records as cr')
    .where('cr.report_id', reportId)
    .orWhereIn('cr.id', db('media_consents as mc').join('media as m', 'm.id', 'mc.media_id').where('m.report_id', reportId).select('mc.consent_record_id'))
    .orderBy(['cr.obtained_at', 'cr.id'])
    .select('cr.*');
  Object.assign(
    entry,
    consentsFor(
      consentRows.map((c) => consentView(c, tz)),
      consentDetails,
    ),
  );

  const revisions = await db('field_report_revisions as r')
    .leftJoin('users as u', 'u.id', 'r.created_by')
    .leftJoin('users as ru', 'ru.id', 'r.resolved_by')
    .where('r.report_id', reportId)
    .orderBy(['r.created_at', 'r.id'])
    .select(
      'r.*',
      db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as created_by_name"),
      db.raw("coalesce(nullif(ru.display_name, ''), ru.email::text) as resolved_by_name"),
    );
  const current = await currentSnapshot(db, reportId);
  const ids = [...new Set([...(current.checkinIds ?? []), ...revisions.flatMap((r) => r.snapshot.checkinIds ?? [])].map(Number))];
  const names = await checkinNames(ids, today);
  const ctx = { names, catalog };

  entry.revisions = revisions.map((r) => ({
    id: r.id,
    version: r.version,
    baseVersion: r.base_version,
    sourceLabel: r.source === 'device' ? 'From the phone' : 'Edited by staff',
    createdByName: r.created_by_name,
    createdText: formatWhen(r.created_at, tz),
    isConflict: r.is_conflict,
    resolution: r.resolution,
    resolutionLabel: r.resolution === 'kept' ? 'Kept' : r.resolution === 'discarded' ? 'Not used' : r.is_conflict ? 'Waiting for a choice' : null,
    resolvedByName: r.resolved_by_name,
    lines: snapshotLines(r.snapshot, ctx),
  }));
  entry.conflicts = revisions
    .filter((r) => r.is_conflict && !r.resolution)
    .map((r) => ({
      revisionId: r.id,
      createdByName: r.created_by_name,
      createdText: formatWhen(r.created_at, tz),
      baseVersion: r.base_version,
      rows: compareRows(current, r.snapshot, ctx),
    }));

  const story = await db('stories as s')
    .leftJoin('story_versions as v', 'v.id', db.raw('coalesce(s.draft_version_id, s.published_version_id)'))
    .where('s.report_id', reportId)
    .first('s.id', 's.status', 's.project_id', 'v.title', 'v.body');
  entry.story = story ?? null;
  return entry;
}

// ---------------------------------------------------------------------------------
// Decisions

// A required free-text reason ("what needs to change", "why it is rejected").
const commentText = (what, max = 2000) =>
  z
    .string({ error: `Please write ${what}.` })
    .trim()
    .min(1, `Please write ${what}.`)
    .max(max, `Use at most ${max} characters.`);

// The entry version the form was opened at (a hidden field). Optional: an empty value
// skips the stale check (older forms and services).
const expectedVersionSchema = z.preprocess((v) => (v === '' || v == null ? undefined : v), z.coerce.number().int().min(1).optional());

/**
 * Lock one entry row for the rest of the transaction (SELECT … FOR UPDATE), or 404.
 * Every decision starts here, so two reviewers (or a reviewer and a phone's fix) touching
 * the same entry run one after the other, and the second sees the first's result.
 */
export async function lockReport(trx, reportId) {
  const r = await trx('field_reports').where({ id: reportId }).forUpdate().first();
  if (!r) throw new HttpError(404, 'not_found', 'That field entry was not found.');
  return r;
}

/**
 * §4 note 2 as changed by Julian's Round 2 answer (R20): someone else has to approve an
 * entry, except an admin, who may approve (approve photos, confirm a story, correct)
 * their own. Everyone else is refused here and by the database trigger
 * field_reports_self_approval_admin_only. Returns true when an admin passes on their
 * own entry, so the caller flags the audit row (`after.ownEntry: true`).
 * @returns {boolean} whether this is the person's own entry (an admin's, since others throw)
 */
export function assertNotOwn(r, user, verb = 'approve') {
  if (r.submitted_by !== user.id) return false;
  if (hasRole(user, 'admin')) return true;
  throw new HttpError(403, 'own_entry', `You sent this entry yourself, so someone else needs to ${verb} it.`);
}

/**
 * An entry of a project in Recently deleted is not approved (R18): restore the project
 * first. The key-share lock makes the deleted.purge job's FOR UPDATE wait for this
 * approval (or this approval wait for the purge), so an approval is never lost.
 */
async function assertProjectNotDeleted(trx, projectId) {
  const p = await trx('projects').where({ id: projectId }).forKeyShare().first('deleted_at');
  if (p?.deleted_at) throw new HttpError(409, 'project_deleted', 'This entry’s project is in Recently deleted. Restore the project first.');
}

/** May this person approve their own entry? Admins only (R20). */
export function mayApproveOwn(user) {
  return hasRole(user, 'admin');
}

/** 409 unless the entry is still undecided (waiting or sent back). */
export function assertWaiting(r) {
  if (!['pending_review', 'needs_changes'].includes(r.status)) {
    throw new HttpError(409, 'already_decided', `This entry was already ${STATUS_LABELS[r.status].toLowerCase()}. Reload the page to see it.`);
  }
}

/**
 * 409 stale_entry when the entry changed (a phone fix, a staff edit) since the form was
 * opened: the reviewer must see what they are deciding on.
 */
export function assertVersion(r, expected) {
  if (expected != null && r.version !== expected) {
    throw new HttpError(409, 'stale_entry', 'This entry changed since you opened it. Reload the page to see the new version.');
  }
}

/** 409 while a phone version and the current one wait for "Keep this version". */
export async function assertNoOpenConflict(trx, reportId) {
  const open = await trx('field_report_revisions').where({ report_id: reportId, is_conflict: true }).whereNull('resolution').first('id');
  if (open) throw new HttpError(409, 'conflict_open', 'This entry has two versions. Choose which one to keep first.');
}

/**
 * Reject and Withdraw close an entry, so a phone version still waiting for "Keep this
 * version" is marked not used in the same step. Approve refuses instead, because it
 * publishes numbers and the reviewer must know which ones; closing publishes nothing,
 * and refusing would make "take this off the results now" wait on a choice. Leaving
 * the version open would keep the closed entry in the inbox for ever, and keeping it
 * later would quietly reopen the entry. The version stays in the history either way
 * (§9.7 "nothing is lost"), and the caller's audit row names it.
 * @returns {Promise<number[]>} the revisions marked not used
 */
async function closeOpenConflicts(trx, reportId, user) {
  const rows = await trx('field_report_revisions')
    .where({ report_id: reportId, is_conflict: true })
    .whereNull('resolution')
    .update({ resolution: 'discarded', resolved_by: user.id, resolved_at: trx.fn.now() })
    .returning('id');
  return rows.map((x) => x.id);
}

/** Which of these pictures the public may see right now (§5.3 v_media_public_usable). */
export async function usableAmong(trx, mediaIds) {
  if (!mediaIds.length) return new Set();
  return new Set(await trx('v_media_public_usable').whereIn('media_id', mediaIds).pluck('media_id'));
}

const INTERNAL_FALLBACK_NOTE = 'Photo kept internal by a reviewer: the picture was taken off the website';

/**
 * "Keep internal only" on a photo the website may already show (a change of mind after
 * approval) makes it unusable, so every cover, business photo, pin and image block that
 * chose it moves to its fallback in the same transaction (CONVENTIONS "fallBackFromMedia
 * … call it from any change that makes a picture unusable", §9.9). Without this the
 * public would still be safe, because pages check usability when they read, but the
 * admin would go on naming a hidden picture as live, and the next unrelated publish of
 * that record would fail on it with no hint of why.
 */
export async function fallBackFromHidden(trx, wereUsable, nowInternal, { user, req }) {
  const hidden = nowInternal.filter((id) => wereUsable.has(id));
  if (!hidden.length) return { changed: [], needsAttention: [] };
  return fallBackFromMedia(trx, hidden, { user, req, changeNote: INTERNAL_FALLBACK_NOTE });
}

// What the To review card's form sends. The records are keyed by photo id (a UUID) or
// check-in id; values outside the listed choices fail validation (a ZodError, which the
// error handler answers as a form error), so a forged field can't set any other status.
export const decisionSchema = z.object({
  expectedVersion: expectedVersionSchema,
  // The card's "Website: OK / No" per photo (Projects → To review, brief 2.3.6).
  photoDecisions: z.record(z.guid(), z.enum(['approve', 'internal'])).default({}),
  // "People shown: No / Yes" per photo; Yes needs a consent that allows photos.
  photoPeople: z.record(z.guid(), z.enum(['none', 'yes'])).default({}),
  // The consent record that covers the people shown (picked or recorded on the card).
  photoConsents: z.record(z.guid(), z.guid()).default({}),
  // The §9.7 "same check-in" choice: does this entry complete the check-in ('this') or
  // does another entry ('other')?
  checkinChoices: z.record(z.string().regex(/^[1-9]\d{0,15}$/), z.enum(['this', 'other'])).default({}),
});

// The card's choice → media.review_status ('rejected' reads "internal only" on screen).
const PHOTO_STATUS = { approve: 'approved', internal: 'rejected' };

/** A photo refusal on the review card, naming the photo so the reviewer can find it. */
function photoProblem(code, mediaId, n, message) {
  return new HttpError(422, code, `Photo ${n}: ${message}`, { field: `people-${mediaId}`, mediaId });
}

/**
 * The photo half of a review (brief 2.3.6): each photo's "Website: OK / No", "People
 * shown: No / Yes" and the consent that covers the people in it. What the public may
 * see is still decided by v_media_public_usable alone (review_status approved, not
 * kept internal by the worker, and either nobody shown or a linked consent allowing
 * photos); this only feeds it. The rules, checked before anything changes:
 *   * Website OK needs a People answer (the phone's own answer counts; "the field
 *     worker did not say" does not), so a photo is never public by accident;
 *   * Website OK with people shown needs a consent that allows photos and is in force:
 *     the one chosen on the card, or one the phone already linked;
 *   * a photo the field worker asked to keep internal can't be OK.
 * Lock order matches a consent withdrawal (services/consent.js): the chosen consents
 * are share-locked first, then the photos, so the two queue instead of deadlocking.
 * @param {import('knex').Knex.Transaction} trx
 * @param {{id: string}} r the locked field_reports row
 * @param {{photoDecisions: object, photoPeople: object, photoConsents: object}} p decisionSchema output
 * @param {{user: object, req?: object, onlyPending?: boolean}} opts
 * @returns {Promise<{photoChanges: object[], unreviewed: number, fallback: {changed: any[], needsAttention: any[]}}>}
 */
export async function applyPhotoReview(trx, r, p, { user, req, onlyPending = false }) {
  const photos = await trx('media')
    .where({ report_id: r.id, kind: 'field_photo' })
    .whereNull('deleted_at')
    .modify((q) => {
      if (onlyPending) q.where('review_status', 'pending');
    })
    .orderBy([{ column: 'taken_at', order: 'asc', nulls: 'last' }, 'created_at', 'id'])
    .select('id', 'review_status', 'people_in_photo', 'keep_internal');
  // "Photo 2" in an error message is the photo's place on the card (same order).
  const numberOf = new Map(photos.map((ph, i) => [ph.id, i + 1]));
  // Only photos of this entry are looked at: a decision posted for another entry's photo
  // id is simply ignored, so the form can't reach someone else's photo.
  const decided = photos.filter((ph) => p.photoDecisions[ph.id]);
  const linked = decided.length
    ? await trx('media_consents as mc')
        .join('consent_records as cr', 'cr.id', 'mc.consent_record_id')
        .whereIn('mc.media_id', decided.map((ph) => ph.id))
        .select('mc.media_id', 'cr.allows_photo', 'cr.withdrawn_at')
    : [];

  // 1. Validate every decided photo before touching anything.
  const wantedConsents = new Set();
  for (const ph of decided) {
    const n = numberOf.get(ph.id);
    const decision = p.photoDecisions[ph.id];
    const consentId = p.photoConsents[ph.id] ?? null;
    if (consentId) wantedConsents.add(consentId.toLowerCase());
    if (decision !== 'approve') continue;
    if (ph.keep_internal) throw photoProblem('kept_internal', ph.id, n, 'the field worker asked to keep this photo internal, so set Website to No.');
    const people = p.photoPeople[ph.id] ?? (ph.people_in_photo === 'unknown' ? null : ph.people_in_photo);
    if (!people) throw photoProblem('people_required', ph.id, n, 'say whether people are shown in it, or set Website to No.');
    if (people === 'yes' && !consentId) {
      const own = linked.filter((l) => l.media_id === ph.id);
      if (!own.length || own.some((l) => !l.allows_photo || l.withdrawn_at)) {
        throw photoProblem('consent_required', ph.id, n, 'choose the consent that covers the people in it, or set Website to No.');
      }
    }
  }
  const consents = wantedConsents.size
    ? await trx('consent_records as c')
        .leftJoin('field_reports as cr', 'cr.id', 'c.report_id')
        .whereIn('c.id', [...wantedConsents])
        .orderBy('c.id')
        .forShare('c')
        .select('c.id', 'c.allows_photo', 'c.withdrawn_at', 'cr.project_id as report_project_id')
    : [];
  const consentById = new Map(consents.map((c) => [c.id, c]));
  for (const ph of decided) {
    const consentId = p.photoConsents[ph.id]?.toLowerCase();
    if (!consentId) continue;
    const n = numberOf.get(ph.id);
    const c = consentById.get(consentId);
    if (!c) throw photoProblem('consent_not_found', ph.id, n, 'that consent record was not found. Choose another.');
    if (c.withdrawn_at) throw photoProblem('consent_withdrawn', ph.id, n, 'that consent was withdrawn. Choose another, or set Website to No.');
    if (!c.allows_photo) throw photoProblem('consent_not_for_photos', ph.id, n, 'that consent does not allow photos. Choose another, or set Website to No.');
    // The card offers this project's consents and those recorded without an entry
    // (review.js photoConsentChoices); one given for another project's entry is someone else.
    if (c.report_project_id != null && Number(c.report_project_id) !== Number(r.project_id)) {
      throw photoProblem('consent_other_project', ph.id, n, 'that consent was given for another project’s entry. Choose one for this project.');
    }
  }

  // 2. Lock the photos, note which the website may show now, then apply.
  if (decided.length) {
    await trx('media').whereIn('id', decided.map((ph) => ph.id)).orderBy('id').forUpdate().select('id');
  }
  const wereUsable = await usableAmong(
    trx,
    decided.filter((ph) => ph.review_status === 'approved').map((ph) => ph.id),
  );
  const photoChanges = [];
  for (const ph of decided) {
    const status = PHOTO_STATUS[p.photoDecisions[ph.id]];
    const people = p.photoPeople[ph.id] ?? null;
    const consentId = p.photoConsents[ph.id]?.toLowerCase() ?? null;
    const patch = {};
    if (status !== ph.review_status) patch.review_status = status;
    if (people && people !== ph.people_in_photo) patch.people_in_photo = people;
    if (Object.keys(patch).length) await trx('media').where({ id: ph.id }).update(patch);
    let consentAdded = false;
    if (consentId && (people ?? ph.people_in_photo) === 'yes') {
      const ins = await trx('media_consents').insert({ media_id: ph.id, consent_record_id: consentId }).onConflict(['media_id', 'consent_record_id']).ignore().returning('media_id');
      consentAdded = ins.length > 0;
    }
    if (Object.keys(patch).length || consentAdded) {
      photoChanges.push({
        mediaId: ph.id,
        from: ph.review_status,
        to: status,
        ...(patch.people_in_photo ? { people: patch.people_in_photo } : {}),
        ...(consentAdded ? { consentId } : {}),
      });
    }
  }
  // Photos the form said nothing about stay pending (for example one that uploaded after
  // the card was drawn); the caller reports how many, and the entry stays in To review.
  const unreviewed = photos.filter((ph) => !p.photoDecisions[ph.id] && ph.review_status === 'pending').length;
  const fallback = await fallBackFromHidden(
    trx,
    wereUsable,
    photoChanges.filter((c) => c.to === 'rejected').map((c) => c.mediaId),
    { user, req },
  );
  return { photoChanges, unreviewed, fallback };
}

/**
 * A draft story from an approved story entry (§9.7) when the entry's story subject
 * agreed to share their story. The editor polishes and publishes it from the project's
 * Stories tab (§9.6); nothing goes public here. The story itself is made by
 * services/stories.js createStoryFromEntry, the one place that picks the consent,
 * share-locks it against a withdrawal racing this approval and audits story.create; a
 * story body holds 1500 characters and a note 2000 (§5.2), so a longer note is
 * shortened there and the full text stays on the entry.
 */
async function draftStory(trx, r, user, req) {
  if (r.entry_type !== 'story' || !hasText(r.note)) return { created: false, reason: 'not_a_story' };
  const out = await createStoryFromEntry(r.id, { trx, user, req });
  return { ...out, truncated: out.created && r.note.trim().length > STORY_BODY_MAX };
}

/**
 * An entry's numbers as the below-0 rule reads them (services/adjustments.js
 * belowZeroProblem): one { metricId, value, date } per number, dated `date`.
 */
async function entryValues(trx, reportId, date) {
  const rows = await trx('field_metric_values').where({ report_id: reportId }).select('metric_definition_id', 'value');
  return rows.map((v) => ({ metricId: Number(v.metric_definition_id), value: Number(v.value), date }));
}

/**
 * Approve (§9.7): the covered check-ins become done and the numbers start counting
 * (both through the views), photos get the reviewer's choices, a story entry with a
 * story consent becomes a draft story. Allowed from "waiting" and "sent back for
 * changes" (a reviewer may change their mind), never on one's own entry or while a
 * conflict is open.
 * @param {string} id
 * @param {unknown} input { expectedVersion, photoDecisions, checkinChoices }
 * @param {{req?: object, user?: object}} opts
 */
export async function approveEntry(id, input, opts = {}) {
  const reportId = parseReportId(id);
  const user = actorOf(opts);
  const p = decisionSchema.parse(input ?? {});
  const out = await db.transaction(async (trx) => {
    const r = await lockReport(trx, reportId);
    const ownEntry = assertNotOwn(r, user);
    assertWaiting(r);
    assertVersion(r, p.expectedVersion);
    await assertNoOpenConflict(trx, reportId);
    await assertProjectNotDeleted(trx, r.project_id);
    // An adjustment's take-off must not take the project below 0 once approved
    // (DECISIONS §160), counted again here under the project lock; nor may a field
    // worker's minus number ("Removed / lost", DECISIONS §161).
    if (r.entry_type === 'adjustment') {
      const v = await trx('field_metric_values').where({ report_id: reportId }).first('metric_definition_id', 'value');
      if (v) {
        await checkAdjustmentChange(trx, { reportId, projectId: r.project_id, metricId: Number(v.metric_definition_id), value: Number(v.value), appliesTo: r.visit_date });
      }
    } else {
      const values = await entryValues(trx, reportId, r.visit_date);
      if (values.some((v) => v.value < 0)) {
        await assertNotBelowZero(trx, { projectId: r.project_id, reportId, after: values, advice: 'Send it back, or correct its number, before approving.' });
      }
    }

    // The same check-in covered by more than one entry (§9.7): the reviewer chooses
    // which entry completes it. Unless told otherwise, an approved entry that already
    // completes it keeps it, so approving a second entry never silently moves credit.
    // For each check-in this entry covers, find the other live entries that cover it too.
    // 'other' drops this entry's link (it stays an approved entry, just not the one that
    // completes the check-in); 'this' takes the check-in from any approved entry that had
    // it, so exactly one approved entry completes each check-in.
    const links = await trx('field_report_checkins').where({ report_id: reportId }).pluck('checkin_id');
    const released = [];
    const taken = [];
    for (const checkinId of links) {
      const others = await trx('field_report_checkins as frc')
        .join('field_reports as fr', 'fr.id', 'frc.report_id')
        .where('frc.checkin_id', checkinId)
        .whereNot('frc.report_id', reportId)
        .whereIn('fr.status', ['pending_review', 'needs_changes', 'approved'])
        .select('fr.id', 'fr.status');
      if (!others.length) continue;
      const choice = p.checkinChoices[String(checkinId)] ?? (others.some((o) => o.status === 'approved') ? 'other' : 'this');
      if (choice === 'other') {
        await trx('field_report_checkins').where({ report_id: reportId, checkin_id: checkinId }).del();
        released.push(checkinId);
      } else {
        for (const o of others.filter((x) => x.status === 'approved')) {
          await trx('field_report_checkins').where({ report_id: o.id, checkin_id: checkinId }).del();
          taken.push({ checkinId, fromReportId: o.id });
        }
      }
    }

    // The one stored change that makes the numbers count and the check-ins done: the
    // views read status = 'approved'. reviewed_at is also the follower emails' clock.
    await trx('field_reports')
      .where({ id: reportId })
      .update({ status: 'approved', reviewed_by: user.id, reviewed_at: trx.fn.now(), review_comment: null });
    // The story (which share-locks its consent) comes before the photo rows are touched:
    // a consent withdrawal locks the consent, then its photos (services/consent.js), so
    // taking them in the same order here means the two queue instead of deadlocking.
    const story = await draftStory(trx, r, user, opts.req);

    // An entry approved before can be waiting again (a phone version was kept), so a
    // photo may already be on the website when this form sets Website to No.
    const { photoChanges, unreviewed: unreviewedPhotos, fallback } = await applyPhotoReview(trx, r, p, { user, req: opts.req });

    await audit(
      auditRequest(opts.req, user),
      {
        action: 'report.approve',
        entityType: 'field_report',
        entityId: reportId,
        before: { status: r.status, version: r.version },
        after: {
          status: 'approved',
          version: r.version,
          photos: photoChanges,
          checkinsLeftToAnotherEntry: released,
          checkinsTakenFromAnotherEntry: taken,
          storyId: story.created ? story.storyId : null,
          ...(fallback.changed.length || fallback.needsAttention.length ? { recordsChanged: fallback.changed, needsAttention: fallback.needsAttention } : {}),
          ...(ownEntry ? { ownEntry: true } : {}),
        },
      },
      trx,
    );
    return { status: 'approved', story, released, taken, unreviewedPhotos, recordsChanged: fallback.changed.length, needsAttention: fallback.needsAttention.length };
  });
  // The fallback publishes under savepoints, which release before this commit; clearing
  // the CMS cache only now keeps a request in between from caching the old pictures.
  if (out.recordsChanged) clearCache();
  return out;
}

/**
 * Needs changes (§9.7): a comment is required; the phone shows it after its next sync
 * (bootstrap myReports reads review_comment, and the status change moves updated_at so
 * a `since` pull includes it). The entry stays out of results until fixed and approved.
 */
export async function sendBack(id, input, opts = {}) {
  // Caller: POST from a To review card (projects-review.js, entries.review). Sending back
  // one's own entry is allowed: it approves nothing. Audit: report.needs_changes.
  const reportId = parseReportId(id);
  const user = actorOf(opts);
  const p = z.object({ comment: commentText('what needs to change'), expectedVersion: expectedVersionSchema }).parse(input ?? {});
  return db.transaction(async (trx) => {
    const r = await lockReport(trx, reportId);
    assertWaiting(r);
    assertVersion(r, p.expectedVersion);
    await assertProjectNotDeleted(trx, r.project_id);
    await trx('field_reports')
      .where({ id: reportId })
      .update({ status: 'needs_changes', reviewed_by: user.id, reviewed_at: trx.fn.now(), review_comment: p.comment });
    await audit(
      auditRequest(opts.req, user),
      { action: 'report.needs_changes', entityType: 'field_report', entityId: reportId, reason: p.comment, before: { status: r.status, reviewComment: r.review_comment }, after: { status: 'needs_changes' } },
      trx,
    );
    return { status: 'needs_changes' };
  });
}

/**
 * Reject (§9.7): a reason is required; the covered check-ins go back to due or overdue
 * (v_checkins ignores rejected entries). Photos nobody had reviewed are marked internal
 * only, so a photo from a rejected entry is never offered for the website.
 */
export async function rejectEntry(id, input, opts = {}) {
  // Callers: the entry page (entries.js) and Data → Tables (data.js). Audit: report.reject.
  const reportId = parseReportId(id);
  const user = actorOf(opts);
  const p = z.object({ reason: commentText('why it is rejected'), expectedVersion: expectedVersionSchema }).parse(input ?? {});
  return db.transaction(async (trx) => {
    const r = await lockReport(trx, reportId);
    assertWaiting(r);
    assertVersion(r, p.expectedVersion);
    await assertProjectNotDeleted(trx, r.project_id);
    await trx('field_reports')
      .where({ id: reportId })
      .update({ status: 'rejected', reviewed_by: user.id, reviewed_at: trx.fn.now(), review_comment: p.reason });
    const photos = await trx('media').where({ report_id: reportId, kind: 'field_photo', review_status: 'pending' }).update({ review_status: 'rejected' }).returning('id');
    const notUsed = await closeOpenConflicts(trx, reportId, user);
    await audit(
      auditRequest(opts.req, user),
      {
        action: 'report.reject',
        entityType: 'field_report',
        entityId: reportId,
        reason: p.reason,
        before: { status: r.status },
        after: { status: 'rejected', photosKeptInternal: photos.map((x) => x.id), ...(notUsed.length ? { phoneVersionsNotUsed: notUsed } : {}) },
      },
      trx,
    );
    return { status: 'rejected', phoneVersionsNotUsed: notUsed.length };
  });
}

/**
 * Withdraw an approved entry (§9.7, reason required): its numbers leave the results and
 * its check-ins go back to their time-based state, both through the views. Its photos
 * and any story made from it are left as they are: they may already be on pages, and
 * removing what people may see has its own path (consent withdrawal, §9.9, and the
 * story's Unpublish), so a wrong number never breaks a page.
 */
export async function withdrawEntry(id, input, opts = {}) {
  // Callers: the entry page (entries.js) and Data → Tables (data.js). Audit: report.withdraw.
  const reportId = parseReportId(id);
  const user = actorOf(opts);
  const p = z.object({ reason: commentText('why it is withdrawn'), expectedVersion: expectedVersionSchema }).parse(input ?? {});
  return db.transaction(async (trx) => {
    const r = await lockReport(trx, reportId);
    if (r.status !== 'approved') throw new HttpError(409, 'not_approved', 'Only an approved entry can be withdrawn.');
    assertVersion(r, p.expectedVersion);
    // R18: withdrawing would also turn a project "kept for the record" into one the
    // purge job deletes for good.
    await assertProjectNotDeleted(trx, r.project_id);
    // DECISIONS §161: its numbers leave the totals, which must not take the project below
    // 0 (a removal or take-off counted against them stays). Withdrawing a removal or a
    // take-off raises the total, so it always goes through.
    await assertNotBelowZero(trx, {
      projectId: r.project_id,
      reportId,
      before: await entryValues(trx, reportId, r.visit_date),
      after: [],
      field: false,
      advice: 'Withdraw or correct the removals and take-offs that rely on it first.',
    });
    await trx('field_reports')
      .where({ id: reportId })
      .update({ status: 'withdrawn', reviewed_by: user.id, reviewed_at: trx.fn.now(), review_comment: p.reason });
    const notUsed = await closeOpenConflicts(trx, reportId, user);
    await audit(
      auditRequest(opts.req, user),
      {
        action: 'report.withdraw',
        entityType: 'field_report',
        entityId: reportId,
        reason: p.reason,
        before: { status: 'approved', reviewedBy: r.reviewed_by, reviewedAt: r.reviewed_at },
        after: { status: 'withdrawn', ...(notUsed.length ? { phoneVersionsNotUsed: notUsed } : {}) },
      },
      trx,
    );
    return { status: 'withdrawn', phoneVersionsNotUsed: notUsed.length };
  });
}

/**
 * One photo's decision outside the approve form: a photo that arrived after the entry
 * was approved, or a change of mind (§9.7 per-photo "Approve photo" / "Keep internal
 * only"). Only on approved entries; before that, the approve form decides.
 */
export async function setPhotoDecision(id, mediaId, decisionInput, opts = {}) {
  // Caller: POST /admin/entries/:id/photos/:mediaId (entries.review). Approving a photo
  // of one's own entry is an admin-only exception (assertNotOwn); keeping one internal
  // is always allowed. Audit: media.review. Unlike the card's form this does not ask
  // about people or consent: the photo's public use is still decided by
  // v_media_public_usable from what is already recorded.
  const reportId = parseReportId(id);
  const user = actorOf(opts);
  const decision = z.enum(['approve', 'internal']).parse(decisionInput);
  const mid = z.guid().safeParse(mediaId);
  if (!mid.success) throw new HttpError(404, 'not_found', 'That photo was not found.');
  const out = await db.transaction(async (trx) => {
    const r = await lockReport(trx, reportId);
    if (r.status !== 'approved') throw new HttpError(409, 'not_approved', 'Decide on the photos when you approve the entry.');
    const ownEntry = decision === 'approve' && assertNotOwn(r, user);
    await assertProjectNotDeleted(trx, r.project_id);
    // Locked so a consent link or withdrawal touching this photo waits for this
    // decision, and the "was it public?" answer below can't go stale before the update.
    const photo = await trx('media').where({ id: mid.data.toLowerCase(), report_id: reportId, kind: 'field_photo' }).whereNull('deleted_at').forUpdate().first('id', 'review_status');
    if (!photo) throw new HttpError(404, 'not_found', 'That photo was not found.');
    const status = PHOTO_STATUS[decision];
    if (status === photo.review_status) return { changed: false, reviewStatus: status, recordsChanged: 0, needsAttention: 0 };
    const wereUsable = decision === 'internal' ? await usableAmong(trx, [photo.id]) : new Set();
    await trx('media').where({ id: photo.id }).update({ review_status: status });
    const fallback = await fallBackFromHidden(trx, wereUsable, decision === 'internal' ? [photo.id] : [], { user, req: opts.req });
    await audit(
      auditRequest(opts.req, user),
      {
        action: 'media.review',
        entityType: 'media',
        entityId: photo.id,
        before: { reviewStatus: photo.review_status },
        after: {
          reviewStatus: status,
          reportId,
          ...(fallback.changed.length || fallback.needsAttention.length ? { recordsChanged: fallback.changed, needsAttention: fallback.needsAttention } : {}),
          ...(ownEntry ? { ownEntry: true } : {}),
        },
      },
      trx,
    );
    return { changed: true, reviewStatus: status, recordsChanged: fallback.changed.length, needsAttention: fallback.needsAttention.length };
  });
  if (out.recordsChanged) clearCache();
  return out;
}

/**
 * Photos that arrived after their entry was approved (they keep the entry in To
 * review): the same card decides them, with the same rules (applyPhotoReview), and
 * each changed photo is audited as media.review.
 * @param {string} id
 * @param {unknown} input decisionSchema fields
 * @param {{req?: object, user?: object}} opts
 */
export async function reviewPendingPhotos(id, input, opts = {}) {
  const reportId = parseReportId(id);
  const user = actorOf(opts);
  const p = decisionSchema.parse(input ?? {});
  const out = await db.transaction(async (trx) => {
    const r = await lockReport(trx, reportId);
    if (r.status !== 'approved') throw new HttpError(409, 'not_approved', 'Decide on the photos when you approve the entry.');
    const ownEntry = Object.values(p.photoDecisions).includes('approve') && assertNotOwn(r, user);
    await assertProjectNotDeleted(trx, r.project_id);
    const { photoChanges, unreviewed, fallback } = await applyPhotoReview(trx, r, p, { user, req: opts.req, onlyPending: true });
    for (const c of photoChanges) {
      await audit(
        auditRequest(opts.req, user),
        {
          action: 'media.review',
          entityType: 'media',
          entityId: c.mediaId,
          before: { reviewStatus: c.from },
          after: {
            reviewStatus: c.to,
            reportId,
            ...(c.people ? { people: c.people } : {}),
            ...(c.consentId ? { consentId: c.consentId } : {}),
            ...(fallback.changed.length || fallback.needsAttention.length ? { recordsChanged: fallback.changed, needsAttention: fallback.needsAttention } : {}),
            ...(ownEntry && c.to === 'approved' ? { ownEntry: true } : {}),
          },
        },
        trx,
      );
    }
    return { status: 'approved', photosChanged: photoChanges.length, unreviewedPhotos: unreviewed, recordsChanged: fallback.changed.length, needsAttention: fallback.needsAttention.length };
  });
  if (out.recordsChanged) clearCache();
  return out;
}

// The Stories → Confirm form: the card's photo choices plus the consent, the story's
// title and body (edited from the worker's note) and "Put it on the website".
const confirmStorySchema = decisionSchema.extend({
  consentRecordId: z.preprocess((v) => (v === '' || v == null ? undefined : v), z.guid({ error: 'Choose whose consent covers this story.' })),
  title: z.string({ error: 'Give the story a title.' }).trim().min(1, 'Give the story a title.').max(120, 'Use at most 120 characters for the title.'),
  body: z.string({ error: 'Write the story.' }).trim().min(1, 'Write the story.').max(STORY_BODY_MAX, `Use at most ${STORY_BODY_MAX} characters for the story.`),
  onWebsite: z.preprocess((v) => v === true || v === '1' || v === 'on' || v === 'true', z.boolean()).default(false),
});

/**
 * Confirm a field story's consent (Projects → Stories, overnight decision "field
 * stories arrive as stories waiting for consent"). A story sent from the field app is
 * a story entry waiting for review; it becomes a story only here, once staff record or
 * pick the consent of the person it is about, so stories.consent_record_id stays a
 * database rule. One transaction: the entry is approved, its photo decided (same rules
 * as the review card), the story drafted with that consent and, when asked and allowed,
 * put on the website (the publish gate may refuse a name: then nothing is saved).
 * @param {string} reportId
 * @param {unknown} input confirmStorySchema
 * `projectShown` (when published) is false while the project is hidden from the
 * website: the story is published but not public until the project is shown.
 * @param {{req?: object, user?: object}} opts
 * @returns {Promise<{storyId: string, published: boolean, projectShown: boolean, projectId: number}>}
 */
export async function confirmFieldStory(reportId, input, opts = {}) {
  const id = parseReportId(reportId);
  const user = actorOf(opts);
  const p = confirmStorySchema.parse(input ?? {});
  if (p.onWebsite && !can(user, 'website.publish')) throw new HttpError(403, 'forbidden', 'You do not have permission to put stories on the website.');
  const out = await db.transaction(async (trx) => {
    const r = await lockReport(trx, id);
    if (r.entry_type !== 'story') throw new HttpError(409, 'not_a_story', 'This entry is not a story.');
    assertWaiting(r);
    const ownEntry = assertNotOwn(r, user, 'confirm');
    assertVersion(r, p.expectedVersion);
    await assertNoOpenConflict(trx, id);
    await assertProjectNotDeleted(trx, r.project_id);
    const existing = await trx('stories').where({ report_id: id }).first('id');
    if (existing) throw new HttpError(409, 'story_exists', 'This story was already confirmed. Reload the page to see it.');

    // FOR SHARE: a consent withdrawal (which updates this row) waits until this
    // transaction ends, so a story can't be confirmed on a consent withdrawn mid-way.
    const consent = await trx('consent_records').where({ id: p.consentRecordId.toLowerCase() }).forShare().first();
    const problem = storyConsentProblem(consent);
    if (problem) throw new HttpError(422, problem.code, problem.message, { field: 'consentRecordId' });
    if (consent.report_id && consent.report_id !== id) {
      const owner = await trx('field_reports').where({ id: consent.report_id }).first('project_id');
      if (owner?.project_id !== r.project_id) {
        throw new HttpError(422, 'consent_other_project', 'That consent was given for another project’s entry. Choose one for this project.', { field: 'consentRecordId' });
      }
    }

    // A story entry's minus number may not take the project below 0 either (DECISIONS §161).
    const values = await entryValues(trx, id, r.visit_date);
    if (values.some((v) => v.value < 0)) {
      await assertNotBelowZero(trx, { projectId: r.project_id, reportId: id, after: values, field: false, advice: 'Send it back, or correct its number, before confirming.' });
    }
    await trx('field_reports').where({ id }).update({ status: 'approved', reviewed_by: user.id, reviewed_at: trx.fn.now(), review_comment: null });
    const { photoChanges, fallback } = await applyPhotoReview(trx, r, p, { user, req: opts.req });
    const project = await trx('projects').where({ id: r.project_id }).first('id', 'name', 'is_example');
    const story = await insertStoryIn(trx, { project, report: r, consent, title: p.title, body: p.body, changeNote: 'Confirmed from the field app' }, { user, req: opts.req });
    let published = false;
    let projectShown = true;
    if (p.onWebsite) {
      const pub = await publishStoryIn(trx, story.id, { user, req: opts.req });
      published = pub.published;
      projectShown = pub.projectShown;
    }
    await audit(
      auditRequest(opts.req, user),
      {
        action: 'report.approve',
        entityType: 'field_report',
        entityId: id,
        before: { status: r.status, version: r.version },
        after: {
          status: 'approved',
          version: r.version,
          storyId: story.id,
          consentRecordId: consent.id,
          photos: photoChanges,
          ...(fallback.changed.length || fallback.needsAttention.length ? { recordsChanged: fallback.changed, needsAttention: fallback.needsAttention } : {}),
          ...(ownEntry ? { ownEntry: true } : {}),
        },
      },
      trx,
    );
    return { storyId: story.id, published, projectShown, projectId: r.project_id, recordsChanged: fallback.changed.length };
  });
  if (out.recordsChanged) clearCache();
  return out;
}

// ---------------------------------------------------------------------------------
// Staff edits and conflicts (§9.7 "When two people edit the same record before syncing")

// One number on the staff edit form: empty means "no value" (the number is removed from
// the entry), otherwise a finite number up to a trillion either way. A minus number is
// only kept for an adjustment or an indicator that allows removals (DECISIONS §160):
// staffEdit checks that against the entry and the indicator (checkSigns).
const metricInput = z.preprocess(
  (v) => (v === '' || v == null ? null : v),
  z.coerce.number({ error: 'Enter a number.' }).finite('Enter a number.').min(-1e12, 'That number is too large.').max(1e12, 'That number is too large.').nullable(),
);

const VISIT_DATE_RANGE = 'Enter the day of the visit: a date from 2000 up to today.';

const staffEditSchema = z.object({
  expectedVersion: z.coerce.number({ error: 'Reload the page and try again.' }).int().min(1),
  // One message for a missing, cleared or malformed date: the form's date picker sends
  // '' when cleared, which the format check would otherwise answer first. The latest
  // date anywhere on Earth is only a first bound: staffEdit then holds a changed date to
  // today on the staff clock.
  visitDate: z.iso
    .date({ error: 'Enter the day of the visit, as a date like 2026-03-15.' })
    .refine((d) => d >= '2000-01-01' && d <= latestPossibleDate(), VISIT_DATE_RANGE),
  note: z.preprocess((v) => (typeof v === 'string' && !v.trim() ? null : v), z.string().trim().max(2000, 'Use at most 2000 characters.').nullable()).default(null),
  metrics: z.record(z.string().regex(/^[1-9]\d{0,15}$/), metricInput).default({}),
});

// Two snapshots are the same when their JSON is. Both come from currentSnapshot with the
// same key order, and the edited numbers are sorted by id, so the comparison is fair.
function sameSnapshot(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Keep the post as it arrived as revision 1 before anything overwrites it (as sync.js does). */
async function keepOriginal(trx, r) {
  if (r.version !== 1) return;
  const has = await trx('field_report_revisions').where({ report_id: r.id, version: 1, is_conflict: false }).first('id');
  if (has) return;
  await trx('field_report_revisions').insert({
    report_id: r.id,
    version: 1,
    source: 'device',
    base_version: 0,
    snapshot: await currentSnapshot(trx, r.id),
    is_conflict: false,
    created_by: r.submitted_by,
  });
}

/**
 * The staff edit's numbers, against the catalog: an unknown indicator is refused
 * outright (422), a fraction in a whole-number indicator or a percentage over 100 is a
 * field error. Every field error is collected; the first one is the message.
 */
function validateNumbers(metrics, catalog) {
  const errors = {};
  for (const [id, value] of Object.entries(metrics)) {
    if (value == null) continue;
    const def = catalog.byId.get(Number(id));
    if (!def) throw new HttpError(422, 'unknown_number', 'One of the numbers is not one SRCA counts.');
    const isPercent = ['percent', '%'].includes(def.unit.trim().toLowerCase());
    if (def.valueType === 'integer' && !Number.isInteger(value)) errors[`metric-${id}`] = `${def.label} is counted in whole numbers.`;
    else if (isPercent && value > 100) errors[`metric-${id}`] = `${def.label} is a percentage, so at most 100.`;
  }
  const first = Object.entries(errors)[0];
  if (first) throw new HttpError(422, 'invalid_number', first[1], { field: first[0], fields: errors });
}

/**
 * Which of these indicators take a field worker's minus number (DECISIONS §160): those
 * switched to "Allows removals", added up and not a percentage, the trigger's rule.
 * Used by checkSigns and the correction form (routes/admin/entries.js editableNumbers).
 * @param {number[]} ids
 * @returns {Promise<Set<number>>}
 */
export async function removalMetricIds(ids, conn = db) {
  if (!ids.length) return new Set();
  const rows = await conn('metric_definitions').whereIn('id', ids).where({ allows_removals: true, aggregation: 'sum' }).whereRaw("lower(btrim(unit)) not in ('percent', '%')").select('id');
  return new Set(rows.map((m) => Number(m.id)));
}

/**
 * DECISIONS §160 on a staff edit, under the entry's lock: a minus number only for an
 * adjustment or an indicator that allows removals (added up, not a percentage), and an
 * adjustment keeps exactly one number, not 0, with its reason (10 characters or more).
 * The database trigger field_metric_values_sign_rules is the final guard; these are the
 * same rules as field errors in plain words.
 * @param {import('knex').Knex.Transaction} trx
 * @param {object} r the locked field_reports row
 * @param {Record<string, number>} metrics the edit's numbers (no empty ones)
 * @param {string|null} note the edit's note
 * @param {string} visitDate the edit's date (an adjustment's "Applies to")
 */
async function checkSigns(trx, r, metrics, note, visitDate) {
  const entries = Object.entries(metrics);
  const fail = (field, message) => {
    throw new HttpError(422, 'invalid_number', message, { field, fields: { [field]: message } });
  };
  if (r.entry_type === 'adjustment') {
    if (entries.length !== 1) fail(entries[1] ? `metric-${entries[1][0]}` : 'note', 'An adjustment holds exactly one number.');
    if (entries[0][1] === 0) fail(`metric-${entries[0][0]}`, 'An adjustment cannot be 0. Withdraw it instead.');
    if (!note || note.trim().length < 10) fail('note', 'Write the reason for the adjustment (at least 10 characters).');
    // The same rules as making one (services/adjustments.js): the same indicator, still
    // adjustable, and the project not taken below 0 by the new number or date.
    const [metricId, value] = [Number(entries[0][0]), entries[0][1]];
    const stored = await trx('field_metric_values').where({ report_id: r.id }).first('metric_definition_id');
    if (stored && Number(stored.metric_definition_id) !== metricId) {
      fail(`metric-${metricId}`, 'An adjustment stays on its indicator. Withdraw it and make a new one instead.');
    }
    await checkAdjustmentChange(trx, { reportId: r.id, projectId: r.project_id, metricId, value, appliesTo: visitDate, editing: true });
    return;
  }
  const minus = entries.filter(([, v]) => v < 0).map(([id]) => Number(id));
  if (!minus.length) return;
  const ok = await removalMetricIds(minus, trx);
  const bad = minus.find((id) => !ok.has(id));
  if (bad) fail(`metric-${bad}`, 'Numbers cannot be below 0 for this indicator.');
}

/**
 * A staff edit (§9.7): the visit date, the note and the numbers. It is a revision like
 * the phone's "Fix and resend": the new content is kept as a staff revision and the
 * version goes up, so a phone still holding the earlier version sends its fix as a
 * conflict, shown side by side, instead of overwriting this edit.
 *
 * The status stays: an edit of a waiting entry is part of reviewing it, and an edit of
 * an approved one is a reviewer correcting a figure. So the person who sent the entry
 * may not edit it once approved (that would approve their own numbers), and rejected or
 * withdrawn entries are closed.
 */
export async function staffEdit(id, input, opts = {}) {
  const reportId = parseReportId(id);
  const user = actorOf(opts);
  const p = staffEditSchema.parse(input ?? {});
  const catalog = await metricCatalog();
  validateNumbers(p.metrics, catalog);
  return db.transaction(async (trx) => {
    const r = await lockReport(trx, reportId);
    if (['rejected', 'withdrawn'].includes(r.status)) throw new HttpError(409, 'not_editable', `This entry was ${STATUS_LABELS[r.status].toLowerCase()}, so it can no longer be changed.`);
    const ownEntry = r.status === 'approved' && assertNotOwn(r, user, 'correct');
    assertVersion(r, p.expectedVersion);
    await assertProjectNotDeleted(trx, r.project_id);
    // Staff correct on the staff clock: a new date may be at most today there
    // (srca_today()), not the phones' UTC+14 bound, which is already tomorrow in Honiara
    // from 21:00. A date the phone sent ahead of the staff day may stay as it is, so the
    // note and numbers of such an entry can still be corrected.
    if (p.visitDate !== r.visit_date && p.visitDate > (await staffToday({ trx }))) {
      throw new HttpError(422, 'invalid_input', VISIT_DATE_RANGE, { field: 'visitDate', fields: { visitDate: VISIT_DATE_RANGE } });
    }
    const before = await currentSnapshot(trx, reportId);
    const metrics = Object.fromEntries(Object.entries(p.metrics).filter(([, v]) => v != null).sort(([a], [b]) => Number(a) - Number(b)));
    const after = { ...before, visitDate: p.visitDate, note: p.note, metrics };
    if (sameSnapshot(before, after)) return { changed: false, version: r.version };
    await checkSigns(trx, r, metrics, p.note, p.visitDate);
    // DECISIONS §161: correcting an approved entry's numbers or date must not take the
    // project below 0 (an adjustment's own check is in checkSigns). A waiting entry
    // counts nowhere yet; approving it checks its minus numbers.
    if (r.status === 'approved' && r.entry_type !== 'adjustment') {
      const asValues = (snap) => Object.entries(snap.metrics ?? {}).map(([mid, value]) => ({ metricId: Number(mid), value: Number(value), date: snap.visitDate }));
      // A refusal caused by the new date alone (the numbers of that indicator unchanged)
      // shows under the date, not under the number (review of c727501, DECISIONS §165).
      const sameNumber = (mid) => Number(before.metrics?.[mid]) === Number(after.metrics?.[mid]);
      const field = (problem) => (before.visitDate !== after.visitDate && sameNumber(problem.metric.id) ? 'visitDate' : `metric-${problem.metric.id}`);
      await assertNotBelowZero(trx, { projectId: r.project_id, reportId, before: asValues(before), after: asValues(after), field });
    }

    await keepOriginal(trx, r);
    const version = r.version + 1;
    await trx('field_report_revisions').insert({
      report_id: reportId,
      version,
      source: 'staff',
      base_version: r.version,
      snapshot: after,
      is_conflict: false,
      created_by: user.id,
    });
    // The numbers are replaced as a set: the form lists every number of the entry, and a
    // cleared box removes that number.
    await trx('field_reports').where({ id: reportId }).update({ visit_date: p.visitDate, note: p.note, version });
    await trx('field_metric_values').where({ report_id: reportId }).del();
    const values = Object.entries(metrics).map(([mid, value]) => ({ report_id: reportId, metric_definition_id: Number(mid), value }));
    if (values.length) await trx('field_metric_values').insert(values);
    await audit(
      auditRequest(opts.req, user),
      {
        action: 'report.staff_edit',
        entityType: 'field_report',
        entityId: reportId,
        before: { version: r.version, visitDate: before.visitDate, note: before.note, metrics: before.metrics },
        after: { version, visitDate: after.visitDate, note: after.note, metrics: after.metrics, ...(ownEntry ? { ownEntry: true } : {}) },
      },
      trx,
    );
    return { changed: true, version };
  });
}

/** The live columns a snapshot sets, as services/sync.js contentColumns does for a post. */
function snapshotColumns(s) {
  const g = s.gps ?? { status: 'skipped' };
  const captured = g.status === 'captured' && g.lat != null && g.lon != null;
  return {
    entry_type: s.entryType,
    visit_date: s.visitDate,
    note: hasText(s.note) ? s.note.trim() : null,
    gps_status: captured ? 'captured' : g.status === 'captured' ? 'unavailable' : g.status,
    gps_lat: captured ? g.lat : null,
    gps_lon: captured ? g.lon : null,
    gps_accuracy_m: captured ? (g.accuracy ?? null) : null,
    client_app_version: s.appVersion,
  };
}

/**
 * "Keep this version" (§9.7). Keeping the current version marks the phone's version
 * not used. Keeping the phone's version makes it the live content: it gets the next
 * version number (it was stored as "the version it would have become"), the version it
 * replaces is marked not used, and the entry waits for review again, because its
 * content changed. Both versions stay in the history either way. A rejected or
 * withdrawn entry stays closed: keeping the phone's version there is refused (409
 * not_editable), keeping the current one is allowed.
 * @param {string} id
 * @param {number|string} revisionId the conflict revision
 * @param {'phone'|'current'} keep
 */
export async function resolveConflict(id, revisionId, keep, opts = {}) {
  const reportId = parseReportId(id);
  const user = actorOf(opts);
  const which = z.enum(['phone', 'current']).parse(keep);
  const revId = idSchema.safeParse(revisionId);
  if (!revId.success) throw new HttpError(404, 'not_found', 'That version was not found.');
  return db.transaction(async (trx) => {
    const r = await lockReport(trx, reportId);
    await assertProjectNotDeleted(trx, r.project_id);
    const rev = await trx('field_report_revisions').where({ id: revId.data, report_id: reportId, is_conflict: true }).first();
    if (!rev) throw new HttpError(404, 'not_found', 'That version was not found.');
    if (rev.resolution) throw new HttpError(409, 'already_resolved', 'Someone already chose which version to keep. Reload the page.');
    const now = trx.fn.now();

    if (which === 'current') {
      await trx('field_report_revisions').where({ id: rev.id }).update({ resolution: 'discarded', resolved_by: user.id, resolved_at: now });
      await audit(
        auditRequest(opts.req, user),
        { action: 'report.resolve_conflict', entityType: 'field_report', entityId: reportId, after: { kept: 'current', version: r.version, discardedRevisionId: rev.id } },
        trx,
      );
      return { kept: 'current', version: r.version };
    }

    // Keeping the phone's version would put a closed entry back in To review. Reject
    // and Withdraw mark waiting versions not used, and createRevision does the same
    // for one that arrives later, so only a version left open before those rules
    // existed reaches here; "Keep the current version" above still clears it.
    if (['rejected', 'withdrawn'].includes(r.status)) {
      throw new HttpError(409, 'not_editable', `This entry was ${STATUS_LABELS[r.status].toLowerCase()}, so it can no longer be changed.`);
    }
    await keepOriginal(trx, r);
    await trx('field_report_revisions')
      .where({ report_id: reportId, version: r.version, is_conflict: false })
      .whereNull('resolution')
      .update({ resolution: 'discarded', resolved_by: user.id, resolved_at: now });
    const version = r.version + 1;
    const s = rev.snapshot;
    // What the phone's version points at may have changed since it was stored: a plan
    // edit can remove an upcoming check-in, and an unused indicator can be deleted. Those
    // links are dropped (the snapshot keeps them), as sync.js does for a post. A retired
    // indicator still exists, so its value is kept (past entries keep their numbers; the
    // public views ignore retired indicators anyway).
    const checkinIds = (s.checkinIds ?? []).map(Number);
    const stillThere = checkinIds.length
      ? await trx('checkins as c').join('project_checkin_rules as pr', 'pr.id', 'c.rule_id').whereIn('c.id', checkinIds).where('pr.project_id', r.project_id).pluck('c.id')
      : [];
    const metricIds = Object.keys(s.metrics ?? {}).map(Number);
    const knownMetrics = new Set(metricIds.length ? await trx('metric_definitions').whereIn('id', metricIds).pluck('id').then((ids) => ids.map(Number)) : []);
    // A minus number in the phone's version needs an indicator that still allows
    // removals (DECISIONS §160; the trigger field_metric_values_sign_rules would refuse
    // it with a 500 otherwise): say which, and keep the current version meanwhile.
    const minus = Object.entries(s.metrics ?? {})
      .filter(([mid, v]) => v != null && Number(v) < 0 && knownMetrics.has(Number(mid)))
      .map(([mid]) => Number(mid));
    if (minus.length) {
      const ok = await removalMetricIds(minus, trx);
      const bad = minus.find((mid) => !ok.has(mid));
      if (bad) {
        const label = (await metricCatalog()).byId.get(bad)?.label ?? 'one of its indicators';
        throw new HttpError(
          422,
          'below_zero',
          `The phone’s version has a number below 0 for ${label}, which no longer allows removals. Keep the current version, or switch on “Field workers can record removals” for ${label} first.`,
        );
      }
    }

    // An approved entry sent back to waiting stops counting; that may leave a project
    // below 0, which is allowed here (DECISIONS §161) but said in the message (§165).
    let belowZero = null;
    if (r.status === 'approved') {
      const counted = await trx('field_metric_values').where({ report_id: reportId }).select('metric_definition_id', 'value');
      const problem = await belowZeroProblem(trx, {
        projectId: r.project_id,
        reportId,
        before: counted.map((v) => ({ metricId: Number(v.metric_definition_id), value: Number(v.value), date: r.visit_date })),
        after: [],
      });
      if (problem) belowZero = await belowZeroNotice(trx, r.project_id, problem);
    }

    await trx('field_reports').where({ id: reportId }).update({ ...snapshotColumns(s), version, status: 'pending_review' });
    await trx('field_report_checkins').where({ report_id: reportId }).del();
    if (stillThere.length) await trx('field_report_checkins').insert(stillThere.map((cid) => ({ report_id: reportId, checkin_id: cid })));
    await trx('field_metric_values').where({ report_id: reportId }).del();
    const values = Object.entries(s.metrics ?? {})
      .filter(([mid, v]) => v != null && knownMetrics.has(Number(mid)))
      .map(([mid, value]) => ({ report_id: reportId, metric_definition_id: Number(mid), value }));
    if (values.length) await trx('field_metric_values').insert(values);
    // A conflict revision's consents were not linked when it arrived (sync.js stores it
    // untouched); they are the field worker's own, so link them as their post would.
    await linkConsentsToReport(trx, { id: r.submitted_by }, reportId, s.consentIds ?? []);
    await trx('field_report_revisions').where({ id: rev.id }).update({ version, resolution: 'kept', resolved_by: user.id, resolved_at: now });
    await audit(
      auditRequest(opts.req, user),
      {
        action: 'report.resolve_conflict',
        entityType: 'field_report',
        entityId: reportId,
        before: { status: r.status, version: r.version },
        after: { kept: 'phone', keptRevisionId: rev.id, status: 'pending_review', version },
      },
      trx,
    );
    return { kept: 'phone', version, belowZero };
  });
}
