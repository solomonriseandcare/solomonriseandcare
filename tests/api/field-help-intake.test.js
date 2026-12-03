// Contact us from the field app (brief §1.7, MASTER_PLAN §3.16-3.17): POST
// /api/field/help stores the message (and an optional private picture), is safe to
// resend from the offline queue, fills an empty account phone (audited, without the
// number), and emails staff without copying the message.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() resets the rate limits, sets a team inbox address (so staff
// alerts have somewhere to go; email is only logged in tests) and signs in a field
// worker with signedInCookie(). Messages are sent to the real POST /api/field/help as the
// phone's outbox sends them: multipart, with the message as a JSON "meta" part and an
// optional picture and thumbnail from tests/fixtures.
// Why it matters: Contact us is the field worker's lifeline when something is wrong,
// often from a phone that was offline. A resend must never make a second message, a
// picture must stay private and carry no hidden location, and the staff email must not
// copy the worker's words (it links to the message instead, §15 minimal data).

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { clearSettingsCache } = await import('../../src/services/settings.js');

// The fixture pictures and a sha256 helper (the phone sends each picture's hash).
const fixture = (name) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
const CLEAN = fixture('photo-clean.jpg');
const THUMB = fixture('thumb-clean.jpg');
const EXIF = fixture('photo-exif-gps.jpg');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

// A message as the phone builds it: the phone's own UUID makes a resend idempotent.
function meta(overrides = {}) {
  return {
    id: randomUUID(),
    message: 'My photos are stuck on the phone.',
    deviceCreatedAt: new Date().toISOString(),
    appVersion: '2.0.0',
    ...overrides,
  };
}

// POST a message as the field app does (the X-SRCA-Client header is required).
function send(cookie, m, { picture, thumb } = {}) {
  let req = request.post('/api/field/help').set('Cookie', cookie).set('X-SRCA-Client', 'field');
  if (picture) req = req.attach('picture', picture, { filename: 'p.jpg', contentType: 'image/jpeg' });
  if (thumb) req = req.attach('thumb', thumb, { filename: 't.jpg', contentType: 'image/jpeg' });
  return req.field('meta', JSON.stringify(m));
}

let worker;
before(async () => {
  await resetRateLimits();
  await db('settings').insert({ key: 'notification_email', value: JSON.stringify('team@example.org') }).onConflict('key').merge();
  clearSettingsCache();
  worker = await signedInCookie(['field'], { displayName: 'Mere Example Worker' });
});

