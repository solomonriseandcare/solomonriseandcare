// Team → Field app help (brief §2.6, prototype #tt-help): the messages field staff send
// from Contact us in the field app, read and answered by admins. This is the admin
// side; the phone side and the intake (POST /api/field/help) are the field app's
// (src/services/field-help-intake.js).
//
// A message is New until someone replies (by email, with the sender's name as the
// signature's signer) or marks it answered. Replies and status changes are audited
// (field_help.reply, field_help.status); arriving messages are not (like arriving field
// entries). The message text, the phone and the picture never go into the audit log or
// a staff alert email.
//
// Final polish R24 (Clint and Jaemin: "Replace the send new invite button with 'Mark as
// unread' and add a third button next to those that allows you to pin the message";
// "If typed a reply and not sent, save the draft"):
//   - read / unread (read_at, read_by), shared by the team: opening a message marks it
//     read; Mark as unread clears it;
//   - Pin / Unpin (pinned_at, pinned_by), shared: pinned first, then New, then newest;
//   - reply drafts per author on the server (field_help_reply_drafts): only their author
//     ever reads one; a sent reply deletes its author's draft in the same transaction.
// Pin, unread and drafts are state, not records, so they are not audited (D9).
//
// Who calls it: routes/admin/team.js, the /admin/team/help routes, all behind
// team.manage (admins). DECISIONS §82 (Team and Field app help), §94 (one email per
// sender per 15 minutes; the intake side) and §114 (the whole row opens the message,
// Mark as unread, Pin, drafts) explain the choices.
//
// Tables: field_help_messages (status, answered_*, read_*, pinned_*), field_help_replies,
// field_help_reply_drafts; read: users, user_roles and roles (who sent it), media (the
// picture's size; a picture removed on the Data screen counts as none, DECISIONS §163), email_log (each reply's delivery status). Example messages follow
// the "show example data" switch everywhere (EXAMPLES), so a hidden example can't be
// opened, answered or emailed by its address.

import { z } from 'zod';
import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { audit } from './audit.js';
import { sendEmail } from './email.js';
import { initialsOf } from './team.js';

export const HELP_STATUSES = Object.freeze(['new', 'answered']);
export const HELP_PAGE_SIZE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The example rule on `field_help_messages as h`: examples only while they are shown.
const EXAMPLES = '(srca_show_example_data() or not h.is_example)';
/** A person's name for the screen: display name, else email. */
const nameOf = (u) => (u?.display_name && u.display_name.trim()) || u?.email || null;

/** A message id from the URL, lower-cased; 404 when it is not a UUID. */
const idOf = (id) => {
  if (!UUID.test(String(id ?? ''))) throw new HttpError(404, 'not_found', 'That message was not found.');
  return String(id).toLowerCase();
};

/** New messages (the Team badge and the Field app help tab's count). */
export async function countNewHelpMessages() {
  const row = await db('field_help_messages as h').where('h.status', 'new').whereRaw(EXAMPLES).first(db.raw('count(*)::int as n'));
  return row?.n ?? 0;
}

/**
 * One row of the list. The excerpt is the first 140 characters; the phone shown is the
 * one typed in the message, else the account's.
 */
