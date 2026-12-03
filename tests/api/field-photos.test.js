// Field photo uploads, PUT /api/field/photos/:id (§10.4, §11.2, §15 uploads): photo
// idempotency (§21.1 #2), byte-level type and EXIF checks, and the consent rule for
// photos of people (§2.5).
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() signs in two field workers with signedInCookie(), puts both on a
// new project and has the first post an entry, so every photo test has a post to attach
// to. Photos are real JPEG files from tests/fixtures (a clean one, one with EXIF GPS, a
// thumbnail and a PNG) or made in memory by make-fixtures.mjs. Uploads go to the real
// PUT /api/field/photos/:id route as multipart, the way the phone's sync sends them; one
// test opens a raw socket instead, because supertest always sends a whole body.
// Why it matters: phones upload over weak mobile networks and retry. A retry must never
// make a second copy, a half-sent photo must never be stored, and a photo must never
// reach the server still carrying the GPS position or a person's picture without
// consent.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';
import { makeJpeg, withExifGps } from '../fixtures/make-fixtures.mjs';

const { app, request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

// The fixture photos and a sha256 helper: the phone sends each photo's SHA-256 with it,
// and the server checks it against the bytes it received.
const fixture = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
const CLEAN = fixture('photo-clean.jpg');
const EXIF = fixture('photo-exif-gps.jpg');
const THUMB = fixture('thumb-clean.jpg');
const PNG = fixture('image.png');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
let seq = 0;

// A project with these accounts on its field team.
async function projectFor(...members) {
  seq += 1;
  const type = await db('project_types').where({ name: 'Small business' }).first();
  const [p] = await db('projects')
    .insert({
      slug: `photos-test-${seq}`,
      name: `Photos test ${seq}`,
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id,
      province_id: (await db('provinces').first('id')).id,
      area_label: 'Example area',
      start_date: today,
      status: 'active',
      is_example: true,
    })
    .returning('id');
  await db('project_assignments').insert(members.map((m) => ({ project_id: p.id, user_id: m.id })));
  return p.id;
}

// The field app's two calls for one photo: postReport() sends the entry the photo
// belongs to, and put() uploads the photo, its thumbnail and its meta (JSON, as a text
// field or as a file part).
function field(cookie) {
  const send = (method, url) => request[method](url).set('Cookie', cookie).set('X-SRCA-Client', 'field');
  return {
    postReport: async (projectId) => {
      const id = randomUUID();
      await send('post', '/api/field/reports')
        .send({
          id,
          projectId,
          entryType: 'visit',
          visitDate: today,
          deviceCreatedAt: new Date().toISOString(),
          note: 'Photo post',
          checkinIds: [],
          metrics: {},
          gps: { status: 'unavailable' },
          consentIds: [],
          photoIds: [],
          appVersion: 'test-1',
        })
        .expect(201);
      return id;
    },
    postConsent: async () => {
      const id = randomUUID();
      await send('post', '/api/field/consents')
        .send([
          {
            id,
            consenterName: 'Example Person',
            relationship: 'self',
            subjectKind: 'adult',
            allowsPhoto: true,
            allowsStory: false,
            allowsName: false,
            method: 'signed_paper',
            obtainedAt: new Date().toISOString(),
          },
        ])
        .expect(200);
      return id;
    },
    /** PUT a photo; meta goes as a text field unless metaAsFile. */
    put: (id, { photo = CLEAN, thumb = THUMB, meta, metaAsFile = false }) => {
      let req = send('put', `/api/field/photos/${id}`).attach('photo', photo, { filename: `${id}.jpg`, contentType: 'image/jpeg' });
      if (thumb) req = req.attach('thumb', thumb, { filename: `${id}-thumb.jpg`, contentType: 'image/jpeg' });
      const json = JSON.stringify(meta);
      return metaAsFile ? req.attach('meta', Buffer.from(json), { filename: 'meta.json', contentType: 'application/json' }) : req.field('meta', json);
    },
  };
}

// The meta the phone sends with a photo, valid by default: no people in it, so no
// consent is needed.
const metaFor = (reportId, photo = CLEAN, extra = {}) => ({
  reportId,
  sha256: sha(photo),
  width: 320,
  height: 240,
  takenAt: new Date().toISOString(),
  peopleInPhoto: 'none',
  keepInternal: false,
  consentIds: [],
  ...extra,
});

// Count rows in a table, for "nothing was stored" checks.
const count = async (table, where) => Number((await db(table).where(where).count({ n: '*' }))[0].n);

let worker;
let other;
let me;
let reportId;
before(async () => {
  await resetRateLimits();
  worker = await signedInCookie(['field']);
  other = await signedInCookie(['field']);
  me = field(worker.cookie);
  reportId = await me.postReport(await projectFor(worker, other));
});

// §21.1 #2: the phone chooses each photo's id, so a resend of the same photo (same id,
// same bytes) is acknowledged without a second copy, and the same id with other bytes is
// a conflict.
describe('photo idempotency (§21.1 #2)', () => {
  test('same id and SHA-256 sent twice: one row, and the repeat is a 200', async () => {
    const id = randomUUID();
    const first = await me.put(id, { meta: metaFor(reportId) }).expect(201);
    assert.deepEqual(first.body, { id, reviewStatus: 'pending' });
    const second = await me.put(id, { meta: metaFor(reportId) }).expect(200);
    assert.deepEqual(second.body, { id, duplicate: true, reviewStatus: 'pending' });
    assert.equal(await count('media', { id }), 1);
    assert.equal(await count('media_blobs', { media_id: id }), 1);
  });

  test('same id with different content is a 409 and the first photo stays', async () => {
    const id = randomUUID();
    await me.put(id, { meta: metaFor(reportId) }).expect(201);
    const different = makeJpeg({ seed: 7 });
    const res = await me.put(id, { photo: different, meta: metaFor(reportId, different) }).expect(409);
    assert.equal(res.body.error.code, 'id_conflict');
    assert.equal((await db('media').where({ id }).first('sha256')).sha256, sha(CLEAN));
  });

  test("an id already used by someone else's photo is a 409", async () => {
    const id = randomUUID();
    await me.put(id, { meta: metaFor(reportId) }).expect(201);
    const theirReport = await field(other.cookie).postReport(await projectFor(other));
    await field(other.cookie).put(id, { meta: metaFor(theirReport) }).expect(409);
  });
});

describe('a connection that drops mid-upload (§10.7 rule 5.3)', () => {
  // Field networks cut out partway through a photo. Nothing half-received may be
  // stored, and the phone's retry of the same id must then go through as a first try.
  test('half a body stores nothing, and the same id then arrives whole', async () => {
    const id = randomUUID();
    const boundary = `srca-test-${randomUUID()}`;
    const part = (headers, data) => Buffer.concat([Buffer.from(`--${boundary}\r\n${headers}\r\n\r\n`), data, Buffer.from('\r\n')]);
    const body = Buffer.concat([
      part('Content-Disposition: form-data; name="meta"', Buffer.from(JSON.stringify(metaFor(reportId)))),
      part(`Content-Disposition: form-data; name="photo"; filename="${id}.jpg"\r\nContent-Type: image/jpeg`, CLEAN),
      part(`Content-Disposition: form-data; name="thumb"; filename="${id}-thumb.jpg"\r\nContent-Type: image/jpeg`, THUMB),
      Buffer.from(`--${boundary}--\r\n`),
    ]);

    // A real socket: supertest always sends the whole body.
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const received = new Promise((resolve) => server.once('request', (req) => req.once('close', resolve)));
      const client = http.request({
        host: '127.0.0.1',
        port: server.address().port,
        method: 'PUT',
        path: `/api/field/photos/${id}`,
        headers: {
          Cookie: worker.cookie,
          'X-SRCA-Client': 'field',
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': body.length,
        },
      });
      const answered = new Promise((resolve) => {
        client.once('response', (res) => resolve(res.statusCode));
        client.once('error', () => resolve(null));
      });
      client.write(body.subarray(0, Math.floor(body.length / 2)));
      // Long enough for the session lookup to finish and the upload parser to start.
      await new Promise((resolve) => setTimeout(resolve, 150));
      client.destroy();
      assert.equal(await answered, null, 'the phone gets no answer, so it keeps the photo');
      await received;
      // The parser's abort reaches the error handler on a later turn.
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      server.close();
    }
    assert.equal(await count('media', { id }), 0);
    assert.equal(await count('media_blobs', { media_id: id }), 0);

    const retry = await me.put(id, { meta: metaFor(reportId) }).expect(201);
    assert.deepEqual(retry.body, { id, reviewStatus: 'pending' });
  });
});

