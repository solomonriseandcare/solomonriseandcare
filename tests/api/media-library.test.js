// Photos & files and Website → Documents (§8.4, §8.6, §9.8, §11.3 /api/admin/media,
// §15 uploads): upload validation on the bytes (magic numbers, EXIF, SVG, sizes, the
// browser-made thumbnail), the library filters and search, field photos that staff can
// see but the public can't until consent allows it, the soft delete that is refused
// while a file is used, Replace, and publishing Accountability documents (audited).

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';
import { makeJpeg, makePng, withExifGps } from '../fixtures/make-fixtures.mjs';

const { request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const cms = await import('../../src/services/cms.js');
const versions = await import('../../src/services/versions.js');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
let seed = 100;
/** A clean JPEG and its 400 px-or-smaller thumbnail, unique bytes each call. */
const photo = (width = 640, height = 480) => {
  seed += 1;
  const scale = Math.min(1, 400 / Math.max(width, height));
  return {
    data: makeJpeg({ width, height, seed }),
    thumb: makeJpeg({ width: Math.round(width * scale), height: Math.round(height * scale), seed }),
  };
};
const pdf = () => Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(200), Buffer.from('\n%%EOF\n')]);

let admin;
let editor;
let viewer;
let field;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, roles };
}

const get = (who, url) => request.get(url).set('Cookie', who.cookie);
const api = (who, method, url) => request[method](url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf);
const form = (who, url, body = {}) => api(who, 'post', url).type('form').send(body);

/** POST /api/admin/media with the given parts. */
function upload(who, { data, thumb, filename = 'picture.jpg', contentType = 'image/jpeg', fields = {} }) {
  const req = api(who, 'post', '/api/admin/media');
  for (const [k, v] of Object.entries(fields)) req.field(k, v);
  if (data) req.attach('file', data, { filename, contentType });
  if (thumb) req.attach('thumb', thumb, { filename: 'thumb.jpg', contentType: 'image/jpeg' });
  return req;
}

async function makeProject() {
  const type = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
  const focus = type.default_focus_area_id ?? (await db('focus_areas').orderBy('id').first('id')).id;
  const province = await db('provinces').orderBy('id').first('id');
  const [p] = await db('projects')
    .insert({
      slug: `library-test-${randomBytes(4).toString('hex')}`,
      name: `Library project ${randomBytes(2).toString('hex')}`,
      project_type_id: type.id,
      focus_area_id: focus,
      province_id: province.id,
      area_label: 'Example area',
      status: 'active',
      start_date: '2026-01-01',
      is_example: true,
    })
    .returning(['id', 'name']);
  return p;
}

/** A field photo as the phone and the review would leave it (inserted directly). */
async function fieldPhoto({ projectId, review = 'approved', people = 'yes', altText = null }) {
  const [r] = await db('field_reports')
    .insert({
      project_id: projectId,
      entry_type: 'visit',
      submitted_by: field.id,
      device_created_at: new Date(),
      visit_date: '2026-11-01',
      gps_status: 'skipped',
      client_app_version: 'test',
      status: review === 'approved' ? 'approved' : 'pending_review',
      is_example: false,
    })
    .returning('id');
  const { data, thumb } = photo(320, 240);
  const [m] = await db('media')
    .insert({
      kind: 'field_photo',
      mime_type: 'image/jpeg',
      width: 320,
      height: 240,
      byte_size: data.length,
      sha256: sha256(data),
      people_in_photo: people,
      review_status: review,
      report_id: r.id,
      uploaded_by: field.id,
      alt_text: altText,
    })
    .returning('id');
  await db('media_blobs').insert({ media_id: m.id, data, thumb });
  return m.id;
}

async function consent({ allowsPhoto = true } = {}) {
  const [c] = await db('consent_records')
    .insert({
      consenter_name: 'Example Person',
      relationship: 'self',
      subject_kind: 'adult',
      allows_photo: allowsPhoto,
      method: 'signed_paper',
      obtained_by: admin.id,
      obtained_at: new Date(),
    })
    .returning('id');
  return c.id;
}

/** Run `fn` with "Require approval before publishing" on, switching it back off after. */
async function withApproval(fn) {
  const { clearSettingsCache } = await import('../../src/services/settings.js');
  await db('settings').where({ key: 'require_publish_approval' }).update({ value: JSON.stringify(true) });
  clearSettingsCache();
  try {
    await fn();
  } finally {
    await db('settings').where({ key: 'require_publish_approval' }).update({ value: JSON.stringify(false) });
    clearSettingsCache();
  }
}

before(async () => {
  await resetRateLimits();
  await cms.syncRegistry();
  [admin, editor, viewer, field] = await Promise.all([session(['admin']), session(['editor']), session(['viewer']), session(['field'])]);
});

beforeEach(() => resetRateLimits());

// ---------------------------------------------------------------------------------