function toListRow(r) {
  return {
    id: r.id,
    read: Boolean(r.read_at),
    pinned: Boolean(r.pinned_at),
    hasDraft: Boolean(r.has_draft),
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

/** Does `userId` have a reply draft for the message (a select column)? */
const draftFlag = (userId) =>
  userId
    ? db.raw('exists (select 1 from field_help_reply_drafts d where d.message_id = h.id and d.author_id = ?) as has_draft', [userId])
    : db.raw('false as has_draft');

/**
 * Messages: pinned first (most recently pinned on top), then New, then newest (R24).
 * `userId` marks the rows where that person has a reply draft (nobody else's).
 * Called by GET /admin/team/help. Reads only; 50 a page.
 * @returns {Promise<{rows: object[], total: number, page: number, pageCount: number}>}
 */
export async function listHelpMessages({ page = 1, userId = null } = {}) {
  const base = db('field_help_messages as h').whereRaw(EXAMPLES);
  const { n: total } = await base.clone().first(db.raw('count(*)::int as n'));
  const pageCount = Math.max(1, Math.ceil(total / HELP_PAGE_SIZE));
  // Clamp the page: a junk or too-high ?page shows the nearest real page.
  const current = Math.min(Math.max(1, Number(page) || 1), pageCount);
  const rows = await base
    .join('users as u', 'u.id', 'h.user_id')
    .orderByRaw("h.pinned_at desc nulls last, (h.status = 'new') desc, h.received_at desc, h.id")
    .limit(HELP_PAGE_SIZE)
    .offset((current - 1) * HELP_PAGE_SIZE)
    .select(
      'h.id',
      'h.user_id',
      'h.message',
      'h.phone',
      // A picture removed on the Data screen (DECISIONS §163) is gone here too: the
      // message keeps its words, the row loses its picture mark.
      db.raw('(select m.id from media m where m.id = h.media_id and m.deleted_at is null) as media_id'),
      'h.status',
      'h.device_created_at',
      'h.received_at',
      'h.is_example',
      'h.read_at',
      'h.pinned_at',
      'u.display_name',
      'u.email',
      'u.phone as user_phone',
      draftFlag(userId),
    );
  return { rows: rows.map(toListRow), total, page: current, pageCount };
}

/**
 * One message for its panel: who, the message, phone, picture, when, status, replies,
 * pinned by whom, and `userId`'s own reply draft (never anyone else's). Null when there
 * is no such message (or it is an example while examples are hidden).
 * Called by the message panel route (GET /admin/team/help/:id/panel and the list page
 * when a message is open). Reads only; marking it read is markHelpOpened's job.
 */
export async function getHelpMessage(id, { userId = null } = {}) {
  if (!UUID.test(String(id ?? ''))) return null;
  const r = await db('field_help_messages as h')
    .join('users as u', 'u.id', 'h.user_id')
    .leftJoin('users as a', 'a.id', 'h.answered_by')
    .leftJoin('users as p', 'p.id', 'h.pinned_by')
    // A removed picture (deleted_at, DECISIONS §163) is not joined, so the panel shows none.
    .leftJoin('media as m', (j) => j.on('m.id', 'h.media_id').andOnNull('m.deleted_at'))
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
      'p.display_name as pinned_name',
      'p.email as pinned_email',
      'm.id as live_media_id',
      'm.width as media_width',
      'm.height as media_height',
      db.raw('(select array_agg(r.key) from user_roles ur join roles r on r.id = ur.role_id where ur.user_id = u.id) as roles'),
      userId
        ? db.raw('(select d.body from field_help_reply_drafts d where d.message_id = h.id and d.author_id = ?) as draft_body', [userId])
        : db.raw('null::text as draft_body'),
    );
  if (!r) return null;
  r.has_draft = r.draft_body != null;
  r.media_id = r.live_media_id ?? null;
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
    pinnedBy: r.pinned_by ? (r.pinned_name?.trim() || r.pinned_email) : null,
    pinnedAt: r.pinned_at,
    draft: r.draft_body ?? null,
    appVersion: r.client_app_version,
    replies: replies.map((x) => ({ id: Number(x.id), body: x.body, createdAt: x.created_at, authorName: nameOf(x), emailStatus: x.email_status ?? null })),
  };
}

const replySchema = z.string({ error: 'Write your reply.' }).trim().min(1, 'Write your reply.').max(5000, 'A reply is at most 5,000 characters.');

/**
 * Reply by email (template field_help_reply, signed with the sender's name), then
 * record it and mark the message answered. The email goes first: if it fails, nothing
 * is stored (502 email_failed) and the reply stays in the box to try again.
 * Called by POST /admin/team/help/:id/reply (team.manage). The email goes to the
 * sender's account address (never one typed in the message) through services/email.js,
 * which writes email_log. Then one transaction: insert field_help_replies, mark the
 * message answered (keeping the first answerer), delete this author's draft, mark it
 * read, audit field_help.reply (ids and statuses only, never the text).
 * If the database step fails after the email left, the email is not stored as a reply;
 * a retry sends it again.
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
    // The reply is out, so its author's draft has done its job (R24).
    await trx('field_help_reply_drafts').where({ message_id: messageId, author_id: user.id }).del();
    await trx('field_help_messages').where({ id: messageId }).whereNull('read_at').update({ read_at: trx.fn.now(), read_by: user.id });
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
 * Called by POST /admin/team/help/:id/status (team.manage), inside the caller's
 * transaction when `trx` is given. Audited as field_help.status; setting the status it
 * already has changes nothing and writes no audit row. 404 for an unknown or hidden
 * example message, 422 for another status.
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

// ---------------------------------------------------------------------------------
// Read, pin and reply drafts (final polish R24). Not audited: state, not records (D9).

/**
 * Lock the message row (FOR UPDATE) for the rest of `t`, or 404. Read, pin and draft
 * changes all take it, so they queue behind each other and behind a reply.
 */
