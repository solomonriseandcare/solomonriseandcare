// GET /media/:id?size=thumb|full (§11.4): who may see what (v_media_public_usable for
// visitors, any item for admin-site staff, own and assigned work for field accounts),
// and the headers: strong ETag + 304, Cache-Control per visibility, the exact stored
// Content-Type with nosniff, PDFs as attachments.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() signs in an admin, a Website editor, a viewer and two field
// workers with signedInCookie(), and makes two projects, only the first of which the
// first worker is on. makeMedia() inserts a media row and its bytes directly in exactly
// the state a test needs (approved or not, people in it, consent, kept internal,
// deleted, example), so each visibility rule can be checked on its own. Rate limits are
// reset before each test, because /media is rate limited per address.
// Why it matters: /media is the one route that hands out stored files. The same address
// must give a visitor only what v_media_public_usable allows, while staff and field
// workers each see what their role permits; a hidden file must not even reveal that it
// exists (always a plain 404).

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
// Minimal byte patterns for each type the route serves, unique each call, so the type
// is decided from the bytes the way the upload checks decide it.
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const jpegBytes = () => Buffer.concat([JPEG, randomBytes(200), Buffer.from([0xff, 0xd9])]);
// A WebP thumbnail under a JPEG original: the browser re-encode may pick either (§8.4).
const webpBytes = () => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), randomBytes(40)]);
const pdfBytes = () => Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(100), Buffer.from('\n%%EOF\n')]);

let admin;
let editor;
let viewer;
let field;
let otherField;
let assignedProject;
let otherProject;

// A published project to attach entries and photos to.
async function makeProject() {
  const type = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
  const focus = type.default_focus_area_id ?? (await db('focus_areas').orderBy('id').first('id')).id;
  const province = await db('provinces').orderBy('id').first('id');
  const [p] = await db('projects')
    .insert({
      slug: `media-test-${randomBytes(4).toString('hex')}`,
      name: 'Example media test project',
      project_type_id: type.id,
      focus_area_id: focus,
      province_id: province.id,
      area_label: 'Example area',
      status: 'active',
      start_date: '2026-01-01',
      is_example: true,
      // On the website: a field photo is public only while its project is (media.js).
      is_published: true,
    })
    .returning('id');
  return p.id;
}

// A field entry by this worker on this project, inserted directly.
async function makeReport(projectId, submittedBy) {
  const [r] = await db('field_reports')
    .insert({
      project_id: projectId,
      entry_type: 'visit',
      submitted_by: submittedBy,
      device_created_at: new Date(),
      visit_date: '2026-11-01',
      gps_status: 'skipped',
      client_app_version: 'test',
      is_example: true,
    })
    .returning('id');
  return r.id;
}

/** A media row and its bytes, inserted directly (the upload routes are tested elsewhere). */
async function makeMedia({
  kind = 'site_image',
  mimeType = 'image/jpeg',
  data = mimeType === 'application/pdf' ? pdfBytes() : jpegBytes(),
  thumb = mimeType === 'application/pdf' ? null : jpegBytes(),
  people = 'none',
  review = 'approved',
  keepInternal = false,
  deleted = false,
  isExample = false,
  uploadedBy = null,
  reportId = null,
} = {}) {
  const isPdf = mimeType === 'application/pdf';
  const [m] = await db('media')
    .insert({
      kind,
      mime_type: mimeType,
      width: isPdf ? null : 800,
      height: isPdf ? null : 600,
      byte_size: data.length,
      sha256: sha256(data),
      people_in_photo: people,
      review_status: review,
      keep_internal: keepInternal,
      deleted_at: deleted ? new Date() : null,
      is_example: isExample,
      uploaded_by: uploadedBy,
      report_id: reportId,
    })
    .returning('id');
  await db('media_blobs').insert({ media_id: m.id, data, thumb });
  return { id: m.id, data, thumb, sha: sha256(data) };
}

before(async () => {
  [admin, editor, viewer, field, otherField] = await Promise.all([
    signedInCookie(['admin']),
    signedInCookie(['editor']),
    signedInCookie(['viewer']),
    signedInCookie(['field']),
    signedInCookie(['field']),
  ]);
  assignedProject = await makeProject();
  otherProject = await makeProject();
  await db('project_assignments').insert({ project_id: assignedProject, user_id: field.id });
});

beforeEach(() => resetRateLimits());

