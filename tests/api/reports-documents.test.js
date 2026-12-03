// Reports and documents (final polish R-DOCS, Julian's item 34): the admin screen
// Website → Reports & documents (no JavaScript needed), the JSON API's new fields and
// Move, the PDF checks on upload and at publish, how the PDFs are served, and the public
// list, which since DECISIONS §152 (Julian, 2026-12-03) is Accountability's Reports and
// documents section (#reports-and-documents; /about/reports answers 301 there). Accept
// items 2-9 of NOTES/R-DOCS.md §2 (item 1, the migration, is
// final-polish-migration.test.js; item 10 is tests/e2e/reports-documents.spec.js), with
// items 7 and 8 moved to Accountability; accountability-documents.test.js pins the move
// itself (the redirect, the menus, headings and ids, the editor). PDFs are built by
// tests/helpers/pdf-fixtures.js.
//
// Set-up: one app and database for the file; the CMS registry is synced first so the
// page keys exist. Four ready sessions (admin, editor, viewer, field) come from
// signedInCookie. Documents are added three ways, as in real life: the JSON API
// (multipart, CSRF in the header), the no-script screen form (multipart, CSRF in the
// action address) and rows written straight to the tables (to stand for older rows or
// a script that skipped the checks). Every PDF is built in memory by pdf-fixtures.js.
// The groups follow the acceptance items: refused uploads leave nothing behind;
// field rules; role guards and CSRF; how a PDF is served; Move up and down; the public
// list on Accountability; every other way a PDF can reach a published document; the
// featured annual report and the old page's address; old addresses, Activity and the
// editor panel.

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';
import { activePdfs, cleanPdf, encryptedPdf, inflatingPdf, tinyPng, unreadablePdfs } from '../helpers/pdf-fixtures.js';

const { request, db } = await createTestApp();
const cms = await import('../../src/services/cms.js');
const media = await import('../../src/services/media.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');
const { LEGACY_REDIRECTS } = await import('../../src/admin/redirects.js');

// A ready staff session with its CSRF token.
async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, roles, cookie, csrf: res.body.csrfToken };
}
const people = {};
const api = (who, method, url) => request[method](url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf);
/** The no-script form: multipart, with the CSRF token in the action address. */
const form = (who, url) => request.post(`${url}?_csrf=${encodeURIComponent(who.csrf)}`).set('Cookie', who.cookie);
const post = (who, url, fields = {}) => request.post(url).set('Cookie', who.cookie).type('form').send({ _csrf: who.csrf, ...fields });
const html = (res) => parse(res.text);

// Rows in the two tables an upload writes. A refused upload must leave both counts
// exactly as they were: no orphan PDF in media and no half-made document.
const counts = async () => ({
  documents: Number((await db('public_documents').count({ n: '*' }))[0].n),
  pdfs: Number((await db('media').where({ kind: 'document' }).count({ n: '*' }))[0].n),
});

// Flips the example-data switch and clears both caches, because the settings and
// CMS caches would otherwise keep the old value for the rest of the file.
async function setShowExamples(on) {
  await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(on) });
  clearSettingsCache();
  cms.clearCache();
}

/** Add a document through the API (unpublished); returns it. */
async function add(fields, file = cleanPdf(), who = people.admin) {
  let r = api(who, 'post', '/api/admin/documents');
  for (const [k, v] of Object.entries(fields)) r = r.field(k, String(v));
  if (file) r = r.attach('file', file, { filename: 'doc.pdf', contentType: 'application/pdf' });
  const res = await r;
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.document;
}
const publish = (doc, who = people.admin) => api(who, 'post', `/api/admin/documents/${doc.id}/publish`).send({}).expect(200);

/** A stored PDF written straight to the database (as an older row or a script would). */
async function storedPdf(bytes, { isExample = false } = {}) {
  const [m] = await db('media')
    .insert({ kind: 'document', mime_type: 'application/pdf', byte_size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), review_status: 'approved', people_in_photo: 'none', is_example: isExample })
    .returning('id');
  await db('media_blobs').insert({ media_id: m.id, data: bytes });
  return m.id;
}

async function clearDocuments() {
  await db('public_documents').del();
  cms.clearCache();
}

// Fetches a public page (anonymously unless a cookie is given) after clearing the
// CMS cache, so the page reflects the rows the test just wrote. `main` is the page's
// <main>; on Accountability the documents are in its #reports-and-documents section.
const publicPage = async (path = '/about/accountability', cookie) => {
  cms.clearCache();
  let r = request.get(path);
  if (cookie) r = r.set('Cookie', cookie);
  const res = await r.expect(200);
  return { res, doc: html(res), main: html(res).querySelector('main') };
};

before(async () => {
  await cms.syncRegistry();
  people.admin = await session(['admin']);
  people.editor = await session(['editor']);
  people.viewer = await session(['viewer']);
  people.field = await session(['field']);
});

