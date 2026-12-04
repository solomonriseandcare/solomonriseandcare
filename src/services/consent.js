// Consent records (§2.5, §5.2, §10.3): one row per person shown in a photo, or per
// story subject, saying who agreed, to what, how and when.
//
// Phones create these offline with their own UUIDs and send them in a batch before
// the posts that use them (§10.7 step 5.1), so recording is `INSERT … ON CONFLICT (id)
// DO NOTHING`: sending the same batch again after a dropped connection changes nothing.
// A consent is never edited from the phone.
//
// The admin's People & consent screen (§9.9) works through the second half of this
// file: listing, adding a record from a paper form, linking it to photos, and the
// withdrawal cascade. The cascade is one function, withdrawConsent(), so every caller
// (the admin screen now, the Data screen or a script later) gets the same single
// transaction; fallBackFromMedia() is its "stop showing these pictures" step, exported
// for any other change that makes a picture unusable (a link that removes consent, a
// photo kept internal after the fact).
//
// What the public sees never depends on that tidy-up alone: v_media_public_usable
// decides every /media request and every CMS image at read time, so a withdrawn photo
// is gone from the public site the moment the transaction commits. The version rewrites
// make the admin, the history and "Used on" agree with what the public sees.
//
// Who calls what:
//   - routes/api/field.js POST /consents → recordConsents (the phone's batch);
//   - services/sync.js → assertOwnConsents and linkConsentsToReport for posts, Fixes
//     and photos;
//   - routes/admin/consent.js → getConsent and withdrawConsent (the record page and
//     "Record a withdrawal");
//   - the review card's "+ Record new consent" (routes/admin/projects-review.js) →
//     createConsent; review cards and story forms (services/review.js,
//     routes/admin/stories.js) → consentChoiceLabel and staffTimeZoneSetting;
//   - the photo details panel (services/media.js) → linkMedia, unlinkMedia, mediaUsage,
//     fallBackFromMedia; Data → Tables (services/data.js) → createConsent,
//     withdrawConsent, linkMedia, unlinkMedia, so a row edited there runs the same rules;
//   - services/reports.js → fallBackFromMedia (a photo kept internal) and
//     linkConsentsToReport (a kept phone version); services/projects.js → dayInZone.
//
// Tables: consent_records (written here), media_consents (links), media (people_in_photo
// and keep_internal flags), stories (through services/stories.js), and the versioned
// records that can show a picture (map pins, content blocks, projects, business
// profiles, through services/versions.js). Audit rows: consent.create, consent.link_media,
// consent.unlink_media and consent.withdraw, plus one publish row per record a cascade
// rewrites. Names never go into audit rows (§15 minimal data).
//
// Dates: staff type calendar days; they are read and written in the staff time zone
// (settings staff_time_zone, Pacific/Guadalcanal in production; dayToInstant,
// dayInZone), never with toISOString, which would show the day before for any time
// before 11:00 in Honiara.

import { z } from 'zod';
import db from '../db.js';
import logger from '../logger.js';
import { HttpError } from '../middleware/errors.js';
import { audit } from './audit.js';
import { clearCache, declarationFor } from './cms.js';
import { getSetting } from './settings.js';
import { withdrawStoriesForConsent } from './stories.js';
import { KINDS, auditRequest, discardDraft, getDraft, getLive, publish, saveDraft } from './versions.js';

/** One consent as the field app sends it (§11.2 POST /api/field/consents). */
export const consentInputSchema = z
  .strictObject({
    id: z.uuid(),
    consenterName: z.string().trim().min(1).max(120),
    relationship: z.enum(['self', 'parent_or_guardian']),
    subjectKind: z.enum(['adult', 'child']),
    subjectName: z.string().trim().max(120).nullish(),
    allowsPhoto: z.boolean(),
    allowsStory: z.boolean(),
    allowsName: z.boolean(),
    method: z.enum(['verbal_recorded_by_staff', 'signed_paper', 'other']),
    language: z.string().trim().max(60).nullish(),
    // The phone's clock, with its offset. No upper bound: a phone whose clock runs ahead
    // stores a future time. Refusing it would strand the consent (and every post linking
    // it would get consent_not_found); instead "Record a withdrawal" accepts today for
    // such a consent (dayToInstant never puts the earliest day after today).
    obtainedAt: z.iso.datetime({ offset: true }),
  })
  // §2.5: children need a parent's or guardian's consent. The database refuses it too;
  // checking here turns it into a plain 400 naming the field instead of a 500.
  .refine((c) => c.subjectKind !== 'child' || c.relationship === 'parent_or_guardian', {
    path: ['relationship'],
    message: 'A child needs consent from a parent or guardian.',
  });

/**
 * A batch from one sync. 100 is far more than one outbox holds (a photo rarely shows
 * more than a handful of people) while keeping one request bounded.
 */
export const consentBatchSchema = z.array(consentInputSchema).min(1).max(100);

/**
 * Record consents obtained by `user`. Accepted: rows inserted now, plus ids this user
 * already recorded (a repeat send). Rejected: ids that already belong to someone
 * else's record; they are left untouched (random UUIDs only collide by replay).
 * Called by POST /api/field/consents (field.use). Writes consent_records only, with
 * obtained_by = the signed-in worker and report_id left empty (the post that uses the
 * consent fills it in, linkConsentsToReport). Not audited, like arriving posts.
 * @param {{id: number}} user
 * @param {unknown} input           the request body (an array)
 * @param {{ trx?: import('knex').Knex.Transaction }} [opts]
 * @returns {Promise<{ accepted: string[], rejected: string[] }>}
 */
export async function recordConsents(user, input, { trx } = {}) {
  const items = consentBatchSchema.parse(input);
  const conn = trx ?? db;
  const byId = new Map(items.map((c) => [c.id, c])); // a batch repeating an id stores it once
  const rows = [...byId.values()].map((c) => ({
    id: c.id,
    consenter_name: c.consenterName,
    relationship: c.relationship,
    subject_kind: c.subjectKind,
    subject_name: c.subjectName || null,
    allows_photo: c.allowsPhoto,
    allows_story: c.allowsStory,
    allows_name: c.allowsName,
    method: c.method,
    language: c.language || null,
    obtained_by: user.id,
    obtained_at: c.obtainedAt,
  }));
  // RETURNING lists only the rows actually inserted; ids already stored come back empty.
  const inserted = new Set((await conn('consent_records').insert(rows).onConflict('id').ignore().returning('id')).map((r) => r.id));
  // For the ids not inserted, whose are they? This user's: a repeat, accepted.
  const others = [...byId.keys()].filter((id) => !inserted.has(id));
  const owners = others.length
    ? new Map((await conn('consent_records').whereIn('id', others).select('id', 'obtained_by')).map((r) => [r.id, r.obtained_by]))
    : new Map();
  const accepted = [];
  const rejected = [];
  for (const id of byId.keys()) {
    if (inserted.has(id) || owners.get(id) === user.id) accepted.push(id);
    else rejected.push(id);
  }
  return { accepted, rejected };
}

