// Undo a website change from Activity history (brief §2.4 "Activity history keeps every
// change and can undo it"; DECISIONS "Website editor"). The Activity screen (team lane)
// shows the button and calls undoChange(); this file decides what "undo" means for each
// kind of website change and does it in one transaction, audited as content.undo.
//
//   content.publish            the block goes back to the text/picture it had before
//                              (restored as a new version and published)
//   content.list_item_publish  the item comes off the website (removed; Put back works)
//   content.list_item_remove   the item comes back as it was (live, or a draft)
//   content.list_reorder       the list goes back to its earlier order
//   document.publish           the document comes off the website
//   document.unpublish         the document goes back on it
//
// Only people who may publish the website may undo (website.publish: admins and
// editors). A change that was changed again later, or a part with unpublished drafts,
// is refused with a plain message rather than overwritten.
// In practice only admins reach it: the Activity screen itself needs audit.view or
// activity.website, which only admins hold since final polish D4, and the route
// (routes/admin/activity.js POST /activity/:id/undo) checks website.publish as well.
//
// Undo never deletes history. A block's undo writes a new version (a copy of the one
// before) and publishes it; a list item's undo changes its status; each step writes
// its own audit row, and a content.undo row ties the undo to the change it reversed
// (after.undoneAuditId), which is also how a second undo of the same change is refused.
//
// Tables: audit_log (read the change, write content.undo), content_blocks and
// content_versions (through versions.js), content_lists, content_list_items, and
// public_documents (through media.js publishDocument / unpublishDocument).

import db from '../db.js';
import { audit } from './audit.js';
import { can } from '../middleware/roles.js';
import { HttpError } from '../middleware/errors.js';
import { LISTS_BY_KEY } from '../content/registry.js';
import { clearCache } from './cms.js';
import { auditRequest, publish, restore } from './versions.js';
import { publishDocument, unpublishDocument } from './media.js';

export const UNDOABLE_ACTIONS = Object.freeze([
  'content.publish',
  'content.list_item_publish',
  'content.list_item_remove',
  'content.list_reorder',
  'document.publish',
  'document.unpublish',
]);

const UNDO_NOTE = 'Undo from Activity history';

/**
 * From the audit row alone: may Activity offer "Undo this change"? (It may still be
 * refused when clicked, e.g. when the text was changed again since.)
 * @param {{action: string, entity_type?: string, entityType?: string, before?: object|null, after?: object|null}} row
 * @returns {{undoable: boolean, reason: string|null}}
 */
export function undoInfo(row) {
  if (!row || !UNDOABLE_ACTIONS.includes(row.action)) return { undoable: false, reason: 'This kind of change can’t be undone here.' };
  const before = row.before ?? null;
  const after = row.after ?? null;
  switch (row.action) {
    case 'content.publish':
      return before?.versionId ? { undoable: true, reason: null } : { undoable: false, reason: 'This was the first version of this text, so there is nothing earlier to go back to.' };
    case 'content.list_reorder':
      return after?.websiteChanged && Array.isArray(before?.order) ? { undoable: true, reason: null } : { undoable: false, reason: 'This only moved items that were not on the website.' };
    case 'content.list_item_remove':
      return before?.status ? { undoable: true, reason: null } : { undoable: false, reason: 'This change has no record of how the item was before.' };
    default:
      return { undoable: true, reason: null };
  }
}

// Has a content.undo row already named this audit entry? (A JSON lookup on after.)
async function alreadyUndone(conn, auditId) {
  const row = await conn('audit_log').where({ action: 'content.undo' }).whereRaw("after->>'undoneAuditId' = ?", [String(auditId)]).first('id');
  return Boolean(row);
}

const conflict = (code, message) => new HttpError(409, code, message);

/**
 * Undo content.publish: lock the block, refuse if the live version is no longer the one
 * this change published (changed since) or if a draft is pending (it would be lost),
 * then restore the version from before (audit's before.versionId) as a new draft and
 * publish it. The publish runs every guardrail again, so a photo whose consent was
 * withdrawn since cannot come back this way (422 media_not_usable).
 */