// ---------------------------------------------------------------------------------
describe('Accept 2: uploads that are refused leave nothing behind', () => {
  const fields = { title: 'Refused', category: 'policy' };
  const refusals = [
    ['a PNG renamed .pdf', () => tinyPng(), 422, 'wrong_type'],
    ['/JS in a plain dictionary', activePdfs.js, 422, 'pdf_active_content'],
    ['/JavaScript inside a Flate object stream', activePdfs.javascriptInObjectStream, 422, 'pdf_active_content'],
    ['/J#61vaScript', activePdfs.escapedJavaScript, 422, 'pdf_active_content'],
    ['/Launch', activePdfs.launch, 422, 'pdf_active_content'],
    ['/EmbeddedFile', activePdfs.embeddedFile, 422, 'pdf_active_content'],
    // Review of 2026-12-02: object-stream shapes that once slipped past the check.
    ['an object stream with a key containing "obj"', activePdfs.objStreamKeyWithObj, 422, 'pdf_active_content'],
    ['an object stream with the string "(obj)"', activePdfs.objStreamStringObj, 422, 'pdf_active_content'],
    ['an object stream whose dictionary is padded past 2 kB', activePdfs.objStreamPadded, 422, 'pdf_active_content'],
    ['an object stream padded with 2,100 spaces', activePdfs.objStreamSpaces, 422, 'pdf_active_content'],
    ['an object stream with a PNG predictor', activePdfs.objStreamPredictor, 422, 'pdf_active_content'],
    ['"stream", a space, then the line break', activePdfs.objStreamSpaceBeforeEol, 422, 'pdf_active_content'],
    ['an object stream marked /Subtype /Image', activePdfs.objStreamCalledImage, 422, 'pdf_active_content'],
    ['an object stream after a "stream" inside a string', activePdfs.objStreamAfterFakeStream, 422, 'pdf_active_content'],
    ['an object stream with another filter', unreadablePdfs.objStreamHexFilter, 422, 'pdf_unreadable'],
    ['an /Encrypt trailer', encryptedPdf, 422, 'pdf_encrypted'],
    ['a stream that inflates past the budget', () => inflatingPdf(64 * 1024 * 1024), 422, 'pdf_unreadable'],
  ];
  // One test per hostile shape, each proving the same three things: the refusal code,
  // the field it names (so the form can show the error beside the file input), and
  // that nothing was stored.
  for (const [name, make, status, code] of refusals) {
    test(`API: ${name} → ${status} ${code}`, async () => {
      const before = await counts();
      const res = await api(people.admin, 'post', '/api/admin/documents').field('title', fields.title).field('category', fields.category).attach('file', make(), { filename: 'x.pdf', contentType: 'application/pdf' });
      assert.equal(res.status, status, JSON.stringify(res.body));
      assert.equal(res.body.error.code, code);
      assert.equal(res.body.error.details?.field, 'file');
      assert.deepEqual(await counts(), before, 'no public_documents or media row');
    });
  }

  // The upload limit is 10 MB exactly; one byte more is refused before any check runs.
  test('API: 10 MB + 1 byte → 413, nothing stored', async () => {
    const before = await counts();
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024 + 1 - 9, 0x20)]);
    assert.equal(big.length, 10 * 1024 * 1024 + 1);
    await api(people.admin, 'post', '/api/admin/documents').field('title', 'Too big').field('category', 'policy').attach('file', big, { filename: 'big.pdf', contentType: 'application/pdf' }).expect(413);
    assert.deepEqual(await counts(), before);
  });

  test('the screen: a refused upload re-draws the form with its error, focus on the summary, and asks for the PDF again', async () => {
    const before = await counts();
    const res = await form(people.admin, '/admin/website/documents').field('title', 'Has a script').field('category', 'policy').attach('file', activePdfs.launch(), { filename: 'x.pdf', contentType: 'application/pdf' }).expect(422);
    const page = html(res);
    const summary = page.querySelector('[data-form-errors]');
    assert.ok(summary.hasAttribute('autofocus'), 'the summary takes focus without JavaScript');
    assert.equal(summary.querySelector('a').getAttribute('href'), '#doc-file');
    assert.match(page.querySelector('#doc-file-error').text, /scripts[\s\S]*Choose the PDF again/);
    assert.match(page.querySelector('#doc-file').getAttribute('aria-describedby'), /doc-file-error/);
    assert.equal(page.querySelector('#doc-title').getAttribute('value'), 'Has a script', 'typed values come back');
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024, 0x20)]);
    const tooBig = await form(people.admin, '/admin/website/documents').field('title', 'Too big').field('category', 'policy').attach('file', big, { filename: 'big.pdf', contentType: 'application/pdf' }).expect(413);
    assert.match(html(tooBig).querySelector('#doc-file-error').text, /too large[\s\S]*again/i);
    assert.deepEqual(await counts(), before);
  });

  test('a clean PDF with /OpenAction and /URI is accepted; an untagged one is accepted with the note', async () => {
    const tagged = await add({ title: 'Clean and tagged', category: 'policy' }, cleanPdf({ openAction: true, uri: true }));
    assert.equal(tagged.untaggedPdf, false);
    const untagged = await add({ title: 'Clean, untagged', category: 'policy' }, cleanPdf({ tagged: false, openAction: true, uri: true }));
    assert.equal(untagged.untaggedPdf, true);
    // The screen says so in its flash.
    const res = await form(people.admin, '/admin/website/documents').field('title', 'Untagged by form').field('category', 'policy').attach('file', cleanPdf({ tagged: false }), { filename: 'u.pdf', contentType: 'application/pdf' }).expect(303);
    const list = await request.get(res.headers.location.split('#')[0]).set('Cookie', people.admin.cookie).expect(200);
    assert.match(list.text, /no tags, so screen readers may read it poorly/);
  });
});

// ---------------------------------------------------------------------------------
describe('Accept 3: fields', () => {
  // The newest year the upload check allows, taken from the same function: the staff
  // clock's year + 1, which differs from the UTC year for some hours around New Year.
  const next = media.documentYearMax();
  test('the year is required for a yearly section and not for a standing one', async () => {
    const res = await api(people.admin, 'post', '/api/admin/documents').field('title', 'No year').field('category', 'annual_report').attach('file', cleanPdf(), { filename: 'a.pdf', contentType: 'application/pdf' }).expect(400);
    assert.deepEqual(res.body.error.details.fields.map((f) => f.path), ['periodYear']);
    for (const category of ['financial_statement', 'where_the_money_goes', 'donor_report']) {
      const r = await api(people.admin, 'post', '/api/admin/documents').field('title', 'No year').field('category', category).attach('file', cleanPdf(), { filename: 'a.pdf', contentType: 'application/pdf' }).expect(400);
      assert.equal(r.body.error.details.fields[0].path, 'periodYear', category);
    }
    for (const category of ['legal', 'governance', 'policy']) await add({ title: `Standing ${category}`, category });
  });

  test('bounds and lengths hold, and a blank value is stored as null', async () => {
    const bad = [
      [{ periodYear: '1999' }, 'periodYear'],
      [{ periodYear: String(next + 1) }, 'periodYear'],
      [{ periodYear: '20x6' }, 'periodYear'],
      [{ documentDate: '2026-02-30' }, 'documentDate'],
      [{ documentDate: '1999-12-31' }, 'documentDate'],
      [{ description: 'd'.repeat(301) }, 'description'],
      [{ periodLabel: 'p'.repeat(61) }, 'periodLabel'],
      [{ title: 't'.repeat(201) }, 'title'],
      [{ category: 'brochure' }, 'category'],
    ];
    for (const [change, path] of bad) {
      let r = api(people.admin, 'post', '/api/admin/documents');
      for (const [k, v] of Object.entries({ title: 'Bounds', category: 'annual_report', periodYear: '2026', ...change })) r = r.field(k, v);
      const res = await r.attach('file', cleanPdf(), { filename: 'a.pdf', contentType: 'application/pdf' });
      assert.equal(res.status, 400, `${JSON.stringify(change)} → ${res.status}`);
      assert.equal(res.body.error.details.fields[0].path, path, JSON.stringify(change));
    }
    const ok = await add({ title: 'Edges', category: 'annual_report', periodYear: String(next), documentDate: '2000-01-01', description: 'd'.repeat(300), periodLabel: 'p'.repeat(60) });
    assert.equal(ok.periodYear, next);
    const blank = await add({ title: '  Blanks  ', category: 'annual_report', periodYear: ' 2025 ', documentDate: '', description: '   ', periodLabel: '' });
    const row = await db('public_documents').where({ id: blank.id }).first();
    assert.deepEqual([row.title, row.period_year, row.document_date, row.description, row.period_label, row.sort_order], ['Blanks', 2025, null, null, null, 0]);
    // A description is one plain line.
    const line = await add({ title: 'One line', category: 'policy', description: 'Audited by\nA. Firm\t<b>x</b>' });
    assert.equal(line.description, 'Audited by A. Firm <b>x</b>');
  });

  test('the form lists every problem at once, each linked to its field and joined to it', async () => {
    const res = await form(people.admin, '/admin/website/documents').field('title', '').field('category', 'annual_report').field('description', 'd'.repeat(301)).expect(422);
    const page = html(res);
    assert.deepEqual(page.querySelectorAll('#doc-errors a').map((a) => a.getAttribute('href')), ['#doc-file', '#doc-title', '#doc-year', '#doc-description']);
    for (const [id, err] of [['doc-title', 'doc-title-error'], ['doc-year', 'doc-year-error'], ['doc-description', 'doc-description-error'], ['doc-file', 'doc-file-error']]) {
      assert.equal(page.querySelector(`#${id}`).getAttribute('aria-invalid'), 'true', id);
      assert.ok(page.querySelector(`#${id}`).getAttribute('aria-describedby').split(' ').includes(err), id);
      assert.ok(page.querySelector(`#${err}`), err);
    }
    assert.ok(page.querySelector('#doc-category-annual_report').hasAttribute('checked'), 'the choice comes back');
  });

  test('a PATCH keeps what it leaves out and clears what it empties', async () => {
    const doc = await add({ title: 'Patch me', category: 'donor_report', periodYear: '2026', periodLabel: 'Q1 2026', description: 'First quarter' });
    let res = await api(people.admin, 'patch', `/api/admin/documents/${doc.id}`).field('title', 'Patched').field('category', 'donor_report').expect(200);
    assert.deepEqual([res.body.document.title, res.body.document.periodLabel, res.body.document.description, res.body.document.periodYear], ['Patched', 'Q1 2026', 'First quarter', 2026]);
    res = await api(people.admin, 'patch', `/api/admin/documents/${doc.id}`).field('title', 'Patched').field('category', 'donor_report').field('description', '').field('periodLabel', '').expect(200);
    assert.deepEqual([res.body.document.periodLabel, res.body.document.description], [null, null]);
    await api(people.admin, 'patch', `/api/admin/documents/${doc.id}`).field('title', 'Patched').field('category', 'donor_report').field('periodYear', '').expect(400);
  });
});

