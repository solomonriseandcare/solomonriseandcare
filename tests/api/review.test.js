// Field entries review (§9.7): approve, needs changes and reject flows; only an admin
// may approve their own entry, and it is flagged (final polish R20, which replaced §4
// note 2 and §21.1 #4); a viewer can look but not decide; conflicting versions are kept
// side by side until someone chooses one; staff edits are revisions; the "same
// check-in" choice; withdrawal; and the waiting-entries badge count that admin Home
// shows (§9.2). Entries arrive through the real field API, so these tests start where
// the phone leaves off.
//
// Set-up: one app and database for the file. Staff sessions come from signedInCookie
// (no /login round trip). Field workers send entries, consents and photos through the
// real field API (/api/field/..., with the X-SRCA-Client: field header the PWA sends),
// using the committed test JPEGs in tests/fixtures. Every project made here is an
// example project (is_example) in the School type with one monthly check-in due today
// per rule. Rate limits are reset first so counts left by earlier work in this process
// never refuse the many field API calls the file makes. Groups: the queue and an
// entry page; approve; self-approval; a viewer cannot decide; needs changes; reject;
// withdraw; two versions of one entry (conflicts); one check-in covered by two
// entries; a check-in kept under an earlier plan.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

const CLEAN = readFileSync(new URL('../fixtures/photo-clean.jpg', import.meta.url));
const THUMB = readFileSync(new URL('../fixtures/thumb-clean.jpg', import.meta.url));
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

// "Today" as the database sees it in the staff time zone (srca_today()), so due
// dates line up with v_checkins whatever the machine's clock zone is.
const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const metricId = async (key) => (await db('metric_definitions').where({ key }).first('id')).id;
let seq = 0;

/** A staff session with its CSRF token, as a browser would hold it. */
async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);
const flashOf = async (who) => {
  // The flash is shown once, on the next page; To review's Approved filter is a cheap one.
  const res = await page(who, '/admin/projects/review?status=approved').expect(200);
  return /class="toast__text">([^<]*)</.exec(res.text)?.[1] ?? '';
};

// The field app's side: posts, reads and photo uploads carry the header the PWA
// sends, so they go through the same guards as a phone. putPhoto sends the full
// photo, its thumbnail and the meta JSON (report id, SHA-256, people and consent).
const field = (who) => ({
  post: (url, body) => request.post(url).set('Cookie', who.cookie).set('X-SRCA-Client', 'field').send(body),
  get: (url) => request.get(url).set('Cookie', who.cookie).set('X-SRCA-Client', 'field'),
  putPhoto: (id, meta) =>
    request
      .put(`/api/field/photos/${id}`)
      .set('Cookie', who.cookie)
      .set('X-SRCA-Client', 'field')
      .attach('photo', CLEAN, { filename: `${id}.jpg`, contentType: 'image/jpeg' })
      .attach('thumb', THUMB, { filename: `${id}-t.jpg`, contentType: 'image/jpeg' })
      .field('meta', JSON.stringify(meta)),
});

/** An active example School project, its members, and one check-in due today per rule. */
async function makeProject({ members = [], rules = [{ name: 'Monthly check-in', metrics: ['attendance'] }] } = {}) {
  seq += 1;
  const type = await db('project_types').where({ name: 'School / education' }).first();
  const [project] = await db('projects')
    .insert({
      slug: `review-test-${seq}`,
      name: `Review test school ${seq}`,
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id,
      province_id: (await db('provinces').first('id')).id,
      area_label: 'Example area',
      public_lat: -9.43,
      public_lon: 159.95,
      start_date: addDays(today, -90),
      status: 'active',
      is_example: true,
    })
    .returning('id');
  if (members.length) await db('project_assignments').insert(members.map((m) => ({ project_id: project.id, user_id: m.id })));
  const checkins = {};
  for (const r of rules) {
    const [rule] = await db('project_checkin_rules')
      .insert({
        project_id: project.id,
        name: r.name,
        entry_type: r.entryType ?? 'visit',
        schedule: 'monthly',
        photos_required: r.photos ?? 0,
        report_required: r.report ?? false,
        start_date: addDays(today, -90),
      })
      .returning('id');
    for (const key of r.metrics ?? []) await db('project_checkin_rule_metrics').insert({ rule_id: rule.id, metric_definition_id: await metricId(key) });
    const [c] = await db('checkins').insert({ rule_id: rule.id, due_date: today }).returning('id');
    checkins[r.name] = c.id;
  }
  return { id: project.id, checkins };
}

// Sends one entry through POST /api/field/reports exactly as the phone's outbox
// would (a client-made UUID, the device time, exact GPS) and returns the body, so a
// test can send a revision of it later. overrides changes any field.
async function postEntry(who, projectId, overrides = {}) {
  const body = {
    id: randomUUID(),
    projectId,
    entryType: 'visit',
    visitDate: today,
    deviceCreatedAt: new Date().toISOString(),
    note: 'Visited the classroom.',
    checkinIds: [],
    metrics: {},
    gps: { lat: -9.4312345, lon: 159.9512345, accuracy: 12, status: 'captured' },
    consentIds: [],
    photoIds: [],
    appVersion: 'test-1',
    ...overrides,
  };
  await field(who).post('/api/field/reports', body).expect(201);
  return body;
}

const reportRow = (id) => db('field_reports').where({ id }).first();
const checkinState = async (id) => (await db('v_checkins').where({ id }).first('state')).state;
const auditRows = (action, entityId) => db('audit_log').where({ action, entity_id: String(entityId) });

let worker;
let colleague;
let editor;
let admin;
let viewer;
let adminInField;
let school;
let attendance;

before(async () => {
  await resetRateLimits();
  worker = await signedInCookie(['field']);
  colleague = await signedInCookie(['field']);
  // Admins may use the field app for testing (§4), which is how someone could end up
  // reviewing their own entry.
  adminInField = await session(['admin', 'field']);
  // Final polish R23: the Website editor opens only the Website now, so the staff member who does this work here is an admin (team lane's list, integration).
  editor = await session(['admin']);
  admin = await session(['admin']);
  viewer = await session(['viewer']);
  attendance = await metricId('attendance');
  school = await makeProject({ members: [worker, colleague, adminInField] });
});

