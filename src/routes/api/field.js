// Field sync API (§11.2), mounted at /api/field. The logic lives in services/sync.js,
// services/consent.js and services/media.js; this file is the HTTP contract.
//
// The only client is the field PWA (public/field/sync.js and api.js), usually its
// service worker replaying the outbox. Handlers are async; Express 5 passes a thrown
// error to middleware/errors.js, which turns an HttpError into its status and
// {"error": {...}} body and a ZodError into 400 `invalid_input`. A handler therefore
// only maps the service's {status, body} onto the response.
//
// Every route needs a signed-in account with the field role, or admin for testing
// (capability field.use, §4), the header `X-SRCA-Client: field`, and stays under the
// fieldApi limit (600 per 15 min per user, §15). There is no CSRF token here: the
// service worker replays queued requests long after the page that made them, so
// csrf.js lets /api/field skip the token when that header is present and the body is
// JSON or multipart, and relies on the SameSite=Lax cookie, the header (which forces
// a CORS preflight we never grant) and the Origin check instead (§15).
//
// Contract (camelCase JSON; errors are {"error":{"code","message","details"?}}):
//
// GET /bootstrap[?since=ISO]
//   200 {serverTime, today,
//        user {id, displayName, firstName, roles, email, phone, initials,
//              prefs {language: en|pis, textSize: small|normal|large, updatedAt|null}},
//        settings {photoMaxPx, photoQuality, wifiOnlyDefault, upcomingDays,
//                  mapTiles {url, attribution} | null},
//        metricDefinitions [{id, key, label, unit, valueType, retired, allowsRemovals}],
//        entryTypeDefaults {people_served: [ids], business_metrics: [ids]},
//        projects [{id, name, kind: project|business, area, focus, focusName, pillar,
//                   pillarName, publicLat, publicLon, coverThumbUrl, isExample,
//                   progress {kind: completion|on_schedule, pct, pctWithSubmitted},
//                   nextDue {id, name, dueDate, state, form} | null,
//                   checkins [{id, ruleId, name, ruleName, form: entry|photos|story,
//                              dueDate, dueBy, state, entryType, photosRequired,
//                              reportRequired, metricIds, schedule, every}],
//                   laterCheckins [the same shape] (2.2.4),
//                   exactLat, exactLon, address,            (numbers/string or null)
//                   indicators [{metricId, label, unit, valueType, required, allowsRemovals}],
//                   photoIds [uuid], olderEntries}],
//        myReports [{id, status, reviewComment, version}],
//        entries [{id, projectId, entryType, visitDate, status, version, receivedAt, mine,
//                  by {name, initials}, note, aboutName? (mine only),
//                  reviewComment? (mine and needs_changes only),
//                  numbers [{metricId, label, unit, valueType, value}], photoIds [uuid],
//                  approvedPhotoIds [uuid] (mine only),
//                  checkinIds [id] (mine only; the check-ins it covers, 2.2.4, §162)}],
//        olderOwnEntries}
//   with a strong ETag; If-None-Match with the same tag → 304 and no body.
//   The answer is a SUPERSET of what shells before 2.0.0 read: every old key keeps its
//   name and meaning (DECISIONS-OVERNIGHT "bootstrap superset").
//   - settings: fixed in code (brief §2.11), still sent for older shells. mapTiles holds
//     the provider key: staff only, so it reaches phones only through this answer.
//   - exactLat/exactLon/address: the project's exact spot (staff and its field team only).
//   - indicators: the project's numbers in the admin's order, retired ones left out;
//     required ones must have a value in a new-app Entry (checked here too).
//   - photoIds: the project's photo strip, the cover first, then the newest 24 field
//     photos of its approved entries.
//   - entries: the worker's own waiting and sent-back entries (all of them), their other
//     own entries (newest 50) and each project's approved entries (newest 50). Others'
//     entries carry no GPS, aboutName or reviewComment. olderEntries / olderOwnEntries:
//     older ones were left out ("Older entries are not on this phone"). An entry's
//     photoIds leave out photos staff rejected; approvedPhotoIds are the ones a Fix keeps.
//   - todo: removed in field app 2.2.0 (R46). The 2.0 redesign sent a server-built To
//     do list that no shell read: every shell builds To do on the phone from
//     projects[].checkins and its own outbox.
//   - checkins: overdue, due, or upcoming within upcomingDays (14), the
//     tracked ones (v_checkins.is_tracked: the plan's, and past ones an edit kept on an
//     earlier version of their rule) on active projects (a paused project lists, but
//     asks for nothing). Each carries the requirements of the rule row it belongs to.
//     metricIds are every number the check-in asks for: its entry type's defaults
//     plus its own (§5.2). It is the list the post's requirement check uses. form is
//     the field app form it opens (services/checkins.js checkinFormOf: a Photos
//     check-in is a visit rule asking for photos only, so its entryType stays visit,
//     which older shells post). A post with a form and no checkinIds covers the
//     earliest open due or late check-in of its own form whose photos it gives
//     (services/sync.js autoLinkCheckin; a Photos check-in counts as an Entry one).
//     state is dueState's (services/due-state.js, R22): overdue = due before today on
//     the staff clock, due = today, upcoming = later.
//   - projects: only live ones (D8: not a draft, not deleted); posting to a draft or
//     deleted project is 403 not_assigned.
//   - laterCheckins (added for field app 2.2.4, DECISIONS §162): the open check-ins
//     after the window, every one written so far (the generator works about 60 days
//     ahead), in due-date order. The project screen lists them with `checkins` and the
//     worker may send an entry for any of them. A key of its own, so `checkins` keeps
//     its meaning for older shells.
//   - nextDue: the project's earliest open check-in, even beyond the window.
//   - since: pass the previous answer's serverTime. myReports then holds only posts
//     changed since (with a 10-minute overlap); without it, the last 60 days.
//
// POST /consents   body [{id, consenterName, relationship, subjectKind, subjectName,
//                   allowsPhoto, allowsStory, allowsName, method, language?, obtainedAt}]
//   200 {accepted: [ids], rejected: [ids]}. accepted = stored now or already stored by
//   this user (safe to repeat); rejected = id taken by another person's record.
//
// POST /reports    body {id, projectId, entryType, visitDate, deviceCreatedAt, note,
//                   checkinIds, metrics {definitionId: value}, gps {lat, lon, accuracy,
//                   status}, consentIds, photoIds, appVersion}
//   photoIds (added to §11.2): ids of the photos that will upload for this post. The
//   photo requirement of each ticked check-in is counted from it. A ticked check-in id
//   that no longer exists (removed from the plan while the phone was offline) is
//   dropped and the post is kept; one that belongs to another project is refused.
//   planAsOf (added, optional): the serverTime of the bootstrap the phone showed. A
//   ticked check-in that existed then but whose rule changed since keeps its link
//   without the requirement check, since the phone asked for the earlier requirements.
//   201 {id, status: "pending_review"} · 200 {id, duplicate: true, status} (already
//   received from this user) · 409 id_conflict (id used by someone else) ·
//   403 not_assigned · 422 checkin_not_in_project | checkin_requirements_unmet
//   (details.checkins[{checkinId, name, missing[{kind: photos|report|number, …}]}]) |
//   empty_post | unknown_number | below_zero | invalid_number | consent_not_found
//
//   New in 2.0.0 (both /reports and /revisions):
//   form (optional): entry | photos | story. Without it the post takes the path above
//   unchanged (older shells and their queued posts). With it the post is checked against
//   the project's indicators instead of check-in rules, and the entry type must fit the
//   form (entry: visit | business_metrics | people_served; photos: photos; story: story).
//   aboutName (optional, stories only, ≤ 60): "Who is it about?", staff only.
//   photoIds: up to 60. A new Entry with no checkinIds is linked to the project's
//   earliest uncovered due or overdue check-in at or before its visit date, so To do
//   clears, but only to one whose required indicators it gives (2.2.4, §162). Field
//   app 2.2.4 sends noAutoLink with every post that is for no check-in (an "extra
//   entry"). An Entry that ticks no check-in (and a Fix of an entry that covers none) is
//   held to no required indicator; it still needs a number, a note or a photo
//   (empty_post). 422 form_mismatch | photos_needed | story_text_needed |
//   indicators_missing (details.metrics[{metricId, label}]) | indicator_not_on_project
//   (details.metricIds: a number that is not one of the project's indicators, a ticked
//   check-in's or, on a Fix, the entry's own); an indicator made required, or taken off
//   the project, after the plan the phone showed (planAsOf, else deviceCreatedAt) is
//   forgiven, and so is a number a ticked check-in asked for in that plan when the
//   check-in vanished or its rule changed since. A Fix with a form lists every photo
//   the entry keeps in photoIds: the worker's own photos still waiting for review that
//   it leaves out are taken off.
//
//   Field app 2.2.0 no longer sends form photos (call 23: the photo-only form is gone;
//   an Entry with only photos takes its place). A photos post or revision an older
//   phone still holds is accepted as before and linked as an Entry.
//
//   New in 2.1.1 (both /reports and /revisions): noAutoLink (optional boolean). true:
//   the post is never linked automatically (the worker tapped the form's × to say it is
//   not for its check-in, or a draft from the 1.0 app ticked its own check-ins). Left
//   out, as by every older shell, the post links as before.
//
// POST /reports/:id/revisions   body {revisionId, baseVersion, …the same fields as a
//                   post (id, projectId and deviceCreatedAt optional; gps optional with
//                   a form: left out, the stored location stays)}
//   201 {id, revisionId, applied, conflict, version, status} · 200 the same plus
//   duplicate: true · 404 report_not_found · 403 not_your_report | not_assigned ·
//   409 id_conflict · 422 as for posts, or report_mismatch | adjustment_not_editable.
//   applied: baseVersion was current, the post now has `version` and waits for review.
//   conflict: someone changed the post first; both versions are kept for an editor.
//   A rejected or withdrawn post is never reopened: the answer is conflict (applied
//   false, status rejected or withdrawn) and the phone's copy is kept as not used.
//
// PUT /photos/:id   multipart: photo (JPEG, ≤ 3 MB), thumb (JPEG, ≤ 200 KB, optional),
//                   meta (a text field, or a part holding JSON) {reportId, sha256, width,
//                   height, takenAt, peopleInPhoto: none|yes|unknown, keepInternal,
//                   consentIds}
//   201 {id, reviewStatus: "pending"} · 200 {id, duplicate: true, reviewStatus} (same
//   id, same SHA-256) · 409 id_conflict (same id, different content) · 404
//   report_not_found · 403 not_your_report · 413 too_large · 422 unsupported_file
//   (not a JPEG by its bytes) | exif_present | unreadable_image | sha256_mismatch |
//   consent_required | consent_without_people (consentIds with peopleInPhoto other
//   than yes) | consent_not_found · 429 upload_quota with Retry-After (the account's daily
//   allowance, services/field-quota.js; the phone keeps the photo and tries later)
//
// POST /help   multipart (Contact us, brief §1.7): meta (text field or JSON part) {id: uuid
//              made on the phone, message 1-2000, phone? (0-9 + ( ) . / space -, 3-40),
//              sha256? of the picture, deviceCreatedAt, appVersion}, picture (JPEG,
//              ≤ 3 MB, no metadata, optional), thumb (JPEG, ≤ 200 KB, optional)
//   201 {id, status: "new"} · 200 {id, status, duplicate: true} (same user, same id) ·
//   409 id_conflict · 413 too_large · 422 unsupported_file | exif_present |
//   unreadable_image | sha256_mismatch · 429 too_many_messages with Retry-After (20 a
//   day per account). Over the daily photo allowance the message is stored without its
//   picture and the answer says pictureSkipped: true. Sent even with "Wi-Fi only" on. Arrives under
//   Team → Field app help and emails the team inbox (without the message text). A phone
//   number fills the account's phone only while it is empty.
//
// PUT /prefs   body {language: en|pis, textSize: small|normal|large, changedAt?: ISO}
//   200 {language, textSize, updatedAt, applied}. Language and text size follow the
//   account to a new phone; last write wins on changedAt (applied false: a newer choice
//   was already stored, and the answer carries it).

