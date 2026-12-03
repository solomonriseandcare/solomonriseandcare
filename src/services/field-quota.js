// What one field account may store in a day (final sweep SC-2 / BB-2). Every field
// call is already limited to 600 requests per 15 minutes (rateLimits.fieldApi), but at
// 3 MB a photo that still let one account, or a lost phone still signed in, put about
// 7 GB of photos and Contact us pictures into the database an hour, enough to fill the
// volume and take the website and the admin down with it. These caps sit far above an
// honest worker's day (a big event is a few hundred photos of about 300-500 KB) and
// stop that.
//
// The answer over a cap is 429 with Retry-After, not a refusal: the field app keeps the
// photo or message queued and holds that kind back for the hour (public/field/sync.js
// QUOTA_CODES), so honest work is never lost, and the rest of the sync (posts, the
// download of projects and To do) carries on. Phones on 2.0.0 treat a 429 as "can't
// reach SRCA" and retry later, which loses nothing either.
//
// Who calls it: routes/api/field.js (assertPhotoQuota, before multer), services/sync.js
// storeFieldPhoto (lockUploads, assertUploadReserved, inside its transaction) and
// services/field-help-intake.js (assertHelpQuota, overUploadQuota, reserveUpload).
// Two layers on purpose: a cheap early check so a refused 3 MB body is never read into
// memory, and the binding check under a per-account lock so parallel uploads can't
// slip past together. Counts come from media (uploaded_by, created_at, byte_size) and
// field_help_messages (user_id, received_at) over a rolling 24 hours (database clock),
// not a calendar day, so no time zone is involved. DECISIONS §96 records the caps.
// Nothing is written here; the lock is a transaction-level advisory lock.

import db from '../db.js';
import logger from '../logger.js';
import { HttpError } from '../middleware/errors.js';

export const FIELD_QUOTA = Object.freeze({
  /** The window every count below is taken over, in hours. */
  windowHours: 24,
  /** Photos and Contact us pictures per account (media rows it uploaded, any kind). */
  uploads: 500,
  /** Their bytes per account (media.byte_size, the full-size file). */
  uploadBytes: 500 * 1024 * 1024,
  /** Contact us messages per account. */
  helpMessages: 20,
  /** Retry-After on a 429: the phone tries that kind again after this many seconds. */
  retryAfterSeconds: 3600,
});

// The start of the rolling window, as SQL (a fresh raw each call: knex raws are single-use).
const since = () => db.raw('now() - make_interval(hours => ?)', [FIELD_QUOTA.windowHours]);

/**
 * The uploads this account made in the window: count and bytes. Deleted ones count too
 * (they took the space when they arrived). Uses ix_media_uploaded_by.
 * @param {number} userId
 * @param {import('knex').Knex | import('knex').Knex.Transaction} [conn] a transaction to read in
 * @returns {Promise<{count: number, bytes: number}>}
 */
export async function uploadUse(userId, conn = db) {
  const row = await conn('media')
    .where({ uploaded_by: userId })
    .where('created_at', '>', since())
    .first(db.raw('count(*)::int as count'), db.raw('coalesce(sum(byte_size), 0)::bigint as bytes'));
  return { count: Number(row?.count ?? 0), bytes: Number(row?.bytes ?? 0) };
}

/** True when this account has used its upload allowance for the window (no lock: an early check). */
export async function overUploadQuota(userId) {
  const use = await uploadUse(userId);
  return use.count >= FIELD_QUOTA.uploads || use.bytes >= FIELD_QUOTA.uploadBytes;
}

/** Log once per refusal (the phone then waits an hour, so this stays quiet). */
export function logQuota(userId, what) {
  logger.warn({ userId, quota: what }, 'field quota: an account reached its daily limit; the phone keeps the item and tries again later');
}

/**
 * A 429 HttpError with Retry-After (middleware/errors.js copies err.headers onto the
 * response). Logs the refusal.
 */