// What a reviewer and a viewer see before any decision: the To review list, the
// entry page, and what a viewer must not see (decision buttons, consenters' names).
describe('the queue and an entry (§9.7)', () => {
  test('To review lists waiting entries newest first as cards with their numbers and note; the entry page has the rest', async () => {
    const project = await makeProject({ members: [worker] });
    const older = await postEntry(worker, project.id, { note: 'First visit', checkinIds: [project.checkins['Monthly check-in']], metrics: { [attendance]: 31 } });
    const newer = await postEntry(worker, project.id, { note: 'Second visit' });
    const res = await page(editor, `/admin/projects/review?project=${project.id}`).expect(200);
    assert.ok(res.text.indexOf(`id="entry-${newer.id}"`) < res.text.indexOf(`id="entry-${older.id}"`), 'newest first');
    assert.match(res.text, /<b>31<\/b> Attendance/);
    assert.match(res.text, /First visit/);
    const show = await page(editor, `/admin/entries/${older.id}`).expect(200);
    assert.match(show.text, /Monthly check-in/);
    assert.match(show.text, /accurate to about 12 m/);
    // The entry page draws the shared header (one Help link, a back link, no typed arrow).
    assert.match(show.text, /<header class="page-header" data-page-header>/);
    assert.match(show.text, /class="page-header__back" href="\/admin\/projects\/review"/);
    assert.doesNotMatch(show.text, /← To review/);
    assert.equal((show.text.match(/Help with this screen/g) ?? []).length, 1);
    assert.match(show.text, /class="rev-entry-photo"|No photos have arrived/);
  });

  test('the status chips are links that filter at once, keeping the project; the consent dialog is not a full-screen modal (FA-6, FA-4)', async () => {
    const project = await makeProject({ members: [worker] });
    const res = await page(editor, `/admin/projects/review?project=${project.id}`).expect(200);
    assert.match(res.text, new RegExp(`<a class="chip" href="/admin/projects/review\\?project=${project.id}" aria-current="true">Waiting</a>`));
    assert.match(res.text, new RegExp(`<a class="chip" href="/admin/projects/review\\?status=sent_back&amp;project=${project.id}">`));
    assert.doesNotMatch(res.text, /rev-chip|type="radio" name="status"/);
    const sentBack = await page(editor, `/admin/projects/review?status=sent_back&project=${project.id}`).expect(200);
    assert.match(sentBack.text, /<input type="hidden" name="status" value="sent_back">/, 'Show keeps the chosen status');
    const { readFileSync } = await import('node:fs');
    const dialog = readFileSync(new URL('../../src/views/admin/projects/review/_consent-dialog.ejs', import.meta.url), 'utf8');
    assert.match(dialog, /<dialog class="rev-dialog" id="consent-dialog"/);
    assert.doesNotMatch(dialog, /class="modal/);
  });

  test('a viewer may read the queue and an entry, with its exact location, but sees no decisions', async () => {
    const entry = await postEntry(worker, school.id);
    const list = await page(viewer, '/admin/projects/review').expect(200);
    assert.doesNotMatch(list.text, /data-approve/);
    const res = await page(viewer, `/admin/entries/${entry.id}`).expect(200);
    assert.match(res.text, /-9\.43123, 159\.95123 \(accurate to about 12 m\)/);
    assert.doesNotMatch(res.text, /data-approve/);
    assert.doesNotMatch(res.text, /data-sendback-toggle/);
  });

  test('a viewer sees how many consents an entry has, never who gave them (§4, §5.2)', async () => {
    const consentId = randomUUID();
    await field(worker)
      .post('/api/field/consents', [
        {
          id: consentId,
          consenterName: 'Example Guardian Name',
          relationship: 'parent_or_guardian',
          subjectKind: 'child',
          subjectName: 'Example Child Name',
          allowsPhoto: true,
          allowsStory: false,
          allowsName: false,
          method: 'signed_paper',
          obtainedAt: new Date().toISOString(),
        },
      ])
      .expect(200);
    const photoId = randomUUID();
    const entry = await postEntry(worker, school.id, { photoIds: [photoId], consentIds: [consentId] });
    await field(worker).putPhoto(photoId, { reportId: entry.id, sha256: sha(CLEAN), peopleInPhoto: 'yes', keepInternal: false, consentIds: [consentId] }).expect(201);

    const asEditor = await page(editor, `/admin/entries/${entry.id}`).expect(200);
    assert.match(asEditor.text, /Example Guardian Name/);
    assert.match(asEditor.text, /Example Child Name/);

    await page(viewer, `/admin/consent/${consentId}`).expect(403);
    const asViewer = await page(viewer, `/admin/entries/${entry.id}`).expect(200);
    assert.doesNotMatch(asViewer.text, /Example Guardian Name/);
    assert.doesNotMatch(asViewer.text, /Example Child Name/);
    assert.doesNotMatch(asViewer.text, /Signed a paper form/);
    assert.match(asViewer.text, /Consent is recorded for 1 person in it/);
    assert.match(asViewer.text, /1 consent record is linked to this entry/);
    // The website verdict, worked out from the full records, still shows.
    assert.match(asViewer.text, /Everyone in it agreed to photos/);
  });

  test('an unknown or malformed entry id is a 404', async () => {
    await page(editor, `/admin/entries/${randomUUID()}`).expect(404);
    await page(editor, '/admin/entries/not-an-id').expect(404);
  });
});

// Approval is the moment field data becomes public data: the check-in is done, the
// photo choice is applied, and audit_log records who approved. Optimistic locking
// (expectedVersion) stops a reviewer approving a version they never saw.
describe('approve (§9.7)', () => {
  test('approving marks the check-in done, applies the photo choice and is audited', async () => {
    const project = await makeProject({ members: [worker], rules: [{ name: 'Monthly check-in', photos: 1, metrics: ['attendance'] }] });
    const checkinId = project.checkins['Monthly check-in'];
    const photoId = randomUUID();
    const entry = await postEntry(worker, project.id, { checkinIds: [checkinId], metrics: { [attendance]: 24 }, photoIds: [photoId] });
    await field(worker)
      .putPhoto(photoId, { reportId: entry.id, sha256: sha(CLEAN), peopleInPhoto: 'none', keepInternal: false, consentIds: [] })
      .expect(201);
    assert.equal(await checkinState(checkinId), 'submitted');

    const show = await page(editor, `/admin/entries/${entry.id}`).expect(200);
    assert.match(show.text, /data-approve/);
    assert.match(show.text, new RegExp(`/media/${photoId}\\?size=thumb`));
    assert.match(show.text, /No people in it, so it can appear on the website once approved/);

    const res = await form(editor, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1, [`photo-${photoId}`]: 'approve' }).expect(303);
    assert.equal(res.headers.location, '/admin/projects/review');
    const row = await reportRow(entry.id);
    assert.equal(row.status, 'approved');
    assert.equal(row.reviewed_by, editor.id);
    assert.ok(row.reviewed_at);
    assert.equal(await checkinState(checkinId), 'done');
    assert.equal((await db('media').where({ id: photoId }).first('review_status')).review_status, 'approved');
    const [a] = await auditRows('report.approve', entry.id);
    assert.ok(a, 'report.approve audited');
    assert.equal(a.actor_user_id, editor.id);
    assert.match(await flashOf(editor), /^Approved\./);
  });

  test('"Keep internal only" leaves the photo off the website', async () => {
    const photoId = randomUUID();
    const entry = await postEntry(worker, school.id, { photoIds: [photoId] });
    await field(worker).putPhoto(photoId, { reportId: entry.id, sha256: sha(CLEAN), peopleInPhoto: 'none', keepInternal: false, consentIds: [] }).expect(201);
    await form(editor, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1, [`photo-${photoId}`]: 'internal' }).expect(303);
    assert.equal((await db('media').where({ id: photoId }).first('review_status')).review_status, 'rejected');
    assert.equal(await db('v_media_public_usable').where({ media_id: photoId }).first(), undefined);
  });

  // Two reviewers on the same card: the second sees "already approved" and the first
  // reviewer stays on the record.
  test('an entry already decided by someone else is not decided twice', async () => {
    const entry = await postEntry(worker, school.id);
    await form(editor, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1 }).expect(303);
    const again = await form(admin, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1 }).expect(303);
    assert.equal(again.headers.location, `/admin/projects/review#entry-${entry.id}`);
    assert.equal((await reportRow(entry.id)).reviewed_by, editor.id);
    assert.match(await flashOf(admin), /already approved/);
  });

  // The phone sent a revision after the reviewer opened the page (version 2), so an
  // approve that names version 1 is refused with a message instead of approving blind.
  test('an entry that changed since the page was opened is not approved blind', async () => {
    const entry = await postEntry(worker, school.id, { note: 'Before the fix' });
    await field(worker)
      .post(`/api/field/reports/${entry.id}/revisions`, { ...entry, revisionId: randomUUID(), baseVersion: 1, note: 'After the fix' })
      .expect(201);
    await form(editor, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1 }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'pending_review');
    assert.match(await flashOf(editor), /changed since you opened it/);
  });

  test('a photo that arrives after approval waits in the queue and the badge count until someone decides', async () => {
    // The sidebar badge (what admin Home and the Projects badge count).
    const { badgeCounts } = await import('../../src/services/badges.js');
    const countWaiting = async () => (await badgeCounts({ id: admin.id, roles: ['admin'] })).entries;
    const project = await makeProject({ members: [worker] });
    const photoId = randomUUID();
    const entry = await postEntry(worker, project.id, { photoIds: [photoId] });
    await form(editor, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1 }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'approved');
    const waitingBefore = await countWaiting();
    assert.doesNotMatch((await page(admin, `/admin/projects/review?project=${project.id}`).expect(200)).text, new RegExp(`id="entry-${entry.id}"`));

    // §10.7: the photo follows its report, here after the decision.
    await field(worker).putPhoto(photoId, { reportId: entry.id, sha256: sha(CLEAN), peopleInPhoto: 'none', keepInternal: false, consentIds: [] }).expect(201);
    assert.equal((await db('media').where({ id: photoId }).first('review_status')).review_status, 'pending');
    assert.equal(await countWaiting(), waitingBefore + 1, 'admin Home counts it');
    const queue = await page(editor, `/admin/projects/review?project=${project.id}`).expect(200);
    assert.match(queue.text, new RegExp(`id="entry-${entry.id}"`), 'in the default Waiting list');
    assert.match(queue.text, /New photos to review/);
    const show = await page(editor, `/admin/entries/${entry.id}`).expect(200);
    assert.match(show.text, /Some photos arrived after this entry was approved/);
    assert.match(show.text, /Save photo decisions/);

    await form(editor, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1, [`website-${photoId}`]: 'ok', [`people-${photoId}`]: 'no' }).expect(303);
    assert.ok(await db('v_media_public_usable').where({ media_id: photoId }).first(), 'the photo may now be public');
    assert.equal(await countWaiting(), waitingBefore);
    assert.doesNotMatch((await page(admin, `/admin/projects/review?project=${project.id}`).expect(200)).text, new RegExp(`id="entry-${entry.id}"`));
    assert.equal((await auditRows('media.review', photoId)).length, 1);
  });

  // Taking a photo off the website must also take it off every published record that
  // used it (here a project cover and a business photo): each is republished without
  // it, and the audit row lists the records that changed.
  test('keeping a public photo internal moves the project cover and business photo off it', async () => {
    const versions = await import('../../src/services/versions.js');
    const project = await makeProject({ members: [worker] });
    const photoId = randomUUID();
    const entry = await postEntry(worker, project.id, { photoIds: [photoId] });
    await field(worker).putPhoto(photoId, { reportId: entry.id, sha256: sha(CLEAN), peopleInPhoto: 'none', keepInternal: false, consentIds: [] }).expect(201);
    await form(editor, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1, [`photo-${photoId}`]: 'approve' }).expect(303);
    const staff = { id: admin.id, roles: ['admin'] };
    await versions.saveDraft('project', project.id, { summary: 'Example summary.', coverMediaId: photoId }, { user: staff });
    await versions.publish('project', project.id, { user: staff });
    const [bp] = await db('business_profiles').insert({ project_id: project.id, slug: `review-test-business-${project.id}`, started_on: today, is_example: true }).returning('id');
    await versions.saveDraft('business_profile', bp.id, { name: 'Example business', photoMediaId: photoId }, { user: staff });
    await versions.publish('business_profile', bp.id, { user: staff });
    assert.equal((await versions.getLive('project', project.id)).coverMediaId, photoId);

    await form(editor, `/admin/entries/${entry.id}/photos/${photoId}`, { decision: 'internal' }).expect(303);
    assert.equal((await db('media').where({ id: photoId }).first('review_status')).review_status, 'rejected');
    assert.equal((await versions.getLive('project', project.id)).coverMediaId, null, 'the cover falls back');
    assert.equal((await versions.getLive('project', project.id)).summary, 'Example summary.', 'the rest of the text stays');
    assert.equal((await versions.getLive('business_profile', bp.id)).photoMediaId, null, 'the business photo falls back');
    assert.equal((await auditRows('project.publish', project.id)).length, 2);
    assert.equal((await auditRows('business.publish', bp.id)).length, 2);
    const [a] = await auditRows('media.review', photoId);
    assert.deepEqual(a.after.recordsChanged.map((r) => r.kind).sort(), ['business_profile', 'project']);
    assert.match(await flashOf(editor), /2 places on the website that showed it now show another picture/);
    // The next unrelated publish works, because nothing names the hidden picture now.
    await versions.saveDraft('project', project.id, { summary: 'Edited summary.' }, { user: staff });
    await versions.publish('project', project.id, { user: staff });
  });

  test('an approved story entry with a story consent becomes a draft story', async () => {
    const consentId = randomUUID();
    await field(worker)
      .post('/api/field/consents', [
        {
          id: consentId,
          consenterName: 'Example Person',
          relationship: 'self',
          subjectKind: 'adult',
          allowsPhoto: false,
          allowsStory: true,
          allowsName: false,
          method: 'verbal_recorded_by_staff',
          obtainedAt: new Date().toISOString(),
        },
      ])
      .expect(200);
    const entry = await postEntry(worker, school.id, { entryType: 'story', note: 'An example story told by a community member.', consentIds: [consentId] });
    // The card refuses a waiting story (it is confirmed on Projects → Stories with the
    // person's consent); the service path that drafts it stays for older story entries.
    await form(editor, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1 }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'pending_review');
    assert.match(await flashOf(editor), /confirmed on the Stories tab/);
    const { approveEntry } = await import('../../src/services/reports.js');
    await approveEntry(entry.id, { expectedVersion: 1 }, { user: { id: editor.id, roles: ['admin'] } });
    const story = await db('stories').where({ report_id: entry.id }).first();
    assert.ok(story, 'a story was made');
    assert.equal(story.status, 'draft');
    assert.equal(story.consent_record_id, consentId);
    assert.equal(story.published_version_id, null, 'nothing goes public on approval');
    const v = await db('story_versions').where({ id: story.draft_version_id }).first();
    assert.equal(v.body, 'An example story told by a community member.');
  });
});