import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { requireCan, requireFieldClient } from '../../middleware/auth.js';
import { fieldApi } from '../../middleware/rateLimits.js';
import { HttpError } from '../../middleware/errors.js';
import { createReport, createRevision, getBootstrap, setFieldPrefs, storeFieldPhoto } from '../../services/sync.js';
import { receiveHelpMessage } from '../../services/field-help-intake.js';
import { assertPhotoQuota } from '../../services/field-quota.js';
import { recordConsents } from '../../services/consent.js';
import { LIMITS } from '../../services/media.js';

const router = Router();

// Signed-in check first, so an expired session gets the 401 the sync engine turns
// into "Sign in to send your saved posts" (§10.7); the limiter then counts per user.
// requireFieldClient answers 400 `field_client_required` without the header.
router.use(requireCan('field.use'), requireFieldClient, fieldApi);

// Ids in the path are UUIDs made on the phone; anything else is a 400 (ZodError).
const idParam = z.uuid();

/** True when If-None-Match names this tag (weak comparison, as RFC 9110 §13.1.2 requires). */
function matchesEtag(header, etag) {
  if (!header) return false;
  if (header.trim() === '*') return true;
  return header.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag);
}

// GET /bootstrap: everything the phone caches (services/sync.js getBootstrap). The
// whole answer is built even for a 304, because the tag is a hash of it.
router.get('/bootstrap', async (req, res) => {
  const { body, etag } = await getBootstrap(req.user, req.query);
  // no-cache, not no-store: the browser may keep it but must revalidate every time,
  // so a second account signing in on the same phone never sees the first one's copy.
  res.set({ ETag: etag, 'Cache-Control': 'private, no-cache' });
  if (matchesEtag(req.get('If-None-Match'), etag)) return res.status(304).end();
  res.json(body);
});

