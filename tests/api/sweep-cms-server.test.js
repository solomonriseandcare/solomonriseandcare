// Regression tests from the overnight sweep of the CMS server code (Website editor,
// lists, publish, Projects on the website, Share kit):
//   - a renamed pillar keeps its Our work view's words (found by the pillar's key)
//   - Put back and undo of a removal lock the list first, so maxItems holds
//   - Projects on the website saves nothing when a row's map pin went stale, and names
//     what was saved when the service refuses part-way through
//   - the Share kit dates a saved flyer in the staff time zone, and names each upload
//     control by its flyer size
//   - two overlapping publishes that deadlock are retried once, so both succeed

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import knex from 'knex';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db, dbName } = await createTestApp({ files: ['seed-demo.sql'] });
const cms = await import('../../src/services/cms.js');
const website = await import('../../src/services/approvals-website.js');
const { websiteViews } = await import('../../src/services/website-editor.js');
const { REGISTRY, LISTS_BY_KEY } = await import('../../src/content/registry.js');
const { undoChange } = await import('../../src/services/website-undo.js');
const { listWebsiteProjects } = await import('../../src/services/project-website.js');
const { getSetting, setSetting, clearSettingsCache } = await import('../../src/services/settings.js');

// A second, separate connection to this test database (as the Postgres superuser), for
// "someone else" holding a lock while the code under test runs. Separate from the app's
// pool (DB_POOL_MAX=3 in tests), so holding it never starves the calls being tested.
const adminUrl = new URL(process.env.DB_ADMIN_URL);
adminUrl.pathname = `/${dbName}`;
const outside = knex({ client: 'pg', connection: adminUrl.toString(), pool: { min: 0, max: 2 } });
after(() => outside.destroy());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Hold `lock` (run inside a transaction on the outside connection) until release(). */
async function holdLock(lock) {
  let release;
  const released = new Promise((r) => {
    release = r;
  });
  let locked;
  const ready = new Promise((r) => {
    locked = r;
  });
  const done = outside.transaction(async (trx) => {
    await lock(trx);
    locked();
    await released;
  });
  await ready;
  return {
    release: async () => {
      release();
      await done;
    },
  };
}

const users = {};
const people = {};

before(async () => {
  await cms.syncRegistry();
  for (const role of ['admin', 'editor']) {
    const { id, cookie } = await signedInCookie([role]);
    users[role] = { id, roles: [role] };
    const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
    people[role] = { cookie, csrf: res.body.csrfToken };
  }
});

describe('a renamed pillar keeps its Our work view', () => {
  test('the view still edits the registry page its words are declared on', async () => {
    const pillar = await db('pillars').where({ key: 'basic_needs' }).first('name', 'page_slug');
    const own = REGISTRY.find((b) => b.key === 'our_work.basic_needs.meta.title').page;
    await db('pillars').where({ key: 'basic_needs' }).update({ name: 'Basic needs' });
    try {
      const views = await websiteViews();
      const view = views.find((v) => v.id === `our-work-${pillar.page_slug}`);
      assert.ok(view, 'the pillar still has its view');
      assert.equal(view.label, 'Our work: Basic needs', 'the label shows the new name');
      assert.ok(view.registryPages.includes(own), `the view edits ${own}`);
      assert.ok(
        REGISTRY.some((b) => b.key === 'our_work.basic_needs.meta.title' && view.registryPages.includes(b.page)),
        'the page’s browser-tab title can be listed and published from the view',
      );

      // A draft of the page's title counts on the view.
      const key = 'our_work.basic_needs.meta.title';
      const block = await db('content_blocks').where({ key }).first('id');
      const beforeCount = view.changes;
      await website.saveBlock(key, { textValue: 'Basic needs in the Solomon Islands' }, { user: users.editor });
      try {
        const again = (await websiteViews()).find((v) => v.id === view.id);
        assert.equal(again.changes, beforeCount + 1, 'the draft is counted on the renamed pillar’s view');
      } finally {
        const versions = await import('../../src/services/versions.js');
        await versions.discardDraft('content_block', block.id);
      }

      // The approvals page list names the same registry page, labelled with the new name.
      const pages = await website.editorPages();
      const entry = pages.find((p) => p.name === own);
      assert.ok(entry, 'the registry page is still listed');
      assert.equal(entry.path, `/our-work/${pillar.page_slug}`, 'with its address');
      assert.equal(entry.label, 'Our work – Basic needs');
    } finally {
      await db('pillars').where({ key: 'basic_needs' }).update({ name: pillar.name });
    }
  });
});