// Final polish R20 (Julian, Round 2: "admins only"): an admin may approve their own
// entry, flagged in Activity history (after.ownEntry); everyone else is refused by the
// service (403 own_entry) and by the database trigger field_reports_self_approval_admin_only.
// This changes the spec's acceptance check §21.1 #4 on purpose (§4 note 2).
describe('self-approval is for admins only (R20; was §4 note 2, §21.1 #4)', () => {
  test('an admin approves their own entry from the card, and the audit row says so', async () => {
    const entry = await postEntry(adminInField, school.id);
    const show = await page(adminInField, `/admin/entries/${entry.id}`).expect(200);
    assert.match(show.text, /You sent this entry\. As an admin you can approve it; Activity history notes it\./);
    assert.doesNotMatch(show.text, /so someone else needs to approve it/);
    await form(adminInField, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1 }).expect(303);
    const row = await reportRow(entry.id);
    assert.equal(row.status, 'approved');
    assert.equal(Number(row.reviewed_by), adminInField.id);
    const [a] = await auditRows('report.approve', entry.id);
    assert.equal(a.after.ownEntry, true);
    assert.equal(Number(a.actor_user_id), adminInField.id);
  });

  test('every approve-like path flags an admin\'s own entry: approve, a photo decision, new photos, a correction', async () => {
    const reports = await import('../../src/services/reports.js');
    const me = { id: adminInField.id, roles: ['admin', 'field'] };
    // Approve, with the entry's photo on the website.
    const p1 = randomUUID();
    const entry = await postEntry(adminInField, school.id, { photoIds: [p1] });
    await field(adminInField).putPhoto(p1, { reportId: entry.id, sha256: sha(CLEAN), peopleInPhoto: 'none', keepInternal: false, consentIds: [] }).expect(201);
    await reports.approveEntry(entry.id, { expectedVersion: 1, photoDecisions: { [p1]: 'internal' } }, { user: me });
    assert.equal((await auditRows('report.approve', entry.id))[0].after.ownEntry, true);
    // One photo's decision afterwards (setPhotoDecision).
    await reports.setPhotoDecision(entry.id, p1, 'approve', { user: me });
    assert.equal((await auditRows('media.review', p1)).at(-1).after.ownEntry, true);
    // A photo that arrives after approval (reviewPendingPhotos).
    const p2 = randomUUID();
    await field(adminInField).putPhoto(p2, { reportId: entry.id, sha256: sha(CLEAN), peopleInPhoto: 'none', keepInternal: false, consentIds: [] }).expect(201);
    await reports.reviewPendingPhotos(entry.id, { photoDecisions: { [p2]: 'approve' } }, { user: me });
    assert.equal((await auditRows('media.review', p2)).at(-1).after.ownEntry, true);
    // Correcting the approved entry (staffEdit).
    const row = await reportRow(entry.id);
    await reports.staffEdit(entry.id, { expectedVersion: row.version, visitDate: today, note: 'Corrected by the admin who sent it.' }, { user: me });
    assert.equal((await auditRows('report.staff_edit', entry.id)).at(-1).after.ownEntry, true);
    // The story confirm (confirmFieldStory) is covered in field-stories.test.js.
  });

  test('someone else approving: no ownEntry flag', async () => {
    const entry = await postEntry(worker, school.id);
    await form(admin, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1 }).expect(303);
    const [a] = await auditRows('report.approve', entry.id);
    assert.equal(a.after.ownEntry, undefined);
  });

  test('a Website editor who also sends entries is refused: 403 from the service and from the trigger', async () => {
    const { approveEntry } = await import('../../src/services/reports.js');
    const editorInField = await session(['editor', 'field']);
    await db('project_assignments').insert({ project_id: school.id, user_id: editorInField.id }).onConflict().ignore();
    const entry = await postEntry(editorInField, school.id);
    await assert.rejects(approveEntry(entry.id, {}, { user: { id: editorInField.id, roles: ['editor', 'field'] } }), (err) => err.status === 403 && err.code === 'own_entry');
    // R23: a Website editor no longer opens entries at all (403 before any own-entry check).
    await page(editorInField, `/admin/entries/${entry.id}`).expect(403);
    await form(editorInField, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1 }).expect(403);
    assert.equal((await reportRow(entry.id)).status, 'pending_review');
    // Forced through SQL: the database refuses a non-admin's self-approval.
    await assert.rejects(
      db('field_reports').where({ id: entry.id }).update({ status: 'approved', reviewed_by: editorInField.id, reviewed_at: db.fn.now() }),
      (err) => err.code === '23514' && err.constraint === 'field_reports_self_approval_admin_only',
    );
    const own = await postEntry(worker, school.id);
    await assert.rejects(
      db('field_reports').where({ id: own.id }).update({ status: 'approved', reviewed_by: worker.id, reviewed_at: db.fn.now() }),
      (err) => err.code === '23514' && err.constraint === 'field_reports_self_approval_admin_only',
    );
    assert.equal((await reportRow(own.id)).status, 'pending_review');
  });
});