// ---------------------------------------------------------------------------------
// Who may do what on Reports & documents: the Website editor does everything on the
// screen, View only sees read-only forms, a field account and a visitor are kept out,
// CSRF is required, and changing what is live needs website.publish.
describe('Accept 4: guards', () => {
  test('the Website editor can list, add, edit, move, publish and delete on the screen', async () => {
    const who = people.editor;
    const list = await request.get('/admin/website/documents').set('Cookie', who.cookie).expect(200);
    assert.ok(html(list).querySelector('a[data-doc-new][href="/admin/website/documents/new"]'));
    await request.get('/admin/website/documents/new').set('Cookie', who.cookie).expect(200);
    const added = [];
    for (const title of ['Editor A', 'Editor B']) {
      const res = await form(who, '/admin/website/documents').field('title', title).field('category', 'governance').attach('file', cleanPdf(), { filename: 'g.pdf', contentType: 'application/pdf' }).expect(303);
      const id = Number(/#doc-(\d+)$/.exec(res.headers.location)[1]);
      added.push(id);
    }
    await request.get(`/admin/website/documents/${added[0]}/edit`).set('Cookie', who.cookie).expect(200);
    await form(who, `/admin/website/documents/${added[0]}`).field('title', 'Editor A, renamed').field('category', 'governance').field('description', 'Changed').expect(303);
    assert.equal((await db('public_documents').where({ id: added[0] }).first()).title, 'Editor A, renamed');
    const moved = await post(who, `/admin/website/documents/${added[0]}/move`, { direction: 'down' }).expect(303);
    assert.equal(moved.headers.location, `/admin/website/documents?focus=down#doc-${added[0]}`);
    await post(who, `/admin/website/documents/${added[0]}/publish`).expect(303);
    assert.equal((await db('public_documents').where({ id: added[0] }).first()).is_published, true);
    await post(who, `/admin/website/documents/${added[0]}/unpublish`).expect(303);
    await post(who, `/admin/website/documents/${added[1]}/delete`).expect(303);
    assert.equal(await db('public_documents').where({ id: added[1] }).first(), undefined);
    for (const action of ['document.create', 'document.update', 'document.reorder', 'document.publish', 'document.unpublish']) {
      assert.ok(await db('audit_log').where({ action, entity_id: String(added[0]) }).first('id'), action);
    }
    assert.ok(await db('audit_log').where({ action: 'document.delete', entity_id: String(added[1]) }).first('id'));
  });

  test('View only gets 200 on every GET (the forms read-only) and 403 on every POST; the list has no buttons for them', async () => {
    const doc = await add({ title: 'Viewer target', category: 'policy' });
    const list = await request.get('/admin/website/documents').set('Cookie', people.viewer.cookie).expect(200);
    const row = html(list).querySelector(`#doc-${doc.id}`);
    assert.ok(row, 'the document is listed');
    assert.equal(row.querySelectorAll('button, form').length, 0, 'read-only');
    await request.get(`/admin/website/documents/${doc.id}`).set('Cookie', people.viewer.cookie).expect(303);
    for (const path of ['/admin/website/documents/new', `/admin/website/documents/${doc.id}/edit`]) {
      const page = html(await request.get(path).set('Cookie', people.viewer.cookie).expect(200));
      assert.ok(page.querySelector('[data-doc-readonly]'), `${path}: says it is read-only`);
      const controls = page.querySelectorAll('[data-doc-form] input, [data-doc-form] select');
      assert.ok(controls.length >= 5);
      assert.ok(controls.every((c) => c.hasAttribute('disabled')), `${path}: every control disabled`);
      assert.equal(page.querySelectorAll('[data-doc-form] button[type="submit"]').length, 0, `${path}: nothing to send`);
    }
    // An editor's form is not read-only.
    const editorForm = html(await request.get(`/admin/website/documents/${doc.id}/edit`).set('Cookie', people.editor.cookie).expect(200));
    assert.equal(editorForm.querySelector('[data-doc-readonly]'), null);
    assert.ok(editorForm.querySelector('[data-doc-form] button[type="submit"]'));
    await form(people.viewer, '/admin/website/documents').field('title', 'x').field('category', 'policy').attach('file', cleanPdf(), { filename: 'x.pdf', contentType: 'application/pdf' }).expect(403);
    await form(people.viewer, `/admin/website/documents/${doc.id}`).field('title', 'x').field('category', 'policy').expect(403);
    for (const action of ['publish', 'unpublish', 'move', 'delete']) await post(people.viewer, `/admin/website/documents/${doc.id}/${action}`, { direction: 'up' }).expect(403);
    await api(people.viewer, 'post', `/api/admin/documents/${doc.id}/move`).send({ direction: 'up' }).expect(403);
  });

  test('a field account gets 403 and a visitor is sent to sign in', async () => {
    for (const path of ['/admin/website/documents', '/admin/website/documents/new']) {
      await request.get(path).set('Cookie', people.field.cookie).expect(403);
      const visitor = await request.get(path).expect(303);
      assert.match(visitor.headers.location, /^\/login/);
    }
    await post(people.field, '/admin/website/documents/1/delete').expect(403);
  });

  test('a POST without the CSRF token is refused', async () => {
    const doc = await add({ title: 'CSRF target', category: 'policy' });
    await request.post(`/admin/website/documents/${doc.id}/delete`).set('Cookie', people.admin.cookie).type('form').send({}).expect(403);
    await request.post('/admin/website/documents').set('Cookie', people.admin.cookie).field('title', 'x').field('category', 'policy').expect(403);
    assert.ok(await db('public_documents').where({ id: doc.id }).first());
  });

  test('without website.publish: a change to a published document, or a move in its group, is 403 approval_required', async () => {
    const doc = await add({ title: 'Live one', category: 'policy' });
    const other = await add({ title: 'Not live', category: 'policy' });
    await publish(doc);
    const noPublish = { id: people.field.id, roles: ['field'] };
    await assert.rejects(media.updateDocument(doc.id, { title: 'Changed', category: 'policy' }, { user: noPublish }), (e) => e.status === 403 && e.code === 'approval_required');
    await assert.rejects(media.moveDocument(other.id, 'up', { user: noPublish }), (e) => e.status === 403 && e.code === 'approval_required');
    await assert.rejects(media.publishDocument(other.id, { user: noPublish }), (e) => e.status === 403 && e.code === 'approval_required');
    assert.equal((await db('public_documents').where({ id: doc.id }).first()).title, 'Live one');
  });
});

// ---------------------------------------------------------------------------------
describe('Accept 5: serving', () => {
  // How /media/:id serves a document PDF. Unpublished: hidden from visitors (404) and
  // private, no-store for staff. Published: a download (attachment) with nosniff and a
  // sandboxing CSP, so a PDF can never run as a page on the site's origin, cached for 5
  // minutes and without a cookie so a shared cache may keep it. Unpublishing hides it
  // at once.
  test('unpublished: 404 to visitors, private to staff; published: an attachment, sandboxed, cached 5 min, no cookie; taken off: 404 at once', async () => {
    const doc = await add({ title: 'Served', category: 'policy' });
    await request.get(`/media/${doc.mediaId}`).expect(404);
    const staff = await request.get(`/media/${doc.mediaId}`).set('Cookie', people.admin.cookie).expect(200);
    assert.match(staff.headers['cache-control'], /private/);
    assert.match(staff.headers['cache-control'], /no-store/);
    await publish(doc);
    const res = await request.get(`/media/${doc.mediaId}`).expect(200);
    assert.equal(res.headers['content-disposition'], 'attachment; filename="srca-served.pdf"');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(res.headers['content-security-policy'], /default-src 'none'/);
    assert.match(res.headers['content-security-policy'], /sandbox/);
    assert.equal(res.headers['cache-control'], 'public, max-age=300');
    assert.equal(res.headers['set-cookie'], undefined);
    await api(people.admin, 'post', `/api/admin/documents/${doc.id}/unpublish`).send({}).expect(200);
    await request.get(`/media/${doc.mediaId}`).expect(404);
  });

  // The download name is built from the title, so it is the place a header injection
  // would happen: the CR LF and quotes in the title must not reach the header.
  test('a published report downloads as srca-<title>-<year>.pdf: ASCII only, quoted, no header injection; still an attachment with nosniff (final review)', async () => {
    const doc = await add({ title: 'Annual Report — Ŝolomon "Islands"\r\nX-Evil: 1', category: 'annual_report', periodYear: '2025' });
    await publish(doc);
    const res = await request.get(`/media/${doc.mediaId}`).expect(200);
    assert.equal(res.headers['content-disposition'], 'attachment; filename="srca-annual-report-solomon-islands-x-evil-1-2025.pdf"');
    assert.equal(res.headers['x-evil'], undefined);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    // A year already in the title is not added twice.
    const ar = await add({ title: 'Annual report 2024', category: 'annual_report', periodYear: '2024' });
    await publish(ar);
    assert.equal((await request.get(`/media/${ar.mediaId}`).expect(200)).headers['content-disposition'], 'attachment; filename="srca-annual-report-2024.pdf"');
    // An unpublished row's title is never named to the public (404), only to staff.
    const draft = await add({ title: 'Draft budget', category: 'policy' });
    await request.get(`/media/${draft.mediaId}`).expect(404);
    const staff = await request.get(`/media/${draft.mediaId}`).set('Cookie', people.admin.cookie).expect(200);
    assert.equal(staff.headers['content-disposition'], 'attachment; filename="srca-draft-budget.pdf"');
  });

  // The check runs again at publish on the stored bytes, so a row that skipped the
  // upload check (a script, an older import) still cannot go live.
  test('publish checks the stored bytes again: a row written straight to the database with a script cannot be published', async () => {
    const mediaId = await storedPdf(activePdfs.launch());
    const [row] = await db('public_documents').insert({ title: 'Inserted with a script', category: 'policy', media_id: mediaId }).returning('id');
    const res = await api(people.admin, 'post', `/api/admin/documents/${row.id}/publish`).send({}).expect(422);
    assert.equal(res.body.error.code, 'pdf_active_content');
    assert.equal((await db('public_documents').where({ id: row.id }).first()).is_published, false);
    // The screen shows the refusal as a flash on the list.
    const screen = await post(people.admin, `/admin/website/documents/${row.id}/publish`).expect(303);
    const list = await request.get(screen.headers.location.split('#')[0]).set('Cookie', people.admin.cookie).expect(200);
    assert.match(list.text, /parts that run or open other files/);
    // A library PDF chosen by id is checked when it is chosen (below, the review's
    // library tests) and again at publish, here on a row written straight to the table.
    const [chosen] = await db('public_documents').insert({ title: 'Chosen by id', category: 'policy', media_id: await storedPdf(encryptedPdf()) }).returning('id');
    const enc = await api(people.admin, 'post', `/api/admin/documents/${chosen.id}/publish`).send({}).expect(422);
    assert.equal(enc.body.error.code, 'pdf_encrypted');
  });
});

// ---------------------------------------------------------------------------------
// Sort order is per group (one section and one year). Moving renumbers only that
// group 1..n and never moves a document into another year or section.
describe('Accept 6: Move up and Move down', () => {
  beforeEach(clearDocuments);

  test('renumbers only its group, is a no-op at the ends, never crosses a year or a section, and is audited', async () => {
    const a = await add({ title: 'FS 2025 A', category: 'financial_statement', periodYear: '2025', documentDate: '2025-03-01' });
    const b = await add({ title: 'FS 2025 B', category: 'financial_statement', periodYear: '2025', documentDate: '2025-06-01' });
    const c = await add({ title: 'FS 2025 C', category: 'financial_statement', periodYear: '2025', documentDate: '2025-09-01' });
    const y24 = await add({ title: 'FS 2024', category: 'financial_statement', periodYear: '2024' });
    const other = await add({ title: 'AR 2025', category: 'annual_report', periodYear: '2025' });
    const order = async () => (await media.listDocuments()).filter((d) => d.category === 'financial_statement').map((d) => d.title);
    // Newest year first; inside a year, newest date first while nothing was moved.
    assert.deepEqual(await order(), ['FS 2025 C', 'FS 2025 B', 'FS 2025 A', 'FS 2024']);

    const res = await api(people.admin, 'post', `/api/admin/documents/${a.id}/move`).send({ direction: 'up' }).expect(200);
    assert.equal(res.body.moved, true);
    assert.deepEqual(await order(), ['FS 2025 C', 'FS 2025 A', 'FS 2025 B', 'FS 2024']);
    const rows = await db('public_documents').whereIn('id', [a.id, b.id, c.id, y24.id, other.id]).select('id', 'sort_order');
    const so = Object.fromEntries(rows.map((r) => [r.id, r.sort_order]));
    assert.deepEqual([so[c.id], so[a.id], so[b.id]], [1, 2, 3], 'the group renumbered 1..n');
    assert.deepEqual([so[y24.id], so[other.id]], [0, 0], 'other years and sections untouched');

    // The ends: no-ops, and they never cross into 2024 or another section.
    assert.equal((await api(people.admin, 'post', `/api/admin/documents/${c.id}/move`).send({ direction: 'up' }).expect(200)).body.moved, false);
    assert.equal((await api(people.admin, 'post', `/api/admin/documents/${b.id}/move`).send({ direction: 'down' }).expect(200)).body.moved, false);
    assert.equal((await api(people.admin, 'post', `/api/admin/documents/${y24.id}/move`).send({ direction: 'up' }).expect(200)).body.moved, false);
    assert.deepEqual(await order(), ['FS 2025 C', 'FS 2025 A', 'FS 2025 B', 'FS 2024']);
    await api(people.admin, 'post', `/api/admin/documents/${a.id}/move`).send({ direction: 'sideways' }).expect(422);

    const audit = await db('audit_log').where({ action: 'document.reorder', entity_id: String(a.id) }).first('before', 'after');
    assert.equal(audit.before.position, 3);
    assert.equal(audit.after.position, 2);
    assert.deepEqual(audit.after.order, [c.id, a.id, b.id]);
    assert.equal(await db('audit_log').where({ action: 'document.reorder', entity_id: String(c.id) }).first('id'), undefined, 'a no-op writes nothing');

    // The list offers Move up/down only where a move is possible.
    const list = html(await request.get('/admin/website/documents').set('Cookie', people.admin.cookie).expect(200));
    assert.equal(list.querySelector(`#doc-${c.id} [data-doc-action="up"]`), null);
    assert.ok(list.querySelector(`#doc-${c.id} [data-doc-action="down"]`));
    assert.equal(list.querySelector(`#doc-${y24.id} [data-doc-action="up"]`), null);
    assert.equal(list.querySelector(`#doc-${y24.id} [data-doc-action="down"]`), null);
    for (const d of [a, b, c]) {
      for (const btn of list.querySelectorAll(`#doc-${d.id} button, #doc-${d.id} a.button`)) assert.match(btn.text, new RegExp(`: ${d.title}$`), 'each button names its document');
    }
  });

  test('a standing section is one group', async () => {
    const a = await add({ title: 'Policy 2020', category: 'policy', periodYear: '2020' });
    const b = await add({ title: 'Policy 2026', category: 'policy', periodYear: '2026' });
    const before = (await media.listDocuments()).map((d) => d.id);
    await api(people.admin, 'post', `/api/admin/documents/${before[1]}/move`).send({ direction: 'up' }).expect(200);
    const after = (await media.listDocuments()).map((d) => d.id);
    assert.deepEqual(after, [before[1], before[0]]);
    assert.deepEqual(new Set(after), new Set([a.id, b.id]));
  });
});

// ---------------------------------------------------------------------------------
// The public list reads only published rows. Each test starts with no documents and
// example data shown. Since DECISIONS §152 the list is Accountability's section, so the
// kinds are h3 (ids documents-<kind>) and the years h4.
describe('Accept 7: the public list, in Accountability’s Reports and documents section', () => {
  beforeEach(async () => {
    await clearDocuments();
    await setShowExamples(true);
  });

  test('sections in a fixed order, empty ones and their jump links absent; years newest first; order inside a year; standing sections flat', async () => {
    const docs = {};
    const mk = async (key, fields) => {
      docs[key] = await add(fields);
      await publish(docs[key]);
    };
    await mk('policy', { title: 'Safeguarding policy', category: 'policy' });
    await mk('fs24', { title: 'Statements 2024', category: 'financial_statement', periodYear: '2024' });
    await mk('fs25a', { title: 'Statements 2025', category: 'financial_statement', periodYear: '2025', documentDate: '2025-07-01' });
    await mk('fs25b', { title: 'Audit report 2025', category: 'financial_statement', periodYear: '2025', documentDate: '2025-09-01' });
    await mk('ar', { title: 'Annual report 2025', category: 'annual_report', periodYear: '2025' });
    await mk('legal', { title: 'Certificate of registration', category: 'legal', periodYear: '2025' });
    const hidden = await add({ title: 'Never published', category: 'policy' });

    const { main, doc } = await publicPage();
    const sectionIds = main.querySelectorAll('.reports-section').map((s) => s.id);
    assert.deepEqual(sectionIds, ['documents-annual-report', 'documents-financial-statement', 'documents-legal', 'documents-policy']);
    assert.ok(main.querySelector('#reports-and-documents #documents-annual-report'), 'inside Accountability’s section');
    assert.deepEqual(main.querySelectorAll('.reports-jump a').map((a) => a.getAttribute('href')), sectionIds.map((id) => `#${id}`));
    assert.deepEqual(
      main.querySelectorAll('.reports-section h3').map((h) => h.getAttribute('data-cms-key')),
      ['annual_report', 'financial_statement', 'legal', 'policy'].map((k) => `accountability.documents.category_${k}`),
    );
    const fs = main.querySelector('#documents-financial-statement');
    assert.deepEqual(fs.querySelectorAll('h4').map((h) => h.text.trim()), ['2025', '2024']);
    assert.ok(fs.querySelectorAll('h4').every((h) => h.hasAttribute('data-cms-data')));
    const titles = (el) => el.querySelectorAll('.doc-item__title').map((t) => t.text);
    assert.deepEqual(titles(fs), ['Audit report 2025', 'Statements 2025', 'Statements 2024'], 'newest date first inside 2025');
    await api(people.admin, 'post', `/api/admin/documents/${docs.fs25a.id}/move`).send({ direction: 'up' }).expect(200);
    assert.deepEqual(titles((await publicPage()).main.querySelector('#documents-financial-statement')), ['Statements 2025', 'Audit report 2025', 'Statements 2024'], 'sort_order wins over the date');
    // Standing sections: one list, no year headings.
    const legal = main.querySelector('#documents-legal');
    assert.equal(legal.querySelectorAll('h4').length, 0);
    assert.equal(legal.querySelectorAll('ul').length, 1);
    // Never the unpublished one, and no script anywhere.
    assert.ok(!main.text.includes('Never published'));
    // No script of its own: only the site-wide scripts every public page loads (the menu,
    // and the footer's share buttons since web's R41).
    assert.deepEqual(doc.querySelectorAll('script[src]').map((s) => s.getAttribute('src').split('?')[0]).sort(), ['/js/site/nav.js', '/js/site/share.js'], 'no JavaScript of its own');
    assert.ok(doc.querySelector('link[rel="stylesheet"][href^="/css/reports.css"]'), 'the documents’ stylesheet');
    assert.ok(hidden);
  });

  test('each document: the link names "PDF" and the size, a Dated line (falling back to the publish day), the period or year, the description', async () => {
    const small = await add({ title: 'Small report', category: 'policy', description: 'Reviewed by the board', periodLabel: 'July 2025 to June 2026', documentDate: '2026-03-05' }, cleanPdf({ padTo: 870400 }));
    const large = await add({ title: 'Large report', category: 'governance' }, cleanPdf({ padTo: Math.round(1.2 * 1024 * 1024) + 300 }));
    await publish(small);
    await publish(large);
    const { main } = await publicPage();
    const item = (d) => main.querySelector(`[data-cms-source="document:${d.id}"]`);
    const linkName = (d) => item(d).querySelector('a').text.replace(/\s+/g, ' ').trim();
    assert.equal(linkName(small), 'Small report PDF, 850 KB');
    assert.equal(linkName(large), 'Large report PDF, 1.2 MB');
    assert.equal(item(small).querySelector('a').getAttribute('href'), `/media/${small.mediaId}`);
    assert.ok(!item(small).querySelector('a').hasAttribute('target'), 'the PDF downloads; no new tab');
    const time = item(small).querySelector('time');
    assert.equal(time.getAttribute('datetime'), '2026-03-05');
    assert.equal(time.text, 'Dated Mar 5, 2026');
    assert.ok(item(small).text.includes('July 2025 to June 2026'));
    assert.equal(item(small).querySelector('.doc-item__description').text, 'Reviewed by the board');
    // No date on the document: the day it was published.
    const published = (await db('public_documents').where({ id: large.id }).first('published_at')).published_at;
    const { toStaffDay } = await import('../../src/services/due-state.js');
    assert.equal(item(large).querySelector('time').getAttribute('datetime'), toStaffDay(new Date(published)));
  });

  test('"Last updated" is the newest publish day; the latest annual report is featured; the empty note and the request note', async () => {
    let { main } = await publicPage();
    // Nothing published: Accountability's own sentence (the screenshot's), nothing else.
    assert.ok(main.querySelector('[data-cms-key="accountability.documents.empty_note"]'), 'empty note with nothing published');
    assert.equal(main.querySelector('[data-cms-key="reports.request.body"]'), null, 'the empty sentence already says how to ask');
    assert.equal(main.querySelector('[data-cms-key="reports.updated"]'), null);
    assert.equal(main.querySelector('.reports-jump'), null);

    const old = await add({ title: 'Annual report 2024', category: 'annual_report', periodYear: '2024' });
    const recent = await add({ title: 'Annual report 2025', category: 'annual_report', periodYear: '2025' });
    const policy = await add({ title: 'A policy', category: 'policy' });
    for (const d of [recent, old, policy]) await publish(d);
    await db('public_documents').where({ id: policy.id }).update({ published_at: '2026-01-15T03:00:00Z' });
    await db('public_documents').whereIn('id', [old.id, recent.id]).update({ published_at: '2025-11-20T03:00:00Z' });
    ({ main } = await publicPage());
    const { toStaffDay } = await import('../../src/services/due-state.js');
    const { formatDay } = await import('../../src/services/checkins.js');
    const day = toStaffDay(new Date('2026-01-15T03:00:00Z'));
    const updated = main.querySelector('[data-cms-key="reports.updated"]');
    assert.equal(updated.getAttribute('datetime'), day);
    assert.equal(updated.text, `Last updated ${formatDay(day)}`);
    const latest = main.querySelector('.reports-latest');
    assert.ok(latest.querySelector('[data-cms-key="reports.latest.heading"]'));
    assert.ok(latest.querySelector(`[data-cms-source="document:${recent.id}"]`), 'the newest annual report is featured');
    assert.equal(main.querySelector('[data-cms-key="accountability.documents.empty_note"]'), null);
    assert.ok(main.querySelector('[data-cms-key="reports.request.body"]'), 'the request note shows once a document is on the website');
    // No annual report: no featured part.
    await api(people.admin, 'post', `/api/admin/documents/${recent.id}/unpublish`).send({}).expect(200);
    await api(people.admin, 'post', `/api/admin/documents/${old.id}/unpublish`).send({}).expect(200);
    ({ main } = await publicPage());
    assert.equal(main.querySelector('.reports-latest'), null);
  });

  test('unpublished rows never appear, also for a visitor with ?edit=1; the editor sees them marked', async () => {
    const draft = await add({ title: 'Draft only', category: 'policy' });
    const { main } = await publicPage('/about/accountability?edit=1');
    assert.ok(!main.text.includes('Draft only'));
    const staff = await publicPage('/about/accountability?edit=1', people.editor.cookie);
    const row = staff.main.querySelector(`[data-cms-source="document:${draft.id}"]`);
    assert.match(row.text, /Not on the website/);
    const preview = await publicPage('/about/accountability?preview=1', people.editor.cookie);
    assert.ok(!preview.main.text.includes('Draft only'));
  });

  test('example rows follow show_example_data and are badged; a <script> title is escaped', async () => {
    const mediaId = await storedPdf(cleanPdf(), { isExample: true });
    const ex = await add({ title: 'Example report', category: 'policy', mediaId }, null);
    await publish(ex);
    const evil = await add({ title: '<script>alert(1)</script>', category: 'policy', description: '<img src=x onerror=alert(1)>' });
    await publish(evil);
    let { main, res } = await publicPage();
    assert.ok(main.querySelector(`[data-cms-source="document:${ex.id}"] [data-cms-key="global.example_badge"]`));
    assert.ok(!res.text.includes('<script>alert(1)</script>'));
    assert.ok(res.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(!res.text.includes('<img src=x'));
    await setShowExamples(false);
    try {
      ({ main } = await publicPage());
      assert.equal(main.querySelector(`[data-cms-source="document:${ex.id}"]`), null);
      await request.get(`/media/${ex.mediaId}`).expect(404);
    } finally {
      await setShowExamples(true);
    }
  });

  test('Accountability keeps its own title and description; no cookie, its Cache-Control, no script of its own; the section’s blocks declared, the separate page’s retired', async () => {
    await publish(await add({ title: 'A policy', category: 'policy' }));
    const { res, doc } = await publicPage();
    assert.equal(res.headers['set-cookie'], undefined, 'no cookie for a visitor');
    assert.ok(res.headers['cache-control']);
    assert.match(doc.querySelector('title').text, /Accountability/);
    assert.equal(doc.querySelector('meta[name="description"]').getAttribute('content'), cms.declarationFor('accountability.meta.description').default);
    // No script of its own: none in the page body, and only the layout's shared ones in
    // the head (the same as About, which has none either).
    assert.equal(doc.querySelectorAll('main script').length, 0);
    const scriptsOf = (d) => d.querySelectorAll('script[src]').map((x) => x.getAttribute('src').split('?')[0]).sort();
    const { doc: plainPage } = await publicPage('/about');
    assert.deepEqual(scriptsOf(doc), scriptsOf(plainPage));
    assert.equal(doc.querySelectorAll('script:not([src])').filter((x) => x.getAttribute('type') !== 'application/json').length, 0, 'no inline script');
    for (const key of ['reports.updated', 'reports.latest.heading', 'reports.jump.heading', 'reports.item.file', 'reports.item.date', 'reports.request.heading', 'reports.request.body']) {
      assert.ok(cms.isDeclared(key), key);
      assert.equal(cms.declarationFor(key).page, 'Accountability', key);
    }
    // The separate page's own blocks are retired (their rows are kept, as for any retired key).
    for (const key of ['reports.meta.title', 'reports.meta.description', 'reports.hero.title', 'reports.hero.intro', 'reports.hero.image', 'reports.glance.heading', 'reports.empty_note', 'accountability.documents.all_link']) {
      assert.equal(cms.isDeclared(key), false, key);
    }
  });
});

// ---------------------------------------------------------------------------------
// Review of 2026-12-02 (security): every way a PDF reaches a published document is
// checked, not only uploads and publishing.
describe('Review: library picks, replacements and older rows', () => {
  /** A PDF put in the media library the ordinary way (library uploads are not checked). */
  async function libraryPdf(bytes) {
    const res = await api(people.editor, 'post', '/api/admin/media').attach('file', bytes, { filename: 'lib.pdf', contentType: 'application/pdf' });
    assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
    return res.body.item.id;
  }

  test('a published document switched to a library PDF with active content is refused on the screen and through the API; the old PDF stays', async () => {
    const doc = await add({ title: '2025 annual report', category: 'annual_report', periodYear: '2025' });
    await publish(doc);
    const launch = await libraryPdf(activePdfs.launch());
    const screen = await form(people.editor, `/admin/website/documents/${doc.id}`).field('title', doc.title).field('category', 'annual_report').field('periodYear', '2025').field('mediaId', launch).expect(422);
    assert.match(html(screen).querySelector('#doc-media-error').text, /parts that run or open other files/);
    const embedded = await libraryPdf(activePdfs.embeddedFile());
    const patch = await api(people.editor, 'patch', `/api/admin/documents/${doc.id}`).field('mediaId', embedded).expect(422);
    assert.equal(patch.body.error.code, 'pdf_active_content');
    assert.equal(patch.body.error.details.field, 'mediaId');
    const row = await db('public_documents').where({ id: doc.id }).first();
    assert.equal(row.media_id, doc.mediaId, 'the document keeps its checked PDF');
    assert.equal(row.is_published, true);
    for (const id of [launch, embedded]) await request.get(`/media/${id}`).expect(404);
    // Adding a document from an unsafe library PDF is refused the same way.
    const created = await api(people.editor, 'post', '/api/admin/documents').field('title', 'From the library').field('category', 'policy').field('mediaId', await libraryPdf(encryptedPdf()));
    assert.equal(created.status, 422);
    assert.equal(created.body.error.code, 'pdf_encrypted');
    // A clean library PDF is accepted, and an untagged one brings the note.
    const clean = await libraryPdf(cleanPdf({ tagged: false }));
    const ok = await api(people.editor, 'patch', `/api/admin/documents/${doc.id}`).field('mediaId', clean).expect(200);
    assert.equal(ok.body.document.mediaId, clean);
    await request.get(`/media/${clean}`).expect(200);
  });

  test(
    'replacing a published document’s PDF in the media library with active content is refused, and the served bytes are unchanged',
    async () => {
      const doc = await add({ title: 'Replace target', category: 'policy' });
      await publish(doc);
      const before = (await request.get(`/media/${doc.mediaId}`).expect(200)).body;
      const res = await api(people.admin, 'post', `/api/admin/media/${doc.mediaId}/replace`).attach('file', activePdfs.js(), { filename: 'r.pdf', contentType: 'application/pdf' });
      try {
        assert.equal(res.status, 422, JSON.stringify(res.body));
        assert.equal(res.body.error.code, 'pdf_active_content');
        const after = (await request.get(`/media/${doc.mediaId}`).expect(200)).body;
        assert.ok(Buffer.compare(Buffer.from(after), Buffer.from(before)) === 0);
      } finally {
        await api(people.admin, 'post', `/api/admin/documents/${doc.id}/unpublish`).send({});
      }
    },
  );

  test('an older row of a yearly section with no year: a title-only PATCH works, a change of section or year asks for one, and the form offers the year it is listed under', async () => {
    const mediaId = await storedPdf(cleanPdf());
    const [row] = await db('public_documents').insert({ title: 'Older annual report', category: 'annual_report', media_id: mediaId, is_published: true, published_at: new Date('2024-07-01T12:00:00Z') }).returning('id');
    const res = await api(people.admin, 'patch', `/api/admin/documents/${row.id}`).field('title', 'Older annual report, renamed').expect(200);
    assert.equal(res.body.document.title, 'Older annual report, renamed');
    assert.equal(res.body.document.periodYear, null);
    const asked = await api(people.admin, 'patch', `/api/admin/documents/${row.id}`).field('category', 'annual_report').expect(400);
    assert.equal(asked.body.error.details.fields[0].path, 'periodYear');
    const page = html(await request.get(`/admin/website/documents/${row.id}/edit`).set('Cookie', people.admin.cookie).expect(200));
    assert.equal(page.querySelector('#doc-year').getAttribute('value'), '2024');
    await form(people.admin, `/admin/website/documents/${row.id}`).field('title', 'Older annual report').field('category', 'annual_report').field('periodYear', '2024').expect(303);
    assert.equal((await db('public_documents').where({ id: row.id }).first()).period_year, 2024);
    await db('public_documents').where({ id: row.id }).del();
  });
});

// ---------------------------------------------------------------------------------
describe('Accept 8: the latest annual report on Accountability, and the old page’s address', () => {
  beforeEach(clearDocuments);

  test('the latest annual report is featured (never another kind); every published document is listed; no link to a separate page', async () => {
    let m = (await publicPage('/about/accountability')).main;
    assert.ok(m.querySelector('[data-cms-key="accountability.documents.empty_note"]'));
    assert.equal(m.querySelector('a[href^="/about/reports"]'), null);

    const older = await add({ title: 'Older policy', category: 'policy' });
    const newer = await add({ title: 'Newer governance paper', category: 'governance' });
    await publish(older);
    await publish(newer);
    await db('public_documents').where({ id: older.id }).update({ published_at: '2025-01-01T00:00:00Z' });
    m = (await publicPage('/about/accountability')).main;
    assert.ok(m.querySelector(`[data-cms-source="document:${newer.id}"]`), 'the newer document');
    assert.ok(m.querySelector(`[data-cms-source="document:${older.id}"]`), 'and the older one: the full list');
    assert.equal(m.querySelector('.reports-latest'), null, 'no annual report: nothing featured');
    assert.equal(m.querySelector('a[href^="/about/reports"]'), null, 'no “See all” link');
    assert.equal(m.querySelector('[data-cms-key="accountability.documents.empty_note"]'), null);

    const annual = await add({ title: 'Annual report 2025', category: 'annual_report', periodYear: '2025' });
    await publish(annual);
    await db('public_documents').where({ id: annual.id }).update({ published_at: '2024-01-01T00:00:00Z' });
    m = (await publicPage('/about/accountability')).main;
    assert.ok(m.querySelector(`.reports-latest [data-cms-source="document:${annual.id}"]`), 'an annual report is featured even when older');
    assert.equal(m.querySelectorAll('.reports-latest [data-cms-source^="document:"]').length, 1);
    assert.equal(m.querySelectorAll('.reports-section [data-cms-source^="document:"]').length, 3, 'all three in their kinds');
  });

  test('the About menu and the footer have no Reports tab, and the old address answers 301 to the section', async () => {
    const { doc } = await publicPage('/');
    assert.equal(doc.querySelectorAll('header a[href^="/about/reports"], footer a[href^="/about/reports"]').length, 0);
    assert.ok(doc.querySelector('header a[href="/about/accountability"]') && doc.querySelector('footer a[href="/about/accountability"]'));
    const res = await request.get('/about/reports').expect(301);
    assert.equal(res.headers.location, '/about/accountability#reports-and-documents');
  });
});

// ---------------------------------------------------------------------------------
// Old admin addresses keep working, and the document joins Activity history and the
// editor's summary.
describe('Accept 9: old addresses, Activity and the editor panel', () => {
  test('/admin/website/documents/new opens the form; /admin/website/documents/12 answers 303 to the list anchor; no legacy row is left', async () => {
    const form = await request.get('/admin/website/documents/new').set('Cookie', people.admin.cookie).expect(200);
    assert.ok(html(form).querySelector('form[data-doc-form][enctype="multipart/form-data"]'));
    const res = await request.get('/admin/website/documents/12').set('Cookie', people.admin.cookie).expect(303);
    assert.equal(res.headers.location, '/admin/website/documents#doc-12');
    assert.ok(!LEGACY_REDIRECTS.some((r) => r.from.startsWith('/admin/website/documents')), 'the legacy row is removed');
    await request.get('/admin/website/documents/not-a-number').set('Cookie', people.admin.cookie).expect(404);
  });

  test('the form: sections as radios with their hint, the fields in order, labels and help joined', async () => {
    const page = html(await request.get('/admin/website/documents/new').set('Cookie', people.admin.cookie).expect(200));
    const f = page.querySelector('form[data-doc-form]');
    assert.match(f.getAttribute('action'), /^\/admin\/website\/documents\?_csrf=/);
    const names = f.querySelectorAll('input, select').map((el) => el.getAttribute('name')).filter((n, i, a) => n && a.indexOf(n) === i);
    assert.deepEqual(names, ['file', 'mediaId', 'title', 'category', 'periodYear', 'periodLabel', 'documentDate', 'description']);
    assert.equal(f.querySelectorAll('input[type="radio"][name="category"]').length, 7);
    for (const el of f.querySelectorAll('input:not([type="hidden"]), select')) {
      assert.ok(f.querySelector(`label[for="${el.id}"]`), `label for ${el.id}`);
    }
  });

  // The "file this quarterly report" shortcut: only a sent report fills the form, and
  // only for someone allowed to manage news, so a draft's title never leaks into the
  // form.
  test('a sent quarterly report fills the form for someone who manages news; otherwise the parameter is ignored', async () => {
    const [sent] = await db('quarterly_reports')
      .insert({ period_start: '2026-10-01', period_end: '2026-12-31', title: 'Our fourth quarter', preview: 'What we did from October to December.', status: 'sent', finished_at: '2027-01-05T02:00:00Z' })
      .returning('id');
    const [draft] = await db('quarterly_reports').insert({ period_start: '2026-07-01', period_end: '2026-09-30', title: 'Secret draft', status: 'draft' }).returning('id');
    const val = (p, id) => p.querySelector(`#${id}`).getAttribute('value');
    let page = html(await request.get(`/admin/website/documents/new?from_report=${sent.id}`).set('Cookie', people.admin.cookie).expect(200));
    assert.equal(val(page, 'doc-title'), 'Our fourth quarter');
    assert.equal(val(page, 'doc-year'), '2026');
    assert.equal(val(page, 'doc-period'), 'Q4 2026');
    assert.equal(val(page, 'doc-description'), 'What we did from October to December.');
    assert.ok(page.querySelector('#doc-category-donor_report').hasAttribute('checked'));
    page = html(await request.get(`/admin/website/documents/new?from_report=${draft.id}`).set('Cookie', people.admin.cookie).expect(200));
    assert.equal(val(page, 'doc-title'), '');
    const asEditor = await request.get(`/admin/website/documents/new?from_report=${sent.id}`).set('Cookie', people.editor.cookie).expect(200);
    assert.ok(!asEditor.text.includes('Our fourth quarter'), 'no news.manage: nothing read');
  });

  test('Activity sends a document to its row; the editor summary has the counts', async () => {
    const doc = await add({ title: 'Activity target', category: 'policy' });
    const { describeSource } = await import('../../src/services/approvals-website.js');
    const out = await describeSource('document', doc.id, { user: { id: people.admin.id, roles: ['admin'] } });
    assert.equal(out.href, `/admin/website/documents#doc-${doc.id}`);
    assert.equal(out.area, 'Website → Reports & documents');
    const res = await request.get('/api/admin/documents').set('Cookie', people.admin.cookie).expect(200);
    assert.equal(res.body.categories.length, 7);
    assert.deepEqual(Object.keys(res.body.counts).sort(), ['notPublished', 'published', 'total']);
  });
});