describe('upload validation (§8.4, §15)', () => {
  test('a resized JPEG with its thumbnail becomes an approved website image the public can see', async () => {
    const { data, thumb } = photo();
    const res = await upload(editor, { data, thumb, fields: { altText: 'Example: a test picture', peopleInPhoto: 'none' } }).expect(201);
    const { item, duplicate } = res.body;
    assert.equal(duplicate, false);
    assert.equal(item.kind, 'site_image');
    assert.equal(item.mimeType, 'image/jpeg');
    assert.equal(item.width, 640);
    assert.equal(item.height, 480);
    assert.equal(item.altText, 'Example: a test picture');
    assert.equal(item.usable, true);
    assert.equal(item.lock, null);
    const row = await db('media').where({ id: item.id }).first();
    assert.equal(row.review_status, 'approved');
    assert.equal(row.uploaded_by, editor.id);
    assert.equal(row.sha256, sha256(data));
    const full = await request.get(`/media/${item.id}`).buffer(true).expect(200);
    assert.ok(Buffer.from(full.body).equals(data), 'the stored bytes are exactly the upload');
    const small = await request.get(`/media/${item.id}?size=thumb`).buffer(true).expect(200);
    assert.ok(Buffer.from(small.body).equals(thumb));
    assert.ok(await db('audit_log').where({ action: 'media.upload', entity_id: item.id }).first());
  });

  test('the same bytes again return the stored item instead of a copy', async () => {
    const { data, thumb } = photo();
    const first = await upload(admin, { data, thumb }).expect(201);
    const again = await upload(admin, { data, thumb }).expect(200);
    assert.equal(again.body.duplicate, true);
    assert.equal(again.body.item.id, first.body.item.id);
    assert.equal(Number((await db('media').where({ sha256: sha256(data) }).count({ n: '*' }))[0].n), 1);
  });

  test('a JPEG that still carries EXIF (camera GPS) is refused with 422', async () => {
    const res = await upload(admin, { data: withExifGps(makeJpeg({ seed: 3 })) }).expect(422);
    assert.equal(res.body.error.code, 'exif_present');
    assert.match(res.body.error.message, /hidden data/);
  });

  test('an EXIF block in the thumbnail is refused too', async () => {
    const { data } = photo(640, 480);
    const res = await upload(admin, { data, thumb: withExifGps(makeJpeg({ width: 400, height: 300, seed: 4 })) }).expect(422);
    assert.equal(res.body.error.code, 'exif_present');
  });

  test('SVG is never accepted, whatever it is called', async () => {
    const svg = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>');
    const svgCount = async () => Number((await db('media').where({ mime_type: 'image/svg+xml' }).count({ n: '*' }))[0].n);
    const seeded = await svgCount(); // the seed's own logo files (§6.5) are the only SVGs
    const res = await upload(admin, { data: svg, filename: 'logo.png', contentType: 'image/png' }).expect(422);
    assert.equal(res.body.error.code, 'svg_not_allowed');
    await upload(admin, { data: svg, filename: 'logo.svg', contentType: 'image/svg+xml' }).expect(422);
    assert.equal(await svgCount(), seeded);
  });

  test('the type comes from the magic bytes, not the name or the declared type', async () => {
    const fake = Buffer.from('this is plain text pretending to be a photo');
    const res = await upload(admin, { data: fake, filename: 'photo.jpg', contentType: 'image/jpeg' }).expect(422);
    assert.equal(res.body.error.code, 'unsupported_file');
    // A real PNG sent as "image/jpeg" is stored as what it is.
    const png = makePng({ width: 64, height: 48 });
    const ok = await upload(admin, { data: png, filename: 'photo.jpg', contentType: 'image/jpeg' }).expect(201);
    assert.equal(ok.body.item.mimeType, 'image/png');
  });

  test('images over 1600 px on the long edge are refused (§16 budget), so are files over 3 MB', async () => {
    const wide = makeJpeg({ width: 1608, height: 160, seed: 9 });
    const res = await upload(admin, { data: wide }).expect(422);
    assert.equal(res.body.error.code, 'image_too_big');
    const huge = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3 * 1024 * 1024)]);
    const big = await upload(admin, { data: huge }).expect(413);
    assert.equal(big.body.error.code, 'too_large');
    assert.match(big.body.error.message, /3 MB/);
  });

  test('a thumbnail larger than 400 px, or of another shape, is refused', async () => {
    const { data } = photo(800, 600);
    const tooBig = await upload(admin, { data, thumb: makeJpeg({ width: 480, height: 360, seed: 11 }) }).expect(422);
    assert.equal(tooBig.body.error.code, 'bad_thumbnail');
    const otherShape = await upload(admin, { data, thumb: makeJpeg({ width: 400, height: 400, seed: 12 }) }).expect(422);
    assert.equal(otherShape.body.error.code, 'bad_thumbnail');
  });

  test('PDFs up to 10 MB become private documents; larger ones are refused', async () => {
    const res = await upload(admin, { data: pdf(), filename: 'report.pdf', contentType: 'application/pdf' }).expect(201);
    assert.equal(res.body.item.kind, 'document');
    assert.equal(res.body.item.usable, false, 'a PDF is public only through a published document');
    await request.get(`/media/${res.body.item.id}`).expect(404);
    await get(viewer, `/media/${res.body.item.id}`).expect(200);
    const tooBig = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024)]);
    const big = await upload(admin, { data: tooBig, filename: 'big.pdf', contentType: 'application/pdf' }).expect(413);
    assert.equal(big.body.error.code, 'too_large');
  });

  test('no file → 400; viewers and field accounts can’t upload', async () => {
    const none = await upload(admin, { fields: { altText: 'x' } }).expect(400);
    assert.equal(none.body.error.code, 'file_missing');
    const { data, thumb } = photo();
    await upload(viewer, { data, thumb }).expect(403);
    await upload(field, { data, thumb }).expect(403);
  });

  test('the no-script form stores files as sent, and sends camera data back with the reason', async () => {
    const clean = photo(300, 200).data;
    const one = await api(admin, 'post', '/admin/media/upload').attach('file', clean, 'clean.jpg').expect(303);
    const stored = await db('media').where({ sha256: sha256(clean) }).first('id', 'kind');
    assert.equal(one.headers.location, `/admin/media/${stored.id}`);
    assert.equal(stored.kind, 'site_image');
    const refused = await api(admin, 'post', '/admin/media/upload').attach('file', withExifGps(makeJpeg({ seed: 31 })), 'camera.jpg').expect(303);
    assert.equal(refused.headers.location, '/admin/media');
    const page = await get(admin, '/admin/media').expect(200);
    assert.match(page.text, /Not added: camera\.jpg: The image still contains hidden data/);
  });

  test('the upload needs the CSRF token (§15)', async () => {
    const { data } = photo();
    await request.post('/api/admin/media').set('Cookie', admin.cookie).attach('file', data, 'a.jpg').expect(403);
  });
});