describe('Put back respects the list’s maximum under concurrency', () => {
  const LIST = 'donate.ways.items';
  const max = LISTS_BY_KEY.get(LIST).maxItems;

  const activeCount = async () => {
    const { n } = await db('content_list_items as i')
      .join('content_lists as l', 'l.id', 'i.list_id')
      .where('l.key', LIST)
      .whereNot('i.status', 'removed')
      .count({ n: '*' })
      .first();
    return Number(n);
  };
  // Bring the list to exactly `n` items that are not removed, with draft items.
  async function fillTo(n) {
    while ((await activeCount()) < n) await website.addItem(LIST, { title: `Filler ${randomUUID().slice(0, 6)}` }, { user: users.editor });
    while ((await activeCount()) > n) {
      const draft = (await website.getList(LIST)).items.find((i) => i.status === 'draft');
      assert.ok(draft, 'a draft item to take away');
      await website.stageItemRemoval(LIST, draft.id, { user: users.editor });
    }
  }
  // A new draft item, removed at once (a never-published item leaves at once).
  async function removedDraft() {
    const { item } = await website.addItem(LIST, { title: `Removed ${randomUUID().slice(0, 6)}` }, { user: users.editor });
    await website.stageItemRemoval(LIST, item.id, { user: users.editor });
    return item.id;
  }

  test('two Put backs on a full-but-one list: one succeeds, one is refused list_full', async () => {
    assert.ok(max, 'Ways to give has a maximum');
    const a = await removedDraft();
    const b = await removedDraft();
    await fillTo(max - 1);
    // Someone holds audit_log in SHARE mode, so each Put back waits at its audit
    // insert: without the list lock both count max-1 before either commits.
    const lock = await holdLock((trx) => trx.raw('lock table audit_log in share mode'));
    const both = Promise.allSettled([website.restoreItem(LIST, a, { user: users.editor }), website.restoreItem(LIST, b, { user: users.editor })]);
    await sleep(500);
    await lock.release();
    const results = await both;
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'one Put back succeeds');
    const refused = results.find((r) => r.status === 'rejected');
    assert.ok(refused, 'the other is refused');
    assert.equal(refused.reason.status, 422);
    assert.equal(refused.reason.code, 'list_full');
    assert.equal(await activeCount(), max, 'the list holds its maximum, not one more');
  });

  test('an undo of a removal and a Put back at once: one is refused list_full', async () => {
    await fillTo(max - 2);
    // A live item removed at once (Data → Tables' removal), so Activity can undo it.
    const { item: live } = await website.addItem(LIST, { title: `Live ${randomUUID().slice(0, 6)}` }, { user: users.editor });
    await website.publishChanges({ lists: [LIST] }, { user: users.editor });
    await website.removeItem(LIST, live.id, { user: users.admin });
    const removal = await db('audit_log').where({ action: 'content.list_item_remove', entity_id: String(live.id) }).orderBy('id', 'desc').first('id');
    const other = await removedDraft();
    await fillTo(max - 1);
    const lock = await holdLock((trx) => trx.raw('lock table audit_log in share mode'));
    const both = Promise.allSettled([undoChange(removal.id, users.admin), website.restoreItem(LIST, other, { user: users.editor })]);
    await sleep(500);
    await lock.release();
    const results = await both;
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'one succeeds');
    const refused = results.find((r) => r.status === 'rejected');
    assert.ok(refused, 'the other is refused');
    assert.equal(refused.reason.code, 'list_full');
    assert.equal(await activeCount(), max, 'the list holds its maximum, not one more');
  });
});

describe('Projects on the website: a stale pin saves nothing', () => {
  const post = (who, body) => request.post('/admin/website/projects').set('Cookie', who.cookie).type('form').send({ _csrf: who.csrf, ...body });
  const rowFields = (p, over = {}) => {
    const v = { show: p.showOnWebsite, map: p.onMap, cardText: p.cardText, ...over };
    const out = { [`rows[${p.id}][present]`]: '1', [`rows[${p.id}][updatedAt]`]: new Date(p.updatedAt).toISOString(), [`rows[${p.id}][cardText]`]: v.cardText };
    if (p.pinUpdatedAt) out[`rows[${p.id}][pinUpdatedAt]`] = new Date(p.pinUpdatedAt).toISOString();
    if (v.show) out[`rows[${p.id}][show]`] = '1';
    if (v.map) out[`rows[${p.id}][map]`] = '1';
    return out;
  };

  test('a pin edited elsewhere since the screen was drawn: 422, and the other row is not saved', async () => {
    const [p, q] = (await listWebsiteProjects()).filter((x) => x.onMap && x.pinUpdatedAt);
    assert.ok(p && q, 'two projects on the map');
    // Someone edits q's pin meanwhile (pins.js bumps only map_pins.updated_at).
    await db('map_pins').where({ id: q.pinId }).update({ updated_at: db.raw("now() + interval '1 second'") });
    const res = await post(people.editor, { ...rowFields(p, { cardText: 'NEW CARD TEXT A' }), ...rowFields(q, { cardText: 'NEW CARD TEXT B' }) });
    assert.equal(res.status, 422, 'redrawn with the problem, not saved part-way');
    assert.match(res.text, new RegExp(`Someone changed ${q.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} while you were working`));
    const now = await listWebsiteProjects();
    assert.equal(now.find((x) => x.id === p.id).cardText, p.cardText, 'the first row was not saved either');
    assert.equal(now.find((x) => x.id === q.id).cardText, q.cardText);
  });
});