// The viewer role is read-only (§4): every decision route answers 403 even when
// the form is posted directly, and the entry stays pending_review.
describe('a viewer cannot review (§4)', () => {
  test('every decision is refused with 403 and changes nothing', async () => {
    const entry = await postEntry(worker, school.id);
    await form(viewer, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1 }).expect(403);
    await form(viewer, `/admin/projects/review/${entry.id}/send-back`, { comment: 'No' }).expect(403);
    await form(viewer, `/admin/entries/${entry.id}/reject`, { reason: 'No' }).expect(403);
    await form(viewer, `/admin/entries/${entry.id}/edit`, { expectedVersion: 1, visitDate: today, note: 'x' }).expect(403);
    await page(viewer, `/admin/entries/${entry.id}/reject`).expect(403);
    assert.equal((await reportRow(entry.id)).status, 'pending_review');
  });
});

// "Send back" asks the field worker to fix an entry. The comment is required and
// reaches the phone through /api/field/bootstrap's myReports.
describe('needs changes (§9.7)', () => {
  test('a comment is required', async () => {
    const entry = await postEntry(worker, school.id);
    const res = await form(editor, `/admin/projects/review/${entry.id}/send-back`, { comment: '   ', expectedVersion: 1 }).expect(303);
    assert.equal(res.headers.location, `/admin/projects/review#entry-${entry.id}`);
    assert.equal((await reportRow(entry.id)).status, 'pending_review');
    assert.match(await flashOf(editor), /Write why you are sending it back/);
  });

  test('the comment reaches the phone through the bootstrap and the change is audited', async () => {
    const entry = await postEntry(worker, school.id);
    // The old Needs-changes page is the card's Send back now.
    const old = await page(editor, '/admin/entries/' + entry.id + '/needs-changes').expect(301);
    assert.equal(old.headers.location, `/admin/entries/${entry.id}`);
    const comment = 'Please retake the classroom photo in daylight.';
    await form(editor, `/admin/projects/review/${entry.id}/send-back`, { comment, expectedVersion: 1 }).expect(303);
    const row = await reportRow(entry.id);
    assert.equal(row.status, 'needs_changes');
    assert.equal(row.review_comment, comment);
    const boot = await field(worker).get('/api/field/bootstrap').expect(200);
    const mine = boot.body.myReports.find((r) => r.id === entry.id);
    assert.deepEqual(mine, { id: entry.id, status: 'needs_changes', reviewComment: comment, version: 1 });
    const [a] = await auditRows('report.needs_changes', entry.id);
    assert.equal(a.reason, comment);
  });

  test('after "Fix and resend" the next reviewer sees what was asked for', async () => {
    const entry = await postEntry(worker, school.id, { note: 'Blurry photo of the class' });
    await form(editor, `/admin/projects/review/${entry.id}/send-back`, { comment: 'Retake the photo in daylight', expectedVersion: 1 }).expect(303);
    await field(worker).post(`/api/field/reports/${entry.id}/revisions`, { ...entry, revisionId: randomUUID(), baseVersion: 1, note: 'Retaken in daylight' }).expect(201);
    const row = await reportRow(entry.id);
    assert.equal(row.status, 'pending_review');
    assert.equal(row.version, 2);

    const show = await page(admin, `/admin/entries/${entry.id}`).expect(200);
    assert.match(show.text, /Sent again after an earlier review/);
    assert.match(show.text, /Retake the photo in daylight/);
    assert.match(show.text, /href="#version-1"/);
    assert.match(show.text, /id="version-1"/);

    // Approving clears it, so it never follows the entry into its approved life.
    await form(admin, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 2 }).expect(303);
    assert.doesNotMatch((await page(admin, `/admin/entries/${entry.id}`).expect(200)).text, /Sent again after an earlier review/);
  });
});

