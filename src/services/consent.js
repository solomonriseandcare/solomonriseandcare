// Consent records (§2.5, §5.2, §10.3): one row per person shown in a photo, or per
// story subject, saying who agreed, to what, how and when.
//
// Phones create these offline with their own UUIDs and send them in a batch before
// the posts that use them (§10.7 step 5.1), so recording is `INSERT … ON CONFLICT (id)
// DO NOTHING`: sending the same batch again after a dropped connection changes nothing.
// A consent is never edited from the phone. Withdrawal (§9.9, with its cascade across
// stories, pins and website images) arrives in phase 3 and belongs here too.

import { z } from 'zod';
import db from '../db.js';
import { HttpError } from '../middleware/errors.js';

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
  const inserted = new Set((await conn('consent_records').insert(rows).onConflict('id').ignore().returning('id')).map((r) => r.id));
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
