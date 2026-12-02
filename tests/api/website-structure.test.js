// The Website editor's structure (DECISIONS §59, §60): its list of live pages must match
// the pages the site serves and the links in the site's menus; shared content and
// data-driven content (pages made from records) each have their own screen, apart from
// live pages; text from removed pages is kept, with its history, in Retired pages
// instead of being offered as a live page. The publish controls say "Publish changes",
// "Send for approval" or "Up to date" from the drafts, the role and the setting.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { syncRegistry } = await import('../../src/services/cms.js');
const { editorPages, siteCheck, retiredContent, saveBlock, discardBlock } = await import('../../src/services/approvals-website.js');
const { setSetting } = await import('../../src/services/settings.js');
const { FIXED_PUBLIC_PATHS } = await import('../../src/routes/public.js');
const { TOP_NAV, FOOTER_LINKS, menuPlaces, pathOf } = await import('../../src/content/siteNav.js');

let editor;
let viewer;
let admin;
before(async () => {
  await syncRegistry();
  const e = await signedInCookie(['editor']);
  editor = { id: e.id, get: (url) => request.get(url).set('Cookie', e.cookie) };
  const v = await signedInCookie(['viewer']);
  viewer = { id: v.id, get: (url) => request.get(url).set('Cookie', v.cookie) };
  const a = await signedInCookie(['admin']);
  admin = { id: a.id, get: (url) => request.get(url).set('Cookie', a.cookie) };
});

// The four list screens (DECISIONS §60); Retired pages is read-only.
const SCREENS = ['/admin/website', '/admin/website/shared', '/admin/website/data-driven', '/admin/website/retired'];

describe('the editor’s pages match the site', () => {
  test('every live page is listed as a page, and every listed page is served to visitors', async () => {
    const pages = await editorPages();
    const live = pages.filter((p) => p.kind === 'page');
    const listed = new Set(live.map((p) => p.path));
    for (const path of FIXED_PUBLIC_PATHS) assert.ok(listed.has(path), `${path} is not in the editor`);
    for (const p of live) {
      assert.ok(p.path, `${p.label} has an address`);
      await request.get(p.path).expect(200);
    }
    assert.deepEqual((await siteCheck()).problems, []);
  });

  test('every link in the site’s menus opens a page the editor lists', async () => {
    const listed = new Set((await editorPages()).filter((p) => p.kind === 'page').map((p) => p.path));
    for (const path of menuPlaces().keys()) assert.ok(listed.has(path), path);
  });

  test('the public top bar and footer are drawn from the same list (src/content/siteNav.js)', async () => {
    const doc = parse((await request.get('/about').expect(200)).text);
    const top = doc.querySelectorAll('header.site-top nav a').map((a) => a.getAttribute('href')).filter((h) => h && h.startsWith('/') && !['/login', '/admin', '/field/'].includes(h));
    const expectedTop = TOP_NAV.flatMap((i) => [i.href, ...i.children.map((c) => c.href)]);
    for (const h of expectedTop) assert.ok(top.includes(h), `top bar ${h}`);
    const footer = doc.querySelectorAll('footer.site-footer nav a').map((a) => a.getAttribute('href'));
    assert.deepEqual(footer, FOOTER_LINKS.map(([, href]) => href));
    for (const [, href] of FOOTER_LINKS) assert.ok(menuPlaces().has(pathOf(href)));
  });

  test('a page the site serves but the editor can’t list is flagged, not hidden', async () => {
    const [{ id }] = await db('pillars').insert({ key: 'test_pillar', name: 'Test pillar', page_slug: 'test-pillar', sort_order: 99 }).returning('id');
    try {
      await request.get('/our-work/test-pillar').expect(200);
      const { problems } = await siteCheck();
      assert.ok(problems.some((p) => p.includes('/our-work/test-pillar')), problems.join('\n'));
      const page = (await editor.get('/admin/website').expect(200)).text;
      assert.match(page, /data-site-check[\s\S]*?\/our-work\/test-pillar/);
    } finally {
      await db('pillars').where({ id }).delete();
    }
  });
});

