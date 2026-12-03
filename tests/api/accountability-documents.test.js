// Reports and documents as a part of Accountability (Julian, 2026-12-03: "reports and
// documents wasn't supposed to be its own tab, it is supposed to be where this
// screenshot is in the accountability section"; DECISIONS §151, amending §138).
//
// What is pinned here: the old address /about/reports answers 301 to Accountability's
// section (#reports-and-documents) with its query kept; the About menu and the footer
// have no Reports tab; Accountability's section lists every published document in the
// seven kinds in their fixed order (yearly kinds by year, newest first), with the
// latest annual report, "Last updated" and "Asking for a document"; with nothing
// published it is the screenshot's one sentence; the headings nest under the
// section's h2, ids are unique and the jump links land; the Website editor edits the
// section's words and finds its documents (unpublished ones marked) on Accountability,
// and has no separate Reports and documents page. The finer document rules (order,
// Move up, sizes, dates, examples, PDF checks) stay in reports-documents.test.js.
//
// Set-up: one app and database for the file, the CMS registry synced first; documents
// are added through the JSON API and published there, as staff do; each test that
// needs a known state starts with no documents.

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';
import { cleanPdf } from '../helpers/pdf-fixtures.js';

const { request, db } = await createTestApp();
const cms = await import('../../src/services/cms.js');
const { REGISTRY, REGISTRY_BY_KEY } = await import('../../src/content/registry.js');
const { TOP_NAV, FOOTER_LINKS } = await import('../../src/content/siteNav.js');
const { DOCUMENT_SECTIONS } = await import('../../src/content/pages/reports.js');
const { websiteViews, registryCoverage, adminHrefForBlock } = await import('../../src/services/website-editor.js');

const SECTION_ID = 'reports-and-documents';
const kindId = (category) => `documents-${category.replaceAll('_', '-')}`;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, roles, cookie, csrf: res.body.csrfToken };
}
const people = {};
const api = (who, method, url) => request[method](url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf);

