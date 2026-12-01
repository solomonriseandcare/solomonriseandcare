// People & consent (§9.9) and the consent-withdrawal cascade (§21.1 #8): recorded
// through the admin screen, the withdrawal takes the person's photo off the public
// site (404), unpublishes their story, moves the map pin to its project's next usable
// photo, puts the website image back to its previous usable picture, and writes an
// audit row, all in one transaction. Also: adding a record from a paper form (a child
// needs a guardian), linking photos, the list's filters, and who may open the screen.
//
// Pins are inserted directly: the pin editor arrives in phase 5. The pin's public
// photo is computed here with §7.10's "first match wins" rule over the same views the
// pins API will read.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser, csrfFrom, signIn, signedInCookie } from '../helpers/auth.js';

const { request, agent, db } = await createTestApp();
const cms = await import('../../src/services/cms.js');
const versions = await import('../../src/services/versions.js');
const consentService = await import('../../src/services/consent.js');

let editor;
let fieldUser;
let staff; // a signed-in agent (editor) that goes through CSRF like a browser
let adminCookie;

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const today = async () => (await db.raw('select srca_today()::text as d')).rows[0].d;

before(async () => {
  await cms.syncRegistry();
  editor = await createUser({ roles: ['editor'] });
  fieldUser = await createUser({ roles: ['field'] });
  staff = agent();
  await signIn(staff, editor);
  adminCookie = (await signedInCookie(['admin'])).cookie;
});

// ---------------------------------------------------------------------------------
// Builders

async function makeProject() {
  const type = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
  const focus = type.default_focus_area_id ?? (await db('focus_areas').orderBy('id').first('id')).id;
  const province = await db('provinces').orderBy('id').first('id');
  const [p] = await db('projects')
    .insert({
      slug: `consent-test-${randomBytes(4).toString('hex')}`,
      name: `Example project ${randomBytes(2).toString('hex')}`,
      project_type_id: type.id,
      focus_area_id: focus,
      province_id: province.id,
      area_label: 'Example area',
      public_lat: -9.43,
      public_lon: 159.95,
      status: 'active',
      start_date: '2026-01-01',
      is_published: true,
      is_example: true,
    })
    .returning('id');
  return p.id;
}

async function makeReport(projectId, entryType = 'visit') {
  const [r] = await db('field_reports')
    .insert({
      project_id: projectId,
      entry_type: entryType,
      submitted_by: fieldUser.id,
      device_created_at: new Date(),
      visit_date: '2026-11-01',
      gps_status: 'skipped',
      status: 'approved',
      reviewed_by: editor.id,
      reviewed_at: new Date(),
      client_app_version: 'test',
      is_example: true,
    })
    .returning('id');
  return r.id;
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
      obtained_at: new Date(Date.now() - 7 * 24 * 3600 * 1000),
      is_example: true,
      ...overrides,
    })
    .returning('id');
  return c.id;
}

async function makeMedia({ kind = 'field_photo', people = 'none', reportId = null, takenAt = null, consentIds = [], altText = null } = {}) {
  const data = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(64), Buffer.from([0xff, 0xd9])]);
  const [m] = await db('media')
    .insert({
      kind,
      mime_type: 'image/jpeg',
      width: 800,
      height: 600,
      byte_size: data.length,
      sha256: sha256(data),
      alt_text: altText,
      people_in_photo: people,
      review_status: 'approved',
      report_id: reportId,
      taken_at: takenAt,
      is_example: true,
    })
    .returning('id');
  await db('media_blobs').insert({ media_id: m.id, data, thumb: data });
  if (consentIds.length) await db('media_consents').insert(consentIds.map((c) => ({ media_id: m.id, consent_record_id: c })));
  return m.id;
}