// What a visitor gets for a public item: the exact stored bytes and type, a strong ETag
// with 304, a short public cache, and nosniff so a browser never guesses another type.
describe('public items (in v_media_public_usable)', () => {
  test('full size: the stored bytes, exact type, strong ETag, public 5-minute cache, nosniff', async () => {
    const m = await makeMedia();
    const res = await request.get(`/media/${m.id}`).buffer(true).expect(200);
    assert.deepEqual(res.body, m.data);
    assert.equal(res.headers['content-type'], 'image/jpeg');
    assert.equal(res.headers['content-length'], String(m.data.length));
    assert.equal(res.headers.etag, `"${m.sha}"`);
    assert.equal(res.headers['cache-control'], 'public, max-age=300');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['content-disposition'], undefined, 'images are shown inline');
    assert.match(res.headers['content-security-policy'], /default-src 'none'; sandbox/);
    assert.ok(res.headers['ratelimit-policy'], 'the media rate limiter (§15: 1200 per minute per IP) is on the route');
    assert.equal(res.headers['set-cookie'], undefined, 'a visitor fetching an image gets no session');

    const explicit = await request.get(`/media/${m.id}?size=full`).buffer(true).expect(200);
    assert.deepEqual(explicit.body, m.data);
  });

  test('thumb: the thumbnail bytes under their own tag; the type follows the thumbnail’s bytes', async () => {
    const m = await makeMedia({ thumb: webpBytes() });
    const res = await request.get(`/media/${m.id}?size=thumb`).buffer(true).expect(200);
    assert.deepEqual(res.body, m.thumb);
    assert.equal(res.headers['content-type'], 'image/webp');
    assert.equal(res.headers.etag, `"${m.sha}-thumb"`);
    assert.equal(res.headers['cache-control'], 'public, max-age=300');
  });

  test('thumb of an item without a thumbnail sends the file itself', async () => {
    const m = await makeMedia({ thumb: null });
    const res = await request.get(`/media/${m.id}?size=thumb`).buffer(true).expect(200);
    assert.deepEqual(res.body, m.data);
    assert.equal(res.headers.etag, `"${m.sha}"`);
  });

  test('If-None-Match: 304 with no body for the same tag (exact, weak or in a list); 200 otherwise', async () => {
    const m = await makeMedia();
    for (const header of [`"${m.sha}"`, `W/"${m.sha}"`, `"nope", "${m.sha}"`, '*']) {
      const res = await request.get(`/media/${m.id}`).set('If-None-Match', header).expect(304);
      assert.equal(res.text ?? '', '', `no body for ${header}`);
      assert.equal(res.headers.etag, `"${m.sha}"`);
      assert.equal(res.headers['cache-control'], 'public, max-age=300');
    }
    await request.get(`/media/${m.id}`).set('If-None-Match', '"something-else"').expect(200);
    // The full file's tag does not validate the thumbnail.
    await request.get(`/media/${m.id}?size=thumb`).set('If-None-Match', `"${m.sha}"`).expect(200);
    await request.get(`/media/${m.id}?size=thumb`).set('If-None-Match', `"${m.sha}-thumb"`).expect(304);
  });

  test('HEAD answers the headers without the bytes', async () => {
    const m = await makeMedia();
    const res = await request.head(`/media/${m.id}`).expect(200);
    assert.equal(res.headers['content-length'], String(m.data.length));
    assert.equal(res.headers.etag, `"${m.sha}"`);
  });

  test('field photos: public when nobody is shown, or everyone shown has a consent allowing photos', async () => {
    const report = await makeReport(assignedProject, field.id);
    const none = await makeMedia({ kind: 'field_photo', people: 'none', reportId: report });
    await request.get(`/media/${none.id}`).expect(200);

    const people = await makeMedia({ kind: 'field_photo', people: 'yes', reportId: report });
    await request.get(`/media/${people.id}`).expect(404); // no consent linked yet
    const [consent] = await db('consent_records')
      .insert({ consenter_name: 'Example person', relationship: 'self', subject_kind: 'adult', allows_photo: true, method: 'signed_paper', obtained_by: field.id, obtained_at: new Date(), is_example: true })
      .returning('id');
    await db('media_consents').insert({ media_id: people.id, consent_record_id: consent.id });
    await request.get(`/media/${people.id}`).expect(200);
  });
});