// POST /consents: the outbox's consent batch, always sent before the posts that name
// them. Always 200; ids someone else owns come back in `rejected`.
router.post('/consents', async (req, res) => {
  res.json(await recordConsents(req.user, req.body));
});

// POST /reports: one new post (201, or 200 duplicate for a resend).
router.post('/reports', async (req, res) => {
  const { status, body } = await createReport(req.user, req.body);
  res.status(status).json(body);
});

// POST /reports/:id/revisions: "Fix and resend" of the user's own post.
router.post('/reports/:id/revisions', async (req, res) => {
  const { status, body } = await createRevision(req.user, idParam.parse(req.params.id), req.body);
  res.status(status).json(body);
});

// Memory storage (§3): the bytes go straight into Postgres, never to disk. fileSize is
// the photo's 3 MB; the smaller thumbnail limit is checked in sync.js. The other limits
// stop a request from smuggling in extra parts.
const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: LIMITS.fieldPhoto, files: 3, fields: 3, parts: 6, fieldSize: 16 * 1024 },
}).fields([
  { name: 'photo', maxCount: 1 },
  { name: 'thumb', maxCount: 1 },
  { name: 'meta', maxCount: 1 },
]);

/**
 * meta arrives as a text field, or as a JSON Blob part when the app appends one.
 * 400 `invalid_input` when it is missing, over 16 KB or not JSON; its fields are
 * checked by the service's schema.
 */