// Reject is for entries that should never count (a duplicate, say). The check-in
// returns to due so the visit can be done again, and the photos stay internal.
describe('reject (§9.7)', () => {
  test('a reason is required; the check-in goes back to due and pending photos stay internal', async () => {
    const project = await makeProject({ members: [worker] });
    const checkinId = project.checkins['Monthly check-in'];
    const photoId = randomUUID();
    const entry = await postEntry(worker, project.id, { checkinIds: [checkinId], metrics: { [attendance]: 12 }, photoIds: [photoId] });
    await field(worker).putPhoto(photoId, { reportId: entry.id, sha256: sha(CLEAN), peopleInPhoto: 'none', keepInternal: false, consentIds: [] }).expect(201);
    assert.equal(await checkinState(checkinId), 'submitted');

    await form(editor, `/admin/entries/${entry.id}/reject`, { reason: '', expectedVersion: 1 }).expect(422);
    await form(editor, `/admin/entries/${entry.id}/reject`, { reason: 'Sent twice by mistake', expectedVersion: 1 }).expect(303);
    const row = await reportRow(entry.id);
    assert.equal(row.status, 'rejected');
    assert.equal(row.review_comment, 'Sent twice by mistake');
    assert.equal(await checkinState(checkinId), 'due');
    assert.equal((await db('media').where({ id: photoId }).first('review_status')).review_status, 'rejected');
    const [a] = await auditRows('report.reject', entry.id);
    assert.equal(a.reason, 'Sent twice by mistake');
  });
});

