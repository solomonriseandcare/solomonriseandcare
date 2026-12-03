// Lists are staged like every website change (brief §2.4 "edits are drafts";
// DECISIONS "Website editor"): removing a live item, or giving the items visitors see
// a new order, waits for Publish. Edit and Preview already show it; visitors keep the
// live list until then. Data → Tables' removal stays immediate (removeItem).
//
// Set-up: one database and app, the CMS registry synced (so "Ways to give" has its
// default items), and one Website editor session. Changes are made through the Website
// service (approvals-website.js); the Donate page is then fetched three ways: as a
// visitor (the live list), with ?preview=1 and with ?edit=1 (the staged list). titles()
// returns the ids of the list items a page shows, in order.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const cms = await import('../../src/services/cms.js');
const website = await import('../../src/services/approvals-website.js');

const LIST = 'donate.ways.items';
let editor;
let user;
const titles = async (path, cookie) => {
  cms.clearCache();
  const req = request.get(path);
  if (cookie) req.set('Cookie', cookie);
  const html = (await req.expect(200)).text;
  return [...html.matchAll(/data-cms-key="donate\.ways\.items\.(\d+)\.title"/g)].map((m) => Number(m[1])).filter((v, i, a) => a.indexOf(v) === i);
};

before(async () => {
  await cms.syncRegistry();
  const s = await signedInCookie(['editor']);
  editor = s.cookie;
  user = { id: s.id, roles: ['editor'] };
});

describe('staged removal', () => {
  test('a live item stays public until Publish; edit and preview already leave it out', async () => {
    const live = (await website.getList(LIST)).items.filter((i) => i.status === 'published').map((i) => i.id);
    assert.ok(live.length >= 2, 'Ways to give starts with its default items');
    const gone = live[0];
    const out = await website.stageItemRemoval(LIST, gone, { user });
    assert.equal(out.items.find((i) => i.id === gone).pendingRemove, true);
    assert.ok((await titles('/get-involved/donate')).includes(gone), 'visitors still see it');
    assert.ok(!(await titles('/get-involved/donate?preview=1', editor)).includes(gone), 'preview: already gone');
    assert.ok(!(await titles('/get-involved/donate?edit=1', editor)).includes(gone), 'edit: already gone');

    const summary = await website.publishSummary({ lists: [LIST] }, { user });
    assert.ok(summary.changes.some((c) => c.kind === 'remove_item' && /^Remove “.+”$/.test(c.label)));
    await website.keepItem(LIST, gone);
    assert.equal((await website.publishSummary({ lists: [LIST] }, { user })).count, 0, 'Keep it: nothing to publish');

    await website.stageItemRemoval(LIST, gone, { user });
    const published = await website.publishChanges({ lists: [LIST] }, { user });
    assert.equal(published.published, 1);
    assert.ok(!(await titles('/get-involved/donate')).includes(gone), 'gone once published');
    const audit = await db('audit_log').where({ action: 'content.list_item_remove', entity_id: String(gone) }).orderBy('id', 'desc').first();
    assert.deepEqual(audit.before, { status: 'published' });
    await website.restoreItem(LIST, gone, { user });
    await website.publishChanges({ lists: [LIST] }, { user });
  });

  // Nothing public to protect: an item that was never published is removed at once.
  test('a new item that was never published leaves at once', async () => {
    const { item } = await website.addItem(LIST, { title: 'A draft way' }, { user });
    await website.stageItemRemoval(LIST, item.id, { user });
    assert.equal((await db('content_list_items').where({ id: item.id }).first('status')).status, 'removed');
  });

  test('Data → Tables’ removal is still immediate', async () => {
    const { item } = await website.addItem(LIST, { title: 'Immediate' }, { user });
    await website.publishChanges({ lists: [LIST] }, { user });
    await website.removeItem(LIST, item.id, { user: { id: user.id, roles: ['admin'] } });
    assert.equal((await db('content_list_items').where({ id: item.id }).first('status')).status, 'removed');
  });
});

describe('staged order', () => {
  test('a new order of live items shows in preview, goes live with Publish, and can be put back', async () => {
    const ids = (await website.getList(LIST)).items.map((i) => i.id);
    const reversed = [...ids].reverse();
    const out = await website.reorderItems(LIST, reversed, { user });
    assert.equal(out.orderPending, true);
    const visible = (await titles('/get-involved/donate')).filter((id) => ids.includes(id));
    assert.deepEqual(visible, ids.filter((id) => visible.includes(id)), 'visitors keep the live order');
    const preview = (await titles('/get-involved/donate?preview=1', editor)).filter((id) => ids.includes(id));
    assert.deepEqual(preview, reversed.filter((id) => preview.includes(id)), 'preview shows the new order');

    await website.discardListOrder(LIST);
    assert.equal((await website.getList(LIST)).orderPending, false);
    assert.equal((await website.publishSummary({ lists: [LIST] }, { user })).count, 0);

    await website.reorderItems(LIST, reversed, { user });
    const summary = await website.publishSummary({ lists: [LIST] }, { user });
    assert.deepEqual(summary.changes.map((c) => c.kind), ['new_order']);
    await website.publishChanges({ lists: [LIST] }, { user });
    const live = (await titles('/get-involved/donate')).filter((id) => ids.includes(id));
    assert.deepEqual(live, reversed.filter((id) => live.includes(id)));
    const audit = await db('audit_log').where({ action: 'content.list_reorder' }).orderBy('id', 'desc').first();
    assert.equal(audit.after.websiteChanged, true);
  });

  // Moving only items visitors cannot see yet changes nothing public, so it applies
  // at once and nothing waits for Publish.
  test('moving only new items applies at once and changes nothing public', async () => {
    const { item } = await website.addItem(LIST, { title: 'New way' }, { user });
    const ids = (await website.getList(LIST)).items.map((i) => i.id);
    const newFirst = [item.id, ...ids.filter((id) => id !== item.id)];
    const out = await website.reorderItems(LIST, newFirst, { user });
    assert.equal(out.orderPending, false);
    assert.deepEqual(out.items.map((i) => i.id), newFirst);
    await website.stageItemRemoval(LIST, item.id, { user });
  });

  test('the Website page list counts staged list changes', async () => {
    const { websiteViews } = await import('../../src/services/website-editor.js');
    const ids = (await website.getList(LIST)).items.map((i) => i.id);
    await website.reorderItems(LIST, [...ids].reverse(), { user });
    assert.equal((await websiteViews()).find((v) => v.id === 'donate').changes, 1);
    await website.discardListOrder(LIST);
  });
});