async function undoBlockPublish(trx, row, { req, user }) {
  const blockId = Number(row.entity_id);
  const block = await trx('content_blocks').where({ id: blockId }).forUpdate().first('id', 'key', 'label', 'published_version_id', 'draft_version_id');
  if (!block) throw new HttpError(404, 'not_found', 'That text is not on the website any more.');
  if (row.after?.versionId && Number(block.published_version_id) !== Number(row.after.versionId)) {
    throw conflict('changed_since', 'This was changed again later. Undo the later change first, or edit it in Website.');
  }
  if (block.draft_version_id && Number(block.draft_version_id) !== Number(block.published_version_id)) {
    throw conflict('has_draft', 'This part has unpublished changes. Publish or undo them in Website first.');
  }
  await restore('content_block', row.before.versionId, { trx, req, user, changeNote: UNDO_NOTE });
  await publish('content_block', blockId, { trx, req, user });
  return `“${block.label}” is back as it was before.`;
}

// The list item an audit row is about, locked (FOR UPDATE OF i), with its list's key and limit.
async function lockListItem(trx, row) {
  const item = await trx('content_list_items as i')
    .join('content_lists as l', 'l.id', 'i.list_id')
    .where('i.id', Number(row.entity_id))
    .forUpdate('i')
    .first('i.id', 'i.status', 'i.list_id', 'l.key as list_key', 'l.max_items');
  if (!item) throw new HttpError(404, 'not_found', 'That item is not in the list any more.');
  return item;
}

/**
 * Change an item's status and audit it with the matching list action, so Activity shows
 * the undo as an ordinary change (which could itself be undone). Bringing an item back
 * respects the list's maxItems.
 */
async function setItemStatus(trx, item, status, { req, user }) {
  if (status !== 'removed' && item.status === 'removed' && item.max_items) {
    const { n } = await trx('content_list_items').where({ list_id: item.list_id }).whereNot('status', 'removed').count({ n: '*' }).first();
    if (Number(n) >= item.max_items) throw new HttpError(422, 'list_full', `This list can hold up to ${item.max_items} items. Remove one first.`);
  }
  await trx('content_list_items').where({ id: item.id }).update({ status });
  const action = status === 'removed' ? 'content.list_item_remove' : status === 'published' ? 'content.list_item_publish' : 'content.list_item_restore';
  await audit(auditRequest(req, user), { action, entityType: 'content_list_item', entityId: item.id, before: { status: item.status }, after: { status, list: item.list_key, reason: UNDO_NOTE } }, trx);
}

async function undoItemPublish(trx, row, opts) {
  const item = await lockListItem(trx, row);
  if (item.status !== 'published') throw conflict('changed_since', 'This item was changed again later, so it can’t be undone from here.');
  await setItemStatus(trx, item, 'removed', opts);
  return `The item is off the website again. ${LISTS_BY_KEY.get(item.list_key)?.label ?? 'The list'} can put it back.`;
}

async function undoItemRemove(trx, row, opts) {
  // Bringing an item back counts the list against its maxItems, so lock the list row
  // first (list, then item, the order addListItem and reorderItems use): an undo and a
  // Put back or an Add on a full-but-one list then queue, and the second is refused.
  const owner = await trx('content_list_items').where({ id: Number(row.entity_id) }).first('list_id');
  if (owner) await trx('content_lists').where({ id: owner.list_id }).forUpdate().first('id');
  const item = await lockListItem(trx, row);
  if (item.status !== 'removed') throw conflict('changed_since', 'This item is already back in the list.');
  const status = row.before?.status === 'published' ? 'published' : 'draft';
  await setItemStatus(trx, item, status, opts);
  return status === 'published' ? 'The item is back on the website.' : 'The item is back in the list as a draft.';
}

/**
 * Undo content.list_reorder: put the items back in the audit row's before.order. Refused
 * when items were added or removed since (the old order no longer names them all).
 * Applied at once (sort_order), not staged like an editor's reorder; a staged new order
 * waiting in pending_sort_order is left as it is.
 */
