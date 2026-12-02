// Activity history: what happened, for one entry (brief §2.8 "Click an item to see what
// happened"): a website change as before and after, the reply that was sent, the entry
// that was approved or sent back, the invite that was sent, a field app help reply.
// Everything else shows the plain Before/After table (activity.js changeRows) only.
//
// Read-only. Each kind reads the few rows it needs by key; a row deleted since then
// just leaves its part out. Consent names never appear here: consent rows have no
// kind-specific detail, and editors (the only non-admins with Activity) see website
// rows only (activity.js scopeFor).

import db from '../db.js';
import { ROLE_LABELS } from '../middleware/roles.js';
import { REGISTRY_BY_KEY } from '../content/registry.js';
import { framingWords } from './approvals-website.js';

const TEXT_CLIP = 600;
const NOTE_CLIP = 300;
const clip = (text, at) => (text && text.length > at ? `${text.slice(0, at).trimEnd()}…` : (text ?? ''));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nameOf = (u) => (u?.display_name && u.display_name.trim()) || u?.email || null;

/** ['viewer', 'field'] → "View only + field app" (the Team screen's words). */
function rolesText(roles) {
  const list = Array.isArray(roles) ? roles : [];
  const main = ['admin', 'editor', 'viewer', 'field'].find((r) => list.includes(r));
  if (!main) return 'no role';
  const text = ROLE_LABELS?.[main] ?? { admin: 'Admin', editor: 'Website editor', viewer: 'View only', field: 'Field staff' }[main];
  return main !== 'field' && list.includes('field') ? `${text} + field app` : text;
}

/**
 * One side of a website part's change: its text, or its picture and description. For a
 * picture also what it shows without one of its own (the original illustration, or
 * nothing) and its framing in words (DECISIONS §62, the editor's version list wording):
 * a change of framing alone shows the same picture on both sides.
 * @param {object} snap
 * @param {{none: string}|null} image null: not a picture part
 */
function websiteSide(snap, image = null) {
  if (!isObj(snap)) return null;
  const framed = Number.isInteger(snap.focalX) && Number.isInteger(snap.focalY);
  return {
    text: snap.textValue != null ? clip(String(snap.textValue), TEXT_CLIP) : null,
    mediaId: snap.mediaId ?? null,
    altText: snap.altText ?? null,
    href: snap.href ?? null,
    versionNo: snap.versionNo ?? null,
    noPicture: image && !snap.mediaId ? image.none : null,
    framing: image ? (framed ? framingWords(snap.focalX, snap.focalY) : 'the usual') : null,
  };
}

async function websiteDetail(row) {
  const block = /^\d{1,15}$/.test(String(row.entity_id ?? ''))
    ? await db('content_blocks').where({ id: Number(row.entity_id) }).first('key', 'page', 'label', 'block_type')
    : null;
  const isImage = block?.block_type === 'image';
  const image = isImage ? { none: REGISTRY_BY_KEY.get(block.key)?.default?.src ? 'The original illustration' : 'No picture' } : null;
  return {
    kind: 'website',
    page: block?.page ?? null,
    part: block?.label ?? null,
    isImage,
    before: websiteSide(row.before, image),
    after: websiteSide(row.after, image),
  };
}

async function replyDetail(row) {
  const after = isObj(row.after) ? row.after : {};
  const recordId = /^\d{1,15}$/.test(String(row.entity_id ?? '')) ? Number(row.entity_id) : null;
  let note = null;
  if (after.noteId) note = await db('crm_notes').where({ id: after.noteId }).first('body');
  // The note is written in the same transaction as the audit row, just before it: the
  // newest email note of the record at most a minute older than the row.
  if (!note && recordId) {
    note = await db('crm_notes')
      .where({ record_id: recordId, kind: 'email_out' })
      // The row's own time, read in full (a JS Date drops the microseconds).
      .whereRaw('created_at <= (select at from audit_log where id = ?)', [row.id])
      .whereRaw("created_at > (select at from audit_log where id = ?) - interval '1 minute'", [row.id])
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .first('body');
  }
  const contact = after.contactId ? await db('crm_contacts').where({ id: after.contactId }).first('name', 'email', 'record_id') : null;
  return {
    kind: 'reply',
    name: contact?.name ?? null,
    email: contact?.email ?? null,
    body: note?.body ?? null,
    recordId: contact?.record_id ?? recordId,
  };
}