/**
 * Throw 422 `consent_not_found` unless every id is a consent this user recorded. A
 * phone links only the consents it collected itself; consents entered in the admin
 * (from a paper form, §9.9) are linked there, by staff who can see them.
 * @param {import('knex').Knex|import('knex').Knex.Transaction} conn
 * @param {{id: number}} user
 * @param {string[]} ids
 */
export async function assertOwnConsents(conn, user, ids) {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const found = new Set(
    (await conn('consent_records').whereIn('id', unique).where({ obtained_by: user.id }).pluck('id')),
  );
  const missing = unique.filter((id) => !found.has(id));
  if (missing.length) {
    // The sync engine sends consents before posts and photos (§10.7), so this means the
    // consent batch hasn't arrived yet: the phone can send it and retry.
    throw new HttpError(422, 'consent_not_found', 'A consent for this post has not reached SRCA yet. Send again.', { consentIds: missing });
  }
}

/**
 * Point the consents a post declares (a story subject's, §10.3) at that post, so the
 * reviewer sees them with it (§9.7). Only this user's consents that aren't attached to
 * another post yet: a consent belongs to one post (§5.2 consent_records.report_id).
 * @param {import('knex').Knex.Transaction} trx
 * @param {{id: number}} user
 * @param {string} reportId
 * @param {string[]} ids
 */
export async function linkConsentsToReport(trx, user, reportId, ids) {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  await trx('consent_records')
    .whereIn('id', unique)
    .where({ obtained_by: user.id })
    .whereNull('report_id')
    .update({ report_id: reportId });
}

// =================================================================================
// Admin: People & consent (§9.9). Admins only today (consent.manage; §4 "Consent
// records: view, add, and record a withdrawal" also named editors until DECISIONS §113
// narrowed that role); the routes check consent.manage, so these functions trust their
// caller about who may see names.
// =================================================================================

// One message for every "no such record" answer, so a bad id and a missing one look
// the same.
const NOT_FOUND = 'That consent record was not found.';

/** Kinds of media a person can be shown in. Documents (PDFs) never are. */
const PICTURE_KINDS = Object.freeze(['field_photo', 'site_image']);

// guid rather than uuid, as in versions.js: ids made on phones are any 8-4-4-4-12 hex
// value Postgres accepts, and zod's stricter RFC check could refuse a real one.
const idSchema = z.guid();

/**
 * A consent id from a URL or form, or 404 `not_found` when it is not shaped like one.
 * Case is left as typed: the uuid column compares either case.
 */
function parseConsentId(value) {
  const r = idSchema.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', NOT_FOUND);
  return r.data;
}

// Form helpers. An empty box arrives as '' (or null from JSON) and means "not given".
const blank = (v) => (v === '' || v === null ? undefined : v);
// An optional text box, trimmed, with a length limit worded for the screen.
const optionalText = (max) => z.preprocess(blank, z.string().trim().max(max, `Use at most ${max} characters.`).optional());
// An HTML checkbox sends "on" when ticked and nothing at all when not.
const checkbox = z.preprocess((v) => v === true || v === 'on' || v === 'true' || v === '1', z.boolean());
// A filter that doesn't parse (a hand-edited address) is ignored rather than a 400:
// the list still shows, just unfiltered on that one field.
const filterEnum = (values) => z.preprocess(blank, z.enum(values).optional().catch(undefined));

// One ticked checkbox arrives as a string, several as an array: always an array here.
const toList = (v) => (v == null || v === '' ? [] : Array.isArray(v) ? v : [v]);

/**
 * The staff member making a change: `user`, else the request's signed-in user. A plain
 * Error (a 500) without one: every admin change must name who made it for the audit row,
 * so a caller that forgets is a programming mistake, not a user error.
 */
function actorOf(user, req) {
  const actor = user ?? req?.user ?? null;
  if (!actor?.id) throw new Error('consent changes need the staff member making them');
  return actor;
}

/** A consent_records row in camelCase for the screens (names included: staff only). */
function toConsent(r) {
  return {
    id: r.id,
    consenterName: r.consenter_name,
    relationship: r.relationship,
    subjectKind: r.subject_kind,
    subjectName: r.subject_name,
    allowsPhoto: r.allows_photo,
    allowsStory: r.allows_story,
    allowsName: r.allows_name,
    method: r.method,
    language: r.language,
    obtainedAt: r.obtained_at,
    obtainedBy: r.obtained_by,
    reportId: r.report_id,
    withdrawnAt: r.withdrawn_at,
    withdrawnBy: r.withdrawn_by,
    withdrawalReason: r.withdrawal_reason,
    isExample: r.is_example,
    updatedAt: r.updated_at,
  };
}

// ---------------------------------------------------------------------------------
// Dates. Staff enter calendar days ("the day they signed", "the day they asked");
// the columns are instants. A day is read in the staff time zone (§9.13), and today
// means "now" so the record shows when it was actually entered.

/**
 * The instant to store for a day entered by staff, refusing a future day and one
 * before `notBefore` (or before today, when `notBefore` is itself in the future).
 * Returns `{ expr }`, a SQL expression for the caller's UPDATE or
 * INSERT; it is wrapped because a bare knex.raw is a thenable, and returning one from
 * an async function would run it as a query of its own.
 * @param {import('knex').Knex.Transaction} trx
 * @param {string|undefined} day 'YYYY-MM-DD'; undefined = today
 * @param {{ notBefore?: Date|null, field: string, beforeMessage?: string }} opts
 */
