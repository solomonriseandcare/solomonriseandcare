// Contact us from the field app (brief §1.7): the message a field worker sends, with an
// optional picture, arriving under Team → Field app help and emailed to the team inbox.
// This file is the intake (POST /api/field/help); the admin side (list, reply, status,
// badge) is services/field-help.js (MASTER_PLAN §3.17).
//
// Like field posts, a message is keyed by an id the phone made, so a resend from the
// offline queue is recognised: the same user and id → 200 duplicate; someone else's id
// → 409. Arriving messages are not audited (like arriving entries); the one change to
// an account they can make, filling an empty users.phone with the number typed, is.
// The email to staff never copies what the worker wrote (privacy; it links to the admin).
//
// Who calls it: routes/api/field.js POST /api/field/help (field.use, after multer has
// read the parts). Flow: parse meta → repeat check → daily caps (field-quota.js) →
// check the picture's bytes → one transaction (picture as a private media row, the
// message row, maybe the account's phone) → after the commit, email staff at most once
// per sender per 15 minutes (DECISIONS §94).
// Tables written: field_help_messages, media (kind help_picture), users.phone,
// audit_log (only for the phone). Read: email_log (the 15-minute gap).

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import config from '../config.js';
import db from '../db.js';
import logger from '../logger.js';
import { HttpError } from '../middleware/errors.js';
import { audit } from './audit.js';
import { LIMITS, insertMedia, sha256Hex, validateUpload } from './media.js';
import { assertHelpQuota, logQuota, overUploadQuota, reserveUpload } from './field-quota.js';
import { NOTIFY_TEMPLATES, notifyStaff } from './notify.js';
import { adminLinks } from '../admin/nav.js';

/** Same characters and length as users.phone (users_phone_check). */
export const PHONE = /^[0-9+()./ -]{3,40}$/;

/**
 * The `meta` part of a Contact us message. The id is made on the phone (the repeat key);
 * sha256, when sent, must match the picture's bytes.
 */
export const helpMetaSchema = z.object({
  id: z.uuid(),
  message: z.string().trim().min(1, 'Write a message.').max(2000),
  phone: z
    .string()
    .trim()
    .max(40)
    .nullish()
    .transform((s) => s || null)
    .refine((s) => s == null || PHONE.test(s), 'Use only numbers, spaces and + ( ) . / - in the phone number.'),
  sha256: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/)
    .transform((s) => s.toLowerCase())
    .optional(),
  deviceCreatedAt: z.iso.datetime({ offset: true }),
  appVersion: z.string().trim().min(1).max(40),
});

/** The admin page of one message (Team → Field app help). */
export function helpMessagePath(id) {
  return adminLinks.team.helpMessage(encodeURIComponent(id));
}

/** A message id already stored: 200 duplicate for its sender, 409 for anyone else. */
function repeat(row, user, id) {
  if (Number(row.user_id) === user.id) return { status: 200, body: { id, status: row.status, duplicate: true } };
  throw new HttpError(409, 'id_conflict', 'This message could not be sent. Contact the office another way.');
}

// Thrown inside the transaction when a copy of the same message committed first, so
// the picture inserted in this one rolls back with it; caught below and answered as a
// repeat.
class LostRace extends Error {}

/**
 * Store one Contact us message (MASTER_PLAN §3.16-3.17).
 * @param {{id: number, displayName: string}} user
 * @param {{ meta: unknown, picture?: {buffer: Buffer}, thumb?: {buffer: Buffer} }} parts
 * @param {{ req?: object }} [opts] for the audit row when the phone number is filled in
 * @returns {Promise<{status: 200|201, body: object}>}
 *   201 {id, status: 'new', pictureSkipped?} · 200 {id, status, duplicate: true} · 409 id_conflict ·
 *   422 unsupported_file | exif_present | unreadable_image | sha256_mismatch · 413 too_large ·
 *   429 too_many_messages
 */
