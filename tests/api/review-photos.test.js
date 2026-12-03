// Projects → To review (brief 2.3.6, §5.3 "photo publicity from the review" and
// "sending back without a reason being refused"): each photo's Website OK / No, People
// shown No / Yes and the consent that covers them feed v_media_public_usable; Send back
// needs a reason in the service, on the card and in the database; the tab lists what
// the badge counts.
//
// Set-up: one app and database for the file and one example project. Entries, photos
// (with a tiny fake JPEG in media_blobs) and consents are written straight to the
// tables. Most decisions call the review service directly (review.reviewEntry with
// the same form fields the card posts), so each photo rule is checked without HTML;
// a few tests post the real card to prove the messages and guards. The final word on
// "may this photo be public?" is the database view v_media_public_usable, so the
// tests ask the view rather than trusting a status column.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser, signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const reports = await import('../../src/services/reports.js');
const review = await import('../../src/services/review.js');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
let fieldUser;
let editorUser;
let editor; // a session with its CSRF token
let viewer;
let projectId;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, roles, cookie, csrf: res.body.csrfToken };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
const flashOf = async (who) => /class="toast__text">([^<]*)</.exec((await page(who, '/admin/projects/review?status=approved').expect(200)).text)?.[1] ?? '';

before(async () => {
  fieldUser = await createUser({ roles: ['field'] });
  // Final polish R23: the Website editor opens only the Website now, so the staff member who does this work here is an admin (team lane's list, integration).
  editor = await session(['admin']);
  editorUser = { id: editor.id, roles: ['admin'] };
  viewer = await session(['viewer']);
  const type = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
  const [p] = await db('projects')
    .insert({
      slug: `review-photos-${randomBytes(3).toString('hex')}`,
      name: 'Review photos example project',
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id ?? (await db('focus_areas').orderBy('id').first('id')).id,
      province_id: (await db('provinces').orderBy('id').first('id')).id,
      area_label: 'Example area',
      public_lat: -9.43,
      public_lon: 159.95,
      status: 'active',
      start_date: '2026-01-01',
      is_published: true,
      is_example: true,
    })
    .returning('id');
  projectId = p.id;
});

// An entry from the field worker; approved entries get a reviewer, as the database
// requires.
async function makeReport({ status = 'pending_review', entryType = 'visit', note = 'An example visit.', aboutName = null } = {}) {
  const [r] = await db('field_reports')
    .insert({
      project_id: projectId,
      entry_type: entryType,
      submitted_by: fieldUser.id,
      device_created_at: new Date(),
      visit_date: '2026-11-01',
      gps_status: 'skipped',
      status,
      note,
      client_app_version: 'test',
      is_example: true,
      ...(aboutName ? { about_name: aboutName } : {}),
      ...(status === 'approved' ? { reviewed_by: editor.id, reviewed_at: new Date() } : {}),
    })
    .returning('id');
  return r.id;
}

// A field photo waiting for review. people is the field worker's own answer (none,
// yes or unknown); consentIds are the consents the phone linked to it.
async function makePhoto(reportId, { people = 'unknown', keepInternal = false, consentIds = [] } = {}) {
  const data = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(64), Buffer.from([0xff, 0xd9])]);
  const [m] = await db('media')
    .insert({
      kind: 'field_photo',
      mime_type: 'image/jpeg',
      width: 800,
      height: 600,
      byte_size: data.length,
      sha256: sha256(data),
      people_in_photo: people,
      keep_internal: keepInternal,
      review_status: 'pending',
      report_id: reportId,
      is_example: true,
    })
    .returning('id');
  await db('media_blobs').insert({ media_id: m.id, data, thumb: data });
  if (consentIds.length) await db('media_consents').insert(consentIds.map((c) => ({ media_id: m.id, consent_record_id: c })));
  return m.id;
}

async function makeConsent(overrides = {}) {
  const [c] = await db('consent_records')
    .insert({
      consenter_name: `Example person ${randomBytes(2).toString('hex')}`,
      relationship: 'self',
      subject_kind: 'adult',
      allows_photo: true,
      allows_story: true,
      allows_name: false,
      method: 'signed_paper',
      obtained_by: fieldUser.id,
      obtained_at: new Date(Date.now() - 86_400_000),
      is_example: true,
      ...overrides,
    })
    .returning('id');
  return c.id;
}

// usable() asks the public view; approve() posts the card's form through the
// review service as the signed-in reviewer.
const usable = async (mediaId) => Boolean(await db('v_media_public_usable').where({ media_id: mediaId }).first());
const status = async (id) => (await db('field_reports').where({ id }).first('status')).status;
const approve = (reportId, form) => review.reviewEntry(reportId, review.parseReviewForm({ expectedVersion: 1, ...form }), { user: editorUser });