/** Add a document through the API (not on the website yet); returns it. */
async function add(fields) {
  let r = api(people.admin, 'post', '/api/admin/documents');
  for (const [k, v] of Object.entries(fields)) r = r.field(k, String(v));
  const res = await r.attach('file', cleanPdf(), { filename: 'doc.pdf', contentType: 'application/pdf' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.document;
}
const publish = (doc) => api(people.admin, 'post', `/api/admin/documents/${doc.id}/publish`).send({}).expect(200);

/** Accountability as a visitor (or as `who`), parsed; `section` is the documents section. */
async function accountability(query = '', who = null) {
  cms.clearCache();
  let r = request.get(`/about/accountability${query}`);
  if (who) r = r.set('Cookie', who.cookie);
  const res = await r.expect(200);
  const doc = parse(res.text);
  return { res, doc, main: doc.querySelector('main'), section: doc.querySelector(`#${SECTION_ID}`) };
}

before(async () => {
  await cms.syncRegistry();
  people.admin = await session(['admin']);
  people.editor = await session(['editor']);
  people.viewer = await session(['viewer']);
});

beforeEach(async () => {
  await db('public_documents').del();
  cms.clearCache();
});

// ---------------------------------------------------------------------------------
describe('the old address /about/reports', () => {
  test('GET and HEAD answer 301 to the Accountability section, with or without a trailing slash', async () => {
    for (const path of ['/about/reports', '/about/reports/']) {
      const get = await request.get(path).expect(301);
      assert.equal(get.headers.location, `/about/accountability#${SECTION_ID}`, path);
      const head = await request.head(path).expect(301);
      assert.equal(head.headers.location, `/about/accountability#${SECTION_ID}`, `HEAD ${path}`);
    }
  });

  test('the query string is kept, before the anchor; the anchor is on the page', async () => {
    const res = await request.get('/about/reports?utm_source=newsletter&utm_medium=email').expect(301);
    assert.equal(res.headers.location, `/about/accountability?utm_source=newsletter&utm_medium=email#${SECTION_ID}`);
    // A staff member's editor link still opens the editor's view of the section.
    const edit = await request.get('/about/reports?edit=1').set('Cookie', people.editor.cookie).expect(301);
    assert.equal(edit.headers.location, `/about/accountability?edit=1#${SECTION_ID}`);
    const { section } = await accountability();
    assert.ok(section, `#${SECTION_ID} is on Accountability`);
  });

  test('a signed-in person gets the same redirect, and nothing is served at the old address', async () => {
    const res = await request.get('/about/reports').set('Cookie', people.viewer.cookie).expect(301);
    assert.equal(res.headers.location, `/about/accountability#${SECTION_ID}`);
    assert.equal(res.text.includes('<main'), false);
  });
});

// ---------------------------------------------------------------------------------
describe('no Reports tab', () => {
  test('the About menu and the footer list Accountability and no Reports and documents', async () => {
    const doc = parse((await request.get('/').expect(200)).text);
    const nav = doc.querySelector('#site-menu-about');
    const footer = doc.querySelector('footer.site-footer');
    for (const [name, el] of [['the About menu', nav], ['the footer', footer]]) {
      const hrefs = el.querySelectorAll('a[href]').map((a) => a.getAttribute('href'));
      assert.ok(hrefs.includes('/about/accountability'), `${name} links to Accountability`);
      assert.deepEqual(hrefs.filter((h) => h.startsWith('/about/reports')), [], `${name} has no Reports tab`);
    }
    assert.equal(doc.querySelectorAll('a[href^="/about/reports"]').length, 0, 'no link to the old address anywhere on Home');
    assert.equal(doc.querySelector('[data-cms-key="global.nav.reports"], [data-cms-key="global.footer.reports"]'), null);
  });

  test('the menus in code have no reports entry, and its two label blocks are retired', () => {
    const about = TOP_NAV.find((m) => m.key === 'about');
    assert.deepEqual(about.children.map((c) => c.href), ['/about', '/about/impact', '/about/accountability', '/contact']);
    assert.deepEqual(FOOTER_LINKS.filter(([key, href]) => key === 'reports' || href.startsWith('/about/reports')), []);
    assert.equal(cms.isDeclared('global.nav.reports'), false);
    assert.equal(cms.isDeclared('global.footer.reports'), false);
  });
});

// ---------------------------------------------------------------------------------
describe('Accountability’s Reports and documents section', () => {
  test('with nothing published: the screenshot’s one sentence and its Contact link, nothing else', async () => {
    const { section, main } = await accountability();
    assert.ok(section, 'the section is there');
    assert.equal(section.tagName, 'SECTION');
    const h2 = section.querySelector('h2');
    assert.equal(h2.getAttribute('data-cms-key'), 'accountability.documents.heading');
    assert.equal(h2.text.trim(), 'Reports and documents');
    const note = section.querySelector('[data-cms-key="accountability.documents.empty_note"]');
    assert.equal(
      note.text.replace(/\s+/g, ' ').trim(),
      'SRCA reports to its donors every month on how their money is spent. To ask for a copy of a report, contact us.',
    );
    assert.equal(note.querySelector('a').getAttribute('href'), '/contact');
    // Only the heading and the sentence.
    assert.deepEqual(section.querySelectorAll('[data-cms-key]').map((el) => el.getAttribute('data-cms-key')), ['accountability.documents.heading', 'accountability.documents.empty_note']);
    assert.equal(section.querySelectorAll('h3, h4, nav, ul').length, 0);
    // Still after "Where the money goes" and before Governance.
    const h2s = main.querySelectorAll('h2').map((h) => h.getAttribute('data-cms-key'));
    assert.deepEqual(h2s.slice(h2s.indexOf('accountability.money.heading'), h2s.indexOf('accountability.governance.heading') + 1), [
      'accountability.money.heading',
      'accountability.documents.heading',
      'accountability.governance.heading',
    ]);
  });

  test('with documents: every kind in the fixed order, yearly kinds by year (newest first), each document, the latest annual report, Last updated and Asking for a document', async () => {
    const made = {};
    const mk = async (key, fields) => {
      made[key] = await add(fields);
      await publish(made[key]);
    };
    // One of every kind, added out of order; two years for financial statements.
    await mk('policy', { title: 'Child safeguarding policy', category: 'policy', description: 'How SRCA keeps children safe.' });
    await mk('governance', { title: 'Constitution', category: 'governance' });
    await mk('legal', { title: 'Certificate of registration', category: 'legal', documentDate: '2024-03-01' });
    await mk('donor', { title: 'Q3 donor report', category: 'donor_report', periodYear: '2026', periodLabel: 'July to September 2026' });
    await mk('money', { title: 'Budget 2026', category: 'where_the_money_goes', periodYear: '2026' });
    await mk('fs24', { title: 'Statements 2024', category: 'financial_statement', periodYear: '2024' });
    await mk('fs25', { title: 'Statements 2025', category: 'financial_statement', periodYear: '2025' });
    await mk('annual', { title: 'Annual report 2025', category: 'annual_report', periodYear: '2025' });
    const hidden = await add({ title: 'Not yet on the website', category: 'policy' });

    const { section } = await accountability();
    assert.equal(section.querySelector('[data-cms-key="accountability.documents.empty_note"]'), null, 'no empty sentence');

    // The seven kinds, in the one fixed order, each an h3 with its kept key.
    const kinds = section.querySelectorAll('.reports-section');
    assert.deepEqual(kinds.map((k) => k.id), DOCUMENT_SECTIONS.map((s) => kindId(s.category)));
    assert.deepEqual(
      kinds.map((k) => k.querySelector('h3').getAttribute('data-cms-key')),
      DOCUMENT_SECTIONS.map((s) => `accountability.documents.category_${s.category}`),
    );
    // Yearly kinds are split by year (h4, data), newest first; standing kinds are one list.
    const fs = section.querySelector(`#${kindId('financial_statement')}`);
    assert.deepEqual(fs.querySelectorAll('h4').map((h) => h.text.trim()), ['2025', '2024']);
    assert.ok(fs.querySelectorAll('h4').every((h) => h.hasAttribute('data-cms-data')));
    for (const standing of DOCUMENT_SECTIONS.filter((s) => !s.yearly)) {
      const el = section.querySelector(`#${kindId(standing.category)}`);
      assert.equal(el.querySelectorAll('h4').length, 0, standing.category);
      assert.equal(el.querySelectorAll('ul').length, 1, standing.category);
    }

    // Each document as before: title and "PDF, size" in the link, the date, the period or
    // year, the description; the link downloads /media/<id>.
    const item = (d) => section.querySelector(`.reports-section [data-cms-source="document:${d.id}"]`);
    assert.match(item(made.policy).querySelector('a').text.replace(/\s+/g, ' ').trim(), /^Child safeguarding policy PDF, \d+(\.\d)? (KB|bytes)$/);
    assert.equal(item(made.policy).querySelector('a').getAttribute('href'), `/media/${made.policy.mediaId}`);
    assert.equal(item(made.policy).querySelector('.doc-item__description').text, 'How SRCA keeps children safe.');
    assert.equal(item(made.legal).querySelector('time').getAttribute('datetime'), '2024-03-01');
    assert.ok(item(made.donor).text.includes('July to September 2026'));

    // The latest annual report, featured above the kinds (and listed in its own kind).
    const latest = section.querySelector('.reports-latest');
    assert.equal(latest.querySelector('h3').getAttribute('data-cms-key'), 'reports.latest.heading');
    assert.ok(latest.querySelector(`[data-cms-source="document:${made.annual.id}"].doc-item--featured`));
    assert.ok(item(made.annual), 'also in Annual and impact reports');

    // Last updated, then (always last) Asking for a document with its Contact link.
    const updated = section.querySelector('[data-cms-key="reports.updated"]');
    assert.match(updated.text, /^Last updated /);
    assert.match(updated.getAttribute('datetime'), /^\d{4}-\d{2}-\d{2}$/);
    const ask = section.querySelector('.reports-request');
    assert.equal(ask.querySelector('h3').getAttribute('data-cms-key'), 'reports.request.heading');
    assert.equal(ask.querySelector('[data-cms-key="reports.request.body"] a').getAttribute('href'), '/contact');
    const keysInOrder = section.querySelectorAll('[data-cms-key]').map((el) => el.getAttribute('data-cms-key'));
    assert.equal(keysInOrder.at(-1), 'reports.request.body', 'Asking for a document is last');

    // Never the unpublished one for a visitor; no impact numbers here (Our impact has them).
    assert.ok(!section.text.includes(hidden.title));
    assert.equal(section.querySelectorAll('.impact-figure').length, 0);
    assert.equal(section.querySelector('[data-cms-key="reports.glance.heading"]'), null);
  });

  test('the jump list appears from three kinds on, and only links to kinds on the page', async () => {
    await publish(await add({ title: 'A policy', category: 'policy' }));
    await publish(await add({ title: 'A paper', category: 'governance' }));
    let { section } = await accountability();
    assert.equal(section.querySelectorAll('.reports-section').length, 2);
    assert.equal(section.querySelector('nav'), null, 'two kinds: no jump list');

    await publish(await add({ title: 'Registration', category: 'legal' }));
    ({ section } = await accountability());
    const nav = section.querySelector('nav.reports-jump');
    assert.ok(nav, 'three kinds: a jump list');
    assert.deepEqual(nav.querySelectorAll('a').map((a) => a.getAttribute('href')), ['legal', 'governance', 'policy'].map((c) => `#${kindId(c)}`));
  });

  test('in the editor, a kind with only documents not on the website does not bring in the jump list', async () => {
    await publish(await add({ title: 'A policy', category: 'policy' }));
    await publish(await add({ title: 'A paper', category: 'governance' }));
    const draft = await add({ title: 'Registration, not yet on the website', category: 'legal' });

    // The editor sees three kinds (one only for them), but the layout visitors get: no
    // jump list, one column.
    const edit = await accountability('?edit=1', people.editor);
    assert.equal(edit.section.querySelectorAll('.reports-section').length, 3);
    assert.ok(edit.section.querySelector(`#${kindId('legal')} [data-cms-source="document:${draft.id}"]`), 'the draft’s kind is drawn for the editor');
    assert.equal(edit.section.querySelector('nav'), null, 'no jump list in the editor');
    assert.equal(edit.section.querySelector('.reports-body--jump'), null, 'no two-column layout in the editor');
    for (const view of [await accountability(), await accountability('?preview=1', people.editor)]) {
      assert.equal(view.section.querySelectorAll('.reports-section').length, 2);
      assert.equal(view.section.querySelector('nav'), null);
    }

    // Once the third kind is on the website, everyone gets the jump list.
    await publish(draft);
    for (const view of [await accountability(), await accountability('?edit=1', people.editor)]) {
      assert.ok(view.section.querySelector('nav.reports-jump'));
      assert.ok(view.section.querySelector('.reports-body--jump'));
    }
  });

  test('no kind is headed like a section of Accountability itself, and no jump link is named like one', async () => {
    for (const { category } of DOCUMENT_SECTIONS) await publish(await add({ title: `A ${category} document`, category, periodYear: '2025' }));
    const { main, section } = await accountability();
    const words = (el) => el.text.replace(/\s+/g, ' ').trim().toLowerCase();
    // Accountability's own h2s: Legal status, Where the money goes, Reports and
    // documents, Governance, how SRCA handles data.
    const pageSections = main.querySelectorAll('h2').map(words);
    assert.ok(pageSections.includes('where the money goes') && pageSections.includes('governance'), 'the page has those two sections');
    const kindHeadings = section.querySelectorAll('.reports-section h3').map(words);
    assert.equal(kindHeadings.length, DOCUMENT_SECTIONS.length);
    assert.deepEqual(kindHeadings.filter((h) => pageSections.includes(h)), [], 'a kind headed like one of the page’s sections');
    const jumpLinks = section.querySelectorAll('nav.reports-jump a').map(words);
    assert.equal(jumpLinks.length, DOCUMENT_SECTIONS.length);
    assert.deepEqual(jumpLinks.filter((h) => pageSections.includes(h)), [], 'a jump link named like one of the page’s sections');
    // The two that were named like the page's sections; their keys stay (edited
    // wording on production is kept), only the untouched default changed.
    assert.equal(section.querySelector(`#${kindId('where_the_money_goes')} h3`).getAttribute('data-cms-key'), 'accountability.documents.category_where_the_money_goes');
    assert.equal(words(section.querySelector(`#${kindId('where_the_money_goes')} h3`)), 'budgets and spending summaries');
    assert.equal(words(section.querySelector(`#${kindId('governance')} h3`)), 'governance documents');
    // In the admin, the kinds keep their names.
    assert.equal(DOCUMENT_SECTIONS.find((s) => s.category === 'where_the_money_goes').text, 'Where the money goes');
    assert.equal(DOCUMENT_SECTIONS.find((s) => s.category === 'governance').text, 'Governance');
  });

  test('headings nest under the section’s h2, ids are unique, landmarks are labelled and every jump link lands', async () => {
    for (const fields of [
      { title: 'Annual report 2025', category: 'annual_report', periodYear: '2025' },
      { title: 'Annual report 2024', category: 'annual_report', periodYear: '2024' },
      { title: 'Statements 2025', category: 'financial_statement', periodYear: '2025' },
      { title: 'Registration', category: 'legal' },
      { title: 'A policy', category: 'policy' },
    ]) {
      await publish(await add(fields));
    }
    const { doc, main, section } = await accountability();

    // The whole page's outline never skips a level going down.
    const levels = main.querySelectorAll('h1, h2, h3, h4, h5, h6').map((h) => Number(h.tagName[1]));
    assert.equal(levels[0], 1);
    levels.forEach((n, i) => i && assert.ok(n <= levels[i - 1] + 1, `h${levels[i - 1]} then h${n}`));
    // Inside the section: one h2, then h3s and h4s only; an h4 only under a yearly kind's h3.
    const inSection = section.querySelectorAll('h2, h3, h4, h5, h6').map((h) => h.tagName.toLowerCase());
    assert.equal(inSection[0], 'h2');
    assert.equal(inSection.filter((t) => t === 'h2').length, 1);
    assert.ok(inSection.slice(1).every((t) => t === 'h3' || t === 'h4'));
    for (const h4 of section.querySelectorAll('h4')) assert.ok(h4.closest('.reports-section'), 'a year heading sits in a kind');

    // Ids: unique on the whole page (a <template>'s content is inert until cloned, so the
    // footer's share dialogs may repeat theirs there).
    const ids = doc.querySelectorAll('[id]').filter((el) => !el.closest('template')).map((el) => el.id);
    assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], 'no id twice');

    // Landmarks: the section is a region named by its h2; the jump list is a nav named by
    // its heading; the kinds are not landmarks of their own.
    assert.equal(section.getAttribute('aria-labelledby'), section.querySelector('h2').id);
    const nav = section.querySelector('nav');
    assert.ok(doc.getElementById(nav.getAttribute('aria-labelledby')), 'the nav’s name exists');
    assert.equal(section.querySelectorAll('section[aria-labelledby], section[aria-label]').length, 0);
    // Every list names its heading; every jump link and aria-labelledby points at an id here.
    for (const el of section.querySelectorAll('[aria-labelledby]')) {
      assert.ok(doc.getElementById(el.getAttribute('aria-labelledby')), `${el.tagName} ${el.getAttribute('aria-labelledby')}`);
    }
    for (const a of nav.querySelectorAll('a')) {
      const target = doc.getElementById(a.getAttribute('href').slice(1));
      assert.ok(target && target.closest(`#${SECTION_ID}`), a.getAttribute('href'));
      assert.equal(target.getAttribute('tabindex'), '-1', 'the kind takes focus when its link is followed');
    }
  });
});