async function undoReorder(trx, row, { req, user }) {
  const listId = Number(row.entity_id);
  const list = await trx('content_lists').where({ id: listId }).forUpdate().first('id', 'key', 'label');
  if (!list) throw new HttpError(404, 'not_found', 'That list is not on the website any more.');
  const current = await trx('content_list_items').where({ list_id: listId }).whereNot('status', 'removed').orderBy(['sort_order', 'id']).pluck('id');
  const earlier = row.before.order.map(Number).filter((id) => current.includes(id));
  if (earlier.length !== current.length) throw conflict('changed_since', 'Items were added or removed since, so the earlier order can’t be put back. Change the order in Website.');
  for (const [i, id] of earlier.entries()) await trx('content_list_items').where({ id }).update({ sort_order: i + 1 });
  await audit(
    auditRequest(req, user),
    { action: 'content.list_reorder', entityType: 'content_list', entityId: listId, before: { order: current }, after: { order: earlier, list: list.key, websiteChanged: true, reason: UNDO_NOTE } },
    trx,
  );
  return `“${list.label}” is back in its earlier order.`;
}

/**
 * Put the website back as it was before one change.
 * @param {number|string} auditId the Activity entry (audit_log.id)
 * @param {object} actor the signed-in user (needs website.publish)
 * @param {{req?: import('express').Request}} [opts]
 * @returns {Promise<{message: string, undoAuditId: number}>}
 */
export async function undoChange(auditId, actor, { req } = {}) {
  const user = actor ?? req?.user;
  if (!can(user, 'website.publish')) throw new HttpError(403, 'forbidden', 'Only people who can publish the website can undo website changes.');
  const id = Number(auditId);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(404, 'not_found', 'We could not find that change.');
  const row = await db('audit_log').where({ id }).first('id', 'action', 'entity_type', 'entity_id', 'before', 'after');
  if (!row) throw new HttpError(404, 'not_found', 'We could not find that change.');
  const info = undoInfo(row);
  if (!info.undoable) throw new HttpError(422, 'cannot_undo', info.reason);

  // Documents have their own services (each its own transaction, audited). This path
  // takes no advisory lock: two clicks at the same moment could both pass the
  // already-undone check, but the second publish/unpublish then reports no change and
  // is refused as changed_since, so the document still ends up flipped only once.
  if (row.action === 'document.publish' || row.action === 'document.unpublish') {
    if (await alreadyUndone(db, id)) throw conflict('already_undone', 'This change was already undone.');
    const out = row.action === 'document.publish' ? await unpublishDocument(row.entity_id, { user, req }) : await publishDocument(row.entity_id, { user, req });
    if (!out.changed) throw conflict('changed_since', 'This document was changed again later, so there is nothing to undo.');
    await audit(auditRequest(req, user), { action: 'content.undo', entityType: row.entity_type, entityId: row.entity_id, before: { auditId: row.id, action: row.action }, after: { undoneAuditId: row.id } });
    const u = await db('audit_log').where({ action: 'content.undo' }).whereRaw("after->>'undoneAuditId' = ?", [String(id)]).orderBy('id', 'desc').first('id');
    clearCache();
    return { message: row.action === 'document.publish' ? `“${out.document.title}” is off the website again.` : `“${out.document.title}” is back on the website.`, undoAuditId: u.id };
  }

  const result = await db.transaction(async (trx) => {
    // Serialize undos of the same change.
    await trx.raw('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`srca.website.undo.${id}`]);
    if (await alreadyUndone(trx, id)) throw conflict('already_undone', 'This change was already undone.');
    let message;
    if (row.action === 'content.publish') message = await undoBlockPublish(trx, row, { req, user });
    else if (row.action === 'content.list_item_publish') message = await undoItemPublish(trx, row, { req, user });
    else if (row.action === 'content.list_item_remove') message = await undoItemRemove(trx, row, { req, user });
    else message = await undoReorder(trx, row, { req, user });
    await audit(
      auditRequest(req, user),
      { action: 'content.undo', entityType: row.entity_type, entityId: row.entity_id, before: { auditId: row.id, action: row.action }, after: { undoneAuditId: row.id } },
      trx,
    );
    const u = await trx('audit_log').where({ action: 'content.undo' }).whereRaw("after->>'undoneAuditId' = ?", [String(id)]).orderBy('id', 'desc').first('id');
    return { message, undoAuditId: u.id };
  });
  // After the commit, so no page view re-caches the old words (versions.publish also
  // clears it after the outer commit; a second clear is harmless).
  clearCache();
  return result;
}

/** The design's name for the same function: undoWebsiteChange(auditId, {req, user}). */
export function undoWebsiteChange(auditId, { req, user } = {}) {
  return undoChange(auditId, user ?? req?.user, { req });
}
