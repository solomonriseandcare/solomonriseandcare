// Regression tests from the overnight sweep of the field-server area (fixes in
// services/sync.js, consent.js, field-help-intake.js, review.js and the entry page):
//   * a phone's "Fix and resend" never reopens an entry an admin already rejected or
//     withdrew (DECISIONS §15 "a decision is final"; §12 lets only approved reopen);
//   * a consent stamped in the future by a phone clock running ahead can still be
//     withdrawn today (§17, §9.9);
//   * a staff reply to a worker does not count toward the one-email-per-15-minutes gap
//     for that worker's next Contact us message (§94);
//   * the entry page dates linked consents in the staff time zone, like its picker (FP-2);
//   * viewers are told only admins see consent records (§113).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser, signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { clearSettingsCache, setSetting } = await import('../../src/services/settings.js');
const config = (await import('../../src/config.js')).default;
const reports = await import('../../src/services/reports.js');
const review = await import('../../src/services/review.js');
const consentService = await import('../../src/services/consent.js');
const fieldHelp = await import('../../src/services/field-help.js');

const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const asField = (cookie) => ({
  post: (url, body) => request.post(url).set('Cookie', cookie).set('X-SRCA-Client', 'field').send(body),
});

let worker; // a signed-in field account on `projectId`
let admin; // { id, roles } for service calls
let fieldUser; // the author of entries inserted directly
let projectId;

before(async () => {
  await resetRateLimits();
  worker = await signedInCookie(['field']);
  const a = await createUser({ roles: ['admin'] });
  admin = { id: a.id, roles: ['admin'], displayName: a.displayName, email: a.email };
  fieldUser = await createUser({ roles: ['field'] });
  const type = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
  const [p] = await db('projects')
    .insert({
      slug: `sweep-field-server-${randomBytes(3).toString('hex')}`,
      name: 'Sweep field server example project',
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id ?? (await db('focus_areas').orderBy('id').first('id')).id,
      province_id: (await db('provinces').orderBy('id').first('id')).id,
      area_label: 'Example area',
      start_date: addDays(today, -90),
      status: 'active',
      is_example: true,
    })
    .returning('id');
  projectId = p.id;
  await db('project_assignments').insert({ project_id: projectId, user_id: worker.id });
});