function quotaError(code, message, userId, what) {
  logQuota(userId, what);
  const err = new HttpError(429, code, message);
  err.headers = { 'Retry-After': String(FIELD_QUOTA.retryAfterSeconds) };
  return err;
}

/**
 * The check that holds under parallel uploads (security review: the checks below run
 * before the body is read, so several photos sent at once all saw the same use and
 * could together pass the cap). Called inside the transaction that stores the upload,
 * just before its media row is inserted: a per-account transaction advisory lock makes
 * a second upload of the same account wait until the first one has committed (or rolled
 * back), then the use is counted again with this upload's bytes added. The lock is
 * held only for the insert itself, after the body was read and checked, and other
 * accounts never wait for it.
 * @param {import('knex').Knex.Transaction} trx the transaction that inserts the media row
 * @param {number} userId
 * @param {number} bytes this upload's media.byte_size
 * @returns {Promise<boolean>} true when it fits (and the lock is held until trx ends)
 */
export async function reserveUpload(trx, userId, bytes) {
  await lockUploads(trx, userId);
  const use = await uploadUse(userId, trx);
  return use.count + 1 <= FIELD_QUOTA.uploads && use.bytes + bytes <= FIELD_QUOTA.uploadBytes;
}

/**
 * Take the account's upload lock for the rest of `trx` (reserveUpload takes it too;
 * taking it twice in one transaction is harmless). For a caller that must look at the
 * media rows before reserving, so it sees what an upload it waited for committed.
 * @param {import('knex').Knex.Transaction} trx
 * @param {number} userId
 */
export async function lockUploads(trx, userId) {
  // A 64-bit hash of a per-account key: accounts never share a lock in practice, and
  // the xact variant is released by COMMIT or ROLLBACK, never left behind.
  await trx.raw('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`srca.field.upload_quota:${userId}`]);
}

/**
 * reserveUpload for a field photo: 429 `upload_quota` (Retry-After) when it would take
 * the account past its daily allowance.
 * @param {import('knex').Knex.Transaction} trx
 * @param {number} userId
 * @param {number} bytes
 */
export async function assertUploadReserved(trx, userId, bytes) {
  if (!(await reserveUpload(trx, userId, bytes))) throw uploadQuotaError(userId);
}

/** The photo cap's 429 (`upload_quota`). */
function uploadQuotaError(userId) {
  return quotaError('upload_quota', 'This phone has sent a lot of photos today. The rest wait on the phone and send later.', userId, 'uploads');
}

/**
 * 429 `upload_quota` (Retry-After) when the account has stored its daily allowance of
 * photos. Runs before multer reads the body (routes/api/field.js), so a refused photo
 * never sits in memory. A cheap early answer only: the binding check is reserveUpload,
 * in the transaction that stores the photo.
 * @param {number} userId
 */
export async function assertUploadQuota(userId) {
  if (await overUploadQuota(userId)) throw uploadQuotaError(userId);
}

/**
 * The same for PUT /photos/:id, except for a photo the server already holds: a resend
 * after a lost answer still gets its 200 (or 409) at once, so the phone can let it go.
 * @param {number} userId
 * @param {string} photoId a uuid (checked by the route)
 */
export async function assertPhotoQuota(userId, photoId) {
  if (await db('media').where({ id: photoId }).first('id')) return;
  await assertUploadQuota(userId);
}

/**
 * 429 `too_many_messages` (Retry-After) when the account has sent its daily number of
 * Contact us messages. Not under a lock: two messages sent at the same instant could
 * both pass at 19, which is harmless for a cap meant to stop thousands.
 * @param {number} userId
 */
export async function assertHelpQuota(userId) {
  const row = await db('field_help_messages')
    .where({ user_id: userId })
    .where('received_at', '>', since())
    .first(db.raw('count(*)::int as n'));
  if (Number(row?.n ?? 0) >= FIELD_QUOTA.helpMessages) {
    throw quotaError('too_many_messages', 'This phone has sent a lot of messages today. This one waits on the phone and sends later.', userId, 'help');
  }
}
