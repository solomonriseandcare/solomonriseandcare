// Team → Field app help (brief §2.6, prototype #tt-help): the messages field staff send
// from Contact us in the field app, read and answered by admins. This is the admin
// side; the phone side and the intake (POST /api/field/help) are the field app's
// (src/services/field-help-intake.js).
//
// A message is New until someone replies (by email, with the sender's name as the
// signature's signer), sends the person a new invite from it, or marks it answered.
// Replies and status changes are audited (field_help.reply, field_help.status);
// arriving messages are not (like arriving field entries). The message text, the phone
// and the picture never go into the audit log or a staff alert email.

import { z } from 'zod';
import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { audit } from './audit.js';
import { sendEmail } from './email.js';
import { initialsOf } from './team.js';

export const HELP_STATUSES = Object.freeze(['new', 'answered']);
export const HELP_PAGE_SIZE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXAMPLES = '(srca_show_example_data() or not h.is_example)';
const nameOf = (u) => (u?.display_name && u.display_name.trim()) || u?.email || null;

const idOf = (id) => {
  if (!UUID.test(String(id ?? ''))) throw new HttpError(404, 'not_found', 'That message was not found.');
  return String(id).toLowerCase();
};

/** New messages (the Team badge and the Field app help tab's count). */
export async function countNewHelpMessages() {
  const row = await db('field_help_messages as h').where('h.status', 'new').whereRaw(EXAMPLES).first(db.raw('count(*)::int as n'));
  return row?.n ?? 0;
}

function toListRow(r) {
  return {
    id: r.id,
    userId: Number(r.user_id),
    name: nameOf(r),
    initials: initialsOf(r.display_name, r.email),
    email: r.email,
    status: r.status,
    excerpt: r.message.length > 140 ? `${r.message.slice(0, 139).trimEnd()}…` : r.message,
    phone: r.phone ?? r.user_phone ?? null,
    hasPicture: Boolean(r.media_id),
    sentAt: r.device_created_at,
    receivedAt: r.received_at,
    isExample: r.is_example,
  };
}

/**
 * Messages, New first, then newest first.
 * @returns {Promise<{rows: object[], total: number, page: number, pageCount: number}>}
 */
export async function listHelpMessages({ page = 1 } = {}) {
  const base = db('field_help_messages as h').whereRaw(EXAMPLES);
  const { n: total } = await base.clone().first(db.raw('count(*)::int as n'));
  const pageCount = Math.max(1, Math.ceil(total / HELP_PAGE_SIZE));
  const current = Math.min(Math.max(1, Number(page) || 1), pageCount);
  const rows = await base
    .join('users as u', 'u.id', 'h.user_id')
    .orderByRaw("(h.status = 'new') desc, h.received_at desc, h.id")
    .limit(HELP_PAGE_SIZE)
    .offset((current - 1) * HELP_PAGE_SIZE)
    .select('h.id', 'h.user_id', 'h.message', 'h.phone', 'h.media_id', 'h.status', 'h.device_created_at', 'h.received_at', 'h.is_example', 'u.display_name', 'u.email', 'u.phone as user_phone');
  return { rows: rows.map(toListRow), total, page: current, pageCount };
}

/**
 * One message for its panel: who, the message, phone, picture, when, status, replies.
 * Null when there is no such message (or it is an example while examples are hidden).
 */
export async function getHelpMessage(id) {
  if (!UUID.test(String(id ?? ''))) return null;
  const r = await db('field_help_messages as h')
    .join('users as u', 'u.id', 'h.user_id')
    .leftJoin('users as a', 'a.id', 'h.answered_by')
    .leftJoin('media as m', 'm.id', 'h.media_id')
    .where('h.id', String(id).toLowerCase())
    .whereRaw(EXAMPLES)
    .first(
      'h.*',
      'u.display_name',
      'u.email',
      'u.phone as user_phone',
      'u.status as user_status',
      'a.display_name as answered_name',
      'a.email as answered_email',
      'm.width as media_width',
      'm.height as media_height',
      db.raw('(select array_agg(r.key) from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id) as roles'),
    );
  if (!r) return null;
  const replies = await db('field_help_replies as fr')
    .leftJoin('users as a', 'a.id', 'fr.author_id')
    .leftJoin('email_log as e', 'e.id', 'fr.email_log_id')
    .where('fr.message_id', r.id)
    .orderBy('fr.created_at')
    .orderBy('fr.id')
    .select('fr.id', 'fr.body', 'fr.created_at', 'a.display_name', 'a.email', 'e.status as email_status');
  return {
    ...toListRow(r),
    message: r.message,
    user: { id: Number(r.user_id), name: nameOf(r), email: r.email, phone: r.user_phone ?? null, status: r.user_status, roles: r.roles ?? [] },
    picture: r.media_id ? { id: r.media_id, width: r.media_width ?? null, height: r.media_height ?? null } : null,
    answeredBy: r.answered_by ? (r.answered_name?.trim() || r.answered_email) : null,
    answeredAt: r.answered_at,
    appVersion: r.client_app_version,
    replies: replies.map((x) => ({ id: Number(x.id), body: x.body, createdAt: x.created_at, authorName: nameOf(x), emailStatus: x.email_status ?? null })),
  };
}