// ---------------------------------------------------------------------------------

describe('filters, search and field photos: staff see them, the public only with consent', () => {
  let project;
  let lockedPhoto;
  let openPhoto;
  let pendingPhoto;
  let siteImage;
  let docMedia;

  before(async () => {
    project = await makeProject();
    lockedPhoto = await fieldPhoto({ projectId: project.id, people: 'yes', altText: 'Example: students at the tank' });
    openPhoto = await fieldPhoto({ projectId: project.id, people: 'none' });
    pendingPhoto = await fieldPhoto({ projectId: project.id, review: 'pending', people: 'none' });
    const { data, thumb } = photo();
    siteImage = (await upload(admin, { data, thumb, fields: { altText: 'Example: zebra-striped search word' } }).expect(201)).body.item.id;
    docMedia = (await upload(admin, { data: pdf(), filename: 'annual.pdf', contentType: 'application/pdf' }).expect(201)).body.item.id;
    await db('public_documents').insert({ title: 'Example flamingo annual report', category: 'annual_report', media_id: docMedia });
  });

  const ids = (res) => res.body.items.map((i) => i.id);
  // Lists hold 48 per page; the filters are checked on everything they return.
  const all = async (who, query) => {
    const out = [];
    for (let page = 1; ; page += 1) {
      const res = await get(who, `/api/admin/media?${query}&page=${page}`).expect(200);
      out.push(...res.body.items);
      if (page >= res.body.pageCount) return out;
    }
  };

  test('Website images, Field photos you can use, Documents', async () => {
    const website = await all(viewer, 'filter=website');
    assert.ok(website.every((i) => i.kind === 'site_image'));
    assert.ok(website.some((i) => i.id === siteImage));

    const fieldList = await all(viewer, 'filter=field');
    assert.ok(fieldList.every((i) => i.kind === 'field_photo' && i.reviewStatus === 'approved'));
    assert.ok(fieldList.some((i) => i.id === lockedPhoto));
    assert.ok(fieldList.some((i) => i.id === openPhoto));
    assert.ok(!fieldList.some((i) => i.id === pendingPhoto), 'pending photos wait in Field entries, not here');

    const docs = await all(viewer, 'filter=documents');
    assert.ok(docs.every((i) => i.kind === 'document'));
    assert.ok(docs.some((i) => i.id === docMedia));

    const everything = await all(viewer, 'filter=all');
    assert.ok(!everything.some((i) => i.id === pendingPhoto));
  });

  test('an approved photo of people with no consent: listed for staff with the lock, 404 for the public', async () => {
    const item = (await get(viewer, `/api/admin/media/${lockedPhoto}`).expect(200)).body.item;
    assert.equal(item.usable, false);
    assert.equal(item.lock.code, 'no_consent');
    assert.equal(item.lock.message, 'Can’t be used publicly: no consent recorded.');
    await request.get(`/media/${lockedPhoto}`).expect(404);
    await get(viewer, `/media/${lockedPhoto}`).expect(200);
    await get(admin, `/media/${lockedPhoto}`).expect(200);
    const picker = await all(editor, 'filter=picker');
    assert.ok(!picker.some((i) => i.id === lockedPhoto), 'the picker offers only usable pictures');
    assert.ok(picker.some((i) => i.id === openPhoto), 'usable field photos sit alongside website images');
    assert.ok(picker.some((i) => i.id === siteImage));
    assert.ok(picker.every((i) => i.usable && i.kind !== 'document'));
    const onlyField = await all(editor, 'filter=picker&kind=field_photo');
    assert.ok(onlyField.length && onlyField.every((i) => i.kind === 'field_photo'));
  });

  test('linking a consent that allows photos unlocks it; viewers never see the consent itself', async () => {
    const c = await consent({ allowsPhoto: true });
    const res = await api(editor, 'patch', `/api/admin/media/${lockedPhoto}`).send({ consentIds: [c] }).expect(200);
    assert.equal(res.body.item.usable, true);
    assert.equal(res.body.item.lock, null);
    assert.equal(res.body.item.consents[0].id, c);
    await request.get(`/media/${lockedPhoto}`).expect(200);
    const asViewer = (await get(viewer, `/api/admin/media/${lockedPhoto}`).expect(200)).body.item;
    assert.deepEqual(asViewer.consents, []);
    assert.equal(asViewer.consentsHidden, true);
    assert.equal(asViewer.consentCount, 1);
    // Unlinking puts the lock back, and the public loses it at once.
    await api(editor, 'patch', `/api/admin/media/${lockedPhoto}`).send({ consentIds: [] }).expect(200);
    await request.get(`/media/${lockedPhoto}`).expect(404);
  });

  test('a consent that refuses photos locks the picture with its own reason', async () => {
    const photoId = await fieldPhoto({ projectId: project.id, people: 'yes' });
    const c = await consent({ allowsPhoto: false });
    const item = (await api(admin, 'patch', `/api/admin/media/${photoId}`).send({ consentIds: [c] }).expect(200)).body.item;
    assert.equal(item.lock.code, 'consent_refused');
  });

  test('search by description, project name and document title', async () => {
    const byAlt = await get(viewer, '/api/admin/media?q=zebra-striped').expect(200);
    assert.deepEqual(ids(byAlt), [siteImage]);
    const byProject = await all(viewer, `filter=field&q=${encodeURIComponent(project.name)}`);
    assert.ok(byProject.length >= 2 && byProject.every((i) => i.project?.id === project.id));
    const byTitle = await get(viewer, '/api/admin/media?q=flamingo').expect(200);
    assert.deepEqual(ids(byTitle), [docMedia]);
    // LIKE wildcards are matched literally, not as patterns.
    const wildcard = await get(viewer, '/api/admin/media?q=%25%25').expect(200);
    assert.ok(!ids(wildcard).includes(siteImage));
  });

  test('the Photos & files screen lists the same things, with the lock line', async () => {
    const page = await get(viewer, '/admin/media?filter=field').expect(200);
    assert.match(page.text, /Field photos you can use/);
    assert.match(page.text, /Can’t be used publicly: no consent recorded\./);
    assert.ok(!page.text.includes(pendingPhoto));
    assert.ok(!page.text.includes('data-media-upload-form'), 'viewers get no upload form');
    const asAdmin = await get(admin, '/admin/media').expect(200);
    assert.match(asAdmin.text, /data-media-upload-form/);
    const detail = await get(viewer, `/admin/media/${lockedPhoto}`).expect(200);
    assert.match(detail.text, /Only admins and editors can see consent records/);
  });
});