// Items the public may not see answer 404 to visitors (never 403, which would confirm
// the item exists) and are served privately, never cached by a proxy, to staff.
describe('items the public may not see', () => {
  const hidden = {
    'a field photo waiting for review': { kind: 'field_photo', review: 'pending' },
    'a rejected photo': { kind: 'field_photo', review: 'rejected' },
    'a photo whose people are unknown': { kind: 'field_photo', people: 'unknown' },
    'a photo of people with no consent': { kind: 'field_photo', people: 'yes' },
    'a photo kept internal': { kind: 'field_photo', keepInternal: true },
    'a deleted website image': { deleted: true },
  };
  for (const [name, opts] of Object.entries(hidden)) {
    test(`404 publicly, 200 private and unstored for staff: ${name}`, async () => {
      const m = await makeMedia(opts);
      const pub = await request.get(`/media/${m.id}`).expect(404);
      assert.notEqual(pub.headers['cache-control'], 'public, max-age=300');
      const staff = await request.get(`/media/${m.id}`).set('Cookie', admin.cookie).buffer(true).expect(200);
      assert.deepEqual(staff.body, m.data);
      assert.equal(staff.headers['cache-control'], 'private, no-store');
      assert.equal(staff.headers.etag, `"${m.sha}"`);
      assert.equal(staff.headers['x-content-type-options'], 'nosniff');
    });
  }

  test('a matching If-None-Match does not reveal a hidden item: still 404', async () => {
    const m = await makeMedia({ kind: 'field_photo', review: 'pending' });
    await request.get(`/media/${m.id}`).set('If-None-Match', `"${m.sha}"`).expect(404);
  });

  test('viewers see every item too (§11.4 "signed-in staff: any item"); a Website editor not a field photo before it is approved (final polish D4)', async () => {
    const m = await makeMedia({ kind: 'field_photo', review: 'pending' });
    await request.get(`/media/${m.id}`).set('Cookie', viewer.cookie).expect(200);
    await request.get(`/media/${m.id}`).set('Cookie', editor.cookie).expect(403);
    const rejected = await makeMedia({ kind: 'field_photo', review: 'rejected', keepInternal: true });
    await request.get(`/media/${rejected.id}`).set('Cookie', editor.cookie).expect(403);
    const approved = await makeMedia({ kind: 'field_photo', review: 'approved', keepInternal: true });
    await request.get(`/media/${approved.id}`).set('Cookie', editor.cookie).expect(200);
    const site = await makeMedia({ keepInternal: true });
    await request.get(`/media/${site.id}`).set('Cookie', editor.cookie).expect(200);
  });

  test('a field account sees its own uploads and its assigned projects’ photos, nothing else', async () => {
    const own = await makeMedia({ kind: 'field_photo', review: 'pending', uploadedBy: field.id, reportId: await makeReport(otherProject, field.id) });
    const teammate = await makeMedia({ kind: 'field_photo', review: 'pending', uploadedBy: otherField.id, reportId: await makeReport(assignedProject, otherField.id) });
    const elsewhere = await makeMedia({ kind: 'field_photo', review: 'pending', uploadedBy: otherField.id, reportId: await makeReport(otherProject, otherField.id) });
    await request.get(`/media/${own.id}`).set('Cookie', field.cookie).expect(200);
    const res = await request.get(`/media/${teammate.id}?size=thumb`).set('Cookie', field.cookie).expect(200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    await request.get(`/media/${elsewhere.id}`).set('Cookie', field.cookie).expect(404);
    await request.get(`/media/${elsewhere.id}`).set('Cookie', otherField.cookie).expect(200);
  });

  test('a field account sees the cover of a project it is assigned to (the field app’s thumbnails)', async () => {
    const cover = await makeMedia({ keepInternal: true });
    const [v] = await db('project_versions').insert({ project_id: assignedProject, version_no: 1, summary: 'Example', cover_media_id: cover.id }).returning('id');
    await db('projects').where({ id: assignedProject }).update({ published_version_id: v.id, draft_version_id: v.id });
    await request.get(`/media/${cover.id}?size=thumb`).set('Cookie', field.cookie).expect(200);
    await request.get(`/media/${cover.id}?size=thumb`).set('Cookie', otherField.cookie).expect(404);
  });

  test('a field app help picture: admins (team.manage) and its sender only; editors and viewers get 404', async () => {
    const m = await makeMedia({ kind: 'help_picture', review: 'rejected', keepInternal: true, uploadedBy: field.id });
    await request.get(`/media/${m.id}`).expect(404);
    const own = await request.get(`/media/${m.id}`).set('Cookie', admin.cookie).expect(200);
    assert.equal(own.headers['cache-control'], 'private, no-store');
    await request.get(`/media/${m.id}?size=thumb`).set('Cookie', field.cookie).expect(200);
    for (const who of [editor, viewer, otherField]) await request.get(`/media/${m.id}`).set('Cookie', who.cookie).expect(404);
  });

  test('a photo staff deleted: its uploader and teammates get 404, admins and viewers still see it (final sweep BB-7)', async () => {
    const m = await makeMedia({ kind: 'field_photo', review: 'pending', uploadedBy: otherField.id, reportId: await makeReport(assignedProject, otherField.id) });
    await request.get(`/media/${m.id}`).set('Cookie', otherField.cookie).expect(200);
    await request.get(`/media/${m.id}?size=thumb`).set('Cookie', field.cookie).expect(200);
    await db('media').where({ id: m.id }).update({ deleted_at: new Date() });
    await request.get(`/media/${m.id}`).set('Cookie', otherField.cookie).expect(404);
    await request.get(`/media/${m.id}?size=thumb`).set('Cookie', field.cookie).expect(404);
    await request.get(`/media/${m.id}`).set('Cookie', admin.cookie).expect(200);
    await request.get(`/media/${m.id}`).set('Cookie', viewer.cookie).expect(200);
    // A Website editor never saw it: it was never approved (final polish D4).
    await request.get(`/media/${m.id}`).set('Cookie', editor.cookie).expect(403);
    // A deleted help picture: Team → Field app help still opens it, its sender no longer.
    const help = await makeMedia({ kind: 'help_picture', review: 'rejected', keepInternal: true, uploadedBy: field.id, deleted: true });
    await request.get(`/media/${help.id}`).set('Cookie', field.cookie).expect(404);
    await request.get(`/media/${help.id}`).set('Cookie', admin.cookie).expect(200);
  });

  test('example media disappears publicly when example data is switched off (§2.3)', async () => {
    const m = await makeMedia({ isExample: true });
    await request.get(`/media/${m.id}`).expect(200);
    await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(false) });
    try {
      await request.get(`/media/${m.id}`).expect(404);
      await request.get(`/media/${m.id}`).set('Cookie', admin.cookie).expect(200);
    } finally {
      await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(true) });
    }
  });
});