/** A visit post as the (old) field app sends it, with no check-ins. */
function post(overrides = {}) {
  return {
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
}

/** A "Fix and resend" of post `id`, built on `baseVersion`. */
function fixOf(id, note, baseVersion = 1) {
  return { ...post({ note }), id, revisionId: randomUUID(), baseVersion };
}

function consentInput(overrides = {}) {
  return {
    id: randomUUID(),
    consenterName: 'Example Person',
    relationship: 'self',
    subjectKind: 'adult',
    subjectName: null,
    allowsPhoto: true,
    allowsStory: true,
    allowsName: false,
    method: 'verbal_recorded_by_staff',
    obtainedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('a phone revision never reopens a closed entry (§15)', () => {
  async function assertDiscarded(entryId, fix, res, status) {
    assert.equal(res.body.applied, false);
    assert.equal(res.body.conflict, true);
    assert.equal(res.body.status, status);
    assert.equal(res.body.version, 1);
    const row = await db('field_reports').where({ id: entryId }).first('status', 'version', 'note');
    assert.deepEqual({ ...row }, { status, version: 1, note: 'first try' });
    // Kept for the record, already marked "Not used": no open conflict on a closed
    // entry, so nobody can "Keep this version" and quietly reopen it.
    const stored = await db('field_report_revisions').where({ revision_client_id: fix.revisionId }).first();
    assert.equal(stored.is_conflict, true);
    assert.equal(stored.resolution, 'discarded');
    assert.ok(stored.resolved_at instanceof Date);
    assert.equal(stored.resolved_by, null);
    assert.equal(stored.snapshot.note, fix.note);
    const open = await db('field_report_revisions').where({ report_id: entryId, is_conflict: true }).whereNull('resolution');
    assert.equal(open.length, 0);
    // The phone's resend of the same Fix gets the same answer.
    const again = await asField(worker.cookie).post(`/api/field/reports/${entryId}/revisions`, fix).expect(200);
    assert.deepEqual(
      { duplicate: again.body.duplicate, applied: again.body.applied, conflict: again.body.conflict, status: again.body.status, version: again.body.version },
      { duplicate: true, applied: false, conflict: true, status, version: 1 },
    );
  }

  test('a Fix queued before the entry was rejected is kept as not used; the entry stays rejected', async () => {
    const original = post({ note: 'first try' });
    await asField(worker.cookie).post('/api/field/reports', original).expect(201);
    await reports.sendBack(original.id, { comment: 'Please add the attendance.' }, { user: admin });
    // The worker taps Fix offline here (base version 1); then an admin rejects it.
    await reports.rejectEntry(original.id, { reason: 'Sent twice by mistake' }, { user: admin });
    const fix = fixOf(original.id, 'fixed offline');
    const res = await asField(worker.cookie).post(`/api/field/reports/${original.id}/revisions`, fix).expect(201);
    await assertDiscarded(original.id, fix, res, 'rejected');
    assert.equal((await db('field_reports').where({ id: original.id }).first('review_comment')).review_comment, 'Sent twice by mistake');
  });

  test('a Fix queued before the entry was approved and then withdrawn is kept as not used; the entry stays withdrawn', async () => {
    const original = post({ note: 'first try' });
    await asField(worker.cookie).post('/api/field/reports', original).expect(201);
    await reports.sendBack(original.id, { comment: 'Please add the attendance.' }, { user: admin });
    await reports.approveEntry(original.id, {}, { user: admin });
    await reports.withdrawEntry(original.id, { reason: 'The numbers were wrong' }, { user: admin });
    const fix = fixOf(original.id, 'fixed offline');
    const res = await asField(worker.cookie).post(`/api/field/reports/${original.id}/revisions`, fix).expect(201);
    await assertDiscarded(original.id, fix, res, 'withdrawn');
  });

  test('an approved entry is still reopened by a Fix on its version (§12)', async () => {
    const original = post({ note: 'first try' });
    await asField(worker.cookie).post('/api/field/reports', original).expect(201);
    await reports.approveEntry(original.id, {}, { user: admin });
    const fix = fixOf(original.id, 'a correction');
    const res = await asField(worker.cookie).post(`/api/field/reports/${original.id}/revisions`, fix).expect(201);
    assert.equal(res.body.applied, true);
    assert.equal(res.body.status, 'pending_review');
    assert.equal(res.body.version, 2);
  });
});

describe('a consent stamped in the future by the phone clock (§17)', () => {
  test('its withdrawal can be recorded today', async () => {
    const ahead = new Date(Date.now() + 40 * 86_400_000).toISOString();
    const c = consentInput({ obtainedAt: ahead });
    const sent = await asField(worker.cookie).post('/api/field/consents', [c]).expect(200);
    assert.deepEqual(sent.body.accepted, [c.id]);

    // The bogus future day itself is still refused: it is after today.
    await assert.rejects(
      consentService.withdrawConsent(c.id, { reason: 'Asked to be taken off the website', withdrawnOn: addDays(today, 40) }, { user: admin }),
      (err) => err.status === 422 && err.code === 'date_in_future',
    );
    // Today, chosen or left out, is accepted.
    const out = await consentService.withdrawConsent(c.id, { reason: 'Asked to be taken off the website', withdrawnOn: today }, { user: admin });
    assert.ok(out.withdrawnAt);
    const row = await db('consent_records').where({ id: c.id }).first('withdrawn_at', 'withdrawn_by');
    assert.ok(row.withdrawn_at instanceof Date);
    assert.equal(Number(row.withdrawn_by), admin.id);

    const other = consentInput({ obtainedAt: ahead });
    await asField(worker.cookie).post('/api/field/consents', [other]).expect(200);
    await consentService.withdrawConsent(other.id, { reason: 'Asked in person during a visit' }, { user: admin });
    assert.ok((await db('consent_records').where({ id: other.id }).first('withdrawn_at')).withdrawn_at instanceof Date);
  });

  test('a day before today is still refused for a consent given today', async () => {
    const c = consentInput();
    await asField(worker.cookie).post('/api/field/consents', [c]).expect(200);
    await assert.rejects(
      consentService.withdrawConsent(c.id, { reason: 'Asked in person', withdrawnOn: addDays(today, -1) }, { user: admin }),
      (err) => err.status === 422 && err.code === 'date_too_early',
    );
  });
});

describe('Contact us email gap (§94)', () => {
  before(async () => {
    await db('settings').insert({ key: 'notification_email', value: JSON.stringify('team@example.org') }).onConflict('key').merge();
    clearSettingsCache();
  });

  function sendHelp(cookie, message) {
    const meta = { id: randomUUID(), message, deviceCreatedAt: new Date().toISOString(), appVersion: '2.0.0' };
    return request.post('/api/field/help').set('Cookie', cookie).set('X-SRCA-Client', 'field').field('meta', JSON.stringify(meta)).then((res) => ({ res, id: meta.id }));
  }
  const staffMailsFor = async (id) =>
    Number((await db('email_log').where({ related_type: 'field_help', related_id: id, template_key: 'field_help_notification' }).count('* as n').first()).n);

  test("a staff reply to the worker does not hold back the email about the worker's next message", async () => {
    const sender = await signedInCookie(['field']);
    const a = await sendHelp(sender.cookie, 'My photos are stuck on the phone.');
    assert.equal(a.res.status, 201);
    assert.ok((await staffMailsFor(a.id)) >= 1, 'the first message is emailed to staff');
    // Staff were emailed about A longer ago than the gap.
    await db('email_log').where({ related_type: 'field_help', related_id: a.id, template_key: 'field_help_notification' }).update({ created_at: db.raw("now() - interval '16 minutes'") });

    // An admin replies now (an email TO the worker, logged under the same message).
    await fieldHelp.replyToHelpMessage(a.id, 'Try turning sync off and on again.', { user: admin });
    assert.equal(Number((await db('email_log').where({ related_type: 'field_help', related_id: a.id, template_key: 'field_help_reply' }).count('* as n').first()).n), 1);

    const b = await sendHelp(sender.cookie, 'Still not working.');
    assert.equal(b.res.status, 201);
    assert.ok((await staffMailsFor(b.id)) >= 1, 'staff are emailed about the follow-up');
  });
});

describe('the entry page', () => {
  async function makeEntry() {
    const [r] = await db('field_reports')
      .insert({
        project_id: projectId,
        entry_type: 'visit',
        submitted_by: fieldUser.id,
        device_created_at: new Date(),
        visit_date: addDays(today, -1),
        gps_status: 'skipped',
        status: 'pending_review',
        note: 'An example visit.',
        client_app_version: 'test',
        is_example: true,
      })
      .returning('id');
    return r.id;
  }

  async function makeConsentedPhoto(reportId, obtainedAt) {
    const [c] = await db('consent_records')
      .insert({
        consenter_name: 'Zone Person',
        relationship: 'self',
        subject_kind: 'adult',
        allows_photo: true,
        allows_story: false,
        allows_name: false,
        method: 'signed_paper',
        obtained_by: fieldUser.id,
        obtained_at: obtainedAt,
        is_example: true,
      })
      .returning('id');
    const data = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(64), Buffer.from([0xff, 0xd9])]);
    const [m] = await db('media')
      .insert({
        kind: 'field_photo',
        mime_type: 'image/jpeg',
        width: 800,
        height: 600,
        byte_size: data.length,
        sha256: sha256(data),
        people_in_photo: 'yes',
        review_status: 'pending',
        report_id: reportId,
        is_example: true,
      })
      .returning('id');
    await db('media_blobs').insert({ media_id: m.id, data, thumb: data });
    await db('media_consents').insert({ media_id: m.id, consent_record_id: c.id });
    return { consentId: c.id, mediaId: m.id };
  }

  describe('linked consents are dated in the staff time zone (FP-2)', () => {
    after(async () => {
      await setSetting('staff_time_zone', config.staffTz);
      clearSettingsCache();
    });

    test('a consent taken at 08:30 in Honiara on 3 December reads 2026-12-03, as in the picker', async () => {
      await setSetting('staff_time_zone', 'Pacific/Guadalcanal');
      clearSettingsCache();
      const entryId = await makeEntry();
      // 08:30 on 3 December in Honiara (UTC+11) is 21:30 UTC on 2 December.
      const { consentId } = await makeConsentedPhoto(entryId, '2026-12-02T21:30:00Z');

      const entry = await reports.getEntry(entryId, { consentDetails: true, user: admin });
      const card = await review.cardForEntry(entry, { user: admin });
      const linked = card.photos[0].consents.find((c) => c.id === consentId);
      const choice = card.consentChoices.find((c) => c.id === consentId);
      assert.match(linked.label, / · 2026-12-03$/);
      assert.equal(linked.label, choice.label);

      const adminSession = await signedInCookie(['admin']);
      const page = await request.get(`/admin/entries/${entryId}`).set('Cookie', adminSession.cookie).expect(200);
      const labels = [...page.text.matchAll(new RegExp(`href="/admin/consent/${consentId}">([^<]*)</a>`, 'g'))].map((m) => m[1]);
      assert.ok(labels.length >= 1, 'the card links the consent');
      for (const l of labels) {
        assert.ok(l.includes('2026-12-03'), l);
        assert.ok(!l.includes('2026-12-02'), l);
      }
    });
  });

  test('a viewer is told only admins see consent records (§113)', async () => {
    const entryId = await makeEntry();
    await makeConsentedPhoto(entryId, new Date(Date.now() - 86_400_000));
    const viewer = await signedInCookie(['viewer']);
    const page = await request.get(`/admin/entries/${entryId}`).set('Cookie', viewer.cookie).expect(200);
    assert.ok(page.text.includes('Only admins see consent records.'));
    assert.ok(page.text.includes('Only admins can see who gave consent and what they agreed to.'));
    assert.ok(!page.text.includes('admins and editors'));
    assert.ok(!page.text.includes('Zone Person'), 'names stay hidden from viewers');
  });
});