// ---------------------------------------------------------------------------------

describe('university board files stay private (§9.10)', () => {
  test('an application’s PDF is not in the library, even for its own search, and can’t be changed here', async () => {
    const pillar = await db('pillars').orderBy('id').first('id');
    const country = await db('countries').orderBy('code').first('code');
    const [problem] = await db('open_problems')
      .insert({ slug: `example-problem-${randomBytes(3).toString('hex')}`, title: 'Example problem', summary: 'Example', details: 'Example', pillar_id: pillar.id, is_example: true })
      .returning('id');
    const [record] = await db('crm_records').insert({ display_name: 'Example University', record_kind: 'organization', relationship_type: 'university', country_code: country.code, is_example: true }).returning('id');
    const [contact] = await db('crm_contacts').insert({ record_id: record.id, name: 'Example Lead', email: `lead-${randomBytes(3).toString('hex')}@example.org` }).returning('id');
    const [application] = await db('applications')
      .insert({
        problem_id: problem.id,
        record_id: record.id,
        contact_id: contact.id,
        team_name: 'Example team',
        university_name: 'Example University',
        program: 'Example program',
        team_size: 3,
        proposal_summary: 'Example proposal',
        requested_amount_usd: 100,
        proposed_start: '2027-01-01',
        proposed_end: '2027-06-01',
        access_token_hash: randomBytes(16).toString('hex'),
        access_token_expires_at: new Date(Date.now() + 86_400_000),
        is_example: true,
      })
      .returning('id');
    const data = pdf();
    const [m] = await db('media')
      .insert({ kind: 'document', mime_type: 'application/pdf', byte_size: data.length, sha256: sha256(data), review_status: 'approved', alt_text: 'Example applicant proposal pelican' })
      .returning('id');
    await db('media_blobs').insert({ media_id: m.id, data });
    await db('application_files').insert({ application_id: application.id, media_id: m.id });

    const list = await get(admin, '/api/admin/media?filter=documents&q=pelican').expect(200);
    assert.equal(list.body.total, 0);
    await get(viewer, `/api/admin/media/${m.id}`).expect(404);
    await api(admin, 'patch', `/api/admin/media/${m.id}`).send({ altText: 'x' }).expect(404);
    await api(admin, 'delete', `/api/admin/media/${m.id}`).expect(404);
    // The same bytes uploaded to the library become a separate, library-owned file.
    const again = await upload(admin, { data, filename: 'p.pdf', contentType: 'application/pdf' }).expect(201);
    assert.notEqual(again.body.item.id, m.id);
  });
});

// ---------------------------------------------------------------------------------