// What lands in the database: a pending-review media row, its bytes and thumbnail, with
// the size read from the JPEG itself rather than trusted from the phone.
describe('what is stored', () => {
  test('a field photo row, pending review, with its bytes and thumbnail', async () => {
    const id = randomUUID();
    const takenAt = '2026-11-20T03:04:05.000Z';
    await me.put(id, { meta: metaFor(reportId, CLEAN, { takenAt, width: 999 }) }).expect(201);
    const row = await db('media').where({ id }).first();
    assert.equal(row.kind, 'field_photo');
    assert.equal(row.mime_type, 'image/jpeg');
    assert.equal(row.review_status, 'pending');
    assert.equal(row.report_id, reportId);
    assert.equal(row.uploaded_by, worker.id);
    assert.equal(row.people_in_photo, 'none');
    assert.equal(row.keep_internal, false);
    assert.equal(row.sha256, sha(CLEAN));
    assert.equal(row.byte_size, CLEAN.length);
    // The size is read from the JPEG, not taken from the phone's claim.
    assert.equal(row.width, 320);
    assert.equal(row.height, 240);
    assert.equal(row.taken_at.toISOString(), takenAt);
    const blob = await db('media_blobs').where({ media_id: id }).first();
    assert.ok(blob.data.equals(CLEAN));
    assert.ok(blob.thumb.equals(THUMB));
  });

  test('meta may also arrive as a JSON part, and the thumbnail may be left out', async () => {
    const id = randomUUID();
    await me.put(id, { meta: metaFor(reportId), metaAsFile: true, thumb: null }).expect(201);
    assert.equal((await db('media_blobs').where({ media_id: id }).first()).thumb, null);
  });
});