export async function receiveHelpMessage(user, { meta: rawMeta, picture, thumb }, { req = null } = {}) {
  const meta = helpMetaSchema.parse(rawMeta);
  const existing = await db('field_help_messages').where({ id: meta.id }).first('user_id', 'status');
  if (existing) return repeat(existing, user, meta.id);
  // Daily caps (services/field-quota.js), after the repeat check so a resend after a
  // lost answer is still acknowledged: 20 messages (429 too_many_messages, the phone
  // keeps it and tries later), and the photo allowance. Over that one the words still
  // matter more than the picture, so the message is kept without it.
  await assertHelpQuota(user.id);
  let pictureSkipped = false;
  if (picture?.buffer?.length && (await overUploadQuota(user.id))) {
    logQuota(user.id, 'uploads (help picture left out)');
    pictureSkipped = true;
  }

  // The picture is checked before the transaction: a bad one (not a JPEG, metadata
  // left in, damaged on the way) refuses the whole message with a 4xx, which the phone
  // shows with Send again or Delete (DECISIONS §94).
  let image = null;
  if (picture?.buffer?.length && !pictureSkipped) {
    const info = validateUpload(picture.buffer, { allowed: ['image/jpeg'], maxBytes: LIMITS.fieldPhoto, label: 'picture' });
    const thumbBytes = thumb?.buffer?.length ? thumb.buffer : null;
    if (thumbBytes) validateUpload(thumbBytes, { allowed: ['image/jpeg'], maxBytes: LIMITS.fieldThumb, label: 'thumbnail' });
    const sha256 = sha256Hex(picture.buffer);
    if (meta.sha256 && meta.sha256 !== sha256) throw new HttpError(422, 'sha256_mismatch', 'The picture changed on the way. Send it again.');
    image = { info, sha256, data: picture.buffer, thumb: thumbBytes };
  }

  let phoneFilled = false;
  try {
    await db.transaction(async (trx) => {
      // The photo allowance again, under the account's upload lock with this picture's
      // bytes (field-quota.js reserveUpload), so pictures and photos sent at once can't
      // pass it together. Over it, the message still goes in without the picture.
      if (image && !(await reserveUpload(trx, user.id, image.info.byteSize))) {
        logQuota(user.id, 'uploads (help picture left out)');
        pictureSkipped = true;
        image = null;
      }
      const mediaId = image ? randomUUID() : null;
      if (image) {
        // Private by construction (media_help_pictures_private): kept internal, never a
        // report's, never reviewed for the website. Staff and the sender can open it
        // (routes/media.js); visitors get 404.
        await insertMedia(
          trx,
          {
            id: mediaId,
            kind: 'help_picture',
            mime_type: image.info.mimeType,
            width: image.info.width,
            height: image.info.height,
            byte_size: image.info.byteSize,
            sha256: image.sha256,
            keep_internal: true,
            review_status: 'rejected',
            report_id: null,
            uploaded_by: user.id,
          },
          { data: image.data, thumb: image.thumb },
        );
      }
      const inserted = await trx('field_help_messages')
        .insert({
          id: meta.id,
          user_id: user.id,
          message: meta.message,
          phone: meta.phone,
          media_id: mediaId,
          status: 'new',
          device_created_at: meta.deviceCreatedAt,
          client_app_version: meta.appVersion,
        })
        .onConflict('id')
        .ignore()
        .returning('id');
      // Another copy committed between the check above and this insert: undo the
      // picture and answer as for a repeat.
      if (!inserted.length) throw new LostRace();
      // Only an empty phone is filled (whereNull): a number typed in a message never
      // overwrites one the account already has.
      if (meta.phone) {
        const filled = await trx('users').where({ id: user.id }).whereNull('phone').update({ phone: meta.phone });
        if (filled) {
          phoneFilled = true;
          await audit(
            req,
            { action: 'user.update', entityType: 'user', entityId: user.id, actorUserId: user.id, after: { changed: ['phone'] }, reason: 'From a field app help message' },
            trx,
          );
        }
      }
    });
  } catch (err) {
    if (!(err instanceof LostRace)) throw err;
    return repeat(await db('field_help_messages').where({ id: meta.id }).first('user_id', 'status'), user, meta.id);
  }

  // After the commit, so staff are never emailed about a message that rolled back.
  await notifyHelp(meta.id, user);
  return { status: 201, body: { id: meta.id, status: 'new', ...(phoneFilled ? { phoneSaved: true } : {}), ...(pictureSkipped ? { pictureSkipped: true } : {}) } };
}

/**
 * One email per sender per this many minutes (the entries digest's slot length). A field
 * account can post up to the fieldApi limit (600 requests in 15 minutes), so without a
 * gap one phone could send staff hundreds of emails. A message inside the gap is stored
 * as usual and waits under Team → Field app help with the badge; the earlier email's
 * link opens that list.
 */
export const HELP_EMAIL_GAP_MINUTES = 15;

/**
 * True when staff were emailed about another message from this sender inside the gap.
 * email_log.related_id is text, so the join casts the message id. Only the staff
 * notification counts (template field_help_notification), a failed one included. A
 * staff reply TO the sender is logged under the same related type and id
 * (services/field-help.js, template field_help_reply) and must not count: the
 * worker's answer to it is news staff should hear about.
 */
async function emailedAboutSenderRecently(id, userId) {
  const row = await db('email_log as e')
    .joinRaw('join field_help_messages as m on m.id::text = e.related_id')
    .where('e.related_type', 'field_help')
    .where('e.template_key', NOTIFY_TEMPLATES.field_help)
    .where('m.user_id', userId)
    .whereNot('m.id', id)
    .where('e.created_at', '>', db.raw(`now() - make_interval(mins => ?)`, [HELP_EMAIL_GAP_MINUTES]))
    .first(db.raw('1 as hit'));
  return Boolean(row);
}

/**
 * Tell staff (after commit; never throws) through the staff notifications service: the
 * team inbox plus staff who chose field app help emails (notify.js). At most one email
 * per sender per HELP_EMAIL_GAP_MINUTES (returns [] for a message inside it).
 * The email holds the sender's name and a link to the message in the admin
 * (config.publicBaseUrl), never the message text, the phone number or the picture.
 */
export async function notifyHelp(id, user) {
  const data = { name: user.displayName ?? 'A field worker', link: `${config.publicBaseUrl}${helpMessagePath(id)}` };
  const related = { type: 'field_help', id };
  try {
    if (await emailedAboutSenderRecently(id, user.id)) {
      logger.info({ helpMessageId: id }, 'field help: staff were emailed about this sender a few minutes ago; the message waits in Team → Field app help');
      return [];
    }
    return await notifyStaff('field_help', { data, related });
  } catch (err) {
    logger.error({ err, helpMessageId: id }, 'field help: could not notify staff');
    return [];
  }
}