// The intake itself: storage, idempotent resends, the private picture, the account
// phone, the staff email and its 15-minute gap per sender, and who may post.
describe('POST /api/field/help', () => {
  test('stores the message as new; nothing is audited', async () => {
    const m = meta();
    const auditBefore = await db('audit_log').count('* as n').first();
    const res = await send(worker.cookie, m).expect(201);
    assert.deepEqual(res.body, { id: m.id, status: 'new' });
    const row = await db('field_help_messages').where({ id: m.id }).first();
    assert.equal(Number(row.user_id), worker.id);
    assert.equal(row.message, m.message);
    assert.equal(row.status, 'new');
    assert.equal(row.media_id, null);
    assert.equal(row.client_app_version, '2.0.0');
    assert.equal(row.device_created_at.toISOString(), new Date(m.deviceCreatedAt).toISOString());
    assert.equal((await db('audit_log').count('* as n').first()).n, auditBefore.n);
  });

  test('a resend is recognised (200 duplicate); the same id from someone else is 409', async () => {
    const m = meta();
    await send(worker.cookie, m).expect(201);
    const again = await send(worker.cookie, m).expect(200);
    assert.deepEqual(again.body, { id: m.id, status: 'new', duplicate: true });
    const other = await signedInCookie(['field']);
    const res = await send(other.cookie, { ...m, message: 'Not mine' }).expect(409);
    assert.equal(res.body.error.code, 'id_conflict');
    assert.equal((await db('field_help_messages').where({ id: m.id }).first('message')).message, m.message);
  });

  test('a picture is stored private: help_picture, kept internal, never reviewed for the website', async () => {
    const m = meta({ sha256: sha(CLEAN) });
    await send(worker.cookie, m, { picture: CLEAN, thumb: THUMB }).expect(201);
    const row = await db('field_help_messages').where({ id: m.id }).first('media_id');
    const media = await db('media').where({ id: row.media_id }).first();
    assert.equal(media.kind, 'help_picture');
    assert.equal(media.keep_internal, true);
    assert.equal(media.review_status, 'rejected');
    assert.equal(media.report_id, null);
    assert.equal(Number(media.uploaded_by), worker.id);
    // The sender and staff may open it; visitors and other field workers may not.
    await request.get(`/media/${media.id}`).expect(404);
    await request.get(`/media/${media.id}`).set('Cookie', worker.cookie).expect(200);
    const admin = await signedInCookie(['admin']);
    await request.get(`/media/${media.id}`).set('Cookie', admin.cookie).expect(200);
    const stranger = await signedInCookie(['field']);
    await request.get(`/media/${media.id}`).set('Cookie', stranger.cookie).expect(404);
  });

  test('a picture with hidden data, a changed picture or a non-JPEG is refused and nothing is stored', async () => {
    let m = meta();
    let res = await send(worker.cookie, m, { picture: EXIF }).expect(422);
    assert.equal(res.body.error.code, 'exif_present');
    assert.equal(await db('field_help_messages').where({ id: m.id }).first(), undefined);
    m = meta({ sha256: sha(THUMB) });
    res = await send(worker.cookie, m, { picture: CLEAN }).expect(422);
    assert.equal(res.body.error.code, 'sha256_mismatch');
    m = meta();
    res = await send(worker.cookie, m, { picture: fixture('image.png') }).expect(422);
    assert.equal(res.body.error.code, 'unsupported_file');
    assert.equal(await db('field_help_messages').where({ id: m.id }).first(), undefined);
  });

  test('an empty message, a bad phone or missing details are refused', async () => {
    let res = await send(worker.cookie, meta({ message: '   ' })).expect(400);
    assert.equal(res.body.error.code, 'invalid_input');
    res = await send(worker.cookie, meta({ phone: 'call me' })).expect(400);
    assert.equal(res.body.error.code, 'invalid_input');
    res = await send(worker.cookie, meta({ message: 'x'.repeat(2001) })).expect(400);
    assert.equal(res.body.error.code, 'invalid_input');
    res = await request.post('/api/field/help').set('Cookie', worker.cookie).set('X-SRCA-Client', 'field').field('other', 'x').expect(400);
    assert.equal(res.body.error.code, 'invalid_input');
    // The phone checks the number with the same rule before saving, so a message never
    // waits on the phone as "couldn't send" for a number the server refuses.
    const { PHONE } = await import('../../src/services/field-help-intake.js');
    const { HELP_PHONE } = await import('../../public/field/form-rules.js');
    assert.equal(HELP_PHONE.source, PHONE.source);
  });

  test('the phone fills an empty account phone once, audited without the number', async () => {
    const person = await signedInCookie(['field']);
    await send(person.cookie, meta({ phone: '+677 756 6868' })).expect(201);
    assert.equal((await db('users').where({ id: person.id }).first('phone')).phone, '+677 756 6868');
    const row = await db('audit_log').where({ action: 'user.update', entity_id: String(person.id) }).first();
    assert.ok(row, 'audited');
    assert.deepEqual(row.after, { changed: ['phone'] });
    assert.ok(!JSON.stringify(row).includes('756 6868'));
    // A later message never overwrites a number the account has.
    await send(person.cookie, meta({ phone: '12345' })).expect(201);
    assert.equal((await db('users').where({ id: person.id }).first('phone')).phone, '+677 756 6868');
    assert.equal(await db('audit_log').where({ action: 'user.update', entity_id: String(person.id) }).count('* as n').first().then((r) => Number(r.n)), 1);
  });

  test('staff are emailed a link, never the message', async () => {
    // A sender of its own: `worker` has sent messages a moment ago (the email gap below).
    const sender = await signedInCookie(['field']);
    const m = meta({ message: 'Secret words 4f7a' });
    await send(sender.cookie, m).expect(201);
    const mails = await db('email_log').where({ related_type: 'field_help', related_id: m.id });
    assert.ok(mails.length >= 1);
    assert.ok(mails.some((e) => e.to_email === 'team@example.org'));
    for (const e of mails) {
      assert.equal(e.template_key, 'field_help_notification');
      assert.ok(!e.subject.includes('4f7a'));
    }
  });

  test('one email per sender per 15 minutes: a message inside the gap is stored and waits, unmailed; another sender is mailed', async () => {
    const mailsFor = async (id) => (await db('email_log').where({ related_type: 'field_help', related_id: id }).count('* as n').first()).n;
    const sender = await signedInCookie(['field']);
    const first = meta();
    await send(sender.cookie, first).expect(201);
    assert.ok(Number(await mailsFor(first.id)) >= 1, 'the first message is emailed');

    const second = meta({ message: 'And another thing.' });
    await send(sender.cookie, second).expect(201);
    assert.equal((await db('field_help_messages').where({ id: second.id }).first('status')).status, 'new', 'stored as new, so the badge counts it');
    assert.equal(Number(await mailsFor(second.id)), 0, 'no second email inside the gap');

    const other = await signedInCookie(['field']);
    const theirs = meta();
    await send(other.cookie, theirs).expect(201);
    assert.ok(Number(await mailsFor(theirs.id)) >= 1, 'the gap is per sender');

    // Once the earlier email is older than the gap, the next message is emailed again.
    await db('email_log').where({ related_type: 'field_help', related_id: first.id }).update({ created_at: db.raw("now() - interval '16 minutes'") });
    const later = meta();
    await send(sender.cookie, later).expect(201);
    assert.ok(Number(await mailsFor(later.id)) >= 1, 'emailed again after the gap');
  });

  test('field accounts only, with the field client header', async () => {
    const viewer = await signedInCookie(['viewer']);
    await send(viewer.cookie, meta()).expect(403);
    await request.post('/api/field/help').set('Cookie', worker.cookie).field('meta', JSON.stringify(meta())).expect(403);
    await request.post('/api/field/help').set('X-SRCA-Client', 'field').field('meta', JSON.stringify(meta())).expect(401);
  });
});