describe('D8: a project made a draft or deleted after its post was accepted', () => {
  test('the photos of that post still arrive (decided: a post is never left half-sent, and none is lost if the project comes back)', async () => {
    const projectId = await projectFor(worker);
    const post = await me.postReport(projectId);
    await db('projects').where({ id: projectId }).update({ deleted_at: db.fn.now() });
    const id = randomUUID();
    const res = await me.put(id, { meta: metaFor(post) }).expect(201);
    assert.deepEqual(res.body, { id, reviewStatus: 'pending' });
    // A new post to it is refused (field-forms.test.js covers D8 for posts and revisions).
    const refused = await request
      .post('/api/field/reports')
      .set('Cookie', worker.cookie)
      .set('X-SRCA-Client', 'field')
      .send({ id: randomUUID(), projectId, entryType: 'visit', visitDate: today, deviceCreatedAt: new Date().toISOString(), note: 'After', checkinIds: [], metrics: {}, gps: { status: 'unavailable' }, consentIds: [], photoIds: [], appVersion: 'test-1' })
      .expect(403);
    assert.equal(refused.body.error.code, 'not_assigned');
  });
});

// Byte checks: anything that can hide a location or a name (EXIF, IPTC, a second image
// after the end marker, metadata chunks in PNG and WebP) is refused, because §2.7 keeps
// exact places off the public site and a photo can carry one.
describe('byte checks (§10.4, §15)', () => {
  test('a JPEG that still has EXIF (GPS) is refused with 422 and nothing is stored', async () => {
    const id = randomUUID();
    const res = await me.put(id, { photo: EXIF, meta: metaFor(reportId, EXIF) }).expect(422);
    assert.equal(res.body.error.code, 'exif_present');
    assert.equal(await count('media', { id }), 0);
  });

  test('a thumbnail with EXIF is refused too', async () => {
    const res = await me.put(randomUUID(), { thumb: withExifGps(THUMB), meta: metaFor(reportId) }).expect(422);
    assert.equal(res.body.error.code, 'exif_present');
  });

  // A browser stops at the end-of-image marker, so a second picture after it (the
  // Multi-Picture layout, or two files joined) is invisible yet downloadable with its GPS.
  test('a JPEG hiding a second, EXIF-bearing image after its end is refused and nothing is stored', async () => {
    const id = randomUUID();
    const joined = Buffer.concat([CLEAN, EXIF]);
    const res = await me.put(id, { photo: joined, meta: metaFor(reportId, joined) }).expect(422);
    assert.equal(res.body.error.code, 'exif_present');
    assert.deepEqual(res.body.error.details.metadata, ['trailing', 'exif']);
    assert.equal(await count('media', { id }), 0);
    assert.equal(await count('media_blobs', { media_id: id }), 0);
  });

  test('any other data after the end is refused; zero padding is not', async () => {
    const hidden = Buffer.concat([CLEAN, Buffer.from('lat=-9.43;lon=159.95', 'latin1')]);
    const res = await me.put(randomUUID(), { photo: hidden, meta: metaFor(reportId, hidden) }).expect(422);
    assert.equal(res.body.error.code, 'exif_present');
    assert.deepEqual(res.body.error.details.metadata, ['trailing']);
    const thumbRes = await me.put(randomUUID(), { thumb: Buffer.concat([THUMB, EXIF]), meta: metaFor(reportId) }).expect(422);
    assert.equal(thumbRes.body.error.code, 'exif_present');
    const padded = Buffer.concat([makeJpeg({ seed: 11 }), Buffer.alloc(64)]);
    await me.put(randomUUID(), { photo: padded, meta: metaFor(reportId, padded) }).expect(201);
  });

  test('an APP13 (Photoshop / IPTC) block, or EXIF moved out of APP1, is refused', async () => {
    const payload = Buffer.from('Photoshop 3.0\0', 'latin1');
    const head = Buffer.from([0xff, 0xed, 0, 0]);
    head.writeUInt16BE(payload.length + 2, 2);
    const withIptc = Buffer.concat([CLEAN.subarray(0, 2), head, payload, CLEAN.subarray(2)]);
    const res = await me.put(randomUUID(), { photo: withIptc, meta: metaFor(reportId, withIptc) }).expect(422);
    assert.equal(res.body.error.code, 'exif_present');
    assert.deepEqual(res.body.error.details.metadata, ['iptc']);

    const inApp2 = Buffer.from(EXIF);
    inApp2[EXIF.indexOf(Buffer.from([0xff, 0xe1])) + 1] = 0xe2;
    const res2 = await me.put(randomUUID(), { photo: inApp2, meta: metaFor(reportId, inApp2) }).expect(422);
    assert.deepEqual(res2.body.error.details.metadata, ['exif']);
  });

  // PNG and WebP aren't field uploads, but the admin media library (§8.4) shares these
  // checks, so the same trailer rule is pinned here for them.
  test('PNG and WebP trailers count as metadata too', async () => {
    const { findMetadata, hasExif } = await import('../../src/services/media.js');
    assert.deepEqual(findMetadata(PNG), []);
    assert.deepEqual(findMetadata(Buffer.concat([PNG, EXIF])), ['trailing', 'exif']);
    assert.deepEqual(findMetadata(Buffer.concat([PNG, Buffer.alloc(8)])), []);

    const riff = (chunks) => {
      const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), ...chunks]);
      const head = Buffer.from('RIFF\0\0\0\0', 'latin1');
      head.writeUInt32LE(body.length, 4);
      return Buffer.concat([head, body]);
    };
    const chunk = (type, data) => {
      const head = Buffer.alloc(8);
      head.write(type, 0, 'latin1');
      head.writeUInt32LE(data.length, 4);
      return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
    };
    const webp = riff([chunk('VP8L', Buffer.from([0x2f, 0, 0, 0, 0]))]);
    assert.deepEqual(findMetadata(webp), []);
    assert.deepEqual(findMetadata(riff([chunk('VP8L', Buffer.from([0x2f, 0, 0, 0, 0])), chunk('EXIF', Buffer.from('MM\0*'))])), ['exif']);
    assert.deepEqual(findMetadata(Buffer.concat([webp, Buffer.from('hidden', 'latin1')])), ['trailing']);
    assert.equal(hasExif(Buffer.concat([webp, EXIF])), true);
    assert.equal(hasExif(CLEAN), false);
  });

  test('PNG text chunks holding a metadata block (ImageMagick "Raw profile type …") count too', async () => {
    const { findMetadata } = await import('../../src/services/media.js');
    // After IHDR (8-byte signature + 25-byte chunk); the walker doesn't check CRCs.
    const withText = (type, keyword, text) => {
      const data = Buffer.concat([Buffer.from(`${keyword}\0`, 'latin1'), Buffer.from(text, 'latin1')]);
      const head = Buffer.alloc(8);
      head.writeUInt32BE(data.length, 0);
      head.write(type, 4, 'latin1');
      return Buffer.concat([PNG.subarray(0, 33), head, data, Buffer.alloc(4), PNG.subarray(33)]);
    };
    assert.deepEqual(findMetadata(withText('tEXt', 'Raw profile type exif', '\nexif\n 20\n457869660000')), ['exif']);
    assert.deepEqual(findMetadata(withText('zTXt', 'Raw profile type APP1', '\0compressed')), ['exif']);
    assert.deepEqual(findMetadata(withText('tEXt', 'Raw profile type iptc', '\niptc\n 4\n1c02')), ['iptc']);
    assert.deepEqual(findMetadata(withText('iTXt', 'XML:com.adobe.xmp', '\0\0\0\0<x:xmpmeta/>')), ['xmp']);
    // Ordinary text and colour profiles carry nothing about a place or a person.
    assert.deepEqual(findMetadata(withText('tEXt', 'Software', 'Example editor')), []);
    assert.deepEqual(findMetadata(withText('zTXt', 'Raw profile type icc', '\0compressed')), []);
  });

  test('a file that is not a JPEG by its bytes is refused, whatever it claims to be', async () => {
    const res = await me.put(randomUUID(), { photo: PNG, meta: metaFor(reportId, PNG) }).expect(422);
    assert.equal(res.body.error.code, 'unsupported_file');
    const truncated = CLEAN.subarray(0, 700);
    const cut = await me.put(randomUUID(), { photo: truncated, meta: metaFor(reportId, truncated) }).expect(422);
    assert.equal(cut.body.error.code, 'unreadable_image');
  });

  test('the SHA-256 must match the bytes received', async () => {
    const res = await me.put(randomUUID(), { meta: metaFor(reportId, CLEAN, { sha256: sha(Buffer.from('something else')) }) }).expect(422);
    assert.equal(res.body.error.code, 'sha256_mismatch');
  });

  test('size limits: photo 3 MB, thumbnail 200 KB (413)', async () => {
    const bigThumb = Buffer.concat([THUMB, Buffer.alloc(201 * 1024)]);
    const thumbRes = await me.put(randomUUID(), { thumb: bigThumb, meta: metaFor(reportId) }).expect(413);
    assert.equal(thumbRes.body.error.code, 'too_large');
    const bigPhoto = Buffer.concat([CLEAN, Buffer.alloc(3 * 1024 * 1024)]);
    const photoRes = await me.put(randomUUID(), { photo: bigPhoto, meta: metaFor(reportId, bigPhoto) }).expect(413);
    assert.equal(photoRes.body.error.code, 'too_large');
  });
});