describe('changing details (§11.3 PATCH)', () => {
  test('description, caption and credit save, audited; viewers can’t change them', async () => {
    const { data, thumb } = photo();
    const { id } = (await upload(admin, { data, thumb }).expect(201)).body.item;
    const res = await api(editor, 'patch', `/api/admin/media/${id}`).send({ altText: '  Example: a new description ', caption: 'Example caption', credit: 'Example credit' }).expect(200);
    assert.equal(res.body.item.altText, 'Example: a new description');
    assert.equal(res.body.item.caption, 'Example caption');
    const cleared = await api(editor, 'patch', `/api/admin/media/${id}`).send({ caption: '' }).expect(200);
    assert.equal(cleared.body.item.caption, null);
    assert.ok(await db('audit_log').where({ action: 'media.update', entity_id: id }).first());
    await api(viewer, 'patch', `/api/admin/media/${id}`).send({ altText: 'No' }).expect(403);
    const tooLong = await api(editor, 'patch', `/api/admin/media/${id}`).send({ altText: 'x'.repeat(501) }).expect(400);
    assert.equal(tooLong.body.error.code, 'invalid_input');
    await api(editor, 'patch', `/api/admin/media/${id}`).send({ surprise: 1 }).expect(400);
  });

  test('a change touching a withdrawn consent is refused before anything is written', async () => {
    const project = await makeProject();
    const id = await fieldPhoto({ projectId: project.id, people: 'yes' });
    const c = await consent();
    await db('consent_records').where({ id: c }).update({ withdrawn_at: new Date(), withdrawn_by: admin.id, withdrawal_reason: 'Example reason' });
    const res = await api(admin, 'patch', `/api/admin/media/${id}`).send({ altText: 'Should not stick', consentIds: [c] }).expect(409);
    assert.equal(res.body.error.code, 'consent_withdrawn');
    assert.equal((await db('media').where({ id }).first()).alt_text, null);
  });

  test('a stale form is refused (409) instead of overwriting someone else’s change', async () => {
    const { data, thumb } = photo();
    const { id, updatedAt } = (await upload(admin, { data, thumb }).expect(201)).body.item;
    await api(admin, 'patch', `/api/admin/media/${id}`).send({ altText: 'First' }).expect(200);
    const stale = await api(editor, 'patch', `/api/admin/media/${id}`).send({ altText: 'Second', expectedUpdatedAt: updatedAt }).expect(409);
    assert.equal(stale.body.error.code, 'stale_update');
  });

  test('“nobody in it” can’t sit beside a linked consent', async () => {
    const project = await makeProject();
    const id = await fieldPhoto({ projectId: project.id, people: 'yes' });
    const c = await consent();
    await api(admin, 'patch', `/api/admin/media/${id}`).send({ consentIds: [c] }).expect(200);
    const res = await api(admin, 'patch', `/api/admin/media/${id}`).send({ peopleInPhoto: 'none' }).expect(422);
    assert.equal(res.body.error.code, 'consent_without_people');
  });

  test('a change that makes a used picture unusable moves the page to its fallback', async () => {
    const project = await makeProject();
    const id = await fieldPhoto({ projectId: project.id, people: 'none', altText: 'Example: a tank' });
    const block = await db('content_blocks').where({ key: 'global.brand.logo' }).first('id');
    await versions.saveDraft('content_block', block.id, { mediaId: id, altText: 'Example logo' }, { user: { id: admin.id } });
    await versions.publish('content_block', block.id, { user: { id: admin.id } });
    await api(admin, 'patch', `/api/admin/media/${id}`).send({ peopleInPhoto: 'unknown' }).expect(200);
    const live = await versions.getLive('content_block', block.id);
    assert.notEqual(live.mediaId, id, 'the live block no longer shows the picture');
  });
});

// ---------------------------------------------------------------------------------

describe('soft delete, blocked while in use (§8.4)', () => {
  test('a picture used by a website block can’t be deleted; the message names the place', async () => {
    const { data, thumb } = photo();
    const { id } = (await upload(admin, { data, thumb, fields: { altText: 'Example' } }).expect(201)).body.item;
    const block = await db('content_blocks').where({ key: 'global.brand.logo' }).first('id');
    await versions.saveDraft('content_block', block.id, { mediaId: id, altText: 'Example logo' }, { user: { id: admin.id } });

    const res = await api(editor, 'delete', `/api/admin/media/${id}`).expect(409);
    assert.equal(res.body.error.code, 'media_in_use');
    assert.match(res.body.error.message, /Logo in the top bar/);
    assert.equal(res.body.error.details.usedOn[0].kind, 'content_block');
    assert.equal((await db('media').where({ id }).first()).deleted_at, null);

    // The confirmation page says so up front, and its form gets the same answer.
    const confirm = await get(editor, `/admin/media/${id}/delete`).expect(200);
    assert.match(confirm.text, /can’t be deleted while it is used/);
    await form(editor, `/admin/media/${id}/delete`).expect(409);

    await versions.discardDraft('content_block', block.id, { user: { id: admin.id } });
    await api(editor, 'delete', `/api/admin/media/${id}`).expect(200);
    assert.ok((await db('media').where({ id }).first()).deleted_at, 'soft-deleted: the row stays');
    assert.ok(await db('media_blobs').where({ media_id: id }).first('media_id'), 'the bytes stay for the record');
    await request.get(`/media/${id}`).expect(404);
    const list = await get(admin, '/api/admin/media?filter=website&q=Example').expect(200);
    assert.ok(!list.body.items.some((i) => i.id === id));
    await get(admin, `/api/admin/media/${id}`).expect(404);
    assert.ok(await db('audit_log').where({ action: 'media.delete', entity_id: id }).first());
  });

  test('a PDF behind an Accountability document can’t be deleted until the document is removed', async () => {
    const { id } = (await upload(admin, { data: pdf(), filename: 'r.pdf', contentType: 'application/pdf' }).expect(201)).body.item;
    const [doc] = await db('public_documents').insert({ title: 'Example policy', category: 'policy', media_id: id }).returning('id');
    const res = await api(admin, 'delete', `/api/admin/media/${id}`).expect(409);
    assert.match(res.body.error.message, /Example policy/);
    await db('public_documents').where({ id: doc.id }).del();
    await api(admin, 'delete', `/api/admin/media/${id}`).expect(200);
  });

  test('viewers can’t delete', async () => {
    const { data, thumb } = photo();
    const { id } = (await upload(admin, { data, thumb }).expect(201)).body.item;
    await api(viewer, 'delete', `/api/admin/media/${id}`).expect(403);
  });
});

