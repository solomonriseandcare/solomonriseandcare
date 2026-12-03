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