async function dayToInstant(trx, day, { notBefore = null, field, beforeMessage }) {
  const tz = await getSetting('staff_time_zone');
  // Both days come from Postgres in the staff zone: today (srca_today()) and the day of
  // `notBefore` there (null when there is none).
  const { rows } = await trx.raw(
    `select srca_today()::text as today, (?::timestamptz at time zone ?)::date::text as earliest`,
    [notBefore, tz],
  );
  const { today } = rows[0];
  // 'YYYY-MM-DD' strings compare correctly as text. The earliest day is never after
  // today: a `notBefore` in the future (a phone clock running ahead when the consent
  // was taken) would otherwise refuse every day, one check or the other, and a
  // withdrawal could not be recorded until then. Clamped, today is accepted and stores
  // now(), which may precede that bogus stamp; nothing orders the two (views only ask
  // whether withdrawn_at is set).
  const earliest = rows[0].earliest && rows[0].earliest > today ? today : rows[0].earliest;
  const chosen = day ?? today;
  if (chosen > today) throw new HttpError(422, 'date_in_future', 'The date can’t be in the future.', { field });
  if (earliest && chosen < earliest) {
    throw new HttpError(422, 'date_too_early', beforeMessage ?? 'That date is too early.', { field, earliest });
  }
  // Today: the real moment, so the record shows when it was entered.
  if (chosen === today) return { expr: trx.raw('now()') };
  // Start of that day in the staff time zone, but never before the consent itself
  // (both can fall on the same day, and a withdrawal can't precede what it withdraws).
  return {
    expr: notBefore
      ? trx.raw('greatest((?::date)::timestamp at time zone ?, ?::timestamptz)', [chosen, tz, notBefore])
      : trx.raw('(?::date)::timestamp at time zone ?', [chosen, tz]),
  };
}

// ---------------------------------------------------------------------------------
// List and detail

/** Filters of the People & consent list (§9.9: withdrawn, child, allows photo, allows story). */
export const listFilterSchema = z.object({
  q: z.preprocess(blank, z.string().trim().max(100).optional().catch(undefined)),
  status: filterEnum(['active', 'withdrawn']),
  subject: filterEnum(['adult', 'child']),
  photo: filterEnum(['yes', 'no']),
  story: filterEnum(['yes', 'no']),
  page: z.preprocess(blank, z.coerce.number().int().min(1).max(10_000).default(1).catch(1)),
});

/**
 * Why a picture is not on the public site, as a code the screen words (null when it
 * may be shown). Mirrors v_media_public_usable's conditions in the order a person
 * would fix them; 'consent' covers both "someone didn't agree" and "withdrawn".
 */
function hiddenBecause(m) {
  if (m.usable) return null;
  if (m.deleted_at) return 'deleted';
  if (m.keep_internal) return 'internal';
  if (m.review_status === 'pending') return 'waiting_review';
  if (m.review_status === 'rejected') return 'rejected';
  if (m.kind === 'field_photo' && m.people_in_photo === 'unknown') return 'people_unknown';
  if (m.is_example && !m.examples_shown) return 'example_hidden';
  return 'consent';
}

const PHOTO_COLUMNS = [
  'm.id',
  'm.kind',
  'm.mime_type',
  'm.width',
  'm.height',
  'm.alt_text',
  'm.caption',
  'm.people_in_photo',
  'm.review_status',
  'm.keep_internal',
  'm.deleted_at',
  'm.taken_at',
  'm.created_at',
  'm.is_example',
  'p.id as project_id',
  'p.name as project_name',
];

/** A linked picture for the record page, with whether it is public and, if not, why. */
function toPhoto(m) {
  return {
    id: m.id,
    kind: m.kind,
    mimeType: m.mime_type,
    width: m.width,
    height: m.height,
    altText: m.alt_text,
    caption: m.caption,
    peopleInPhoto: m.people_in_photo,
    reviewStatus: m.review_status,
    keepInternal: m.keep_internal,
    deletedAt: m.deleted_at,
    takenAt: m.taken_at,
    createdAt: m.created_at,
    isExample: m.is_example,
    projectId: m.project_id,
    projectName: m.project_name,
    usable: m.usable,
    hiddenBecause: hiddenBecause(m),
    consentCount: m.consent_count ?? null,
  };
}

/**
 * The pictures linked to a consent, newest first, deleted ones included (the record page
 * says why each is hidden). The left join to v_media_public_usable is the public rule
 * itself, so "Can be shown" here means exactly what the website does. The project comes
 * through the photo's field entry (website images have none).
 */
async function linkedPhotos(conn, consentId) {
  const rows = await conn('media_consents as mc')
    .join('media as m', 'm.id', 'mc.media_id')
    .leftJoin('v_media_public_usable as u', 'u.media_id', 'm.id')
    .leftJoin('field_reports as r', 'r.id', 'm.report_id')
    .leftJoin('projects as p', 'p.id', 'r.project_id')
    .where('mc.consent_record_id', consentId)
    .orderByRaw('coalesce(m.taken_at, m.created_at) desc, m.id')
    .select(
      ...PHOTO_COLUMNS,
      conn.raw('(u.media_id is not null) as usable'),
      conn.raw('srca_show_example_data() as examples_shown'),
      conn.raw('(select count(*) from media_consents o where o.media_id = m.id)::int as consent_count'),
    );
  return rows.map(toPhoto);
}

/** The stories about the consent's subject, with the working title (draft, else live). */
async function linkedStories(conn, consentId) {
  const rows = await conn('stories as s')
    .join('projects as p', 'p.id', 's.project_id')
    .leftJoin('story_versions as lv', 'lv.id', 's.published_version_id')
    .leftJoin('story_versions as dv', 'dv.id', 's.draft_version_id')
    .where('s.consent_record_id', consentId)
    .orderBy([{ column: 's.created_at', order: 'desc' }, { column: 's.id' }])
    .select('s.id', 's.status', 's.published_at', 's.is_example', 'p.id as project_id', 'p.name as project_name', conn.raw('coalesce(dv.title, lv.title) as title'));
  return rows.map((s) => ({
    id: s.id,
    status: s.status,
    title: s.title,
    publishedAt: s.published_at,
    isExample: s.is_example,
    projectId: s.project_id,
    projectName: s.project_name,
  }));
}

/**
 * A consent record with everything it touches: the post it came with, its photos
 * (and whether each may be shown publicly), its stories, and the website places that
 * show those photos. Called by GET /admin/consent/:id and the withdrawal page
 * (consent.manage). Reads only; 404 `not_found` for an unknown id.
 * @param {string} consentId
 */
export async function getConsent(consentId) {
  const id = parseConsentId(consentId);
  const row = await db('consent_records as cr')
    .leftJoin('users as ob', 'ob.id', 'cr.obtained_by')
    .leftJoin('users as wb', 'wb.id', 'cr.withdrawn_by')
    .leftJoin('field_reports as r', 'r.id', 'cr.report_id')
    .leftJoin('projects as p', 'p.id', 'r.project_id')
    .where('cr.id', id)
    .first(
      'cr.*',
      db.raw('coalesce(ob.display_name, ob.email) as obtained_by_name'),
      db.raw('coalesce(wb.display_name, wb.email) as withdrawn_by_name'),
      'r.visit_date as report_visit_date',
      'r.entry_type as report_entry_type',
      'p.id as project_id',
      'p.name as project_name',
    );
  if (!row) throw new HttpError(404, 'not_found', NOT_FOUND);
  const [photos, stories] = await Promise.all([linkedPhotos(db, id), linkedStories(db, id)]);
  // Where the (not deleted) photos appear on the website, live or in a draft.
  const usedOn = await mediaUsage(
    db,
    photos.filter((p) => !p.deletedAt).map((p) => p.id),
  );
  return {
    ...toConsent(row),
    obtainedByName: row.obtained_by_name,
    withdrawnByName: row.withdrawn_by_name,
    report: row.report_id
      ? { id: row.report_id, visitDate: row.report_visit_date, entryType: row.report_entry_type, projectId: row.project_id, projectName: row.project_name }
      : null,
    photos,
    stories,
    usedOn,
  };
}