// The field app's language and text size, saved to the account so they follow the
// worker to another phone. The last change wins and nothing is audited.
describe('PUT /api/field/prefs', () => {
  const put = (cookie, body) => request.put('/api/field/prefs').set('Cookie', cookie).set('X-SRCA-Client', 'field').send(body);

  test('stores language and text size; the last change wins', async () => {
    const person = await signedInCookie(['field']);
    const now = Date.now();
    let res = await put(person.cookie, { language: 'pis', textSize: 'large', changedAt: new Date(now - 1000).toISOString() }).expect(200);
    assert.equal(res.body.applied, true);
    assert.equal(res.body.language, 'pis');
    assert.equal(res.body.textSize, 'large');
    // An older change queued offline on another phone does not undo it.
    res = await put(person.cookie, { language: 'en', textSize: 'small', changedAt: new Date(now - 60_000).toISOString() }).expect(200);
    assert.deepEqual({ applied: res.body.applied, language: res.body.language, textSize: res.body.textSize }, { applied: false, language: 'pis', textSize: 'large' });
    // A newer one does; a time in the future counts as now.
    res = await put(person.cookie, { language: 'en', textSize: 'normal', changedAt: new Date(now + 86_400_000).toISOString() }).expect(200);
    assert.equal(res.body.applied, true);
    assert.ok(Date.parse(res.body.updatedAt) <= Date.now());
    const row = await db('user_preferences').where({ user_id: person.id }).first();
    assert.equal(row.field_language, 'en');
    assert.equal(row.field_text_size, 'normal');
    // Same request again: idempotent.
    await put(person.cookie, { language: 'en', textSize: 'normal' }).expect(200);
  });

  test('only the two languages and three sizes', async () => {
    let res = await put(worker.cookie, { language: 'pij', textSize: 'normal' }).expect(400);
    assert.equal(res.body.error.code, 'invalid_input');
    res = await put(worker.cookie, { language: 'en', textSize: 'huge' }).expect(400);
    assert.equal(res.body.error.code, 'invalid_input');
  });

  test('not audited', async () => {
    const before = await db('audit_log').count('* as n').first();
    await put(worker.cookie, { language: 'en', textSize: 'small' }).expect(200);
    assert.equal((await db('audit_log').count('* as n').first()).n, before.n);
  });
});

