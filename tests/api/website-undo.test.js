// Undo a website change from Activity history (brief §2.4; src/services/website-undo.js).
// The Activity screen (team lane) shows the button; these test the service it calls.
//
// How undo works: every website publish writes an audit_log row holding the version
// before and after. Undo reads that row and puts the "before" back live, as a new
// publish, and records a content.undo pointing at the row it undid. It refuses when
// the record has changed since (someone else's later work would be lost), when there
// is an unpublished draft, or when the change was already undone.
// Set-up: one database through createTestApp, with the CMS registry synced and one user
// id per role (signedInCookie is used only to create the accounts). The tests call the
// Website and document services directly to make changes, then undo them.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const cms = await import('../../src/services/cms.js');
const website = await import('../../src/services/approvals-website.js');
const media = await import('../../src/services/media.js');
const { undoChange, undoInfo, undoWebsiteChange, UNDOABLE_ACTIONS } = await import('../../src/services/website-undo.js');

const users = {};
const KEY = 'accessibility.hero.title';

// The newest audit row for an action (and optionally one record).
async function lastAudit(action, entityId) {
  const q = db('audit_log').where({ action });
  if (entityId != null) q.where({ entity_id: String(entityId) });
  return q.orderBy('id', 'desc').first();
}
async function liveText(key) {
  const row = await db('content_blocks as b').join('content_versions as v', 'v.id', 'b.published_version_id').where('b.key', key).first('v.text_value');
  return row.text_value;
}

before(async () => {
  await cms.syncRegistry();
  for (const role of ['admin', 'editor', 'viewer']) {
    const { id } = await signedInCookie([role]);
    users[role] = { id, roles: [role] };
  }
});

describe('undo a published text', () => {
  test('brings the earlier text back live, audited as a publish and a content.undo', async () => {
    const before = await liveText(KEY);
    await website.saveBlock(KEY, { textValue: 'A new title' }, { user: users.editor });
    await website.publishChanges({ keys: [KEY] }, { user: users.editor });
    assert.equal(await liveText(KEY), 'A new title');
    const blockId = (await db('content_blocks').where({ key: KEY }).first('id')).id;
    const change = await lastAudit('content.publish', blockId);
    assert.deepEqual(undoInfo(change), { undoable: true, reason: null });

    const out = await undoChange(change.id, users.editor);
    assert.match(out.message, /back as it was/);
    assert.equal(await liveText(KEY), before);
    const undo = await lastAudit('content.undo');
    assert.equal(undo.after.undoneAuditId, change.id);
    assert.equal(undo.actor_user_id, users.editor.id);
    await assert.rejects(undoChange(change.id, users.admin), (err) => err.status === 409 && err.code === 'already_undone');
  });

  test('refuses when the text changed again since, or has unpublished changes', async () => {
    const blockId = (await db('content_blocks').where({ key: KEY }).first('id')).id;
    await website.saveBlock(KEY, { textValue: 'First' }, { user: users.admin });
    await website.publishChanges({ keys: [KEY] }, { user: users.admin });
    const first = await lastAudit('content.publish', blockId);
    await website.saveBlock(KEY, { textValue: 'Second' }, { user: users.admin });
    await website.publishChanges({ keys: [KEY] }, { user: users.admin });
    await assert.rejects(undoChange(first.id, users.admin), (err) => err.status === 409 && err.code === 'changed_since');
    const second = await lastAudit('content.publish', blockId);
    await website.saveBlock(KEY, { textValue: 'A draft' }, { user: users.admin });
    await assert.rejects(undoChange(second.id, users.admin), (err) => err.status === 409 && err.code === 'has_draft');
    await website.discardBlock(KEY);
    await undoChange(second.id, users.admin);
    assert.equal(await liveText(KEY), 'First');
  });

  test('only people who may publish; other actions and missing rows are refused', async () => {
    const change = await lastAudit('content.publish');
    await assert.rejects(undoChange(change.id, users.viewer), (err) => err.status === 403);
    await assert.rejects(undoChange(999999999, users.admin), (err) => err.status === 404);
    await db('audit_log').insert({ actor_label: 'system', action: 'settings.update', entity_type: 'setting', entity_id: 'x' });
    const other = await lastAudit('settings.update');
    assert.equal(undoInfo(other).undoable, false);
    await assert.rejects(undoChange(other.id, users.admin), (err) => err.status === 422 && err.code === 'cannot_undo');
    assert.ok(UNDOABLE_ACTIONS.includes('document.publish'));
    assert.equal(undoInfo({ action: 'content.publish', before: null, after: { versionId: 1 } }).undoable, false, 'a first version has nothing earlier');
  });
});

// Undo also covers list items (publish, remove, a new order) and documents (put on
// or taken off the website).
describe('undo list and document changes', () => {
  test('a published item comes off; a removed item comes back; an order goes back', async () => {
    const a = await website.addItem('donate.ways.items', { title: 'Way A' }, { user: users.editor });
    const b = await website.addItem('donate.ways.items', { title: 'Way B' }, { user: users.editor });
    await website.publishChanges({ lists: ['donate.ways.items'] }, { user: users.editor });
    const published = await lastAudit('content.list_item_publish', b.item.id);
    await undoChange(published.id, users.editor);
    assert.equal((await db('content_list_items').where({ id: b.item.id }).first('status')).status, 'removed');

    await website.removeItem('donate.ways.items', a.item.id, { user: users.editor });
    const removed = await lastAudit('content.list_item_remove', a.item.id);
    await undoChange(removed.id, users.editor);
    assert.equal((await db('content_list_items').where({ id: a.item.id }).first('status')).status, 'published');

    const list = await website.getList('donate.ways.items');
    const ids = list.items.map((i) => i.id);
    await website.reorderItems('donate.ways.items', [...ids].reverse(), { user: users.editor });
    await website.publishChanges({ lists: ['donate.ways.items'] }, { user: users.editor });
    const reorder = await lastAudit('content.list_reorder');
    await undoWebsiteChange(reorder.id, { user: users.editor });
    assert.deepEqual((await website.getList('donate.ways.items')).items.map((i) => i.id), ids);
  });

  test('a document published goes back off; one taken off goes back on', async () => {
    const pdf = Buffer.from(`%PDF-1.4\n% undo ${process.pid}\n%%EOF\n`);
    const doc = await media.createDocument({ title: 'Undo report', category: 'policy' }, { file: pdf, user: users.admin });
    await media.publishDocument(doc.id, { user: users.admin });
    const pub = await lastAudit('document.publish', doc.id);
    await undoChange(pub.id, users.editor);
    assert.equal((await db('public_documents').where({ id: doc.id }).first('is_published')).is_published, false);
    const off = await lastAudit('document.unpublish', doc.id);
    await undoChange(off.id, users.editor);
    assert.equal((await db('public_documents').where({ id: doc.id }).first('is_published')).is_published, true);
    await assert.rejects(undoChange(pub.id, users.editor), (err) => err.status === 409);
  });
});
