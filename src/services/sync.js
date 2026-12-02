// Field sync (§10.7, §11.2): what a phone downloads (bootstrap) and how the posts,
// revisions and photos it queued offline are accepted.
//
// The contract with the phone is "nothing is deleted until the server confirms it
// arrived" (§10.6). Every write is therefore keyed by an id the phone made and is safe
// to repeat: a retry after a lost response gets the same 2xx and changes nothing; the
// same id with different content or from someone else gets 409, and the phone keeps
// its copy and asks for help (§10.7 step 7) instead of losing it.
//
// Repeats are recognised BEFORE validation. A post that arrived but whose response was
// lost must still be acknowledged on retry even if, meanwhile, the worker was taken off
// the project or a check-in was skipped; otherwise the phone would hold an error for a
// post SRCA already has. INSERT … ON CONFLICT DO NOTHING then settles real races
// (ten copies sent at once, §21.1 #1) inside the database (createReport says why the
// posts insert names no conflict target).
//
// Data-level access (§4): field accounts, and admins testing the field app, see and
// post only to projects they are assigned to; posts, revisions and photos must be
// their own.

import { createHash } from 'node:crypto';
import { z } from 'zod';
import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { getSettings } from './settings.js';
import { assertOwnConsents, linkConsentsToReport } from './consent.js';
import { LIMITS, getMediaInfo, insertMedia, sha256Hex, validateUpload } from './media.js';
// One definition of "the numbers a check-in asks for" (entry-type defaults plus its
// own, §5.2) for the admin's requirement lines, the bootstrap and the check below.
import { ENTRY_TYPES, defaultMetricIds, metricCatalog, requiredMetricIds } from './checkins.js';
import { progressFor } from './progress.js';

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
// it out (requirements then report it missing).
const metricsSchema = z
  .record(z.string().regex(/^[1-9]\d{0,14}$/, 'Number ids are whole numbers.'), z.number().finite().min(0).max(1e12).nullable())
  .refine((m) => Object.keys(m).length <= 30, 'Too many numbers in one post.')
  .default({});