// §2.5: a photo with people in it is usable only with each person's consent, unless the
// worker marks it for staff only (kept internal).
describe('people in photos need consent (§2.5, §10.3)', () => {
  test('people, no consent and not kept internal → 422', async () => {
    const id = randomUUID();
    const res = await me.put(id, { meta: metaFor(reportId, CLEAN, { peopleInPhoto: 'yes' }) }).expect(422);
    assert.equal(res.body.error.code, 'consent_required');
    assert.equal(await count('media', { id }), 0);
  });

  test('consents with "no people" (or "did not say") → 422, nothing stored', async () => {
    const consentId = await me.postConsent();
    for (const peopleInPhoto of ['none', 'unknown']) {
      const id = randomUUID();
      const res = await me.put(id, { meta: metaFor(reportId, CLEAN, { peopleInPhoto, consentIds: [consentId] }) }).expect(422);
      assert.equal(res.body.error.code, 'consent_without_people');
      assert.equal(await count('media', { id }), 0);
    }
  });

  test('people kept internal are accepted without consent, and stay internal', async () => {
    const id = randomUUID();
    await me.put(id, { meta: metaFor(reportId, CLEAN, { peopleInPhoto: 'yes', keepInternal: true }) }).expect(201);
    const row = await db('media').where({ id }).first();
    assert.equal(row.people_in_photo, 'yes');
    assert.equal(row.keep_internal, true);
  });

  test("people with each person's consent: linked to the photo and to its post", async () => {
    const consentA = await me.postConsent();
    const consentB = await me.postConsent();
    const id = randomUUID();
    await me.put(id, { meta: metaFor(reportId, CLEAN, { peopleInPhoto: 'yes', consentIds: [consentA, consentB] }) }).expect(201);
    const links = await db('media_consents').where({ media_id: id }).orderBy('consent_record_id').pluck('consent_record_id');
    assert.deepEqual(links, [consentA, consentB].sort());
    const reports = await db('consent_records').whereIn('id', [consentA, consentB]).pluck('report_id');
    assert.deepEqual(reports, [reportId, reportId]);
  });

  test("a consent that hasn't arrived, or is someone else's, is refused", async () => {
    const res = await me.put(randomUUID(), { meta: metaFor(reportId, CLEAN, { peopleInPhoto: 'yes', consentIds: [randomUUID()] }) }).expect(422);
    assert.equal(res.body.error.code, 'consent_not_found');
    const theirs = await field(other.cookie).postConsent();
    const res2 = await me.put(randomUUID(), { meta: metaFor(reportId, CLEAN, { peopleInPhoto: 'yes', consentIds: [theirs] }) }).expect(422);
    assert.equal(res2.body.error.code, 'consent_not_found');
  });
});

