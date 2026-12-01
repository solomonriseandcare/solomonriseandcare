// The Website editor's structure (DECISIONS §49): its list of live pages must match the
// pages the site serves and the links in the site's menus; shared content and pages
// made from records are listed apart from pages; text from removed pages is kept, with
// its history, as retired content instead of being offered as a live page.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { syncRegistry } = await import('../../src/services/cms.js');
const { editorPages, siteCheck, retiredContent } = await import('../../src/services/approvals-website.js');
const { FIXED_PUBLIC_PATHS } = await import('../../src/routes/public.js');
const { TOP_NAV, FOOTER_LINKS, menuPlaces, pathOf } = await import('../../src/content/siteNav.js');

let editor;
let viewer;
before(async () => {
  await syncRegistry();
  const { cookie } = await signedInCookie(['editor']);
  editor = { get: (url) => request.get(url).set('Cookie', cookie) };
  const v = await signedInCookie(['viewer']);
  viewer = { get: (url) => request.get(url).set('Cookie', v.cookie) };
});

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

describe('pages, pages made from records and shared content are listed apart', () => {
  test('each kind in its own table on the Website screen', async () => {
    const doc = parse((await editor.get('/admin/website').expect(200)).text);
    const namesIn = (kind) => doc.querySelectorAll(`[data-content-kind="${kind}"] [data-website-page]`).map((r) => r.getAttribute('data-website-page'));
    const pages = namesIn('page');
    for (const n of ['Home', 'About', 'Contact', 'Donate', 'Universities', 'Privacy policy']) assert.ok(pages.includes(n), n);
    for (const n of ['Everywhere', 'Message form (used on many pages)', 'Emails', 'Error pages', 'Staff sign-in', 'Project pages', 'Project cards']) {
      assert.ok(!pages.includes(n), `${n} is not a page`);
    }
    const shared = namesIn('shared');
    for (const n of ['Everywhere', 'Message form (used on many pages)', 'Figures from field data (used on many pages)', 'Emails', 'Error pages', 'Staff sign-in']) assert.ok(shared.includes(n), n);
    const templates = namesIn('template');
    for (const n of ['Project pages', 'Project cards', 'Business pages (also the cards on Our businesses)', 'Our work (all three pages)']) assert.ok(templates.includes(n), n);
    // Nothing the registry declares is dropped: every editor page is in one of the tables.
    const all = new Set([...pages, ...shared, ...templates, ...namesIn('other')]);
    for (const p of await editorPages()) assert.ok(all.has(p.name), p.name);
  });

  test('every link to another screen opens for the person who sees it', async () => {
    for (const who of [viewer, editor]) {
      const doc = parse((await who.get('/admin/website').expect(200)).text);
      const hrefs = new Set(doc.querySelectorAll('main a[href^="/admin"]').map((a) => a.getAttribute('href')));
      for (const href of hrefs) assert.equal((await who.get(href)).status, 200, href);
    }
    // Viewers can't open the University board (§4), so the University row doesn't link there.
    assert.doesNotMatch((await viewer.get('/admin/website').expect(200)).text, /href="\/admin\/board/);
  });

  test('both editors still open every kind; the pickers group them', async () => {
    const edit = parse((await editor.get('/admin/website/edit').expect(200)).text);
    const groups = edit.querySelectorAll('#editor-page optgroup').map((g) => g.getAttribute('label'));
    assert.deepEqual(groups, ['Pages on the website', 'Pages made from records', 'Shared content']);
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