const reportFields = {
  entryType: z.enum(ENTRY_TYPES),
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
  photoIds: z.array(z.uuid()).max(30).default([]),
  // Added to §11.2's payload: the serverTime of the bootstrap whose plan the phone
  // showed when the post was saved (see assertRequirementsMet). Optional, so posts
  // queued by an app version without it still go through.
  planAsOf: z.iso.datetime({ offset: true }).nullish(),
  appVersion: z.string().trim().min(1).max(40),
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
 * 403 `not_assigned` unless the user is on the project's field team (§4). An unknown
 * project gets the same answer, so ids can't be probed.
 */
export async function assertAssigned(conn, user, projectId) {
  const row = await conn('project_assignments').where({ user_id: user.id, project_id: projectId }).first('project_id');
  if (!row) throw new HttpError(403, 'not_assigned', 'You are not on the team for this project.');
}

/**
 * Check the numbers against their definitions. 422 `unknown_number` for an id that
 * isn't a metric, `invalid_number` for a fraction where whole numbers are counted or a
 * percentage over 100.
 * @param {Record<string, number|null>} metrics
 * @param {Awaited<ReturnType<typeof metricCatalog>>} catalog
 */
function validateMetrics(metrics, catalog) {
  const entries = Object.entries(metrics).filter(([, v]) => v !== null);
  const unknown = entries.map(([k]) => Number(k)).filter((id) => !catalog.byId.has(id));
  if (unknown.length) throw new HttpError(422, 'unknown_number', 'One of the numbers is not one SRCA counts.', { metricIds: unknown });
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
  const metricsGiven = new Set(Object.entries(p.metrics).filter(([, v]) => v !== null).map(([k]) => Number(k)));
  if (!p.checkinIds.length && !p.photoIds.length && !metricsGiven.size && !hasText(p.note)) {
    throw new HttpError(422, 'empty_post', 'Add a photo, a number or a note, or tick a check-in.');
  }
  const ticked = [...new Set(p.checkinIds)];
  if (!ticked.length) return [];
  const rows = await conn('checkins as c')
    .join('project_checkin_rules as r', 'r.id', 'c.rule_id')
    .whereIn('c.id', ticked)
    .select(
      'c.id',
      'r.project_id',
      'r.name',
      'r.entry_type',
      'r.photos_required',
      'r.report_required',
      'c.created_at as checkin_created_at',
      'r.updated_at as rule_updated_at',
      conn.raw('array(select m.metric_definition_id from project_checkin_rule_metrics m where m.rule_id = r.id order by 1) as own_metric_ids'),
    );
  const shownMs = Date.parse(p.planAsOf ?? p.deviceCreatedAt ?? '');
  const changedSinceShown = (r) =>
    Number.isFinite(shownMs) && r.checkin_created_at.getTime() <= shownMs && r.rule_updated_at.getTime() > shownMs;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ids = ticked.filter((id) => byId.has(id));
  const foreign = ids.filter((id) => byId.get(id).project_id !== projectId);
  if (foreign.length) {
    throw new HttpError(422, 'checkin_not_in_project', 'A ticked check-in is not part of this project.', { checkinIds: foreign });
  }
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

/** The columns a post's content sets (create and applied revision alike). */
function contentColumns(p) {
  const captured = p.gps.status === 'captured';
  return {
    entry_type: p.entryType,
    visit_date: p.visitDate,
    note: hasText(p.note) ? p.note.trim() : null,
    gps_status: p.gps.status,
    // Coordinates only with a fix (the field_reports_gps_matches_status check): a
    // phone that sends a stale position with status "denied" must not store it.
    gps_lat: captured ? p.gps.lat : null,
    gps_lon: captured ? p.gps.lon : null,
    gps_accuracy_m: captured ? (p.gps.accuracy ?? null) : null,
    client_app_version: p.appVersion,
  };
}

/** Write a post's check-in links and numbers, replacing any that were there. */
async function writeLinks(trx, reportId, p, { replace = false } = {}) {
  if (replace) {
    await trx('field_report_checkins').where({ report_id: reportId }).del();
    await trx('field_metric_values').where({ report_id: reportId }).del();
  }
  const checkinIds = [...new Set(p.checkinIds)];
  if (checkinIds.length) {
    await trx('field_report_checkins').insert(checkinIds.map((checkinId) => ({ report_id: reportId, checkin_id: checkinId })));
  }
  const metrics = Object.entries(p.metrics).filter(([, v]) => v !== null);
  if (metrics.length) {
    await trx('field_metric_values').insert(metrics.map(([id, value]) => ({ report_id: reportId, metric_definition_id: Number(id), value })));
  }
}

/** The immutable copy a revision keeps (§5.2 field_report_revisions.snapshot). */
function snapshotOf(p) {
  const metrics = Object.fromEntries(Object.entries(p.metrics).filter(([, v]) => v !== null));
  const c = contentColumns(p);
  return {
    entryType: p.entryType,
    visitDate: p.visitDate,
    note: c.note,
    checkinIds: [...new Set(p.checkinIds)],
    metrics,
    gps: { status: c.gps_status, lat: c.gps_lat, lon: c.gps_lon, accuracy: c.gps_accuracy_m },
    consentIds: [...new Set(p.consentIds)],
    photoIds: [...new Set(p.photoIds)],
    appVersion: p.appVersion,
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
  };
}

// ---------------------------------------------------------------------------
// POST /api/field/reports
// ---------------------------------------------------------------------------

function reportRepeat(row, user, id) {
  if (row.submitted_by === user.id) return { status: 200, body: { id, duplicate: true, status: row.status } };
  throw new HttpError(409, 'id_conflict', 'This post could not be sent. Contact support.');
}

/**
 * Accept a post (§11.2). New posts always wait for review (status pending_review,
 * step 5): nothing from a phone reaches the public site without an editor.
 * @param {{id: number}} user
 * @param {unknown} input
 * @returns {Promise<{status: 200|201, body: object}>}
 */
export async function createReport(user, input) {
  const p = reportSchema.parse(input);
  const existing = await db('field_reports').where({ id: p.id }).first('submitted_by', 'status');
  if (existing) return reportRepeat(existing, user, p.id);

  await assertAssigned(db, user, p.projectId);
  const catalog = await metricCatalog();
  validateMetrics(p.metrics, catalog);
  p.checkinIds = await assertRequirementsMet(db, p.projectId, p, catalog);
  await assertOwnConsents(db, user, p.consentIds);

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
    await linkConsentsToReport(trx, user, p.id, p.consentIds);
    return { status: 201, body: { id: p.id, status: 'pending_review' } };
  });
}