async function entryDetail_(row) {
  const id = String(row.entity_id ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const report = await db('field_reports as fr')
    .leftJoin('projects as p', 'p.id', 'fr.project_id')
    .leftJoin('users as u', 'u.id', 'fr.submitted_by')
    .where('fr.id', id.toLowerCase())
    .first('fr.id', 'fr.visit_date', 'fr.note', 'fr.review_comment', 'p.name as project_name', 'p.id as project_id', 'u.display_name', 'u.email');
  if (!report) return { kind: 'entry', gone: true };
  const [numbers, photos] = await Promise.all([
    db('field_metric_values as v')
      .join('metric_definitions as md', 'md.id', 'v.metric_definition_id')
      .leftJoin('metric_definition_versions as mv', 'mv.id', 'md.published_version_id')
      .where('v.report_id', report.id)
      .orderBy('md.id')
      .select('v.value', 'md.unit', 'md.key', 'mv.label'),
    db('media')
      .where({ report_id: report.id })
      .whereNull('deleted_at')
      .first(db.raw('count(*)::int as n'), db.raw("(count(*) filter (where review_status = 'approved' and not keep_internal))::int as usable")),
  ]);
  return {
    kind: 'entry',
    id: report.id,
    visitDate: report.visit_date,
    project: report.project_name,
    projectId: report.project_id,
    worker: nameOf(report),
    numbers: numbers.map((n) => ({ value: Number(n.value).toLocaleString('en-US'), label: (n.label ?? n.key).toLowerCase(), unit: n.unit })),
    photos: photos?.n ?? 0,
    usablePhotos: photos?.usable ?? 0,
    note: report.note ? clip(report.note, NOTE_CLIP) : null,
    sentBack: row.action === 'report.needs_changes',
    why: row.action === 'report.needs_changes' ? (row.reason ?? report.review_comment ?? null) : null,
  };
}

async function inviteDetail(row) {
  const after = isObj(row.after) ? row.after : {};
  if (!after.email) return null;
  const invite = await db('invites')
    .where({ email: after.email })
    .whereRaw('created_at <= (select at from audit_log where id = ?)', [row.id])
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .first('accepted_at', 'expires_at');
  const expiresAt = invite?.expires_at ?? (after.expiresAt ? new Date(after.expiresAt) : null);
  let outcome = 'waiting';
  if (invite?.accepted_at) outcome = 'accepted';
  else if (expiresAt && new Date(expiresAt).getTime() < Date.now()) outcome = 'expired';
  return { kind: 'invite', email: after.email, roleText: rolesText(after.roles), expiresAt, acceptedAt: invite?.accepted_at ?? null, outcome };
}

async function helpReplyDetail(row) {
  const after = isObj(row.after) ? row.after : {};
  const reply = after.replyId ? await db('field_help_replies').where({ id: after.replyId }).first('body', 'message_id') : null;
  const messageId = reply?.message_id ?? row.entity_id;
  const who = messageId
    ? await db('field_help_messages as m').join('users as u', 'u.id', 'm.user_id').where('m.id', String(messageId)).first('u.display_name', 'u.email')
    : null;
  return { kind: 'help_reply', name: nameOf(who), email: who?.email ?? null, body: reply?.body ?? null, messageId };
}

/**
 * The kind-specific part of an entry, or null when the plain table says it all.
 * @param {{id: number, at: Date, action: string, entity_type: string|null, entity_id: string|null,
 *   before: unknown, after: unknown, reason: string|null}} row
 * @returns {Promise<object|null>}
 */
export async function entryDetail(row) {
  switch (row.action) {
    case 'content.publish':
      return row.entity_type === 'content_block' ? websiteDetail(row) : null;
    case 'crm.reply_send':
      return replyDetail(row);
    case 'report.approve':
    case 'report.needs_changes':
      return entryDetail_(row);
    case 'user.invite':
      return inviteDetail(row);
    case 'field_help.reply':
      return helpReplyDetail(row);
    default:
      return null;
  }
}