// For each photo the reviewer answers two questions: may it go on the website, and
// are people shown? "People: yes" needs a consent that allows photos, is not
// withdrawn and belongs to this project. Any failed rule refuses the whole approval
// (422) and changes nothing, so a half-decided entry never exists.
describe('photo publicity from the review (brief 2.3.6, §5.3)', () => {
  test('Website OK + People No: the photo can be public', async () => {
    const r = await makeReport();
    const ph = await makePhoto(r);
    await approve(r, { [`website-${ph}`]: 'ok', [`people-${ph}`]: 'no' });
    assert.equal(await status(r), 'approved');
    const m = await db('media').where({ id: ph }).first();
    assert.equal(m.review_status, 'approved');
    assert.equal(m.people_in_photo, 'none');
    assert.ok(await usable(ph));
  });

  test('Website OK + People Yes + a consent that allows photos: public, and the consent is linked', async () => {
    const r = await makeReport();
    const ph = await makePhoto(r);
    const c = await makeConsent();
    await approve(r, { [`website-${ph}`]: 'ok', [`people-${ph}`]: 'yes', [`consent-${ph}`]: c });
    assert.ok(await usable(ph));
    assert.ok(await db('media_consents').where({ media_id: ph, consent_record_id: c }).first());
    const [a] = await db('audit_log').where({ action: 'report.approve', entity_id: r });
    assert.equal(a.after.photos[0].consentId, c);
  });

  test('Website OK + People Yes without a consent is refused and nothing changes', async () => {
    const r = await makeReport();
    const ph = await makePhoto(r);
    await assert.rejects(approve(r, { [`website-${ph}`]: 'ok', [`people-${ph}`]: 'yes' }), { status: 422, code: 'consent_required' });
    assert.equal(await status(r), 'pending_review');
    assert.equal((await db('media').where({ id: ph }).first()).review_status, 'pending');
  });

  test('a consent that does not allow photos, or was withdrawn, is refused', async () => {
    const r = await makeReport();
    const ph = await makePhoto(r);
    const noPhotos = await makeConsent({ allows_photo: false });
    await assert.rejects(approve(r, { [`website-${ph}`]: 'ok', [`people-${ph}`]: 'yes', [`consent-${ph}`]: noPhotos }), { status: 422, code: 'consent_not_for_photos' });
    const gone = await makeConsent({ withdrawn_at: new Date(), withdrawn_by: fieldUser.id, withdrawal_reason: 'Asked' });
    await assert.rejects(approve(r, { [`website-${ph}`]: 'ok', [`people-${ph}`]: 'yes', [`consent-${ph}`]: gone }), { status: 422, code: 'consent_withdrawn' });
    assert.equal(await status(r), 'pending_review');
  });

  test('a consent given for another project’s entry is refused (the card only offers this project’s)', async () => {
    const r = await makeReport();
    const ph = await makePhoto(r);
    const mine = await db('projects').where({ id: projectId }).first();
    const [other] = await db('projects')
      .insert({ ...Object.fromEntries(['project_type_id', 'focus_area_id', 'province_id', 'area_label', 'status', 'start_date', 'is_example'].map((k) => [k, mine[k]])), slug: `review-photos-other-${randomBytes(3).toString('hex')}`, name: 'Another example project' })
      .returning('id');
    const [elsewhere] = await db('field_reports')
      .insert({ project_id: other.id, entry_type: 'visit', submitted_by: fieldUser.id, device_created_at: new Date(), visit_date: '2026-11-01', gps_status: 'skipped', status: 'pending_review', note: 'Another project.', client_app_version: 'test', is_example: true })
      .returning('id');
    const theirs = await makeConsent({ report_id: elsewhere.id });
    await assert.rejects(approve(r, { [`website-${ph}`]: 'ok', [`people-${ph}`]: 'yes', [`consent-${ph}`]: theirs }), { status: 422, code: 'consent_other_project' });
    assert.equal(await status(r), 'pending_review');
    // A consent recorded for this project's entry, or without an entry, is fine.
    const ours = await makeConsent({ report_id: r });
    await approve(r, { [`website-${ph}`]: 'ok', [`people-${ph}`]: 'yes', [`consent-${ph}`]: ours });
    assert.ok(await usable(ph));
  });

  test('Website OK needs a People answer; the phone’s own answer counts', async () => {
    const r = await makeReport();
    const unknown = await makePhoto(r, { people: 'unknown' });
    await assert.rejects(approve(r, { [`website-${unknown}`]: 'ok' }), { status: 422, code: 'people_required' });
    const r2 = await makeReport();
    const none = await makePhoto(r2, { people: 'none' });
    await approve(r2, { [`website-${none}`]: 'ok' });
    assert.ok(await usable(none));
  });

  test('a photo the phone already linked to a consent that allows photos needs no new choice', async () => {
    const r = await makeReport();
    const c = await makeConsent();
    const ph = await makePhoto(r, { people: 'yes', consentIds: [c] });
    await approve(r, { [`website-${ph}`]: 'ok', [`people-${ph}`]: 'yes' });
    assert.ok(await usable(ph));
  });

  test('Website No keeps it off the website; the field worker’s keep-internal photo can’t be OK', async () => {
    const r = await makeReport();
    const ph = await makePhoto(r, { people: 'none' });
    await approve(r, { [`website-${ph}`]: 'no', [`people-${ph}`]: 'no' });
    assert.equal((await db('media').where({ id: ph }).first()).review_status, 'rejected');
    assert.equal(await usable(ph), false);

    const r2 = await makeReport();
    const kept = await makePhoto(r2, { people: 'none', keepInternal: true });
    await assert.rejects(approve(r2, { [`website-${kept}`]: 'ok', [`people-${kept}`]: 'no' }), { status: 422, code: 'kept_internal' });
  });

  test('a photo that arrives after approval is decided on the same card', async () => {
    const r = await makeReport({ status: 'approved' });
    const ph = await makePhoto(r, { people: 'unknown' });
    const counts = await review.countsForTabs();
    const list = await review.listReviewCards({ project: projectId }, { user: editorUser });
    const card = list.cards.find((c) => c.id === r);
    assert.ok(card?.photosOnly, 'listed as waiting, with only its new photo to decide');
    await approve(r, { [`website-${ph}`]: 'ok', [`people-${ph}`]: 'no' });
    assert.ok(await usable(ph));
    assert.equal((await review.countsForTabs()).entries, counts.entries - 1);
    assert.equal((await db('audit_log').where({ action: 'media.review', entity_id: ph })).length, 1);
  });

  test('the card route: the photo rule comes back as a message naming the photo; a viewer is refused', async () => {
    const r = await makeReport();
    const ph = await makePhoto(r);
    const res = await form(editor, `/admin/projects/review/${r}/approve`, { expectedVersion: 1, [`website-${ph}`]: 'ok', [`people-${ph}`]: 'yes' }).expect(303);
    assert.equal(res.headers.location, `/admin/projects/review#entry-${r}`);
    assert.match(await flashOf(editor), /Photo 1: choose the consent that covers the people in it/);
    await form(viewer, `/admin/projects/review/${r}/approve`, { expectedVersion: 1 }).expect(403);
    await form(editor, `/admin/projects/review/${r}/approve`, { expectedVersion: 1, [`website-${ph}`]: 'ok', [`people-${ph}`]: 'no', back: `/admin/projects/${projectId}#entries` }).expect(303);
    assert.equal(await status(r), 'approved');
    assert.ok(await usable(ph));
  });

  // Consent withdrawal and approval can run at the same moment. Both lock the
  // consent row before the photo rows, so they cannot deadlock, and the photo is never
  // left public under a withdrawn consent.
  test('a withdrawal racing an approval: both finish (consents are locked before photos)', async () => {
    const r = await makeReport();
    const c = await makeConsent();
    const ph = await makePhoto(r);
    const consent = await import('../../src/services/consent.js');
    const results = await Promise.allSettled([
      approve(r, { [`website-${ph}`]: 'ok', [`people-${ph}`]: 'yes', [`consent-${ph}`]: c }),
      consent.withdrawConsent(c, { reason: 'Asked to be removed' }, { user: editorUser }),
    ]);
    // Either order is fine; neither deadlocks, and the photo is never public with a withdrawn consent.
    assert.ok(results.some((x) => x.status === 'fulfilled'));
    for (const x of results) if (x.status === 'rejected') assert.ok(x.reason.status >= 400 && x.reason.status < 500, String(x.reason));
    assert.equal(await usable(ph), false);
  });
});