describe('Share kit', () => {
  test('a saved flyer’s day is the staff time zone’s, not UTC’s', async () => {
    const kit = await getSetting('share_kit');
    const tz = await getSetting('staff_time_zone');
    try {
      await setSetting('staff_time_zone', 'Pacific/Guadalcanal', null);
      // 08:30 on 3 December in Honiara is 21:30 on 2 December UTC.
      await setSetting('share_kit', { ...kit, flyers: { ...kit.flyers, tall: { mediaId: randomUUID(), figureId: null, figureValue: null, asOf: null, savedAt: '2026-12-02T21:30:00.000Z' } } }, null);
      clearSettingsCache();
      const page = parse((await request.get('/admin/website?page=share-kit').set('Cookie', people.editor.cookie).expect(200)).text);
      const tall = page.querySelector('[data-flyer-size="tall"]');
      assert.match(tall.text, /saved 2026-12-03/);
      assert.doesNotMatch(tall.text, /saved 2026-12-02/);
    } finally {
      await setSetting('share_kit', kit, null);
      await setSetting('staff_time_zone', tz, null);
      clearSettingsCache();
    }
  });

  test('each flyer’s upload controls say which size they replace', async () => {
    const page = parse((await request.get('/admin/website?page=share-kit').set('Cookie', people.editor.cookie).expect(200)).text);
    const forms = page.querySelectorAll('form.share-kit__upload');
    assert.equal(forms.length, 3);
    const labels = forms.map((f) => f.querySelector('label').text.replace(/\s+/g, ' ').trim());
    const buttons = forms.map((f) => f.querySelector('button[type="submit"]').text.replace(/\s+/g, ' ').trim());
    assert.equal(new Set(labels).size, 3, `three different labels: ${labels.join(' | ')}`);
    assert.equal(new Set(buttons).size, 3, `three different buttons: ${buttons.join(' | ')}`);
    assert.deepEqual(buttons, ['Upload square flyer', 'Upload tall flyer', 'Upload wide flyer']);
    for (const f of forms) {
      const hidden = f.querySelector('label .visually-hidden');
      assert.ok(hidden, 'the size is visually hidden in the label');
    }
  });
});

describe('two overlapping publishes', () => {
  test('a lock-order deadlock between them is retried, so both succeed', async () => {
    const keys = ['about.meta.title', 'about.meta.description', 'about.hero.title'];
    const rows = await db('content_blocks').whereIn('key', keys).orderBy('id').select('id', 'key');
    assert.equal(rows.length, 3);
    const [k1, k2, k3] = rows.map((r) => r.key);
    await website.saveBlock(k1, { textValue: 'Sweep one' }, { user: users.editor });
    await website.saveBlock(k3, { textValue: 'Sweep three' }, { user: users.editor });
    // Someone (an autosave, say) holds the highest block.
    const lock = await holdLock((trx) => trx('content_blocks').where({ id: rows[2].id }).forUpdate().first('id'));
    // A reads {1, 3}, locks 1 and waits on 3.
    const a = website.publishChanges({ keys: [k1, k2, k3] }, { user: users.editor }).then(
      (r) => ({ ok: true, r }),
      (err) => ({ ok: false, err }),
    );
    await sleep(400);
    // A save lands on the middle block, between A's two reads.
    await website.saveBlock(k2, { textValue: 'Sweep two' }, { user: users.editor });
    // B reads {2, 3}, locks 2 and waits on 3.
    const b = website.publishChanges({ keys: [k2, k3] }, { user: users.editor }).then(
      (r) => ({ ok: true, r }),
      (err) => ({ ok: false, err }),
    );
    await sleep(400);
    await lock.release();
    // A gets 3, its second read finds 2 (held by B), while B waits on 3 (held by A).
    const [ra, rb] = await Promise.all([a, b]);
    assert.ok(ra.ok, `A published: ${ra.err?.code ?? ''} ${ra.err?.message ?? ''}`);
    assert.ok(rb.ok, `B published: ${rb.err?.code ?? ''} ${rb.err?.message ?? ''}`);
    const drafts = await db('content_blocks')
      .whereIn('key', keys)
      .whereRaw('draft_version_id is not null and draft_version_id is distinct from published_version_id')
      .pluck('key');
    assert.deepEqual(drafts, [], 'all three changes are live');
  });
});