// ---------------------------------------------------------------------------------
// Adding a record from a paper form (§9.9 "Add a consent record")

/** The admin's "Add a consent record" form. Same rules as the phone's (§2.5, §10.3). */
export const adminConsentSchema = z
  .object({
    consenterName: z.string({ message: 'Write the name of the person who agreed.' }).trim().min(1, 'Write the name of the person who agreed.').max(120, 'Use at most 120 characters.'),
    relationship: z.enum(['self', 'parent_or_guardian'], { message: 'Choose who agreed.' }),
    subjectKind: z.enum(['adult', 'child'], { message: 'Choose whether the person shown is an adult or a child.' }),
    subjectName: optionalText(120),
    allowsPhoto: checkbox,
    allowsStory: checkbox,
    allowsName: checkbox,
    method: z.enum(['verbal_recorded_by_staff', 'signed_paper', 'other'], { message: 'Choose how they agreed.' }),
    language: optionalText(60),
    obtainedOn: z.iso.date({ message: 'Enter the date they agreed.' }),
  })
  // §2.5: children need a parent's or guardian's consent (the database refuses it too).
  .refine((c) => c.subjectKind !== 'child' || c.relationship === 'parent_or_guardian', {
    path: ['relationship'],
    message: 'For a child, a parent or guardian must agree.',
  })
  // A record that allows nothing protects nobody: someone who said no is simply never
  // photographed or kept internal (§10.3), as the phone's form also refuses.
  .refine((c) => c.allowsPhoto || c.allowsStory || c.allowsName, {
    path: ['allowsPhoto'],
    message: 'Tick at least one thing they agreed to.',
  });

/**
 * Record a consent given outside the field app, e.g. on a signed paper form, or
 * "+ Record new consent" on a review card or a field story (Projects → To review and
 * Stories, brief 2.3.6). With `reportId` the record is tied to that field entry
 * (consent_records.report_id), as a consent taken on the phone is, so it is offered
 * for that project's photos and stories and its detail page links back to the entry.
 * Callers check consent.manage first (the review card's route, Data → Tables). Writes
 * one consent_records row (obtained_by = the staff member) and a consent.create audit
 * row without names, in the caller's transaction when `trx` is given. 422 for a bad
 * form, a future day or an unknown entry.
 * @param {unknown} input adminConsentSchema
 * @param {{user?: object, req?: object, trx?: import('knex').Knex.Transaction, reportId?: string|null}} [opts]
 * @returns {Promise<string>} the new record's id
 */
export async function createConsent(input, { user = null, req = null, trx: outer = null, reportId = null } = {}) {
  const c = adminConsentSchema.parse(input ?? {});
  const actor = actorOf(user, req);
  // No reportId → a free-standing record (null); a malformed one → 422 below.
  const rid = reportId == null || reportId === '' ? null : idSchema.safeParse(reportId).data?.toLowerCase();
  if (reportId != null && reportId !== '' && !rid) throw new HttpError(422, 'invalid_input', 'That field entry was not found.', { field: 'reportId' });
  const run = async (trx) => {
    if (rid && !(await trx('field_reports').where({ id: rid }).first('id'))) {
      throw new HttpError(422, 'invalid_input', 'That field entry was not found.', { field: 'reportId' });
    }
    const { expr: obtainedAt } = await dayToInstant(trx, c.obtainedOn, { field: 'obtainedOn' });
    const [row] = await trx('consent_records')
      .insert({
        consenter_name: c.consenterName,
        relationship: c.relationship,
        subject_kind: c.subjectKind,
        subject_name: c.subjectName ?? null,
        allows_photo: c.allowsPhoto,
        allows_story: c.allowsStory,
        allows_name: c.allowsName,
        method: c.method,
        language: c.language ?? null,
        obtained_by: actor.id,
        obtained_at: obtainedAt,
        report_id: rid,
      })
      .returning(['id', 'obtained_at']);
    // Names stay out of the audit trail: the record itself is the place for them, and
    // its id is enough to find it (§15 "minimal data").
    await audit(
      auditRequest(req, actor),
      {
        action: 'consent.create',
        entityType: 'consent_record',
        entityId: row.id,
        after: {
          relationship: c.relationship,
          subjectKind: c.subjectKind,
          allowsPhoto: c.allowsPhoto,
          allowsStory: c.allowsStory,
          allowsName: c.allowsName,
          method: c.method,
          obtainedAt: row.obtained_at,
          ...(rid ? { reportId: rid } : {}),
        },
      },
      trx,
    );
    return row.id;
  };
  // Inside the caller's transaction when it has one (Data → Tables), else its own.
  return outer ? run(outer) : db.transaction(run);
}

/** The staff time zone (§9.13) that consent days are written and read in. */
export async function staffTimeZoneSetting() {
  return getSetting('staff_time_zone');
}

/**
 * 'YYYY-MM-DD' of an instant in a time zone. A 'YYYY-MM-DD' string (a day as typed) is
 * returned as it is. A day the staff entered is stored as midnight in the staff time
 * zone (dayToInstant), which is the day before in UTC for a zone east of Greenwich, so
 * the day must be read back in that zone, never with toISOString (FP-2).
 * @param {Date|string} when
 * @param {string} [timeZone] IANA zone; UTC when left out
 */