// ---------------------------------------------------------------------------------

describe('Replace keeps the id and swaps the bytes', () => {
  test('a website image takes new bytes; every use follows; the ETag changes', async () => {
    const first = photo(640, 480);
    const { id } = (await upload(admin, { ...first }).expect(201)).body.item;
    const before = await request.get(`/media/${id}`).expect(200);
    const next = photo(800, 400);
    const res = await api(admin, 'post', `/api/admin/media/${id}/replace`)
      .attach('file', next.data, 'new.jpg')
      .attach('thumb', next.thumb, 'new-thumb.jpg')
      .expect(200);
    assert.equal(res.body.changed, true);
    assert.equal(res.body.item.width, 800);
    const after = await request.get(`/media/${id}`).buffer(true).expect(200);
    assert.notEqual(after.headers.etag, before.headers.etag);
    assert.ok(Buffer.from(after.body).equals(next.data));
    assert.ok(await db('audit_log').where({ action: 'media.replace', entity_id: id }).first());
  });

  test('field photos and images with consents can’t be replaced; an image can’t become a PDF', async () => {
    const project = await makeProject();
    const fieldId = await fieldPhoto({ projectId: project.id });
    const next = photo();
    const res = await api(admin, 'post', `/api/admin/media/${fieldId}/replace`).attach('file', next.data, 'n.jpg').expect(422);
    assert.equal(res.body.error.code, 'cannot_replace');
    const { id } = (await upload(admin, photo()).expect(201)).body.item;
    const wrong = await api(admin, 'post', `/api/admin/media/${id}/replace`).attach('file', pdf(), 'x.pdf').expect(422);
    assert.equal(wrong.body.error.code, 'wrong_type');
  });

  test('with approval required, an editor can’t replace a file the website shows; an admin can (§4 ¹)', async () => {
    const shown = photo(640, 480);
    const { id: liveId } = (await upload(admin, { ...shown, fields: { altText: 'Example: hero picture', peopleInPhoto: 'none' } }).expect(201)).body.item;
    const block = await db('content_blocks').where({ key: 'home.hero.image' }).first('id');
    await versions.saveDraft('content_block', block.id, { mediaId: liveId, altText: 'Example hero' }, { user: { id: admin.id } });
    await versions.publish('content_block', block.id, { user: { id: admin.id } });
    const { id: unusedId } = (await upload(admin, photo()).expect(201)).body.item;
    const pdfBytes = pdf();
    const { id: pdfId } = (await upload(admin, { data: pdfBytes, filename: 'p.pdf', contentType: 'application/pdf' }).expect(201)).body.item;
    await db('public_documents').insert({ title: 'Example published policy', category: 'policy', media_id: pdfId, is_published: true, published_at: new Date(), published_by: admin.id });

    await withApproval(async () => {
      const next = photo(800, 400);
      const refused = await api(editor, 'post', `/api/admin/media/${liveId}/replace`).attach('file', next.data, 'n.jpg').attach('thumb', next.thumb, 'n-thumb.jpg').expect(403);
      assert.equal(refused.body.error.code, 'approval_required');
      assert.match(refused.body.error.message, /Picture at the top of the page/);
      assert.equal(refused.body.error.details.usedOn[0].kind, 'content_block');
      const still = await request.get(`/media/${liveId}`).buffer(true).expect(200);
      assert.ok(Buffer.from(still.body).equals(shown.data), 'visitors still get the approved picture');
      assert.equal(await db('audit_log').where({ action: 'media.replace', entity_id: liveId }).first(), undefined);

      // The detail page says so instead of offering a form that can only be refused.
      const page = await get(editor, `/admin/media/${liveId}`).expect(200);
      assert.match(page.text, /only an admin can replace it/);
      assert.doesNotMatch(page.text, /data-media-replace/);

      const doc = await api(editor, 'post', `/api/admin/media/${pdfId}/replace`).attach('file', pdf(), 'n.pdf').expect(403);
      assert.equal(doc.body.error.code, 'approval_required');
      assert.match(doc.body.error.message, /take the document off the website/);
      assert.ok(Buffer.from((await request.get(`/media/${pdfId}`).buffer(true).expect(200)).body).equals(pdfBytes), 'the published PDF is unchanged');

      // Nothing public changes: an unused image is the editor's to replace.
      const free = photo(500, 300);
      await api(editor, 'post', `/api/admin/media/${unusedId}/replace`).attach('file', free.data, 'f.jpg').attach('thumb', free.thumb, 'f-thumb.jpg').expect(200);

      const byAdmin = await api(admin, 'post', `/api/admin/media/${liveId}/replace`).attach('file', next.data, 'n.jpg').attach('thumb', next.thumb, 'n-thumb.jpg').expect(200);
      assert.equal(byAdmin.body.changed, true);
      assert.match((await get(admin, `/admin/media/${liveId}`).expect(200)).text, /data-media-replace/);
    });
  });
});