describe('live pages, shared content and data-driven content are listed apart', () => {
  test('each kind on its own screen', async () => {
    const docs = await Promise.all(SCREENS.slice(0, 3).map(async (u) => parse((await editor.get(u).expect(200)).text)));
    const namesIn = (kind) => docs.flatMap((doc) => doc.querySelectorAll(`[data-content-kind="${kind}"] [data-website-page]`).map((r) => r.getAttribute('data-website-page')));
    // Each screen holds its own kind only.
    assert.deepEqual([...new Set(docs[0].querySelectorAll('[data-content-kind]').map((el) => el.getAttribute('data-content-kind')))], ['page']);
    assert.ok(!docs[1].querySelector('[data-content-kind="page"]') && !docs[1].querySelector('[data-content-kind="template"]'));
    assert.deepEqual([...new Set(docs[2].querySelectorAll('[data-content-kind]').map((el) => el.getAttribute('data-content-kind')))], ['template']);
    const pages = namesIn('page');
    for (const n of ['Home', 'About', 'Contact', 'Donate', 'Universities', 'Privacy policy']) assert.ok(pages.includes(n), n);
    for (const n of ['Everywhere', 'Message form (used on many pages)', 'Emails', 'Error pages', 'Staff sign-in', 'Project pages', 'Project cards']) {
      assert.ok(!pages.includes(n), `${n} is not a page`);
    }
    const shared = namesIn('shared');
    for (const n of ['Everywhere', 'Message form (used on many pages)', 'Figures from field data (used on many pages)', 'Emails', 'Error pages', 'Staff sign-in']) assert.ok(shared.includes(n), n);
    const templates = namesIn('template');
    for (const n of ['Project pages', 'Project cards', 'Business pages', 'Our work (all three pages)']) assert.ok(templates.includes(n), n);
    // Nothing the registry declares is dropped: every editor page is in one of the tables.
    const all = new Set([...pages, ...shared, ...templates, ...namesIn('other')]);
    for (const p of await editorPages()) assert.ok(all.has(p.name), p.name);
  });

  test('every link to another screen opens for the person who sees it', async () => {
    for (const who of [viewer, editor]) {
      for (const screen of SCREENS) {
        const doc = parse((await who.get(screen).expect(200)).text);
        const hrefs = new Set(doc.querySelectorAll('main a[href^="/admin"], nav#context-nav a').map((a) => a.getAttribute('href')));
        for (const href of hrefs) assert.equal((await who.get(href)).status, 200, `${screen} → ${href}`);
      }
    }
    // Viewers can't open the University board (§4), so no row links there; the
    // data-driven screen names it without a link.
    for (const screen of SCREENS) assert.doesNotMatch((await viewer.get(screen).expect(200)).text, /href="\/admin\/board/, screen);
    assert.match((await viewer.get('/admin/website/data-driven').expect(200)).text, /University board <span class="field__help">\(your account can’t open it; ask an admin\)/);
  });

  test('data-driven content says where each record is edited', async () => {
    const doc = parse((await editor.get('/admin/website/data-driven').expect(200)).text);
    const sources = Object.fromEntries(doc.querySelectorAll('[data-record-source]').map((tr) => [tr.getAttribute('data-record-source'), tr.querySelector('td:last-child a')?.getAttribute('href')]));
    assert.equal(sources.Home, '/admin/projects', 'Featured on the home page map is in each project’s Website section (brief 2.3.7)');
    assert.equal(sources['Our impact'], '/admin/projects/tags');
    assert.equal(sources.Accountability, '/admin/website/documents');
    assert.equal(sources.Universities, '/admin/board/problems');
  });

  test('both editors still open every kind; the pickers group them', async () => {
    const edit = parse((await editor.get('/admin/website/edit').expect(200)).text);
    const groups = edit.querySelectorAll('#editor-page optgroup').map((g) => g.getAttribute('label'));
    assert.deepEqual(groups, ['Live pages', 'Data-driven content', 'Shared content']);
    const text = parse((await editor.get('/admin/website/text?page=Emails').expect(200)).text);
    assert.ok(text.querySelector('#text-page optgroup[label="Shared content"] option[value="Emails"][selected]'));
    assert.match(text.querySelector('[data-text-page="Emails"] h2').text, /Shared content/);
  });
});

describe('retired content', () => {
  test('text no page declares is kept with its versions, read-only, and is not offered as a page', async () => {
    const [{ id }] = await db('content_blocks')
      .insert({ key: 'retired_test.paths.title', page: 'Donate: Individuals', section: 'Top of page', label: 'Big headline', block_type: 'text' })
      .returning('id');
    const [v1] = await db('content_versions').insert({ block_id: id, version_no: 1, text_value: 'First wording' }).returning('id');
    const [v2] = await db('content_versions').insert({ block_id: id, version_no: 2, text_value: 'Last live wording' }).returning('id');
    await db('content_blocks').where({ id }).update({ published_version_id: v2.id });
    assert.ok(v1.id);

    const retired = await retiredContent();
    const block = retired.pages.flatMap((p) => p.sections.flatMap((s) => s.blocks)).find((b) => b.key === 'retired_test.paths.title');
    assert.equal(block.liveText, 'Last live wording');
    assert.equal(block.versions.length, 2);

    const page = (await editor.get('/admin/website/retired').expect(200)).text;
    assert.match(page, /Was on: Donate: Individuals/);
    assert.match(page, /data-retired-key="retired_test\.paths\.title"/);
    assert.match(page, /Last live wording/);
    assert.doesNotMatch(/<main[\s\S]*<\/main>/.exec(page)[0], /<form/i, 'nothing to change here');

    assert.ok(!(await editorPages()).some((p) => p.name === 'Donate: Individuals'), 'not a page in the editor');
    assert.match((await editor.get('/admin/website').expect(200)).text, /1 text from pages or sections that were removed is kept/);
    // The editing API still treats it as unknown, exactly as before.
    await editor.get('/api/admin/content/blocks/retired_test.paths.title').expect(404);
    // Nothing was deleted.
    assert.equal(Number((await db('content_versions').where({ block_id: id }).count({ n: '*' }).first()).n), 2);
  });
});

describe('publish controls follow the drafts, the role and the setting (DECISIONS §60)', () => {
  const KEY = 'accessibility.draft_notice';
  const state = (html) => {
    const doc = parse(html);
    const root = doc.querySelector('[data-publish-state]');
    const button = root?.querySelector('[data-publish-button]');
    return { status: root?.querySelector('[data-publish-status]').text.replace(/\s+/g, ' ').trim(), button: button ? { text: button.text.trim(), hidden: button.hasAttribute('hidden') } : null };
  };

  test('no drafts: "Up to date", and no button to press', async () => {
    await discardBlock(KEY).catch(() => {});
    const s = state((await editor.get('/admin/website/edit?page=Accessibility').expect(200)).text);
    // DECISIONS §62: the badge alone; the sentence that repeated it is gone.
    assert.match(s.status, /^Up to date$/);
    assert.equal(s.button.hidden, true);
    // The visual editor still offers Preview and the switch to the text list.
    const html = (await editor.get('/admin/website/edit?page=Accessibility').expect(200)).text;
    assert.match(html, /href="\/accessibility\?preview=1"[^>]*data-editor-preview-link/);
    assert.match(html, /href="\/admin\/website\/text\?page=Accessibility" data-editor-text-link>Switch to the text list/);
  });

  test('drafts and direct publishing: "Publish changes"', async () => {
    await saveBlock(KEY, { textValue: `A draft ${Date.now()}` }, { user: { id: editor.id, roles: ['editor'] } });
    try {
      const s = state((await editor.get('/admin/website/edit?page=Accessibility').expect(200)).text);
      assert.match(s.status, /^Not published 1 change on this page is not on the website yet\.$/);
      assert.deepEqual(s.button, { text: 'Publish changes', hidden: false });
      const list = parse((await editor.get('/admin/website/text?page=Accessibility').expect(200)).text);
      const btn = list.querySelector('[data-text-page="Accessibility"] [data-publish-page="Accessibility"]');
      assert.ok(btn && !btn.hasAttribute('hidden'));
      // Viewers see where things stand, with nothing to press.
      assert.equal(state((await viewer.get('/admin/website/edit?page=Accessibility').expect(200)).text).button, null);
    } finally {
      await discardBlock(KEY);
    }
  });

  test('drafts while approval is required: an editor sends for approval, an admin publishes', async () => {
    await setSetting('require_publish_approval', true, { id: admin.id });
    await saveBlock(KEY, { textValue: `A draft ${Date.now()}` }, { user: { id: editor.id, roles: ['editor'] } });
    try {
      assert.deepEqual(state((await editor.get('/admin/website/edit?page=Accessibility').expect(200)).text).button, { text: 'Send for approval', hidden: false });
      assert.deepEqual(state((await admin.get('/admin/website/edit?page=Accessibility').expect(200)).text).button, { text: 'Publish changes', hidden: false });
    } finally {
      await setSetting('require_publish_approval', false, { id: admin.id });
      await discardBlock(KEY);
    }
  });
});