// PDFs are always sent as attachments, so the browser downloads them instead of showing
// them inside SRCA's own site.
describe('PDFs', () => {
  test('a published Accountability document: public, application/pdf, always an attachment', async () => {
    const m = await makeMedia({ kind: 'document', mimeType: 'application/pdf' });
    await request.get(`/media/${m.id}`).expect(404); // not on the Accountability page yet
    await db('public_documents').insert({ title: 'Example annual report', category: 'annual_report', media_id: m.id, is_published: true, published_at: new Date() });
    const res = await request.get(`/media/${m.id}`).buffer(true).expect(200);
    assert.deepEqual(res.body, m.data);
    assert.equal(res.headers['content-type'], 'application/pdf');
    // Named after its Reports and documents title (final review), not its UUID.
    assert.equal(res.headers['content-disposition'], 'attachment; filename="srca-example-annual-report.pdf"');
    assert.equal(res.headers['cache-control'], 'public, max-age=300');
    assert.equal(res.headers.etag, `"${m.sha}"`);
    // There is no PDF thumbnail; the thumb address still downloads the file.
    const thumb = await request.get(`/media/${m.id}?size=thumb`).expect(200);
    assert.equal(thumb.headers['content-disposition'], 'attachment; filename="srca-example-annual-report.pdf"');
  });

  test('an application file stays private: 404 publicly, an attachment for staff', async () => {
    const m = await makeMedia({ kind: 'document', mimeType: 'application/pdf' });
    await request.get(`/media/${m.id}`).expect(404);
    const res = await request.get(`/media/${m.id}`).set('Cookie', viewer.cookie).expect(200);
    assert.equal(res.headers['content-disposition'], `attachment; filename="srca-${m.id}.pdf"`);
    assert.equal(res.headers['cache-control'], 'private, no-store');
  });
});

describe('bad addresses', () => {
  test('a malformed or unknown id is 404, an unknown size is 400', async () => {
    await request.get('/media/not-an-id').expect(404);
    await request.get('/media/00000000-0000-4000-8000-000000000000').expect(404);
    await request.get('/media/00000000-0000-4000-8000-000000000000').set('Cookie', admin.cookie).expect(404);
    const m = await makeMedia();
    await request.get(`/media/${m.id}?size=huge`).expect(400);
  });
});