// A sent-back entry must say why, checked in three layers: the service (Zod), the
// card (a flash message) and the database (a CHECK constraint), so no path can skip it.
describe('sending back needs a reason (brief 2.3.6)', () => {
  test('the service refuses an empty reason', async () => {
    const r = await makeReport();
    await assert.rejects(reports.sendBack(r, { comment: '   ', expectedVersion: 1 }, { user: editorUser }), (err) => err.name === 'ZodError');
    assert.equal(await status(r), 'pending_review');
  });

  test('the card refuses it with a message the reviewer can act on', async () => {
    const r = await makeReport();
    const res = await form(editor, `/admin/projects/review/${r}/send-back`, { comment: '', expectedVersion: 1 }).expect(303);
    assert.equal(res.headers.location, `/admin/projects/review#entry-${r}`);
    assert.match(await flashOf(editor), /Write why you are sending it back/);
    assert.equal(await status(r), 'pending_review');
  });

  test('the database refuses it too (field_reports_needs_changes_has_comment)', async () => {
    const r = await makeReport();
    await assert.rejects(
      db('field_reports').where({ id: r }).update({ status: 'needs_changes', review_comment: '  ', reviewed_by: editor.id, reviewed_at: new Date() }),
      /field_reports_needs_changes_has_comment/,
    );
    await assert.rejects(db('field_reports').where({ id: r }).update({ status: 'needs_changes', review_comment: null, reviewed_by: editor.id, reviewed_at: new Date() }), /field_reports_needs_changes_has_comment/);
  });

  test('with a reason it is sent back, for every kind of entry, and listed under Sent back', async () => {
    for (const entryType of ['visit', 'photos', 'story']) {
      const r = await makeReport({ entryType });
      await form(editor, `/admin/projects/review/${r}/send-back`, { comment: 'Please retake the photo in daylight.', expectedVersion: 1 }).expect(303);
      const row = await db('field_reports').where({ id: r }).first();
      assert.equal(row.status, 'needs_changes', entryType);
      assert.equal(row.review_comment, 'Please retake the photo in daylight.');
    }
    const sentBack = await page(editor, `/admin/projects/review?status=sent_back&project=${projectId}`).expect(200);
    assert.match(sentBack.text, /Why it came back:<\/strong> Please retake the photo in daylight\./);
  });
});