async function lockMessage(t, messageId) {
  const row = await t('field_help_messages as h').where('h.id', messageId).whereRaw(EXAMPLES).forUpdate().first('h.id', 'h.read_at', 'h.pinned_at');
  if (!row) throw new HttpError(404, 'not_found', 'That message was not found.');
  return row;
}

/**
 * Opening a message marks it read for the whole team (when nobody had). Idempotent.
 * One conditional UPDATE, so no lock is needed: only the first opener is recorded.
 * @returns {Promise<boolean>} whether it was unread
 */
export async function markHelpOpened(id, { user }) {
  const messageId = idOf(id);
  const n = await db('field_help_messages as h').where('h.id', messageId).whereNull('h.read_at').whereRaw(EXAMPLES).update({ read_at: db.fn.now(), read_by: user.id });
  return n > 0;
}

/**
 * Mark as read (true) or unread (false).
 * @returns {Promise<{changed: boolean}>}
 */
export async function setHelpRead(id, read, { user }) {
  const messageId = idOf(id);
  return db.transaction(async (t) => {
    const row = await lockMessage(t, messageId);
    if (Boolean(row.read_at) === Boolean(read)) return { changed: false };
    await t('field_help_messages').where({ id: messageId }).update(read ? { read_at: t.fn.now(), read_by: user.id } : { read_at: null, read_by: null });
    return { changed: true };
  });
}

/**
 * Pin (true) or unpin (false), for the whole team.
 * @returns {Promise<{changed: boolean}>}
 */
export async function setHelpPin(id, pin, { user }) {
  const messageId = idOf(id);
  return db.transaction(async (t) => {
    const row = await lockMessage(t, messageId);
    if (Boolean(row.pinned_at) === Boolean(pin)) return { changed: false };
    await t('field_help_messages').where({ id: messageId }).update(pin ? { pinned_at: t.fn.now(), pinned_by: user.id } : { pinned_at: null, pinned_by: null });
    return { changed: true };
  });
}

// The same limit as a reply, so a draft can always be sent as it is.
export const DRAFT_MAX = 5000;
const draftSchema = z.string().max(DRAFT_MAX, 'A reply is at most 5,000 characters.');

/**
 * Keep `user`'s unsent reply to a message (R24: "If typed a reply and not sent, save
 * the draft"). Only its author ever reads it. An empty (or blank) body deletes it.
 * `afterReplyId` is the newest reply the author's page showed: if they have replied
 * since, this save arrived late (an autosave in flight when Send reply was pressed) and
 * is not kept, so a sent reply never comes back as a draft (`replied: true`).
 * @param {{user: object, afterReplyId?: string|number|null}} opts
 * @returns {Promise<{saved: boolean, deleted: boolean, replied?: boolean}>}
 */
export async function saveHelpDraft(id, body, { user, afterReplyId = null }) {
  const messageId = idOf(id);
  const text = draftSchema.parse(typeof body === 'string' ? body : '');
  // Reply ids are bigints: kept as a digit string (never a Number) for the comparison.
  const after = /^\d{1,18}$/.test(String(afterReplyId ?? '')) ? String(afterReplyId) : null;
  return db.transaction(async (t) => {
    // The same row lock as replyToHelpMessage's transaction, so a reply and a save
    // never interleave: the save sees the reply, or the reply deletes the draft.
    await lockMessage(t, messageId);
    if (!text.trim()) {
      const n = await t('field_help_reply_drafts').where({ message_id: messageId, author_id: user.id }).del();
      return { saved: false, deleted: n > 0 };
    }
    if (after && (await t('field_help_replies').where({ message_id: messageId, author_id: user.id }).where('id', '>', after).first('id'))) {
      return { saved: false, deleted: false, replied: true };
    }
    await t('field_help_reply_drafts')
      .insert({ message_id: messageId, author_id: user.id, body: text })
      .onConflict(['message_id', 'author_id'])
      .merge({ body: text, updated_at: t.fn.now() });
    return { saved: true, deleted: false };
  });
}