// ---------------------------------------------------------------------------
// POST /api/field/reports/:id/revisions
// ---------------------------------------------------------------------------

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
 * A conflict revision's `version` is the one it would have become (baseVersion + 1).
 * Before the first revision is applied, the original post is copied into the history
 * as version 1, so every version an editor might compare stays available.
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

  const report = await db('field_reports').where({ id: reportId }).first('project_id', 'submitted_by');
  if (!report) throw new HttpError(404, 'report_not_found', 'That post has not reached SRCA.');
  if (report.submitted_by !== user.id) throw new HttpError(403, 'not_your_report', 'You can only change your own posts.');
  if (p.projectId != null && p.projectId !== report.project_id) {
    throw new HttpError(422, 'report_mismatch', 'A post cannot move to another project.');
  }
  await assertAssigned(db, user, report.project_id);
  const catalog = await metricCatalog();
  validateMetrics(p.metrics, catalog);
  p.checkinIds = await assertRequirementsMet(db, report.project_id, p, catalog);
  await assertOwnConsents(db, user, p.consentIds);

  return db.transaction(async (trx) => {
    // The row lock serialises revisions of one post, so two copies of the same
    // revision can't both see "not stored yet" and the version check can't race.
    const current = await trx('field_reports').where({ id: reportId }).forUpdate().first('id', 'version', 'status', 'submitted_by');
    const again = await trx('field_report_revisions').where({ revision_client_id: p.revisionId }).first('report_id', 'created_by', 'is_conflict');
    if (again) return revisionRepeat(trx, again, user, reportId, p.revisionId);

    const snapshot = snapshotOf(p);
    const base = { report_id: reportId, revision_client_id: p.revisionId, source: 'device', base_version: p.baseVersion, created_by: user.id };

    if (current.version !== p.baseVersion) {
      const stored = await trx('field_report_revisions')
        .insert({ ...base, version: p.baseVersion + 1, snapshot, is_conflict: true })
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
    await writeLinks(trx, reportId, p, { replace: true });
    await linkConsentsToReport(trx, user, reportId, p.consentIds);
    return {
      status: 201,
      body: { id: reportId, revisionId: p.revisionId, applied: true, conflict: false, version, status: 'pending_review' },
    };
  });
}

// ---------------------------------------------------------------------------
// PUT /api/field/photos/:id
// ---------------------------------------------------------------------------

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
 * @param {{id: number}} user
 * @param {string} photoId
 * @param {{ meta: unknown, photo?: {buffer: Buffer}, thumb?: {buffer: Buffer} }} parts
 * @returns {Promise<{status: 200|201, body: object}>}
 */