// The To review tab and the sidebar badge must agree: both count with the same SQL
// (ENTRIES_TO_REVIEW_SQL). Story entries wait on the Stories tab instead.
describe('To review lists what the badge counts', () => {
  test('newest first, stories left to the Stories tab, filters, and the counts', async () => {
    const older = await makeReport({ note: 'Older example visit' });
    await db('field_reports').where({ id: older }).update({ received_at: new Date(Date.now() - 3600_000) });
    const newer = await makeReport({ note: 'Newer example visit' });
    const story = await makeReport({ entryType: 'story', note: 'An example story waiting for consent.' });
    const res = await page(editor, `/admin/projects/review?project=${projectId}`).expect(200);
    assert.ok(res.text.indexOf(`id="entry-${newer}"`) < res.text.indexOf(`id="entry-${older}"`), 'newest first');
    assert.doesNotMatch(res.text, new RegExp(`id="entry-${story}"`), 'stories wait on the Stories tab');
    const counts = await review.countsForTabs();
    const { rows } = await db.raw(`select count(*)::int as n from field_reports fr where ${review.ENTRIES_TO_REVIEW_SQL}`);
    assert.equal(counts.entries, rows[0].n);
    assert.deepEqual(await review.projectsAttention({ id: viewer.id, roles: ['viewer'] }), { entries: 0, stories: 0, total: 0 });
    const mine = await review.projectsAttention(editorUser);
    assert.equal(mine.total, counts.entries + counts.stories);
    const approvedList = await page(editor, `/admin/projects/review?status=approved&project=${projectId}`).expect(200);
    assert.doesNotMatch(approvedList.text, /data-approve/, 'decided cards are read-only');
  });

  test('a viewer sees cards without buttons or consent names', async () => {
    const r = await makeReport();
    const c = await makeConsent({ consenter_name: 'Hidden Example Name' });
    await makePhoto(r, { people: 'yes', consentIds: [c] });
    const res = await page(viewer, `/admin/projects/review?project=${projectId}`).expect(200);
    assert.match(res.text, new RegExp(`id="entry-${r}"`));
    assert.doesNotMatch(res.text, /data-approve|data-sendback-toggle/);
    assert.doesNotMatch(res.text, /Hidden Example Name/);
    const asEditor = await page(editor, `/admin/projects/review?project=${projectId}`).expect(200);
    assert.match(asEditor.text, /Hidden Example Name/);
  });

  test('the old Field entries address leads to To review with the matching filter', async () => {
    assert.equal((await page(editor, '/admin/entries').expect(301)).headers.location, '/admin/projects/review');
    assert.equal((await page(editor, '/admin/entries?show=needs_changes&projectId=7').expect(301)).headers.location, '/admin/projects/review?status=sent_back&project=7');
    assert.equal((await page(editor, '/admin/entries?show=approved').expect(301)).headers.location, '/admin/projects/review?status=approved');
    await page(editor, `/admin/entries/${randomUUID()}`).expect(404);
  });
});
