// Accountability's documents, managed on the Accountability page of the Website editor
// (brief §2.4: "add a PDF with title, category, period; publish or remove") through
// /api/admin/documents. Replaces the no-script Website → Documents screens.
//
// Set-up: one app and database, CMS registry synced, ready admin, editor and viewer
// sessions. The PDFs here are tiny hand-written files (unique per call so their hashes
// differ); the hostile-PDF checks live in reports-documents.test.js. This file walks
// one document's whole life through the JSON API and checks what the public page and
// /media/:id show at each step.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const cms = await import('../../src/services/cms.js');

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const people = {};
let seq = 0;
const pdf = () => Buffer.from(`%PDF-1.4\n% test document ${process.pid}-${++seq}\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n`);
const api = (who, method, url) => request[method](url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf);

before(async () => {
  await cms.syncRegistry();
  people.admin = await session(['admin']);
  people.editor = await session(['editor']);
  people.viewer = await session(['viewer']);
});

describe('documents on the Accountability page', () => {
  test('add a PDF (not on the website yet), publish it (listed, downloadable), take it off (404), delete; each audited', async () => {
    const added = await api(people.editor, 'post', '/api/admin/documents')
      .field('title', '2026 annual report')
      .field('category', 'annual_report')
      .field('periodLabel', '2026')
      .field('periodYear', '2026') // R-DOCS Accept 3: a yearly section needs a year through the API
      .attach('file', pdf(), { filename: 'report.pdf', contentType: 'application/pdf' })
      .expect(201);
    const doc = added.body.document;
    assert.equal(doc.isPublished, false);
    cms.clearCache();
    const hidden = parse((await request.get('/about/accountability').expect(200)).text);
    assert.ok(!hidden.text.includes('2026 annual report'), 'not public before it is published');
    await request.get(`/media/${doc.mediaId}`).expect(404);

    // The editor sees it on the page, marked, so it can be found and published there
    // (DECISIONS §151: the full list is Accountability's Reports and documents section).
    const edit = (await request.get('/about/accountability?edit=1').set('Cookie', people.editor.cookie).expect(200)).text;
    assert.match(edit, /2026 annual report[\s\S]*?cms-badge--hidden">Not on the website/);
    const preview = (await request.get('/about/accountability?preview=1').set('Cookie', people.editor.cookie).expect(200)).text;
    assert.ok(!preview.includes('2026 annual report'), 'Preview is the page as it will be: not there');

    const published = await api(people.editor, 'post', `/api/admin/documents/${doc.id}/publish`).send({}).expect(200);
    assert.equal(published.body.changed, true);
    const page = parse((await request.get('/about/accountability').expect(200)).text);
    const link = page.querySelector(`[data-cms-source="document:${doc.id}"] a`);
    // R-DOCS: the link's name includes the file note; the title is its own element.
    assert.equal(page.querySelector(`[data-cms-source="document:${doc.id}"] .doc-item__title`).text.trim(), '2026 annual report');
    await request.get(link.getAttribute('href')).expect(200);

    await api(people.editor, 'post', `/api/admin/documents/${doc.id}/unpublish`).send({}).expect(200);
    await request.get(`/media/${doc.mediaId}`).expect(404);

    await api(people.editor, 'patch', `/api/admin/documents/${doc.id}`).field('title', 'Annual report 2026').field('category', 'annual_report').field('periodLabel', '').expect(200);
    await api(people.editor, 'delete', `/api/admin/documents/${doc.id}`).expect(200);
    for (const action of ['document.create', 'document.publish', 'document.unpublish', 'document.update', 'document.delete']) {
      assert.ok(await db('audit_log').where({ action, entity_id: String(doc.id) }).first('id'), action);
    }
  });

  test('a missing title, a non-PDF and a file over 10 MB are refused with what to fix', async () => {
    const noTitle = await api(people.editor, 'post', '/api/admin/documents').field('title', '').field('category', 'policy').attach('file', pdf(), { filename: 'p.pdf', contentType: 'application/pdf' }).expect(400);
    assert.equal(noTitle.body.error.details.fields[0].path, 'title');
    const notPdf = await api(people.editor, 'post', '/api/admin/documents').field('title', 'A picture').field('category', 'policy').attach('file', Buffer.from('just some text, not a pdf'), { filename: 'x.pdf', contentType: 'application/pdf' });
    assert.ok([400, 415, 422].includes(notPdf.status), `refused (${notPdf.status})`);
    const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024 + 10, 32)]);
    await api(people.editor, 'post', '/api/admin/documents').field('title', 'Too big').field('category', 'policy').attach('file', big, { filename: 'big.pdf', contentType: 'application/pdf' }).expect(413);
    const noFile = await api(people.editor, 'post', '/api/admin/documents').field('title', 'No file').field('category', 'policy').expect(422);
    assert.equal(noFile.body.error.details.field, 'file');
  });

  test('viewers look but can’t change; changes need the CSRF header', async () => {
    const list = await request.get('/api/admin/documents').set('Cookie', people.viewer.cookie).expect(200);
    assert.equal(list.body.categories.length, 7); // R-DOCS: seven sections
    assert.equal(list.body.pdfMb, 10);
    await api(people.viewer, 'post', '/api/admin/documents').field('title', 'x').field('category', 'policy').attach('file', pdf(), { filename: 'p.pdf', contentType: 'application/pdf' }).expect(403);
    await request.post('/api/admin/documents').set('Cookie', people.editor.cookie).field('title', 'x').field('category', 'policy').expect(403);
  });
});