// ---------------------------------------------------------------------------------

describe('Website → Documents (§8.6)', () => {
  test('add with a PDF, publish (public can download), take down (404 again), each audited', async () => {
    const file = pdf();
    const created = await api(editor, 'post', '/admin/website/documents')
      .field('title', 'Example 2026 annual report')
      .field('category', 'annual_report')
      .field('periodLabel', '2026')
      .attach('file', file, { filename: 'annual.pdf', contentType: 'application/pdf' })
      .expect(303);
    assert.equal(created.headers.location, '/admin/website/documents');
    const doc = await db('public_documents').where({ title: 'Example 2026 annual report' }).first();
    assert.equal(doc.is_published, false);
    assert.equal(doc.period_label, '2026');
    await request.get(`/media/${doc.media_id}`).expect(404);

    const list = await get(viewer, '/admin/website/documents').expect(200);
    assert.match(list.text, /Example 2026 annual report/);
    assert.match(list.text, /Not published/);

    await form(editor, `/admin/website/documents/${doc.id}/publish`).expect(303);
    const published = await db('public_documents').where({ id: doc.id }).first();
    assert.equal(published.is_published, true);
    assert.equal(published.published_by, editor.id);
    const dl = await request.get(`/media/${doc.media_id}`).buffer(true).expect(200);
    assert.equal(dl.headers['content-type'], 'application/pdf');
    assert.match(dl.headers['content-disposition'], /attachment/);
    const page = await request.get('/about/accountability').expect(200);
    assert.match(page.text, /Example 2026 annual report/);

    await form(editor, `/admin/website/documents/${doc.id}/unpublish`).expect(303);
    await request.get(`/media/${doc.media_id}`).expect(404);
    const actions = await db('audit_log').where({ entity_type: 'public_document', entity_id: String(doc.id) }).orderBy('id').pluck('action');
    assert.deepEqual(actions, ['document.create', 'document.publish', 'document.unpublish']);
  });

  test('the form refuses a missing title or file and a non-PDF', async () => {
    const res = await api(admin, 'post', '/admin/website/documents').field('title', '').field('category', 'policy').expect(422);
    assert.match(res.text, /Write a title/);
    const noFile = await api(admin, 'post', '/admin/website/documents').field('title', 'Example policy').field('category', 'policy').expect(422);
    assert.match(noFile.text, /Choose a PDF/);
    const notPdf = await api(admin, 'post', '/admin/website/documents')
      .field('title', 'Example policy')
      .field('category', 'policy')
      .attach('file', photo().data, 'p.jpg')
      .expect(422);
    assert.match(notPdf.text, /must be PDF files/);
  });

  test('a PDF over 10 MB goes back to the form with the limit, not to an error page', async () => {
    const tooBig = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(10 * 1024 * 1024)]);
    const res = await api(admin, 'post', '/admin/website/documents').field('title', 'Example big report').field('category', 'annual_report').attach('file', tooBig, 'big.pdf').expect(303);
    assert.equal(res.headers.location, '/admin/website/documents/new');
    const form = await get(admin, '/admin/website/documents/new').expect(200);
    assert.match(form.text, /PDFs up to 10 MB/);
    assert.equal(await db('public_documents').where({ title: 'Example big report' }).first(), undefined);
  });

  test('edit, choose a library PDF, remove: the PDF stays in Photos & files', async () => {
    const a = (await upload(admin, { data: pdf(), filename: 'a.pdf', contentType: 'application/pdf' }).expect(201)).body.item.id;
    const b = (await upload(admin, { data: pdf(), filename: 'b.pdf', contentType: 'application/pdf' }).expect(201)).body.item.id;
    await api(admin, 'post', '/admin/website/documents').field('title', 'Example governance paper').field('category', 'governance').field('mediaId', a).expect(303);
    const doc = await db('public_documents').where({ title: 'Example governance paper' }).first();
    assert.equal(doc.media_id, a);
    await api(admin, 'post', `/admin/website/documents/${doc.id}`).field('title', 'Example governance paper, 2026').field('category', 'governance').field('mediaId', b).expect(303);
    const changed = await db('public_documents').where({ id: doc.id }).first();
    assert.equal(changed.title, 'Example governance paper, 2026');
    assert.equal(changed.media_id, b);
    const detail = await get(admin, `/api/admin/media/${b}`).expect(200);
    assert.ok(detail.body.item.usedOn.some((u) => u.kind === 'public_document' && u.id === doc.id));
    await get(admin, `/admin/website/documents/${doc.id}/delete`).expect(200);
    await form(admin, `/admin/website/documents/${doc.id}/delete`).expect(303);
    assert.equal(await db('public_documents').where({ id: doc.id }).first(), undefined);
    assert.equal((await db('media').where({ id: b }).first()).deleted_at, null);
    assert.ok(await db('audit_log').where({ action: 'document.delete', entity_id: String(doc.id) }).first());
  });

  test('viewers look but can’t change; with approval required, only an admin publishes', async () => {
    const file = (await upload(admin, { data: pdf(), filename: 'c.pdf', contentType: 'application/pdf' }).expect(201)).body.item.id;
    const [doc] = await db('public_documents').insert({ title: 'Example legal paper', category: 'legal', media_id: file }).returning('id');
    await get(viewer, `/admin/website/documents/${doc.id}`).expect(200);
    await form(viewer, `/admin/website/documents/${doc.id}/publish`).expect(403);
    await api(viewer, 'post', '/admin/website/documents').field('title', 'x').field('category', 'legal').expect(403);

    await db('settings').where({ key: 'require_publish_approval' }).update({ value: JSON.stringify(true) });
    const { clearSettingsCache } = await import('../../src/services/settings.js');
    clearSettingsCache();
    try {
      await form(editor, `/admin/website/documents/${doc.id}/publish`).expect(303);
      assert.equal((await db('public_documents').where({ id: doc.id }).first()).is_published, false, 'the editor’s publish is refused');
      await form(admin, `/admin/website/documents/${doc.id}/publish`).expect(303);
      assert.equal((await db('public_documents').where({ id: doc.id }).first()).is_published, true);
      // Taking a document down never waits for approval.
      await form(editor, `/admin/website/documents/${doc.id}/unpublish`).expect(303);
      assert.equal((await db('public_documents').where({ id: doc.id }).first()).is_published, false);
    } finally {
      await db('settings').where({ key: 'require_publish_approval' }).update({ value: JSON.stringify(false) });
      clearSettingsCache();
    }
  });

  test('with approval required, an editor can’t change a published document; the public copy stays as approved', async () => {
    const original = pdf();
    const { id: fileId } = (await upload(admin, { data: original, filename: 'annual.pdf', contentType: 'application/pdf' }).expect(201)).body.item;
    const [doc] = await db('public_documents').insert({ title: 'Example approved annual report', category: 'annual_report', period_label: '2026', media_id: fileId }).returning('id');
    await form(admin, `/admin/website/documents/${doc.id}/publish`).expect(303);
    const mediaCount = async () => Number((await db('media').count({ n: '*' }).first()).n);

    await withApproval(async () => {
      const page = await get(editor, `/admin/website/documents/${doc.id}`).expect(200);
      assert.match(page.text, /only an admin can change a published document/);
      assert.doesNotMatch(page.text, /Save changes/);

      const before = await mediaCount();
      const swapped = pdf();
      const refused = await api(editor, 'post', `/admin/website/documents/${doc.id}`)
        .field('title', 'Example annual report (edited by editor)')
        .field('category', 'annual_report')
        .field('periodLabel', '2026')
        .attach('file', swapped, { filename: 'swap.pdf', contentType: 'application/pdf' })
        .expect(403);
      assert.match(refused.text, /only an admin can change a published document/);
      const row = await db('public_documents').where({ id: doc.id }).first();
      assert.equal(row.title, 'Example approved annual report');
      assert.equal(row.media_id, fileId);
      assert.equal(await mediaCount(), before, 'the refused upload was not kept');
      const publicPage = await request.get('/about/accountability').expect(200);
      assert.match(publicPage.text, /Example approved annual report/);
      assert.doesNotMatch(publicPage.text, /edited by editor/);
      assert.ok(Buffer.from((await request.get(`/media/${fileId}`).buffer(true).expect(200)).body).equals(original));

      // Saving the form unchanged is not a change, so it isn't refused.
      await api(editor, 'post', `/admin/website/documents/${doc.id}`).field('title', 'Example approved annual report').field('category', 'annual_report').field('periodLabel', '2026').expect(303);

      // Taken off the website, it is the editor's to change again; an admin republishes.
      await form(editor, `/admin/website/documents/${doc.id}/unpublish`).expect(303);
      await api(editor, 'post', `/admin/website/documents/${doc.id}`).field('title', 'Example annual report, corrected').field('category', 'annual_report').field('periodLabel', '2026').expect(303);
      assert.equal((await db('public_documents').where({ id: doc.id }).first()).title, 'Example annual report, corrected');
      await form(admin, `/admin/website/documents/${doc.id}/publish`).expect(303);

      // An admin may change a published document directly.
      await api(admin, 'post', `/admin/website/documents/${doc.id}`).field('title', 'Example annual report 2026').field('category', 'annual_report').field('periodLabel', '2026').expect(303);
      const final = await db('public_documents').where({ id: doc.id }).first();
      assert.equal(final.title, 'Example annual report 2026');
      assert.equal(final.is_published, true);
    });
  });
});