export async function storeFieldPhoto(user, photoId, { meta: rawMeta, photo, thumb }) {
  const meta = photoMetaSchema.parse(rawMeta);
  if (!photo?.buffer?.length) throw new HttpError(400, 'file_missing', 'The photo is missing.');
  const sha256 = sha256Hex(photo.buffer);

  const existing = await getMediaInfo(db, photoId);
  if (existing) return photoRepeat(existing, user, sha256, photoId);

  const report = await db('field_reports').where({ id: meta.reportId }).first('id', 'submitted_by');
  if (!report) throw new HttpError(404, 'report_not_found', 'The post for this photo has not reached SRCA yet.');
  if (report.submitted_by !== user.id) throw new HttpError(403, 'not_your_report', 'You can only add photos to your own posts.');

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

/**
 * Everything the phone caches (§10.6 `projects`, §11.2), for the user's assigned
 * projects only. Check-ins are those overdue, due, or upcoming within the
 * field_upcoming_days setting, overdue first, then by due date (§10.2). Read in one
 * REPEATABLE READ snapshot so progress, states and statuses agree with each other.
 *
 * Beyond §11.2's shape, additive and documented in routes/api/field.js: `today`
 * (the staff-time-zone date states are computed against), per project `isExample`,
 * `focusName`, `pillarName` and `nextDue` as an object, per check-in `dueBy`, per
 * metric `key`.
 *
 * @param {{id: number, displayName: string, roles: string[]}} user
 * @param {{ since?: string }} [query] ISO time; myReports then lists only posts changed since then
 * @returns {Promise<{ body: object, etag: string }>} etag covers everything but serverTime
 */
export async function getBootstrap(user, query = {}) {
  const { since } = bootstrapQuerySchema.parse(query);
  const settings = await getSettings();
  const upcomingDays = settings.field_upcoming_days;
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
      // Names: a business shows its profile's name (§10.2 "project or business name"),
      // the working copy rather than the published one, since staff see current text.
      // Cover: the project's chosen cover image, else its newest usable photo.
      const projects = await trx.raw(
        `select p.id, coalesce(bpv.name, p.name) as name, (bp.id is not null) as is_business,
                p.area_label, p.public_lat, p.public_lon, p.is_example,
                fa.key as focus_key, fa.name as focus_name, pl.key as pillar_key, pl.name as pillar_name,
                coalesce(cover.id, lp.media_id) as cover_media_id
           from project_assignments pa
           join projects p on p.id = pa.project_id
           join focus_areas fa on fa.id = p.focus_area_id
           join pillars pl on pl.id = fa.pillar_id
           left join business_profiles bp on bp.project_id = p.id
           left join business_profile_versions bpv on bpv.id = coalesce(bp.draft_version_id, bp.published_version_id)
           left join project_versions pv on pv.id = coalesce(p.draft_version_id, p.published_version_id)
           left join media cover on cover.id = pv.cover_media_id and cover.deleted_at is null
           left join v_project_latest_photo lp on lp.project_id = p.id
          where pa.user_id = ?
          order by lower(coalesce(bpv.name, p.name)), p.id`,
        [user.id],
      );
      // Every open check-in (the generator writes at most 60 days ahead, §12): the
      // window's ones are sent, and the earliest per project is its "Next". Only on
      // active projects: pausing or completing one keeps its past check-ins for the
      // record, and field staff should not be asked for updates on paused work.
      // is_tracked rather than rule_is_active: an edit moves the past check-ins onto an
      // inactive earlier version of the rule, and a missed one there is still owed (it
      // counts as overdue in progress and in Projects → Check-ins), so the phone must
      // list it too.
      const checkins = await trx.raw(
        `select c.id, c.project_id, c.rule_name, c.due_date, c.due_by, c.state, c.entry_type,
                c.photos_required, c.report_required, c.metric_definition_ids, c.today,
                (c.due_date <= c.today + ?::int) as in_window
           from v_checkins c
          where c.project_id in (select project_id from project_assignments where user_id = ?)
            and c.is_tracked
            and c.project_status = 'active'
            and c.state in ('overdue', 'due', 'upcoming')
          order by c.due_date, c.id`,
        [upcomingDays, user.id],
      );
      const progress = await progressFor(projects.rows.map((p) => p.id), { trx });
      const myReports = await trx('field_reports')
        .where({ submitted_by: user.id })
        .where('updated_at', '>=', reportsFrom)
        .orderBy([{ column: 'updated_at', order: 'desc' }, { column: 'id' }])
        .limit(MAX_REPORTS)
        .select('id', 'status', 'review_comment', 'version');
      return { catalog, showExamples, today, projects: projects.rows, progress, checkins: checkins.rows, myReports };
    },
    { isolationLevel: 'repeatable read', readOnly: true },
  );

  const nextDue = new Map();
  const checkinsByProject = new Map();
  for (const c of data.checkins) {
    if (!nextDue.has(c.project_id)) nextDue.set(c.project_id, { id: c.id, name: c.rule_name, dueDate: c.due_date, state: c.state });
    if (c.state === 'upcoming' && !c.in_window) continue;
    if (!checkinsByProject.has(c.project_id)) checkinsByProject.set(c.project_id, []);
    checkinsByProject.get(c.project_id).push({
      id: c.id,
      name: c.rule_name,
      dueDate: c.due_date,
      dueBy: c.due_by,
      state: c.state,
      entryType: c.entry_type,
      photosRequired: c.photos_required,
      reportRequired: c.report_required,
      metricIds: requiredMetricIds({ entryType: c.entry_type, metricIds: (c.metric_definition_ids ?? []).map(Number) }, data.catalog),
    });
  }
  for (const list of checkinsByProject.values()) {
    list.sort((a, b) => (b.state === 'overdue') - (a.state === 'overdue') || a.dueDate.localeCompare(b.dueDate) || a.id - b.id);
  }

  const firstName = (user.displayName ?? '').trim().split(/\s+/)[0] || '';
  const body = {
    serverTime: new Date().toISOString(),
    today: data.today,
    user: { id: user.id, displayName: user.displayName, firstName, roles: user.roles },
    settings: {
      photoMaxPx: settings.field_photo_max_px,
      photoQuality: settings.field_photo_quality,
      wifiOnlyDefault: settings.field_wifi_only_default,
      upcomingDays,
    },
    metricDefinitions: data.catalog.list
      .filter((m) => data.showExamples || !m.isExample)
      .map((m) => ({ id: m.id, key: m.key, label: m.label, unit: m.unit, valueType: m.valueType })),
    entryTypeDefaults: {
      people_served: defaultMetricIds('people_served', data.catalog),
      business_metrics: defaultMetricIds('business_metrics', data.catalog),
    },
    projects: data.projects.map((p) => ({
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
    })),
    myReports: data.myReports.map((r) => ({ id: r.id, status: r.status, reviewComment: r.review_comment, version: r.version })),
  };
  const { serverTime, ...stable } = body;
  // Strong validator over the content (§11.2). serverTime is left out so an unchanged
  // answer gets the same tag and the phone's next pull is a bodiless 304.
  const etag = `"${createHash('sha256').update(JSON.stringify(stable)).digest('base64url')}"`;
  return { body, etag };
}