// Withdraw takes an already approved entry out of every result; only approved
// entries can be withdrawn.
describe('withdraw an approved entry (§9.7)', () => {
  test('it leaves the results and its check-in goes back to its time-based state', async () => {
    const project = await makeProject({ members: [worker] });
    const checkinId = project.checkins['Monthly check-in'];
    const entry = await postEntry(worker, project.id, { checkinIds: [checkinId], metrics: { [attendance]: 40 } });
    await form(editor, `/admin/entries/${entry.id}/withdraw`, { reason: 'Too early', expectedVersion: 1 }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'pending_review', 'only an approved entry can be withdrawn');
    await form(editor, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1 }).expect(303);
    assert.equal(await checkinState(checkinId), 'done');
    await form(admin, `/admin/entries/${entry.id}/withdraw`, { reason: 'The number was for the wrong month', expectedVersion: 1 }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'withdrawn');
    assert.equal(await checkinState(checkinId), 'due');
    assert.equal((await auditRows('report.withdraw', entry.id)).length, 1);
  });
});

// Offline phones can send a fix for a version that staff have since edited. The
// server keeps both versions (field_report_revisions, is_conflict) and refuses to
// approve until a person picks one, so nobody's work is silently overwritten.
describe('two versions of one entry (§9.7 conflicts)', () => {
  test('a staff edit is a revision, and the original is kept as version 1', async () => {
    const entry = await postEntry(worker, school.id, { note: 'Original note', metrics: { [attendance]: 10 } });
    await page(editor, `/admin/entries/${entry.id}/edit`).expect(200);
    await form(editor, `/admin/entries/${entry.id}/edit`, { expectedVersion: 1, visitDate: today, note: 'Corrected by staff', [`metric-${attendance}`]: '12' }).expect(303);
    const row = await reportRow(entry.id);
    assert.equal(row.version, 2);
    assert.equal(row.note, 'Corrected by staff');
    assert.equal(row.status, 'pending_review');
    assert.equal(Number((await db('field_metric_values').where({ report_id: entry.id, metric_definition_id: attendance }).first()).value), 12);
    const revs = await db('field_report_revisions').where({ report_id: entry.id }).orderBy('version');
    assert.deepEqual(revs.map((r) => [r.version, r.source, r.base_version, r.is_conflict]), [[1, 'device', 0, false], [2, 'staff', 1, false]]);
    assert.equal(revs[0].snapshot.note, 'Original note');
    assert.equal(revs[1].created_by, editor.id);
    assert.equal((await auditRows('report.staff_edit', entry.id)).length, 1);
  });

  test('a cleared or impossible visit date gets a plain message (§2.9)', async () => {
    const entry = await postEntry(worker, school.id);
    const cleared = await form(editor, `/admin/entries/${entry.id}/edit`, { expectedVersion: 1, visitDate: '', note: 'x' }).expect(422);
    assert.match(cleared.text, /Enter the day of the visit, as a date like 2026-03-15/);
    assert.doesNotMatch(cleared.text, /ISO/);
    const future = await form(editor, `/admin/entries/${entry.id}/edit`, { expectedVersion: 1, visitDate: '2999-01-01', note: 'x' }).expect(422);
    assert.match(future.text, /a date from 2000 up to today/);
    assert.equal((await reportRow(entry.id)).version, 1);
  });

  test('rejecting an entry with a phone version waiting marks that version not used, so nothing reopens it', async () => {
    const entry = await postEntry(worker, school.id, { note: 'Original note' });
    await form(editor, `/admin/entries/${entry.id}/edit`, { expectedVersion: 1, visitDate: today, note: 'Staff version' }).expect(303);
    await field(worker).post(`/api/field/reports/${entry.id}/revisions`, { ...entry, revisionId: randomUUID(), baseVersion: 1, note: 'Phone version' }).expect(201);
    const conflict = await db('field_report_revisions').where({ report_id: entry.id, is_conflict: true }).first();
    const confirm = await page(editor, `/admin/entries/${entry.id}/reject`).expect(200);
    assert.match(confirm.text, /Rejecting the entry marks that version as not used/);

    await form(editor, `/admin/entries/${entry.id}/reject`, { reason: 'Sent twice by mistake', expectedVersion: 2 }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'rejected');
    const rev = await db('field_report_revisions').where({ id: conflict.id }).first();
    assert.equal(rev.resolution, 'discarded');
    assert.equal(rev.resolved_by, editor.id);
    const [a] = await auditRows('report.reject', entry.id);
    assert.deepEqual(a.after.phoneVersionsNotUsed, [conflict.id]);
    assert.match(await flashOf(editor), /marked not used; it stays in the entry’s history/);
    assert.doesNotMatch((await page(editor, `/admin/entries/${entry.id}`).expect(200)).text, /Two versions to choose from/, 'the entry no longer waits for a choice');

    await form(editor, `/admin/entries/${entry.id}/conflicts/${conflict.id}`, { keep: 'phone' }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'rejected', 'keeping the phone version can no longer reopen it');
  });

  test('withdrawing an approved entry closes a phone version waiting on it too', async () => {
    const entry = await postEntry(worker, school.id, { note: 'Original note' });
    await form(editor, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 1 }).expect(303);
    await form(admin, `/admin/entries/${entry.id}/edit`, { expectedVersion: 1, visitDate: today, note: 'Corrected by staff' }).expect(303);
    await field(worker).post(`/api/field/reports/${entry.id}/revisions`, { ...entry, revisionId: randomUUID(), baseVersion: 1, note: 'Phone version' }).expect(201);
    assert.match((await page(editor, `/admin/entries/${entry.id}`).expect(200)).text, /Two versions to choose from/, 'the choice waits on the entry');
    await form(editor, `/admin/entries/${entry.id}/withdraw`, { reason: 'Wrong month', expectedVersion: 2 }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'withdrawn');
    assert.equal((await db('field_report_revisions').where({ report_id: entry.id, is_conflict: true }).first()).resolution, 'discarded');
    assert.doesNotMatch((await page(editor, `/admin/entries/${entry.id}`).expect(200)).text, /Two versions to choose from/);
  });

  test("the phone's stale fix is kept beside the staff edit; approving waits; keeping the phone's version applies it", async () => {
    const entry = await postEntry(worker, school.id, { note: 'Original note', metrics: { [attendance]: 10 } });
    await form(editor, `/admin/projects/review/${entry.id}/send-back`, { comment: 'Check the number', expectedVersion: 1 }).expect(303);
    await form(editor, `/admin/entries/${entry.id}/edit`, { expectedVersion: 1, visitDate: today, note: 'Staff version', [`metric-${attendance}`]: '11' }).expect(303);
    // The phone fixes the version it saw (1), after staff made version 2.
    const fix = await field(worker)
      .post(`/api/field/reports/${entry.id}/revisions`, { ...entry, revisionId: randomUUID(), baseVersion: 1, note: 'Phone version', metrics: { [attendance]: 14 } })
      .expect(201);
    assert.equal(fix.body.conflict, true);

    const show = await page(editor, `/admin/entries/${entry.id}`).expect(200);
    assert.match(show.text, /Two versions of this entry/);
    assert.match(show.text, /Staff version/);
    assert.match(show.text, /Phone version/);
    assert.doesNotMatch(show.text, /Approve entry/);
    await form(editor, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 2 }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'needs_changes', 'not approved while two versions wait');
    assert.match(await flashOf(editor), /Choose which one to keep first/);

    const conflict = await db('field_report_revisions').where({ report_id: entry.id, is_conflict: true }).first();
    await form(editor, `/admin/entries/${entry.id}/conflicts/${conflict.id}`, { keep: 'phone' }).expect(303);
    const row = await reportRow(entry.id);
    assert.equal(row.note, 'Phone version');
    assert.equal(row.version, 3);
    assert.equal(row.status, 'pending_review', 'changed content waits for review again');
    assert.equal(Number((await db('field_metric_values').where({ report_id: entry.id }).first()).value), 14);
    const revs = await db('field_report_revisions').where({ report_id: entry.id }).orderBy('id');
    const byKind = Object.fromEntries(revs.map((r) => [r.is_conflict ? 'phone' : r.source === 'staff' ? 'staff' : 'original', r]));
    assert.equal(byKind.phone.resolution, 'kept');
    assert.equal(byKind.phone.version, 3);
    assert.equal(byKind.staff.resolution, 'discarded');
    assert.equal(byKind.original.resolution, null);
    const boot = await field(worker).get('/api/field/bootstrap').expect(200);
    assert.equal(boot.body.myReports.find((r) => r.id === entry.id).version, 3, 'the phone learns the new version');
    assert.equal((await auditRows('report.resolve_conflict', entry.id)).length, 1);
  });

  test('keeping the current version marks the phone version not used and changes nothing else', async () => {
    const entry = await postEntry(worker, school.id, { note: 'Original note' });
    await form(editor, `/admin/entries/${entry.id}/edit`, { expectedVersion: 1, visitDate: today, note: 'Staff version' }).expect(303);
    await field(worker).post(`/api/field/reports/${entry.id}/revisions`, { ...entry, revisionId: randomUUID(), baseVersion: 1, note: 'Phone version' }).expect(201);
    const conflict = await db('field_report_revisions').where({ report_id: entry.id, is_conflict: true }).first();
    await form(editor, `/admin/entries/${entry.id}/conflicts/${conflict.id}`, { keep: 'current' }).expect(303);
    const row = await reportRow(entry.id);
    assert.equal(row.note, 'Staff version');
    assert.equal(row.version, 2);
    assert.equal((await db('field_report_revisions').where({ id: conflict.id }).first()).resolution, 'discarded');
    // Now it can be approved.
    await form(editor, `/admin/projects/review/${entry.id}/approve`, { expectedVersion: 2 }).expect(303);
    assert.equal((await reportRow(entry.id)).status, 'approved');
    // A choice already made can't be made again.
    await form(editor, `/admin/entries/${entry.id}/conflicts/${conflict.id}`, { keep: 'phone' }).expect(303);
    assert.equal((await reportRow(entry.id)).note, 'Staff version');
  });
});