let tourOrder = 0;
async function makePin(projectId, { photoMediaId = null, photoConsentConfirmed = false, cardText = 'Example card text.' } = {}) {
  tourOrder += 1;
  const [pin] = await db('map_pins')
    .insert({ project_id: projectId, status: 'published', tour_order: tourOrder, is_example: true, published_by: editor.id, published_at: new Date(Date.now() - 3600_000) })
    .returning('id');
  const [v] = await db('map_pin_versions')
    .insert({ map_pin_id: pin.id, version_no: 1, card_text: cardText, art_key: 'tank', photo_media_id: photoMediaId, photo_consent_confirmed: photoConsentConfirmed, created_by: editor.id })
    .returning('id');
  await db('map_pins').where({ id: pin.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return pin.id;
}

async function makeStory(projectId, reportId, consentId, status = 'published') {
  const [s] = await db('stories')
    .insert({ project_id: projectId, report_id: reportId, consent_record_id: consentId, status, is_example: true, published_by: editor.id, published_at: new Date() })
    .returning('id');
  const [v] = await db('story_versions').insert({ story_id: s.id, version_no: 1, title: 'Example story', body: 'An example story body.', created_by: editor.id }).returning('id');
  await db('stories').where({ id: s.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return s.id;
}

/** A published website image block (a board member's photo) showing `pictures` in turn. */
async function makeImageBlock(pictures) {
  const item = await cms.addListItem('about.board.members', { values: { name: 'Example member', role: 'Example role' }, status: 'published', user: editor });
  const key = `${item.key}.photo`;
  const { id } = await db('content_blocks').where({ key }).first('id');
  for (const [mediaId, altText] of pictures) {
    await versions.saveDraft('content_block', id, { mediaId, altText }, { user: editor });
    await versions.publish('content_block', id, { user: editor });
  }
  return { key, id };
}

/** §7.10 photo, first match wins: the pin's own usable, confirmed photo; else the project's newest usable photo; else none (the illustration). */
async function pinPhoto(pinId) {
  const { rows } = await db.raw(
    `select coalesce(
              (select v.photo_media_id from v_media_public_usable u where u.media_id = v.photo_media_id and v.photo_consent_confirmed),
              lp.media_id) as photo
       from map_pins mp
       join map_pin_versions v on v.id = mp.published_version_id
       left join v_project_latest_photo lp on lp.project_id = mp.project_id
      where mp.id = ?`,
    [pinId],
  );
  return rows[0].photo;
}

/** The CMS helpers as a public page gets them. */
async function publicCms() {
  const req = { user: null, query: {} };
  req.cmsMode = cms.cmsMode(req);
  req.cmsContent = await cms.loadContent();
  return cms.helpersFor(req);
}

/** Withdraw through the admin screen, as an editor would: the form, then its POST. */
async function withdrawViaAdmin(consentId, fields) {
  const page = await staff.get(`/admin/consent/${consentId}/withdraw`).expect(200);
  return staff.post(`/admin/consent/${consentId}/withdraw`).type('form').send({ _csrf: csrfFrom(page.text), ...fields });
}

// ---------------------------------------------------------------------------------

describe('the withdrawal cascade (§9.9, §21.1 #8)', () => {
  test('photo 404 publicly, story unpublished, pin to its next photo, CMS image back, audit row: one transaction', async () => {
    const project = await makeProject();
    const report = await makeReport(project);
    const consent = await makeConsent();
    const other = await makeConsent(); // someone else in another photo, unaffected
    const photo = await makeMedia({ people: 'yes', reportId: report, takenAt: '2026-11-10T02:00:00Z', consentIds: [consent] });
    const nextPhoto = await makeMedia({ people: 'yes', reportId: report, takenAt: '2026-11-01T02:00:00Z', consentIds: [other] });
    const siteImage = await makeMedia({ kind: 'site_image' });
    const pin = await makePin(project, { photoMediaId: photo, photoConsentConfirmed: true });
    const story = await makeStory(project, report, consent, 'published');
    const block = await makeImageBlock([
      [siteImage, 'Earlier picture'],
      [photo, 'Newer picture'],
    ]);

    // Before: everything shows the photo.
    await request.get(`/media/${photo}`).expect(200);
    assert.equal(await pinPhoto(pin), photo);
    cms.clearCache();
    assert.match((await publicCms()).img(block.key), new RegExp(`/media/${photo}\\?size=full`));

    const res = await withdrawViaAdmin(consent, { reason: 'Asked to be removed during a visit', withdrawnOn: await today() });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, `/admin/consent/${consent}`);
    const shown = await staff.get(res.headers.location).expect(200);
    assert.match(shown.text, /Consent withdrawn\. 1 photo is now hidden from the website, 1 story was withdrawn and 2 places on the website now show another picture\./);
    assert.match(shown.text, /Withdrawn on/);

    // The media returns 404 publicly, immediately; it is kept for staff.
    await request.get(`/media/${photo}`).expect(404);
    await request.get(`/media/${photo}?size=thumb`).expect(404);
    await request.get(`/media/${photo}`).set('Cookie', adminCookie).expect(200);
    await request.get(`/media/${nextPhoto}`).expect(200);

    // The story is unpublished.
    assert.equal((await db('stories').where({ id: story }).first('status')).status, 'withdrawn');

    // The pin falls back to its project's next usable photo, and stays published.
    const pinRow = await db('map_pins as mp').join('map_pin_versions as v', 'v.id', 'mp.published_version_id').where('mp.id', pin).first('mp.status', 'mp.published_at', 'v.photo_media_id', 'v.photo_consent_confirmed', 'v.card_text');
    assert.equal(pinRow.status, 'published');
    assert.equal(pinRow.photo_media_id, null, 'the pin no longer chooses the withdrawn photo');
    assert.equal(pinRow.photo_consent_confirmed, false);
    assert.equal(pinRow.card_text, 'Example card text.', 'nothing else on the card changed');
    assert.equal(await pinPhoto(pin), nextPhoto);

    // The CMS image falls back to its previous usable version.
    const live = await versions.getLive('content_block', block.id);
    assert.equal(live.mediaId, siteImage);
    assert.equal(live.altText, 'Earlier picture');
    const img = (await publicCms()).img(block.key);
    assert.match(img, new RegExp(`/media/${siteImage}\\?size=full" alt="Earlier picture"`));
    assert.doesNotMatch(img, new RegExp(photo));

    // The consent and the audit trail.
    const c = await db('consent_records').where({ id: consent }).first();
    assert.ok(c.withdrawn_at);
    assert.equal(c.withdrawn_by, editor.id);
    assert.equal(c.withdrawal_reason, 'Asked to be removed during a visit');
    const row = await db('audit_log').where({ action: 'consent.withdraw', entity_id: consent }).first();
    assert.ok(row, 'an audit row exists');
    assert.equal(row.actor_user_id, editor.id);
    assert.equal(row.reason, 'Asked to be removed during a visit');
    assert.deepEqual(row.after.photos, [photo]);
    assert.deepEqual(row.after.stories, [story]);
    assert.deepEqual(row.after.needsAttention, []);
    assert.equal(JSON.stringify(row.after).includes(c.consenter_name), false, 'no names in the audit trail');
    const unpublish = await db('audit_log').where({ action: 'story.withdraw', entity_id: story }).first();
    const pinPublish = await db('audit_log').where({ action: 'pin.publish', entity_id: String(pin) }).orderBy('id', 'desc').first();
    const contentPublish = await db('audit_log').where({ action: 'content.publish', entity_id: String(block.id) }).orderBy('id', 'desc').first();
    assert.ok(unpublish && pinPublish && contentPublish, 'each public change is audited too');
    assert.equal(pinPublish.before.photoMediaId, photo);
    assert.equal(pinPublish.after.photoMediaId, null);

    // One transaction: Postgres's now() is the transaction's start time, so every row
    // stamped with it during the cascade carries the very same instant.
    const block2 = await db('content_blocks').where({ id: block.id }).first('published_at');
    const at = row.at.getTime();
    for (const [what, value] of [
      ['consent withdrawn_at', c.withdrawn_at],
      ['story audit', unpublish.at],
      ['pin audit', pinPublish.at],
      ['pin published_at', pinRow.published_at],
      ['content audit', contentPublish.at],
      ['content published_at', block2.published_at],
    ]) {
      assert.equal(value.getTime(), at, `${what} was written in the same transaction`);
    }

    // Kept for records; the field worker's own "keep internal" choice is not rewritten.
    assert.equal((await db('media').where({ id: photo }).first('keep_internal')).keep_internal, false);
    assert.equal((await db('media').where({ id: nextPhoto }).first('keep_internal')).keep_internal, false);
    assert.equal(await db('media_consents').where({ media_id: photo, consent_record_id: consent }).first().then(Boolean), true, 'the link stays');
  });

  test('a pin with no other usable photo falls back to its illustration; a CMS image with no earlier picture to the default', async () => {
    const project = await makeProject();
    const report = await makeReport(project);
    const consent = await makeConsent();
    const photo = await makeMedia({ people: 'yes', reportId: report, consentIds: [consent] });
    const pin = await makePin(project, { photoMediaId: photo, photoConsentConfirmed: true });
    const block = await makeImageBlock([[photo, 'Only picture']]);

    const out = await consentService.withdrawConsent(consent, { reason: 'Changed their mind' }, { user: editor });
    assert.equal(out.photos, 1);
    assert.equal(out.photosWerePublic, 1);
    assert.deepEqual(out.needsAttention, []);
    assert.equal(await pinPhoto(pin), null, 'no photo: the card shows its illustration');
    const live = await versions.getLive('content_block', block.id);
    assert.equal(live.mediaId, null, 'the default illustration');
    assert.equal((await publicCms()).img(block.key), '', 'a board member photo has no illustration, so nothing is shown');
  });

  test('unpublished work on a pin is kept: the draft stays pending, still waiting for approval, without the photo', async () => {
    const project = await makeProject();
    const report = await makeReport(project);
    const consent = await makeConsent();
    const photo = await makeMedia({ people: 'yes', reportId: report, consentIds: [consent] });
    const siteImage = await makeMedia({ kind: 'site_image' });
    const usesPhoto = await makePin(project, { photoMediaId: photo, photoConsentConfirmed: true });
    // An editor's pending change: new card text and another photo, sent for approval.
    await versions.saveDraft('map_pin', usesPhoto, { cardText: 'Edited card text.', photoMediaId: siteImage, photoConsentConfirmed: true }, { user: editor });
    const requestedAt = new Date('2026-11-20T01:02:03.456Z');
    await db('map_pins').where({ id: usesPhoto }).update({ approval_requested_by: editor.id, approval_requested_at: requestedAt, approval_note: 'Please check' });

    const project2 = await makeProject();
    const draftOnly = await makePin(project2, { photoMediaId: siteImage, photoConsentConfirmed: true });
    await versions.saveDraft('map_pin', draftOnly, { photoMediaId: photo, cardText: 'Draft with the photo.' }, { user: editor });

    await consentService.withdrawConsent(consent, { reason: 'Asked by phone' }, { user: editor });

    const live = await versions.getLive('map_pin', usesPhoto);
    assert.equal(live.photoMediaId, null);
    assert.equal(live.cardText, 'Example card text.', 'the pending text was not published along the way');
    const draft = await versions.getDraft('map_pin', usesPhoto);
    assert.ok(draft, 'the editor’s draft is still pending');
    assert.equal(draft.cardText, 'Edited card text.');
    assert.equal(draft.photoMediaId, siteImage);
    const pinRow = await db('map_pins').where({ id: usesPhoto }).first('approval_requested_at', 'approval_note');
    assert.equal(pinRow.approval_requested_at.getTime(), requestedAt.getTime(), 'its approval request is kept');
    assert.equal(pinRow.approval_note, 'Please check');

    // A draft-only use: the public card is untouched, the draft loses the photo but keeps its text.
    const live2 = await versions.getLive('map_pin', draftOnly);
    assert.equal(live2.photoMediaId, siteImage);
    const draft2 = await versions.getDraft('map_pin', draftOnly);
    assert.equal(draft2.photoMediaId, null);
    assert.equal(draft2.cardText, 'Draft with the photo.');
  });

  test('a record that can’t be rewritten does not stop the withdrawal: it is reported and the public is still protected', async () => {
    const consent = await makeConsent();
    const photo = await makeMedia({ kind: 'site_image', consentIds: [consent] });
    // A block whose saved version no longer passes today's limits (here: longer than
    // its maximum), so moving it to a new version fails.
    const [b] = await db('content_blocks').insert({ key: `test.broken.${randomBytes(3).toString('hex')}`, page: 'Test', section: 'Test', label: 'Broken', block_type: 'text', max_length: 5 }).returning('id');
    const [v] = await db('content_versions').insert({ block_id: b.id, version_no: 1, text_value: 'far too long', media_id: photo }).returning('id');
    await db('content_blocks').where({ id: b.id }).update({ published_version_id: v.id, draft_version_id: v.id });

    const out = await consentService.withdrawConsent(consent, { reason: 'Asked in person' }, { user: editor });
    assert.deepEqual(out.needsAttention, [{ kind: 'content_block', id: b.id }]);
    assert.ok((await db('consent_records').where({ id: consent }).first('withdrawn_at')).withdrawn_at);
    await request.get(`/media/${photo}`).expect(404);
    const row = await db('audit_log').where({ action: 'consent.withdraw', entity_id: consent }).first();
    assert.deepEqual(row.after.needsAttention, [{ kind: 'content_block', id: b.id }]);
  });

  test('a website image linked to the consent is hidden too, and also marked internal (its link can never be removed)', async () => {
    const consent = await makeConsent();
    const image = await makeMedia({ kind: 'site_image', consentIds: [consent] });
    await request.get(`/media/${image}`).expect(200);
    await consentService.withdrawConsent(consent, { reason: 'Asked in person' }, { user: editor });
    await request.get(`/media/${image}`).expect(404);
    assert.equal((await db('media').where({ id: image }).first('keep_internal')).keep_internal, true);
  });

  test('a field photo wrongly marked "nobody shown" is corrected, so the withdrawal still hides it', async () => {
    const consent = await makeConsent();
    const photo = await makeMedia({ people: 'none', consentIds: [consent] });
    await request.get(`/media/${photo}`).expect(200);
    await consentService.withdrawConsent(consent, { reason: 'Asked in person' }, { user: editor });
    await request.get(`/media/${photo}`).expect(404);
    assert.equal((await db('media').where({ id: photo }).first('people_in_photo')).people_in_photo, 'yes');
  });

  test('withdrawing twice changes nothing the second time', async () => {
    const consent = await makeConsent();
    await consentService.withdrawConsent(consent, { reason: 'First' }, { user: editor });
    await assert.rejects(consentService.withdrawConsent(consent, { reason: 'Second' }, { user: editor }), { status: 409, code: 'already_withdrawn' });
    assert.equal((await db('consent_records').where({ id: consent }).first('withdrawal_reason')).withdrawal_reason, 'First');
    assert.equal(await db('audit_log').where({ action: 'consent.withdraw', entity_id: consent }).count({ n: '*' }).then((r) => r[0].n), 1);

    const page = await staff.get(`/admin/consent/${consent}/withdraw`);
    assert.equal(page.status, 303, 'the form is not offered again');
  });

  test('the form needs a reason and a date between the consent and today', async () => {
    const consent = await makeConsent({ obtained_at: new Date('2026-06-01T00:00:00Z') });
    const noReason = await withdrawViaAdmin(consent, { reason: '   ', withdrawnOn: await today() });
    assert.equal(noReason.status, 422);
    assert.match(noReason.text, /Write why consent was withdrawn/);
    const future = await withdrawViaAdmin(consent, { reason: 'Asked', withdrawnOn: '2999-01-01' });
    assert.equal(future.status, 422);
    assert.match(future.text, /can’t be in the future/);
    const early = await withdrawViaAdmin(consent, { reason: 'Asked', withdrawnOn: '2026-01-01' });
    assert.equal(early.status, 422);
    assert.match(early.text, /before the day consent was given/);
    assert.equal((await db('consent_records').where({ id: consent }).first('withdrawn_at')).withdrawn_at, null, 'nothing was saved');

    const pastDay = await withdrawViaAdmin(consent, { reason: 'Told the field officer last month', withdrawnOn: '2026-07-15' });
    assert.equal(pastDay.status, 303);
    const { withdrawn_at: at } = await db('consent_records').where({ id: consent }).first('withdrawn_at');
    const tz = (await db('settings').where({ key: 'staff_time_zone' }).first('value'))?.value ?? 'America/Denver';
    assert.equal(new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(at), '2026-07-15', 'stored as that day in the staff time zone');
  });
});

describe('adding and linking (§9.9 "Add a consent record")', () => {
  test('a child needs a parent or guardian; at least one permission; then link a photo', async () => {
    const form = await staff.get('/admin/consent/new').expect(200);
    const csrf = csrfFrom(form.text);
    const base = { _csrf: csrf, consenterName: 'Example parent', subjectKind: 'child', subjectName: 'Example child', method: 'signed_paper', obtainedOn: await today() };

    const selfChild = await staff.post('/admin/consent').type('form').send({ ...base, relationship: 'self', allowsPhoto: 'on' });
    assert.equal(selfChild.status, 422);
    assert.match(selfChild.text, /For a child, a parent or guardian must agree/);

    const nothing = await staff.post('/admin/consent').type('form').send({ ...base, relationship: 'parent_or_guardian' });
    assert.equal(nothing.status, 422);
    assert.match(nothing.text, /Tick at least one thing they agreed to/);

    const ok = await staff.post('/admin/consent').type('form').send({ ...base, relationship: 'parent_or_guardian', allowsPhoto: 'on' });
    assert.equal(ok.status, 303);
    const id = /\/admin\/consent\/([0-9a-f-]{36})$/.exec(ok.headers.location)?.[1];
    assert.ok(id);
    const row = await db('consent_records').where({ id }).first();
    assert.equal(row.relationship, 'parent_or_guardian');
    assert.equal(row.subject_kind, 'child');
    assert.equal(row.subject_name, 'Example child');
    assert.equal(row.allows_photo, true);
    assert.equal(row.allows_story, false);
    assert.equal(row.obtained_by, editor.id);
    assert.ok(await db('audit_log').where({ action: 'consent.create', entity_id: id }).first());

    // A field photo nobody has described yet: linking the consent says it shows people,
    // and with everyone shown agreeing, it can now be used publicly.
    const project = await makeProject();
    const photo = await makeMedia({ people: 'unknown', reportId: await makeReport(project) });
    await request.get(`/media/${photo}`).expect(404);
    const linkPage = await staff.get(`/admin/consent/${id}/photos?projectId=${project}`).expect(200);
    assert.match(linkPage.text, new RegExp(`value="${photo}"`));
    const linked = await staff.post(`/admin/consent/${id}/photos`).type('form').send({ _csrf: csrfFrom(linkPage.text), mediaIds: photo }).expect(303);
    const detail = await staff.get(linked.headers.location).expect(200);
    assert.match(detail.text, /1 photo linked and 1 photo can now be used on the website\./);
    assert.equal((await db('media').where({ id: photo }).first('people_in_photo')).people_in_photo, 'yes');
    await request.get(`/media/${photo}`).expect(200);
    assert.ok(await db('audit_log').where({ action: 'consent.link_media', entity_id: id }).first());
  });

  test('linking someone who did not agree to photos takes the photo down, and the pin falls back', async () => {
    const project = await makeProject();
    const report = await makeReport(project);
    const yes = await makeConsent();
    const no = await makeConsent({ allows_photo: false, allows_story: true });
    const photo = await makeMedia({ people: 'yes', reportId: report, consentIds: [yes] });
    const pin = await makePin(project, { photoMediaId: photo, photoConsentConfirmed: true });
    assert.equal(await pinPhoto(pin), photo);

    const out = await consentService.linkMedia(no, { mediaIds: [photo] }, { user: editor });
    assert.equal(out.nowHidden, 1);
    await request.get(`/media/${photo}`).expect(404);
    assert.equal((await versions.getLive('map_pin', pin)).photoMediaId, null);
    assert.equal(await pinPhoto(pin), null);

    // A withdrawn consent can't be unlinked (the link is what keeps the photo hidden).
    await consentService.withdrawConsent(yes, { reason: 'Asked' }, { user: editor });
    await assert.rejects(consentService.unlinkMedia(yes, photo, { user: editor }), { status: 409, code: 'consent_withdrawn' });
    await assert.rejects(consentService.linkMedia(yes, { mediaIds: [photo] }, { user: editor }), { status: 409, code: 'consent_withdrawn' });
  });

  test('unlinking a mistaken link: the photo can be used again when everyone else agreed', async () => {
    const yes = await makeConsent();
    const wrong = await makeConsent({ allows_photo: false });
    const photo = await makeMedia({ people: 'yes', consentIds: [yes, wrong] });
    await request.get(`/media/${photo}`).expect(404);
    const page = await staff.get(`/admin/consent/${wrong}/photos/${photo}/unlink`).expect(200);
    assert.match(page.text, /Unlink this photo/);
    await staff.post(`/admin/consent/${wrong}/photos/${photo}/unlink`).type('form').send({ _csrf: csrfFrom(page.text) }).expect(303);
    await request.get(`/media/${photo}`).expect(200);
    assert.ok(await db('audit_log').where({ action: 'consent.unlink_media', entity_id: wrong }).first());
  });

  // Linking used to set keep_internal on the website image, which unlinking never
  // cleared, so a mistaken link hid the picture for good.
  test('a website image linked by mistake to someone who refused photos comes back when unlinked', async () => {
    const wrong = await makeConsent({ allows_photo: false });
    const image = await makeMedia({ kind: 'site_image' });
    await request.get(`/media/${image}`).expect(200);

    const out = await consentService.linkMedia(wrong, { mediaIds: [image] }, { user: editor });
    assert.equal(out.nowHidden, 1);
    await request.get(`/media/${image}`).expect(404);
    assert.equal((await db('media').where({ id: image }).first('keep_internal')).keep_internal, false, 'the link alone hides it');

    const page = await staff.get(`/admin/consent/${wrong}/photos/${image}/unlink`).expect(200);
    assert.match(page.text, /Once it is unlinked, it can be used on the website again/);
    const done = await staff.post(`/admin/consent/${wrong}/photos/${image}/unlink`).type('form').send({ _csrf: csrfFrom(page.text) }).expect(303);
    const detail = await staff.get(done.headers.location).expect(200);
    assert.match(detail.text, /Photo unlinked\. It can now be used on the website\./);
    await request.get(`/media/${image}`).expect(200);
    const row = await db('audit_log').where({ action: 'consent.unlink_media', entity_id: wrong }).first();
    assert.equal(row.after.nowPublic, true);
  });

  test('unlinking the only consent from a website image keeps it on the website (no warning that it goes)', async () => {
    const yes = await makeConsent();
    const image = await makeMedia({ kind: 'site_image', consentIds: [yes] });
    await request.get(`/media/${image}`).expect(200);
    const page = await staff.get(`/admin/consent/${yes}/photos/${image}/unlink`).expect(200);
    assert.doesNotMatch(page.text, /will be taken off the website/);
    await staff.post(`/admin/consent/${yes}/photos/${image}/unlink`).type('form').send({ _csrf: csrfFrom(page.text) }).expect(303);
    await request.get(`/media/${image}`).expect(200);
  });
});

describe('the People & consent screens', () => {
  test('the list filters by withdrawn, child, photos and stories, and searches names', async () => {
    const tag = randomBytes(3).toString('hex');
    const child = await makeConsent({ consenter_name: `Filter parent ${tag}`, relationship: 'parent_or_guardian', subject_kind: 'child', subject_name: `Filter child ${tag}`, allows_story: false });
    const withdrawn = await makeConsent({ consenter_name: `Filter adult ${tag}`, allows_photo: false });
    await consentService.withdrawConsent(withdrawn, { reason: 'Asked' }, { user: editor });

    const all = await staff.get(`/admin/consent?q=${tag}`).expect(200);
    assert.match(all.text, new RegExp(`Filter parent ${tag}`));
    assert.match(all.text, new RegExp(`Filter adult ${tag}`));
    const bySubject = await staff.get(`/admin/consent?q=Filter+child+${tag}`).expect(200);
    assert.match(bySubject.text, new RegExp(`Filter parent ${tag}`), 'the person shown is searched too');

    const only = async (query) => {
      const res = await staff.get(`/admin/consent?q=${tag}&${query}`).expect(200);
      return [`Filter parent ${tag}`, `Filter adult ${tag}`].filter((n) => res.text.includes(n));
    };
    assert.deepEqual(await only('status=withdrawn'), [`Filter adult ${tag}`]);
    assert.deepEqual(await only('status=active'), [`Filter parent ${tag}`]);
    assert.deepEqual(await only('subject=child'), [`Filter parent ${tag}`]);
    assert.deepEqual(await only('photo=no'), [`Filter adult ${tag}`]);
    assert.deepEqual(await only('story=no'), [`Filter parent ${tag}`]);
    await staff.get(`/admin/consent?status=nonsense&page=-3`).expect(200);

    const detail = await staff.get(`/admin/consent/${child}`).expect(200);
    assert.match(detail.text, /Their parent or guardian/);
    assert.match(detail.text, new RegExp(`Filter child ${tag} \\(child\\)`));
  });

  test('admins and editors only: viewers, field staff and visitors are kept out', async () => {
    const consent = await makeConsent();
    await request.get('/admin/consent').set('Cookie', adminCookie).expect(200);
    await request.get(`/admin/consent/${consent}`).set('Cookie', adminCookie).expect(200);
    for (const roles of [['viewer'], ['field']]) {
      const { cookie } = await signedInCookie(roles);
      await request.get('/admin/consent').set('Cookie', cookie).expect(403);
      await request.get(`/admin/consent/${consent}`).set('Cookie', cookie).expect(403);
    }
    const visitor = await request.get('/admin/consent');
    assert.equal(visitor.status, 303);
    assert.match(visitor.headers.location, /^\/login/);
    await request.get('/admin/consent/not-an-id').set('Cookie', adminCookie).expect(404);
  });
});