const replySchema = z.string({ error: 'Write your reply.' }).trim().min(1, 'Write your reply.').max(5000, 'A reply is at most 5,000 characters.');

/**
 * Reply by email (template field_help_reply, signed with the sender's name), then
 * record it and mark the message answered. The email goes first: if it fails, nothing
 * is stored (502 email_failed) and the reply stays in the box to try again.
 * @returns {Promise<{replyId: number, emailStatus: string}>}
 */
export async function replyToHelpMessage(id, body, { user, req } = {}) {
  const messageId = idOf(id);
  const text = replySchema.parse(body);
  // The same rule as the list and the panel: an example message is not there while
  // example data is hidden, so nobody emails one by its address.
  const msg = await db('field_help_messages as h').join('users as u', 'u.id', 'h.user_id').where('h.id', messageId).whereRaw(EXAMPLES).first('h.id', 'u.display_name', 'u.email');
  if (!msg) throw new HttpError(404, 'not_found', 'That message was not found.');
  const signer = user?.displayName?.trim() || user?.email || undefined;
  const sent = await sendEmail({
    to: msg.email,
    templateKey: 'field_help_reply',
    data: { name: msg.display_name?.trim() || 'there', message: text },
    related: { type: 'field_help', id: messageId },
    ...(signer ? { signer } : {}),
  });
  if (sent.status === 'failed') {
    throw new HttpError(502, 'email_failed', 'The email could not be sent, so nothing was saved. Your reply is still below: try again in a few minutes.', { field: 'body' });
  }
  return db.transaction(async (trx) => {
    const before = await trx('field_help_messages').where({ id: messageId }).forUpdate().first('status');
    const [reply] = await trx('field_help_replies').insert({ message_id: messageId, author_id: user.id, body: text, email_log_id: sent.id ?? null }).returning('id');
    await trx('field_help_messages')
      .where({ id: messageId })
      // A further reply keeps who answered first and when, so "Answered by …, <day>"
      // stays one true pair; each reply is listed with its own author below it.
      .update(
        before.status === 'answered'
          ? { answered_by: trx.raw('coalesce(answered_by, ?)', [user.id]), answered_at: trx.raw('coalesce(answered_at, now())'), updated_at: trx.fn.now() }
          : { status: 'answered', answered_by: user.id, answered_at: trx.fn.now(), updated_at: trx.fn.now() },
      );
    await audit(
      req ?? null,
      { action: 'field_help.reply', entityType: 'field_help_message', entityId: messageId, before: { status: before.status }, after: { status: 'answered', replyId: Number(reply.id), emailLogId: sent.id ?? null }, actorUserId: user.id },
      trx,
    );
    return { replyId: Number(reply.id), emailStatus: sent.status };
  });
}

/**
 * Mark a message answered or new. 'new' clears who answered it and when.
 * @returns {Promise<{changed: boolean}>}
 */
export async function setHelpStatus(id, status, { user, req, reason = null, trx } = {}) {
  const messageId = idOf(id);
  if (!HELP_STATUSES.includes(status)) throw new HttpError(422, 'invalid_input', 'Choose New or Answered.', { field: 'status' });
  const run = async (t) => {
    const before = await t('field_help_messages as h').where('h.id', messageId).whereRaw(EXAMPLES).forUpdate().first('h.status');
    if (!before) throw new HttpError(404, 'not_found', 'That message was not found.');
    if (before.status === status) return { changed: false };
    await t('field_help_messages')
      .where({ id: messageId })
      .update(status === 'answered' ? { status, answered_by: user.id, answered_at: t.fn.now(), updated_at: t.fn.now() } : { status, answered_by: null, answered_at: null, updated_at: t.fn.now() });
    await audit(req ?? null, { action: 'field_help.status', entityType: 'field_help_message', entityId: messageId, reason, before: { status: before.status }, after: { status }, actorUserId: user?.id }, t);
    return { changed: true };
  };
  return trx ? run(trx) : db.transaction(run);
}