// Two field workers can cover the same check-in. Both entries are kept; the
// reviewer chooses which one completes it, and the other is still an approved entry
// without the check-in link.
describe('the same check-in covered by two entries (§9.7)', () => {
  test('both are kept; the reviewer chooses which completes it and the other stays a regular approved entry', async () => {
    const project = await makeProject({ members: [worker, colleague] });
    const checkinId = project.checkins['Monthly check-in'];
    const first = await postEntry(worker, project.id, { checkinIds: [checkinId], metrics: { [attendance]: 20 } });
    const second = await postEntry(colleague, project.id, { checkinIds: [checkinId], metrics: { [attendance]: 22 } });

    const show = await page(editor, `/admin/entries/${first.id}`).expect(200);
    assert.match(show.text, /Another entry also covers this check-in/);
    assert.match(show.text, /Which entry completes these check-ins/);

    await form(editor, `/admin/projects/review/${first.id}/approve`, { expectedVersion: 1, [`checkin-${checkinId}`]: 'this' }).expect(303);
    assert.equal(await checkinState(checkinId), 'done');
    // The second is approved too; by default the check-in stays with the approved first.
    await form(editor, `/admin/projects/review/${second.id}/approve`, { expectedVersion: 1 }).expect(303);
    assert.equal((await reportRow(second.id)).status, 'approved');
    const links = await db('field_report_checkins').where({ checkin_id: checkinId }).pluck('report_id');
    assert.deepEqual(links, [first.id]);
    const [a] = await auditRows('report.approve', second.id);
    assert.deepEqual(a.after.checkinsLeftToAnotherEntry, [checkinId]);
  });

  test('choosing the later entry moves the check-in to it', async () => {
    const project = await makeProject({ members: [worker, colleague] });
    const checkinId = project.checkins['Monthly check-in'];
    const first = await postEntry(worker, project.id, { checkinIds: [checkinId], metrics: { [attendance]: 20 } });
    const second = await postEntry(colleague, project.id, { checkinIds: [checkinId], metrics: { [attendance]: 22 } });
    await form(editor, `/admin/projects/review/${first.id}/approve`, { expectedVersion: 1 }).expect(303);
    await form(editor, `/admin/projects/review/${second.id}/approve`, { expectedVersion: 1, [`checkin-${checkinId}`]: 'this' }).expect(303);
    const links = await db('field_report_checkins').where({ checkin_id: checkinId }).pluck('report_id');
    assert.deepEqual(links, [second.id]);
    assert.equal(await checkinState(checkinId), 'done');
  });
});