// A photo belongs to one post, and only its author's post.
describe('the post a photo belongs to', () => {
  test("a photo for a post that hasn't arrived is a 404; for someone else's post a 403", async () => {
    const missing = await me.put(randomUUID(), { meta: metaFor(randomUUID()) }).expect(404);
    assert.equal(missing.body.error.code, 'report_not_found');
    const theirReport = await field(other.cookie).postReport(await projectFor(other));
    const res = await me.put(randomUUID(), { meta: metaFor(theirReport) }).expect(403);
    assert.equal(res.body.error.code, 'not_your_report');
  });

  test('missing or unreadable meta is a 400', async () => {
    const res = await request
      .put(`/api/field/photos/${randomUUID()}`)
      .set('Cookie', worker.cookie)
      .set('X-SRCA-Client', 'field')
      .attach('photo', CLEAN, { filename: 'p.jpg', contentType: 'image/jpeg' })
      .field('meta', '{not json')
      .expect(400);
    assert.equal(res.body.error.code, 'invalid_input');
    await me.put('not-a-uuid', { meta: metaFor(reportId) }).expect(400);
  });
});

describe('final sweep: a daily allowance per account (SC-2, BB-2)', () => {
  // One account (or a lost phone still signed in) could otherwise store about 7 GB an
  // hour under the request limit alone. A fake row stands for a day's uploads.
  test('over the day\'s bytes: 429 upload_quota with Retry-After, nothing stored; a photo already held still gets its 200', async () => {
    const { FIELD_QUOTA } = await import('../../src/services/field-quota.js');
    const heavy = await signedInCookie(['field']);
    const mine = field(heavy.cookie);
    const report = await mine.postReport(await projectFor(heavy));
    const held = randomUUID();
    await mine.put(held, { meta: metaFor(report) }).expect(201);
    await db('media').insert({
      kind: 'field_photo', mime_type: 'image/jpeg', width: 1, height: 1, byte_size: FIELD_QUOTA.uploadBytes,
      sha256: 'f'.repeat(64), uploaded_by: heavy.id, review_status: 'pending',
    });
    const id = randomUUID();
    const res = await mine.put(id, { meta: metaFor(report) }).expect(429);
    assert.equal(res.body.error.code, 'upload_quota');
    assert.equal(res.headers['retry-after'], String(FIELD_QUOTA.retryAfterSeconds));
    assert.equal(await count('media', { id }), 0);
    // The phone's resend of one that did arrive is still acknowledged.
    await mine.put(held, { meta: metaFor(report) }).expect(200);
    // Another account is not affected.
    await me.put(randomUUID(), { meta: metaFor(reportId) }).expect(201);
  });

  test('over the day\'s number of photos: 429 too', async () => {
    const { FIELD_QUOTA } = await import('../../src/services/field-quota.js');
    const busy = await signedInCookie(['field']);
    const report = await field(busy.cookie).postReport(await projectFor(busy));
    await db('media').insert(
      Array.from({ length: FIELD_QUOTA.uploads }, (_, i) => ({
        kind: 'field_photo', mime_type: 'image/jpeg', width: 1, height: 1, byte_size: 10,
        sha256: String(i).padStart(64, '0'), uploaded_by: busy.id, review_status: 'pending',
      })),
    );
    const res = await field(busy.cookie).put(randomUUID(), { meta: metaFor(report) }).expect(429);
    assert.equal(res.body.error.code, 'upload_quota');
    // Uploads older than the window no longer count.
    await db('media').where({ uploaded_by: busy.id }).update({ created_at: db.raw(`now() - interval '25 hours'`) });
    await field(busy.cookie).put(randomUUID(), { meta: metaFor(report) }).expect(201);
  });

  // The check before the body is read can't know the photo's size, and photos sent at
  // once all passed it together (security review). The binding check runs again under
  // a per-account lock, with the photo's bytes, in the transaction that stores it.
  test('a photo that would take the account past the bytes is refused once its size is known', async () => {
    const { FIELD_QUOTA } = await import('../../src/services/field-quota.js');
    const near = await signedInCookie(['field']);
    const mine = field(near.cookie);
    const report = await mine.postReport(await projectFor(near));
    await db('media').insert({
      kind: 'field_photo', mime_type: 'image/jpeg', width: 1, height: 1, byte_size: FIELD_QUOTA.uploadBytes - 10,
      sha256: 'a'.repeat(64), uploaded_by: near.id, review_status: 'pending',
    });
    const id = randomUUID();
    const res = await mine.put(id, { meta: metaFor(report) }).expect(429);
    assert.equal(res.body.error.code, 'upload_quota');
    assert.equal(res.headers['retry-after'], String(FIELD_QUOTA.retryAfterSeconds));
    assert.equal(await count('media', { id }), 0);
  });

  test('photos sent at once cannot pass the cap together: room for one stores exactly one', async () => {
    const { FIELD_QUOTA } = await import('../../src/services/field-quota.js');
    const racer = await signedInCookie(['field']);
    const mine = field(racer.cookie);
    const report = await mine.postReport(await projectFor(racer));
    // Room for one more photo, not two.
    await db('media').insert({
      kind: 'field_photo', mime_type: 'image/jpeg', width: 1, height: 1, byte_size: FIELD_QUOTA.uploadBytes - Math.floor(CLEAN.length * 1.5),
      sha256: 'b'.repeat(64), uploaded_by: racer.id, review_status: 'pending',
    });
    const ids = Array.from({ length: 5 }, () => randomUUID());
    const answers = await Promise.all(ids.map((id) => mine.put(id, { meta: metaFor(report) })));
    assert.deepEqual(answers.map((r) => r.status).sort(), [201, 429, 429, 429, 429]);
    for (const r of answers.filter((a) => a.status === 429)) assert.equal(r.body.error.code, 'upload_quota');
    const used = await db('media').where({ uploaded_by: racer.id }).sum({ bytes: 'byte_size' }).first();
    assert.ok(Number(used.bytes) <= FIELD_QUOTA.uploadBytes, `stored ${used.bytes} bytes, over the cap`);
    assert.equal(await db('media').whereIn('id', ids).count('* as n').first().then((r) => Number(r.n)), 1);
  });

  test('the same photo sent twice at once near the cap: one 201, one 200 duplicate, not a 429', async () => {
    const { FIELD_QUOTA } = await import('../../src/services/field-quota.js');
    const twice = await signedInCookie(['field']);
    const mine = field(twice.cookie);
    const report = await mine.postReport(await projectFor(twice));
    await db('media').insert({
      kind: 'field_photo', mime_type: 'image/jpeg', width: 1, height: 1, byte_size: FIELD_QUOTA.uploadBytes - Math.floor(CLEAN.length * 1.5),
      sha256: 'c'.repeat(64), uploaded_by: twice.id, review_status: 'pending',
    });
    const id = randomUUID();
    const answers = await Promise.all([mine.put(id, { meta: metaFor(report) }), mine.put(id, { meta: metaFor(report) })]);
    assert.deepEqual(answers.map((r) => r.status).sort(), [200, 201]);
  });
});