export function dayInZone(when, timeZone) {
  if (typeof when === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(when)) return when;
  const d = when instanceof Date ? when : new Date(when);
  if (Number.isNaN(d.getTime())) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * How a consent is named in a picker on a review card or a story form: who it covers,
 * what they allow and when it was given (the day in the staff time zone: pass
 * `timeZone` from staffTimeZoneSetting()). Names: only for people with consent.manage
 * (callers never build these choices for anyone else).
 * @param {{consenter_name?: string, subject_name?: string|null, subject_kind?: string,
 *   allows_photo?: boolean, allows_story?: boolean, allows_name?: boolean, obtained_at?: Date|string}} c
 * @param {{timeZone?: string}} [opts]
 */
export function consentChoiceLabel(c, { timeZone } = {}) {
  const who = (c.subject_name ?? c.subjectName ?? '').trim() || (c.consenter_name ?? c.consenterName ?? '').trim() || 'Someone';
  const kind = (c.subject_kind ?? c.subjectKind) === 'child' ? 'Child' : 'Adult';
  const allows = [
    (c.allows_photo ?? c.allowsPhoto) && 'photos',
    (c.allows_story ?? c.allowsStory) && 'story',
    (c.allows_name ?? c.allowsName) && 'name',
  ].filter(Boolean);
  const when = c.obtained_at ?? c.obtainedAt;
  const day = when ? dayInZone(when, timeZone) : null;
  return `${who} (${kind}) · ${allows.length ? `${allows.join(', ')} allowed` : 'nothing allowed'}${day ? ` · ${day}` : ''}`;
}

// ---------------------------------------------------------------------------------
// Linking a consent to the photos it covers

// The most pictures one "Link photos" request may tick.
const LINKABLE_LIMIT = 48;

/** POST body of "Link photos": the ticked boxes. */
export const linkSchema = z.object({
  mediaIds: z.preprocess(toList, z.array(z.guid('One of the photos was not found.')).min(1, 'Tick at least one photo.').max(LINKABLE_LIMIT)),
});

/**
 * Read a consent row FOR UPDATE (404 when missing). Every change to a consent or its
 * links starts here, so a link and a withdrawal of the same record queue instead of
 * interleaving.
 */
async function lockConsent(trx, id) {
  const consent = await trx('consent_records').where({ id }).forUpdate().first();
  if (!consent) throw new HttpError(404, 'not_found', NOT_FOUND);
  return consent;
}

/** Which of these media ids the public may see right now (v_media_public_usable). */
const usableAmong = async (trx, ids) => new Set(ids.length ? await trx('v_media_public_usable').whereIn('media_id', ids).pluck('media_id') : []);

/**
 * Link a consent to photos it covers (§9.9). A consent is one person shown (§5.2), so
 * each linked picture is marked as showing people. A link can also take a photo off
 * the website (this person didn't agree to photos), and then every place showing it
 * falls back as after a withdrawal. Called by the photo details panel (services/media.js)
 * and Data → Tables (services/data.js); both check permissions first. One transaction:
 * lock the consent, lock the pictures in id order, insert media_consents, mark people
 * shown, fall back where a picture just became hidden, audit consent.link_media. The CMS
 * cache is cleared after the commit. 409 for a withdrawn consent, 422 for a missing,
 * deleted or non-picture media id (SVGs never show people).
 * @returns {Promise<{linked: number, alreadyLinked: number, nowPublic: number, nowHidden: number}>}
 */
export async function linkMedia(consentId, input, { user = null, req = null } = {}) {
  const id = parseConsentId(consentId);
  const { mediaIds } = linkSchema.parse(input ?? {});
  const actor = actorOf(user, req);
  const result = await db.transaction(async (trx) => {
    const consent = await lockConsent(trx, id);
    if (consent.withdrawn_at) {
      throw new HttpError(409, 'consent_withdrawn', 'This consent was withdrawn, so it can’t be linked to more photos.');
    }
    const wanted = [...new Set(mediaIds)].sort();
    const media = await trx('media')
      .whereIn('id', wanted)
      .whereNull('deleted_at')
      .whereIn('kind', PICTURE_KINDS)
      .whereNot('mime_type', 'image/svg+xml')
      .orderBy('id')
      .forUpdate()
      .select('id');
    if (media.length !== wanted.length) {
      throw new HttpError(422, 'media_not_found', 'One of the photos was not found. It may have been deleted.', { field: 'mediaIds' });
    }
    // Public before and after the link, so the answer and the audit row can say what
    // the link changed on the website.
    const before = await usableAmong(trx, wanted);
    const inserted = await trx('media_consents')
      .insert(wanted.map((mediaId) => ({ media_id: mediaId, consent_record_id: id })))
      .onConflict(['media_id', 'consent_record_id'])
      .ignore()
      .returning('media_id');
    await trx('media').whereIn('id', wanted).whereNot('people_in_photo', 'yes').update({ people_in_photo: 'yes' });
    // No keep_internal here, even for a website image and a consent that refuses
    // photos: v_media_public_usable already hides any picture linked to such a consent,
    // for as long as the link exists. A flag would outlive the link, so unlinking a
    // mistaken link (the confirm page's stated use) could never bring the picture back.
    // Withdrawals are different: their links can't be removed, so hideWithConsent's
    // flag never has to be undone.
    const after = await usableAmong(trx, wanted);
    const nowHidden = wanted.filter((m) => before.has(m) && !after.has(m));
    const replaced = await fallBackFromMedia(trx, nowHidden, { user: actor, req, changeNote: LINK_FALLBACK_NOTE });
    await audit(
      auditRequest(req, actor),
      {
        action: 'consent.link_media',
        entityType: 'consent_record',
        entityId: id,
        after: { linked: inserted.map((r) => r.media_id), nowPublic: wanted.filter((m) => !before.has(m) && after.has(m)), nowHidden, recordsChanged: replaced.changed },
      },
      trx,
    );
    return {
      linked: inserted.length,
      alreadyLinked: wanted.length - inserted.length,
      nowPublic: wanted.filter((m) => !before.has(m) && after.has(m)).length,
      nowHidden: nowHidden.length,
      recordsChanged: replaced.changed.length,
    };
  });
  clearCache();
  return result;
}

/**
 * Undo a link made by mistake. A withdrawn consent stays linked: the link is what
 * keeps its photos off the website, so removing it could put them back.
 * Nothing else needs reversing: linkMedia only adds the link and marks the picture as
 * showing people. That mark is kept on purpose, so a field photo first marked "nobody
 * shown" stays off the website after its only link is removed until a consent that
 * allows photos is linked (a wrong guess fails closed, §2.5).
 * Same callers and lock order as linkMedia; audited as consent.unlink_media. 404 when the
 * link does not exist, 409 for a withdrawn consent.
 * @returns {Promise<{nowPublic: boolean, nowHidden: boolean}>}
 */
export async function unlinkMedia(consentId, mediaId, { user = null, req = null } = {}) {
  const id = parseConsentId(consentId);
  const mid = idSchema.safeParse(mediaId);
  if (!mid.success) throw new HttpError(404, 'not_found', 'That photo is not linked to this consent.');
  const actor = actorOf(user, req);
  const result = await db.transaction(async (trx) => {
    const consent = await lockConsent(trx, id);
    if (consent.withdrawn_at) {
      throw new HttpError(409, 'consent_withdrawn', 'A withdrawn consent stays linked to its photos, so they stay off the website.');
    }
    const before = await usableAmong(trx, [mid.data]);
    const removed = await trx('media_consents').where({ media_id: mid.data, consent_record_id: id }).del();
    if (!removed) throw new HttpError(404, 'not_found', 'That photo is not linked to this consent.');
    const after = await usableAmong(trx, [mid.data]);
    const nowHidden = before.has(mid.data) && !after.has(mid.data);
    const replaced = await fallBackFromMedia(trx, nowHidden ? [mid.data] : [], { user: actor, req, changeNote: LINK_FALLBACK_NOTE });
    await audit(
      auditRequest(req, actor),
      {
        action: 'consent.unlink_media',
        entityType: 'consent_record',
        entityId: id,
        before: { mediaId: mid.data },
        after: { nowPublic: !before.has(mid.data) && after.has(mid.data), nowHidden, recordsChanged: replaced.changed },
      },
      trx,
    );
    return { nowPublic: !before.has(mid.data) && after.has(mid.data), nowHidden };
  });
  clearCache();
  return result;
}

// ---------------------------------------------------------------------------------
// Where pictures are used, and moving those places off a picture that may no longer
// be shown (§9.9: "Pins showing that photo fall back to the next usable photo or their
// illustration. Website image blocks using it fall back to their previous version's
// image, or to the default illustration.")

// Change notes written on the versions a fallback creates, so a record's history says
// why its picture changed.
const WITHDRAW_FALLBACK_NOTE = 'Consent withdrawn: the picture was taken off the website';
const LINK_FALLBACK_NOTE = 'Consent changed: the picture can no longer be shown on the website';
const KEPT_DRAFT_NOTE = 'Unpublished changes kept after a picture was taken off the website';

/**
 * The newest earlier version of an image block whose picture may still be shown, or
 * the default illustration. Same rule as the CMS's read-time fallback (cms.js
 * fallbackImage), plus one guard: an earlier picture with no description is skipped,
 * because publishing it would fail the §8.7 alt-text check and take the whole
 * withdrawal down with it.
 */
async function contentBlockFallback(conn, record, version, mediaIds) {
  // Earlier versions of this block, newest first, that either had no picture (the
  // illustration) or a picture that is not one of those being hidden, is public now,
  // and is described (or decorative).
  const prev = await conn('content_versions as v')
    .leftJoin('media as m', 'm.id', 'v.media_id')
    .leftJoin('v_media_public_usable as u', 'u.media_id', 'v.media_id')
    .where('v.block_id', record.id)
    .where('v.version_no', '<', version.versionNo)
    .where((w) =>
      w.whereNull('v.media_id').orWhere((x) =>
        x
          .whereNotIn('v.media_id', mediaIds)
          .whereNotNull('u.media_id')
          .where((y) => y.where('v.decorative', true).orWhereRaw(`coalesce(nullif(btrim(v.alt_text), ''), nullif(btrim(m.alt_text), '')) is not null`)),
      ),
    )
    .orderBy('v.version_no', 'desc')
    .first('v.media_id', 'v.alt_text', 'v.decorative', 'm.alt_text as media_alt');
  if (prev?.media_id) {
    return { mediaId: prev.media_id, altText: prev.alt_text?.trim() ? prev.alt_text : prev.media_alt, decorative: prev.decorative };
  }
  // The illustration, described by the code's own text (cms.js imageOfResolved).
  let dflt = null;
  try {
    dflt = declarationFor(record.key).default;
  } catch {
    dflt = null; // a block no page declares any more: nothing renders it anyway
  }
  return { mediaId: null, altText: null, decorative: Boolean(dflt?.decorative) };
}

/**
 * Every publishable record that can show a picture, the version column holding it,
 * and what replaces the picture. A pin, project or business with no photo of its own
 * shows the project's newest usable photo, else its illustration (§7.10, §5.2), so
 * clearing the choice IS the fallback to "the next usable photo".
 */
const PICTURE_USES = Object.freeze([
  { kind: 'map_pin', column: 'photo_media_id', field: 'photoMediaId', softDelete: true, patch: async () => ({ photoMediaId: null, photoConsentConfirmed: false }) },
  { kind: 'content_block', column: 'media_id', field: 'mediaId', patch: contentBlockFallback },
  { kind: 'project', column: 'cover_media_id', field: 'coverMediaId', patch: async () => ({ coverMediaId: null }) },
  { kind: 'business_profile', column: 'photo_media_id', field: 'photoMediaId', patch: async () => ({ photoMediaId: null }) },
]);

/**
 * Records whose live version or unpublished draft shows one of `mediaIds`.
 * Identifiers come from versions.js KINDS and the constant list above, never input.
 */
async function recordsUsing(conn, use, mediaIds) {
  const { table, versionsTable } = KINDS[use.kind];
  // ?? binds an identifier (quoted by knex), ? a value. in_draft counts only a draft
  // that differs from the live version. Soft-deleted map pins are skipped: nothing shows
  // them.
  const { rows } = await conn.raw(
    `select r.id,
            coalesce(lv.?? = any(?::uuid[]), false) as in_live,
            coalesce(dv.?? = any(?::uuid[]) and r.draft_version_id is distinct from r.published_version_id, false) as in_draft
       from ?? r
       left join ?? lv on lv.id = r.published_version_id
       left join ?? dv on dv.id = r.draft_version_id
      where (lv.?? = any(?::uuid[])
             or (dv.?? = any(?::uuid[]) and r.draft_version_id is distinct from r.published_version_id))
        ${use.softDelete ? 'and r.deleted_at is null' : ''}
      order by r.id`,
    [use.column, mediaIds, use.column, mediaIds, table, versionsTable, versionsTable, use.column, mediaIds, use.column, mediaIds],
  );
  return rows.map((r) => ({ id: r.id, live: r.in_live, draft: r.in_draft }));
}

// How each kind of record is named and linked in "Where these photos are used": one
// query per kind for all its hits.
const USE_LABELS = {
  async map_pin(conn, ids) {
    const rows = await conn('map_pins as mp')
      .join('projects as p', 'p.id', 'mp.project_id')
      .leftJoin('map_pin_versions as v', 'v.id', db.raw('coalesce(mp.draft_version_id, mp.published_version_id)'))
      .whereIn('mp.id', ids)
      .select('mp.id', 'mp.project_id', db.raw('coalesce(v.card_title, p.name) as name'));
    // The map card is the project page's Website section now (brief 2.3.7).
    return new Map(rows.map((r) => [r.id, { label: `Map pin: ${r.name}`, href: `/admin/projects/${r.project_id}#website` }]));
  },
  async content_block(conn, ids) {
    const rows = await conn('content_blocks').whereIn('id', ids).select('id', 'key', 'page', 'section', 'label');
    // ?block= opens the editor on the page that edits this part (routes/admin/website.js),
    // so "Choose a different picture there" lands where that is done (DECISIONS §163).
    return new Map(rows.map((r) => [r.id, { label: `Website, ${r.page} page: ${r.section}, ${r.label}`, href: `/admin/website?block=${encodeURIComponent(r.key)}` }]));
  },
  async project(conn, ids) {
    const rows = await conn('projects').whereIn('id', ids).select('id', 'name');
    return new Map(rows.map((r) => [r.id, { label: `Project page: ${r.name}`, href: `/admin/projects/${r.id}#website` }]));
  },
  async business_profile(conn, ids) {
    const rows = await conn('business_profiles as bp')
      .join('projects as p', 'p.id', 'bp.project_id')
      .leftJoin('business_profile_versions as v', 'v.id', db.raw('coalesce(bp.draft_version_id, bp.published_version_id)'))
      .whereIn('bp.id', ids)
      .select('bp.id', 'bp.project_id', db.raw('coalesce(v.name, p.name) as name'));
    return new Map(rows.map((r) => [r.id, { label: `Business page: ${r.name}`, href: `/admin/projects/${r.project_id}` }]));
  },
};

/**
 * The website places that show any of these pictures, in their live version or an
 * unpublished draft: [{kind, id, label, href, live, draft}]. For "where the consent is
 * used" (§9.9) and the withdrawal summary.
 * @param {import('knex').Knex|import('knex').Knex.Transaction} conn
 * @param {string[]} mediaIds
 */
export async function mediaUsage(conn, mediaIds) {
  const ids = [...new Set(mediaIds)];
  if (!ids.length) return [];
  const out = [];
  for (const use of PICTURE_USES) {
    const hits = await recordsUsing(conn, use, ids);
    if (!hits.length) continue;
    const labels = await USE_LABELS[use.kind](conn, hits.map((h) => h.id));
    for (const h of hits) out.push({ kind: use.kind, id: h.id, live: h.live, draft: h.draft, ...(labels.get(h.id) ?? { label: use.kind, href: null }) });
  }
  return out;
}

/**
 * Move one record off the pictures, keeping any unpublished work on it. Runs under a
 * savepoint (`sp`) opened by fallBackFromMedia, so a failure here rolls back only this
 * record. Writes through services/versions.js (saveDraft, publish, discardDraft), which
 * write their own audit rows.
 */
async function replaceInRecord(sp, use, id, mediaIds, { user, req, changeNote }) {
  const { table, fields } = KINDS[use.kind];
  const record = await sp(table).where({ id }).forUpdate().first();
  const live = await getLive(use.kind, id, { trx: sp });
  const draft = await getDraft(use.kind, id, { trx: sp });
  const shows = (v) => Boolean(v?.[use.field] && mediaIds.includes(v[use.field]));
  const fieldsOf = (v) => Object.fromEntries(fields.map((f) => [f, v[f]]));

  if (shows(live)) {
    // The public copy changes now, whatever the editors have pending: put the pending
    // draft aside, publish the live copy minus the picture, then put the draft back
    // (minus the picture too if it used it). Publishing goes straight through even
    // when "Require approval before publishing" is on: taking a picture down is the
    // one change that must never wait for a second person.
    if (draft) await discardDraft(use.kind, id, { trx: sp });
    await saveDraft(use.kind, id, await use.patch(sp, record, live, mediaIds), { trx: sp, user, req, changeNote });
    await publish(use.kind, id, { trx: sp, user, req });
    if (draft) {
      const draftUsed = shows(draft);
      const keep = draftUsed ? { ...fieldsOf(draft), ...(await use.patch(sp, record, draft, mediaIds)) } : fieldsOf(draft);
      const saved = await saveDraft(use.kind, id, keep, { trx: sp, user, req, changeNote: KEPT_DRAFT_NOTE });
      // publish() closed any "Send for approval" request; an untouched draft still
      // waits for the same approval, so its request is put back as it was.
      if (!draftUsed && record.approval_requested_at && saved.record.hasUnpublishedChanges) {
        await sp(table).where({ id }).update({
          approval_requested_by: record.approval_requested_by,
          approval_requested_at: record.approval_requested_at,
          approval_note: record.approval_note,
        });
      }
    }
  } else if (shows(draft)) {
    // Only the unpublished draft used it: nothing public changes, but the draft could
    // never be published as it is (§8.7 media check), so it is fixed the same way.
    await saveDraft(use.kind, id, await use.patch(sp, record, draft, mediaIds), { trx: sp, user, req, changeNote });
  }
}

/**
 * Point every map pin, website image, project cover and business photo that shows one
 * of `mediaIds` at its fallback instead (§9.9), inside the caller's transaction. Call
 * it after the change that made the pictures unusable, in the same transaction.
 *
 * Each record is changed under its own savepoint: one record that can't be rewritten
 * (data no longer valid under today's limits, say) is reported in `needsAttention`
 * instead of rolling back the whole withdrawal. The public is protected either way,
 * because the media route and the CMS decide usability at read time; a record left in
 * needsAttention just still names the hidden picture in the admin.
 * @param {import('knex').Knex.Transaction} trx
 * @param {string[]} mediaIds pictures that may no longer be shown publicly
 * @param {{ user?: {id: number}, req?: import('express').Request, changeNote?: string }} [opts]
 * @returns {Promise<{ changed: Array<{kind: string, id: number}>, needsAttention: Array<{kind: string, id: number}> }>}
 */
export async function fallBackFromMedia(trx, mediaIds, { user = null, req = null, changeNote = WITHDRAW_FALLBACK_NOTE } = {}) {
  const ids = [...new Set(mediaIds)].sort();
  const changed = [];
  const needsAttention = [];
  if (!ids.length) return { changed, needsAttention };
  for (const use of PICTURE_USES) {
    // Ordered by id so two cascades running at once lock rows in the same order.
    for (const hit of await recordsUsing(trx, use, ids)) {
      try {
        await trx.transaction((sp) => replaceInRecord(sp, use, hit.id, ids, { user, req, changeNote }));
        changed.push({ kind: use.kind, id: hit.id });
      } catch (err) {
        logger.warn({ err, kind: use.kind, recordId: hit.id }, 'could not move a record off a picture that is no longer usable');
        needsAttention.push({ kind: use.kind, id: hit.id });
      }
    }
  }
  return { changed, needsAttention };
}

// ---------------------------------------------------------------------------------
// The withdrawal cascade (§9.9, §2.5, §21.1 #8)

/**
 * Make sure pictures covered by a withdrawn (or photo-refusing) consent can't be shown,
 * however v_media_public_usable reads them. A field photo is hidden by the view once
 * any linked consent is withdrawn, provided it is marked as showing people: a linked
 * consent means someone is shown (§5.2), so a photo still marked "nobody" is corrected.
 * keep_internal is left alone on field photos: it records the field worker's own
 * doorstep choice, and the review screen reads it that way. Website images: the view
 * already hides one linked to a withdrawn consent; keep_internal is set on them as
 * well, so the media library marks the picture as not for the website on its own.
 * That flag is safe here because a withdrawn consent's links can never be removed
 * (unlinkMedia refuses), unlike linkMedia's, which is why linkMedia sets no flag.
 * The bytes stay stored either way.
 * @param {import('knex').Knex.Transaction} trx
 * @param {string[]} mediaIds
 */
async function hideWithConsent(trx, mediaIds) {
  if (!mediaIds.length) return;
  await trx('media').whereIn('id', mediaIds).where({ kind: 'field_photo' }).whereNot({ people_in_photo: 'yes' }).update({ people_in_photo: 'yes' });
  await trx('media').whereIn('id', mediaIds).where({ kind: 'site_image', keep_internal: false }).update({ keep_internal: true });
}

/**
 * "Record a withdrawal": the reason is required, the date defaults to today (an empty
 * date box counts as not given).
 */
export const withdrawalSchema = z.object({
  reason: z
    .string({ message: 'Write why consent was withdrawn.' })
    .trim()
    .min(1, 'Write why consent was withdrawn, for example “Asked in person during a visit”.')
    .max(1000, 'Use at most 1000 characters.'),
  withdrawnOn: z.preprocess(blank, z.iso.date({ message: 'Enter the date they withdrew consent.' }).optional()),
});

/**
 * Withdraw a consent and take everything it covered off the public site, in ONE
 * transaction (§9.9):
 *   1. the record is marked withdrawn (date, who, reason);
 *   2. its photos stop being publicly usable (hideWithConsent): v_media_public_usable
 *      drops a field photo of people whose consent is withdrawn, and a linked website
 *      image is kept internal; the bytes stay stored for the record, and the link is
 *      kept (unlinkMedia refuses a withdrawn consent) so nothing can bring them back;
 *   3. stories about the person are withdrawn (services/stories.js
 *      withdrawStoriesForConsent);
 *   4. map pins, website images, project covers and business photos showing those
 *      pictures fall back (fallBackFromMedia), each change audited as a publish;
 *   5. a consent.withdraw audit row records what changed.
 * Public /media requests for the pictures answer 404 from the moment it commits; the
 * CMS cache is cleared then too.
 *
 * Called by POST /admin/consent/:id/withdraw (consent.manage) and Data → Tables. Errors:
 * 404 unknown id, 409 `already_withdrawn`, 422 for a missing reason or a date in the
 * future or before the consent was given (today is always accepted, even for a consent
 * a phone clock stamped in the future). A failure in step 4 for one record does not
 * undo the withdrawal (it is listed in needsAttention); any other failure rolls the
 * whole thing back.
 *
 * @param {string} consentId
 * @param {{ reason: string, withdrawnOn?: string }} input withdrawnOn 'YYYY-MM-DD' (staff time zone), default today
 * @param {{ user?: {id: number}, req?: import('express').Request }} opts the staff member recording it
 * @returns {Promise<{ id: string, withdrawnAt: Date, photos: number, photosWerePublic: number,
 *   stories: number, storiesWerePublished: number, changed: Array<{kind: string, id: number}>,
 *   needsAttention: Array<{kind: string, id: number}> }>}
 */
export async function withdrawConsent(consentId, input, { user = null, req = null } = {}) {
  const id = parseConsentId(consentId);
  const { reason, withdrawnOn } = withdrawalSchema.parse(input ?? {});
  const actor = actorOf(user, req);
  const ar = auditRequest(req, actor);

  const outcome = await db.transaction(async (trx) => {
    // Locked first so two people recording the same withdrawal queue here and the
    // second gets "already withdrawn" instead of a second cascade.
    const consent = await lockConsent(trx, id);
    if (consent.withdrawn_at) {
      throw new HttpError(409, 'already_withdrawn', 'This consent was already withdrawn. Nothing was changed.');
    }
    const { expr: withdrawnAt } = await dayToInstant(trx, withdrawnOn, {
      notBefore: consent.obtained_at,
      field: 'withdrawnOn',
      beforeMessage: 'The date can’t be before the day consent was given.',
    });
    const mediaIds = await trx('media_consents').where({ consent_record_id: id }).orderBy('media_id').pluck('media_id');
    // Read before anything changes, so the summary can say how many were public.
    const wasPublic = await usableAmong(trx, mediaIds);

    const [updated] = await trx('consent_records')
      .where({ id })
      .update({ withdrawn_at: withdrawnAt, withdrawn_by: actor.id, withdrawal_reason: reason })
      .returning(['withdrawn_at']);
    await hideWithConsent(trx, mediaIds);

    // The stories side belongs to services/stories.js (status rules, its audit rows).
    // It runs here, after the consent row is locked and marked, which is the lock order
    // that file's publish path also uses, so a publish and a withdrawal queue rather
    // than deadlock. The statuses are read first only to word the summary.
    const openStories = await trx('stories').where({ consent_record_id: id }).whereNot({ status: 'withdrawn' }).select('id', 'status');
    const storyIds = await withdrawStoriesForConsent(trx, id, { req, user: actor, reason });

    const replaced = await fallBackFromMedia(trx, mediaIds, { user: actor, req, changeNote: WITHDRAW_FALLBACK_NOTE });

    await audit(
      ar,
      {
        action: 'consent.withdraw',
        entityType: 'consent_record',
        entityId: id,
        before: { withdrawnAt: null },
        after: {
          withdrawnAt: updated.withdrawn_at,
          photos: mediaIds,
          photosWerePublic: mediaIds.filter((m) => wasPublic.has(m)),
          stories: storyIds,
          recordsChanged: replaced.changed,
          needsAttention: replaced.needsAttention,
        },
        reason,
      },
      trx,
    );
    return {
      id,
      withdrawnAt: updated.withdrawn_at,
      photos: mediaIds.length,
      photosWerePublic: wasPublic.size,
      stories: storyIds.length,
      storiesWerePublished: openStories.filter((s) => storyIds.includes(s.id) && s.status === 'published').length,
      changed: replaced.changed,
      needsAttention: replaced.needsAttention,
    };
  });
  // After the commit, so no page view can re-cache the old images in between.
  clearCache();
  return outcome;
}