describe('a check-in kept under the earlier plan (§9.7, §9.6 "Changes apply to future check-ins only")', () => {
  // planAsOf is compared with timestamps the database wrote, at millisecond precision.
  const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
  const EARLIER = /Sent under the earlier plan/;

  test('the review says so when the plan changed after the post was saved on the phone and it now lacks something', async () => {
    const checkins = await import('../../src/services/checkins.js');
    const project = await makeProject({ members: [worker], rules: [] });
    const [rule] = await db('project_checkin_rules')
      .insert({ project_id: project.id, name: 'Weekly visit', entry_type: 'visit', schedule: 'weekly', start_date: addDays(today, -90) })
      .returning('id');
    await db.transaction(async (trx) => {
      await checkins.lockProject(trx, project.id);
      await checkins.generateForProject(project.id, { trx });
    });
    const [next, after] = await db('v_checkins').where({ rule_id: rule.id, state: 'upcoming' }).orderBy('due_date').limit(2).pluck('id');
    assert.ok(next && after, 'two upcoming check-ins, as the phone downloaded them');

    // Saved on the phone offline under the plan it had (the server's time of its last
    // download, as planAsOf carries it): a visit with nothing required.
    await tick();
    const savedOnPhone = (await db.raw('select clock_timestamp() as t')).rows[0].t.toISOString();
    await tick();
    // An admin then adds a number to the plan, and nothing else: the rule's row stays
    // the same, but its updated_at must still move (services/checkins.js touchWhen).
    // Upcoming check-ins follow the edit.
    await checkins.updateProjectRule(rule.id, { metricIds: [attendance] }, { user: { id: editor.id, roles: ['admin'] } });
    const { updated_at: changedAt } = await db('project_checkin_rules').where({ id: rule.id }).first('updated_at');
    assert.ok(changedAt > new Date(savedOnPhone), 'a change of numbers alone is a change of the rule');
    assert.deepEqual((await db('v_checkins').where({ id: next }).first('metric_definition_ids')).metric_definition_ids.map(Number), [attendance]);
    await tick();

    // The phone comes back into signal: the server keeps both links (services/sync.js).
    const lacking = await postEntry(worker, project.id, { checkinIds: [next], deviceCreatedAt: savedOnPhone, planAsOf: savedOnPhone, note: 'Visited before the plan changed.' });
    const complete = await postEntry(worker, project.id, { checkinIds: [after], deviceCreatedAt: savedOnPhone, planAsOf: savedOnPhone, metrics: { [attendance]: 18 } });
    assert.deepEqual(await db('field_report_checkins').where({ report_id: lacking.id }).pluck('checkin_id'), [next]);

    const { getEntry } = await import('../../src/services/reports.js');
    const kept = (await getEntry(lacking.id)).checkins[0];
    assert.equal(kept.keptUnderEarlierPlan, true);
    assert.deepEqual(kept.requirements, [{ ok: false, text: 'attendance' }]);
    assert.ok(kept.planChangedText.length > 0);
    assert.equal((await getEntry(complete.id)).checkins[0].keptUnderEarlierPlan, false, 'nothing missing: nothing to explain');

    const show = await page(editor, `/admin/entries/${lacking.id}`).expect(200);
    assert.match(show.text, EARLIER);
    assert.match(show.text, /✗<\/span><span class="visually-hidden">missing<\/span> attendance/);
    assert.match(show.text, /This check-in’s plan changed on [^,]+, \d{4}, [^,]+, after the entry was saved on the phone/);
    assert.doesNotMatch((await page(editor, `/admin/entries/${complete.id}`).expect(200)).text, EARLIER);

    // Missing something for another reason (a staff correction took the number out of a
    // post saved after the change) is a plain ✗, with no plan to blame.
    const later = await postEntry(worker, project.id, { checkinIds: [after], metrics: { [attendance]: 20 } });
    assert.ok(new Date(later.deviceCreatedAt) > changedAt);
    await form(editor, `/admin/entries/${later.id}/edit`, { expectedVersion: 1, visitDate: today, note: 'Corrected: the number was for another class.' }).expect(303);
    const corrected = (await getEntry(later.id)).checkins[0];
    assert.deepEqual(corrected.requirements, [{ ok: false, text: 'attendance' }]);
    assert.equal(corrected.keptUnderEarlierPlan, false);
    assert.doesNotMatch((await page(editor, `/admin/entries/${later.id}`).expect(200)).text, EARLIER);
  });
});