function readMeta(req, what = 'photo') {
  const raw = req.files?.meta?.[0]?.buffer?.toString('utf8') ?? req.body?.meta;
  if (typeof raw !== 'string' || raw.length > 16 * 1024) throw new HttpError(400, 'invalid_input', `The ${what} details are missing.`);
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'invalid_input', `The ${what} details could not be read.`);
  }
}

/**
 * The account's daily photo allowance (services/field-quota.js), checked before multer
 * reads up to 3 MB into memory: 429 upload_quota with Retry-After. A photo the server
 * already holds is let through, so its resend still gets 200 duplicate.
 */
async function photoQuota(req, res, next) {
  await assertPhotoQuota(req.user.id, idParam.parse(req.params.id));
  next();
}

// PUT /photos/:id: one photo of a post already sent. Order matters: the cheap quota
// check, then multer reads the parts into memory, then the service checks the bytes.
router.put('/photos/:id', photoQuota, photoUpload, async (req, res) => {
  const id = idParam.parse(req.params.id);
  const { status, body } = await storeFieldPhoto(req.user, id, {
    meta: readMeta(req),
    photo: req.files?.photo?.[0],
    thumb: req.files?.thumb?.[0],
  });
  res.status(status).json(body);
});

// Contact us: the same limits as a photo upload (one picture, its thumbnail, meta).
const helpUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: LIMITS.fieldPhoto, files: 3, fields: 3, parts: 6, fieldSize: 16 * 1024 },
}).fields([
  { name: 'picture', maxCount: 1 },
  { name: 'thumb', maxCount: 1 },
  { name: 'meta', maxCount: 1 },
]);

// POST /help: a Contact us message. No pre-multer quota check here: over the photo
// allowance the message is still stored, without its picture (field-help-intake.js).
router.post('/help', helpUpload, async (req, res) => {
  const { status, body } = await receiveHelpMessage(
    req.user,
    { meta: readMeta(req, 'message'), picture: req.files?.picture?.[0], thumb: req.files?.thumb?.[0] },
    { req },
  );
  res.status(status).json(body);
});

// PUT /prefs: the field app's language and text size for this account.
router.put('/prefs', async (req, res) => {
  res.json(await setFieldPrefs(req.user, req.body));
});

export default router;