// SC-2, BB-2: a daily allowance per account, so a lost phone still signed in can't
// fill the database. Over the limit the message waits on the phone (429), and a resend
// of one that already arrived is still acknowledged.
describe('final sweep: a daily allowance per account (SC-2, BB-2)', () => {
  test('20 messages a day; the 21st waits on the phone (429 too_many_messages, Retry-After); a resend is still acknowledged', async () => {
    const { FIELD_QUOTA } = await import('../../src/services/field-quota.js');
    const chatty = await signedInCookie(['field']);
    const first = meta();
    await send(chatty.cookie, first).expect(201);
    await db('field_help_messages').insert(
      Array.from({ length: FIELD_QUOTA.helpMessages - 1 }, () => ({
        id: randomUUID(), user_id: chatty.id, message: 'Example', status: 'new', device_created_at: new Date(), client_app_version: 'test',
      })),
    );
    const extra = meta();
    const res = await send(chatty.cookie, extra).expect(429);
    assert.equal(res.body.error.code, 'too_many_messages');
    assert.equal(res.headers['retry-after'], String(FIELD_QUOTA.retryAfterSeconds));
    assert.equal(await db('field_help_messages').where({ id: extra.id }).first('id'), undefined);
    await send(chatty.cookie, first).expect(200);
  });

  test('over the day\'s photo allowance the words still arrive, without the picture', async () => {
    const { FIELD_QUOTA } = await import('../../src/services/field-quota.js');
    const heavy = await signedInCookie(['field']);
    await db('media').insert({
      kind: 'field_photo', mime_type: 'image/jpeg', width: 1, height: 1, byte_size: FIELD_QUOTA.uploadBytes,
      sha256: 'e'.repeat(64), uploaded_by: heavy.id, review_status: 'pending',
    });
    const m = meta({ sha256: sha(CLEAN) });
    const res = await send(heavy.cookie, m, { picture: CLEAN, thumb: THUMB }).expect(201);
    assert.equal(res.body.pictureSkipped, true);
    const row = await db('field_help_messages').where({ id: m.id }).first('message', 'media_id');
    assert.deepEqual(row, { message: m.message, media_id: null });
    assert.equal(await db('media').where({ uploaded_by: heavy.id, kind: 'help_picture' }).first('id'), undefined);
  });

  test('a picture that would take the account past the bytes is left out once its size is known (checked under the upload lock)', async () => {
    const { FIELD_QUOTA } = await import('../../src/services/field-quota.js');
    const near = await signedInCookie(['field']);
    await db('media').insert({
      kind: 'field_photo', mime_type: 'image/jpeg', width: 1, height: 1, byte_size: FIELD_QUOTA.uploadBytes - 10,
      sha256: 'd'.repeat(64), uploaded_by: near.id, review_status: 'pending',
    });
    const m = meta({ sha256: sha(CLEAN) });
    const res = await send(near.cookie, m, { picture: CLEAN, thumb: THUMB }).expect(201);
    assert.equal(res.body.pictureSkipped, true);
    assert.deepEqual(await db('field_help_messages').where({ id: m.id }).first('message', 'media_id'), { message: m.message, media_id: null });
    assert.equal(await db('media').where({ uploaded_by: near.id, kind: 'help_picture' }).first('id'), undefined);
  });
});