// ---------------------------------------------------------------------------------
describe('the Website editor edits the documents from Accountability', () => {
  test('no separate page in the list; the reports.* words are Accountability’s; old ?page=reports links land there', async () => {
    const views = await websiteViews();
    assert.equal(views.find((v) => v.id === 'reports' || v.path === '/about/reports'), undefined);
    assert.equal(views.find((v) => v.id === 'accountability').path, '/about/accountability');
    assert.deepEqual(registryCoverage(), []);
    assert.deepEqual(REGISTRY.filter((b) => b.page === 'Reports and documents').map((b) => b.key), [], 'no registry page of its own');
    const kept = ['reports.updated', 'reports.latest.heading', 'reports.jump.heading', 'reports.item.file', 'reports.item.date', 'reports.request.heading', 'reports.request.body',
      ...DOCUMENT_SECTIONS.flatMap((s) => [`accountability.documents.category_${s.category}`, `reports.section.${s.category}.intro`])];
    for (const key of kept) {
      assert.equal(REGISTRY_BY_KEY.get(key)?.page, 'Accountability', key);
      assert.equal(await adminHrefForBlock(key), '/admin/website?page=accountability', key);
    }
    const old = await request.get('/admin/website?page=reports').set('Cookie', people.viewer.cookie).expect(301);
    assert.equal(old.headers.location, '/admin/website?page=accountability');
    const panel = await request.get(`/api/admin/content/section?page=Accountability&section=${encodeURIComponent('Reports and documents')}`).set('Cookie', people.viewer.cookie).expect(200);
    const keys = panel.body.blocks.map((b) => b.key);
    for (const key of ['accountability.documents.heading', 'reports.updated', 'reports.item.file']) assert.ok(keys.includes(key), key);
  });

  test('a reports.* block is edited in place on Accountability and published from there', async () => {
    await publish(await add({ title: 'A policy', category: 'policy' }));
    const key = 'reports.request.heading';
    const words = `Ask us for any document ${process.pid}`;
    await api(people.editor, 'put', `/api/admin/content/blocks/${encodeURIComponent(key)}`).send({ textValue: words }).expect(200);

    const edit = await accountability('?edit=1', people.editor);
    const el = edit.section.querySelector(`[data-cms-key="${key}"]`);
    assert.ok(el.text.includes(words), 'the draft shows in the editor’s frame');
    assert.ok(el.hasAttribute('data-cms-draft'));
    assert.equal(el.getAttribute('data-cms-part'), `block:${key}`);
    assert.equal(el.getAttribute('data-cms-part-section'), 'Accountability|Asking for a document');
    assert.ok(!(await accountability()).section.text.includes(words), 'visitors still see the published words');

    const summary = await api(people.editor, 'post', '/api/admin/content/publish').send({ keys: [key], dryRun: true }).expect(200);
    assert.deepEqual(summary.body.pages, ['Accountability']);
    await api(people.editor, 'post', '/api/admin/content/publish').send({ keys: [key] }).expect(200);
    assert.equal((await accountability()).section.querySelector(`[data-cms-key="${key}"]`).text.trim(), words, 'published on Accountability');
  });

  test('documents are found on Accountability in edit mode, the unpublished ones marked; visitors and Preview never see those', async () => {
    const shown = await add({ title: 'Published policy', category: 'policy' });
    await publish(shown);
    const draft = await add({ title: 'Draft governance paper', category: 'governance' });

    const edit = await accountability('?edit=1', people.editor);
    const row = edit.section.querySelector(`[data-cms-source="document:${draft.id}"]`);
    assert.ok(row, 'the unpublished document is listed for the editor');
    assert.match(row.querySelector('.cms-badge--hidden').text, /Not on the website/);
    assert.equal(edit.section.querySelector(`[data-cms-source="document:${shown.id}"] .cms-badge--hidden`), null, 'a published one is not marked');
    // The words inside a document are the section's blocks, edited in place.
    const file = edit.section.querySelector(`[data-cms-source="document:${shown.id}"] [data-cms-key="reports.item.file"]`);
    assert.equal(file.getAttribute('data-cms-part-section'), 'Accountability|Reports and documents');

    assert.ok(!(await accountability()).section.text.includes(draft.title), 'a visitor never sees it');
    assert.ok(!(await accountability('?edit=1')).section.text.includes(draft.title), 'nor a visitor who adds ?edit=1');
    assert.ok(!(await accountability('?preview=1', people.editor)).section.text.includes(draft.title), 'nor Preview');

    // Only unpublished documents: visitors get the empty sentence; the editor gets it too,
    // with the unpublished ones under it so they can be found.
    await api(people.admin, 'post', `/api/admin/documents/${shown.id}/unpublish`).send({}).expect(200);
    const onlyDrafts = await accountability('?edit=1', people.editor);
    assert.ok(onlyDrafts.section.querySelector('[data-cms-key="accountability.documents.empty_note"]'));
    assert.ok(onlyDrafts.section.querySelector(`[data-cms-source="document:${draft.id}"] .cms-badge--hidden`));
    const visitor = await accountability();
    assert.ok(visitor.section.querySelector('[data-cms-key="accountability.documents.empty_note"]'));
    assert.equal(visitor.section.querySelectorAll('[data-cms-source^="document:"]').length, 0);
  });
});
