// Approvals (§9.3): one inbox of everything waiting on a decision, each row opening its
// review screen. Covers who may open it, the phase 3 sections (field entries and
// stories ready to publish), and the source registry later phases add their own
// sections through.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const approvals = await import('../../src/services/approvals.js');
const crm = await import('../../src/services/crm.js');

const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, roles };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

let admin;
let editor;
let viewer;
let worker;
let projectId;

async function postEntry(overrides = {}) {
  const body = {
    id: randomUUID(),
    projectId,
    entryType: 'visit',
    visitDate: today,
    deviceCreatedAt: new Date().toISOString(),
    note: 'Example visit',
    checkinIds: [],
    metrics: {},
    gps: { status: 'unavailable' },
    consentIds: [],
    photoIds: [],
    appVersion: 'test-1',
    ...overrides,
  };
  await request.post('/api/field/reports').set('Cookie', worker.cookie).set('X-SRCA-Client', 'field').send(body).expect(201);
  return body;
}

before(async () => {
  await resetRateLimits();
  admin = await session(['admin']);
  editor = await session(['editor']);
  viewer = await session(['viewer']);
  worker = await signedInCookie(['field']);
  const type = await db('project_types').where({ name: 'Water well or tank' }).first();
  const [p] = await db('projects')
    .insert({
      slug: 'approvals-test-tank',
      name: 'Approvals test tank',
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id,
      province_id: (await db('provinces').first('id')).id,
      area_label: 'Example area',
      start_date: addDays(today, -10),
      status: 'active',
      is_example: true,
    })
    .returning('id');
  projectId = p.id;
  await db('project_assignments').insert({ project_id: projectId, user_id: worker.id });
});

describe('who may open Approvals (§4, §9.3)', () => {
  test('admins and editors can; viewers, who could never empty it, cannot', async () => {
    await page(admin, '/admin/approvals').expect(200);
    await page(editor, '/admin/approvals').expect(200);
    await page(viewer, '/admin/approvals').expect(403);
  });
});

describe('field entries and stories (§9.3, §9.7)', () => {
  test('waiting entries are listed oldest first and open their review screen; decided ones leave the inbox', async () => {
    const older = await postEntry({ note: 'Older' });
    const newer = await postEntry({ note: 'Newer' });
    const res = await page(editor, '/admin/approvals').expect(200);
    assert.match(res.text, /data-approvals-section="field_entries"/);
    const a = res.text.indexOf(`/admin/entries/${older.id}`);
    const b = res.text.indexOf(`/admin/entries/${newer.id}`);
    assert.ok(a > 0 && b > a, 'oldest first, each linking to its entry');
    assert.match(res.text, /Visit: Approvals test tank/);

    await form(editor, `/admin/projects/review/${older.id}/approve`, { expectedVersion: 1 }).expect(303);
    const after = await page(editor, '/admin/approvals').expect(200);
    assert.doesNotMatch(after.text, new RegExp(`/admin/entries/${older.id}`));
    assert.match(after.text, new RegExp(`/admin/entries/${newer.id}`));
  });

  test('an entry with two versions waits here even after it was decided', async () => {
    const entry = await postEntry({ note: 'Original' });
    await form(editor, `/admin/projects/review/${entry.id}/send-back`, { comment: 'Please add the number', expectedVersion: 1 }).expect(303);
    await form(admin, `/admin/entries/${entry.id}/edit`, { expectedVersion: 1, visitDate: today, note: 'Staff version' }).expect(303);
    await request
      .post(`/api/field/reports/${entry.id}/revisions`)
      .set('Cookie', worker.cookie)
      .set('X-SRCA-Client', 'field')
      .send({ ...entry, revisionId: randomUUID(), baseVersion: 1, note: 'Phone version' })
      .expect(201);
    const res = await page(editor, '/admin/approvals').expect(200);
    assert.match(res.text, new RegExp(`/admin/entries/${entry.id}`));
    assert.match(res.text, /Two versions to choose from/);
  });

  test('a story made from an approved story entry waits as a story ready to publish', async () => {
    const consentId = randomUUID();
    await request
      .post('/api/field/consents')
      .set('Cookie', worker.cookie)
      .set('X-SRCA-Client', 'field')
      .send([
        {
          id: consentId,
          consenterName: 'Example Person',
          relationship: 'self',
          subjectKind: 'adult',
          allowsPhoto: false,
          allowsStory: true,
          allowsName: false,
          method: 'signed_paper',
          obtainedAt: new Date().toISOString(),
        },
      ])
      .expect(200);
    const entry = await postEntry({ entryType: 'story', note: 'An example story for the test.', consentIds: [consentId] });
    // A story entry is confirmed on Projects → Stories now (brief 2.3); the older path
    // that drafts a story on approval still backs entries approved before the redesign.
    const { approveEntry } = await import('../../src/services/reports.js');
    await approveEntry(entry.id, { expectedVersion: 1 }, { user: { id: editor.id, roles: ['editor'] } });
    const story = await db('stories').where({ report_id: entry.id }).first();
    const res = await page(editor, '/admin/approvals').expect(200);
    assert.match(res.text, /data-approvals-section="stories"/);
    assert.match(res.text, /Story from Approvals test tank/);
    assert.match(res.text, new RegExp(`/admin/projects/${projectId}/stories/${story.id}`));
  });

  test('an admin who also uses the field app is not asked to decide on their own entries (§4 note 2)', async () => {
    const adminInField = await session(['admin', 'field']);
    await db('project_assignments').insert({ project_id: projectId, user_id: adminInField.id });
    const own = { ...(await postEntry({ note: 'Sent by the admin from the field app' })) };
    // postEntry posts as the field worker; this one is the admin's own.
    const mine = randomUUID();
    await request
      .post('/api/field/reports')
      .set('Cookie', adminInField.cookie)
      .set('X-SRCA-Client', 'field')
      .send({ ...own, id: mine, note: 'My own visit' })
      .expect(201);
    const theirs = await page(adminInField, '/admin/approvals').expect(200);
    assert.doesNotMatch(theirs.text, new RegExp(`/admin/entries/${mine}`), 'not in their own inbox');
    assert.match(theirs.text, new RegExp(`/admin/entries/${own.id}`), 'other people’s entries still are');
    const others = await page(editor, '/admin/approvals').expect(200);
    assert.match(others.text, new RegExp(`/admin/entries/${mine}`), 'someone else sees it');
    const user = { id: adminInField.id, roles: adminInField.roles };
    assert.equal(await approvals.approvalsWaitingCount(user), (await approvals.approvalsWaitingCount({ id: editor.id, roles: ['admin'] })) - 1);
    // The queue still lists it, marked, so they can follow it.
    assert.match((await page(adminInField, '/admin/projects/review').expect(200)).text, /You sent this/);
  });

  test('every section says what to do when nothing is waiting', async () => {
    const res = await page(admin, '/admin/approvals').expect(200);
    assert.match(res.text, /Stories ready to publish \(\d+\)/);
    assert.match(res.text, /Field entries \(\d+\)/);
  });
});

// Admin Home's "Website changes waiting" card links here, so whatever it counts must be
// listed (src/services/approvals/website-changes.js).
describe('website changes sent for approval (§9.3, §8.5)', () => {
  test('a project’s public text sent for approval is listed for admins, and counted in the menu', async () => {
    await db('projects').where({ id: projectId }).update({ approval_requested_by: editor.id, approval_requested_at: db.fn.now() });
    try {
      const res = await page(admin, '/admin/approvals').expect(200);
      assert.match(res.text, /data-approvals-section="website_changes"/);
      assert.match(res.text, /Website changes: projects and businesses \(1\)/);
      // Page text and images have their own section beside it; this one must not
      // claim the whole website has nothing waiting (§2.9).
      assert.doesNotMatch(res.text, /No website changes are waiting/);
      assert.match(res.text, /Public text: Approvals test tank/);
      assert.match(res.text, new RegExp(`href="/admin/projects/${projectId}/text"`));
      // DECISIONS §62: Home's "Website changes waiting" card is gone; the section's own
      // count in Needs review's contextual menu says the same.
      assert.match(res.text, /href="\/admin\/review\?type=website_changes"><span class="context-nav__label">Website changes: projects and businesses<\/span><span class="context-nav__count"><span class="visually-hidden">: <\/span>1<\/span>/);
      const asEditor = await page(editor, '/admin/approvals').expect(200);
      assert.doesNotMatch(asEditor.text, /data-approvals-section="website_changes"/, 'only admins approve website changes');
    } finally {
      await db('projects').where({ id: projectId }).update({ approval_requested_by: null, approval_requested_at: null });
    }
  });
});

describe('the source registry (later phases add sections without editing Approvals)', () => {
  test('a registered source appears for the people its capability allows', async () => {
    approvals.registerApprovalSource({
      key: 'test_pins',
      label: 'Map pins sent for approval (test)',
      capability: 'website.approve',
      order: 30,
      count: async () => 1,
      list: async () => [{ id: 1, title: 'Example pin', by: 'An editor', waitingSince: new Date(), href: '/admin/map', badges: [{ text: 'Example', tone: 'example' }] }],
    });
    const asAdmin = await page(admin, '/admin/approvals').expect(200);
    assert.match(asAdmin.text, /Map pins sent for approval \(test\) \(1\)/);
    assert.match(asAdmin.text, /Example pin/);
    // Field entries (10) come before the pins (30), which come before stories (40).
    assert.ok(asAdmin.text.indexOf('field_entries') < asAdmin.text.indexOf('test_pins'));
    assert.ok(asAdmin.text.indexOf('test_pins') < asAdmin.text.indexOf('data-approvals-section="stories"'));
    const asEditor = await page(editor, '/admin/approvals').expect(200);
    assert.doesNotMatch(asEditor.text, /Map pins sent for approval \(test\)/, 'website.approve is admin-only');

    const total = await approvals.approvalsWaitingCount({ roles: ['admin'] });
    const editorTotal = await approvals.approvalsWaitingCount({ roles: ['editor'] });
    assert.equal(total, editorTotal + 1);
  });

  test('a malformed source is refused when it is registered, not when the inbox is drawn', () => {
    assert.throws(() => approvals.registerApprovalSource({ key: 'Bad Key', label: 'x', capability: 'entries.review', count() {}, list() {} }));
    assert.throws(() => approvals.registerApprovalSource({ key: 'no_such_power', label: 'x', capability: 'pins.fly', count() {}, list() {} }));
    assert.throws(() => approvals.registerApprovalSource({ key: 'no_list', label: 'x', capability: 'entries.review', count() {} }));
  });
});

// Needs review (DECISIONS §59): the same queue at its new address, grouped by the
// action needed, with the CRM's unanswered inquiries as the one "reply needed" kind.
describe('Needs review (DECISIONS §59)', () => {

  async function inquiryRecord(name, daysAgo) {
    const [{ id: recordId }] = await db('crm_records')
      .insert({ display_name: name, record_kind: 'individual', relationship_type: 'volunteer_mentor', country_code: 'US', is_example: true, owner_id: editor.id })
      .returning('id');
    const [{ id: contactId }] = await db('crm_contacts').insert({ record_id: recordId, name, email: `${name.replace(/\W+/g, '-').toLowerCase()}@example.org`, is_primary: true }).returning('id');
    const typeId = (await db('inquiry_types').where({ key: 'volunteer_mentor' }).first('id')).id;
    await db('inquiries').insert({
      record_id: recordId,
      contact_id: contactId,
      inquiry_type_id: typeId,
      country_code: 'US',
      message: 'Example message.',
      consent_to_contact: true,
      source_page: '/contact',
      is_example: true,
      submitted_at: new Date(Date.now() - daysAgo * 86_400_000),
    });
    return recordId;
  }

  test('the old Approvals address opens the same queue, behind the same guard', async () => {
    const a = await page(editor, '/admin/review').expect(200);
    const b = await page(editor, '/admin/approvals').expect(200);
    assert.match(a.text, /<h1 class="page-header__title">Needs review<\/h1>/);
    assert.match(b.text, /<h1 class="page-header__title">Needs review<\/h1>/);
    await page(viewer, '/admin/review').expect(403);
  });

  test('inquiries waiting for a reply are their own group, first, and agree with the CRM list', async () => {
    const fresh = await inquiryRecord('Example Fresh Asker', 0);
    const late = await inquiryRecord('Example Late Asker', 30);
    const res = await page(editor, '/admin/review').expect(200);
    assert.ok(res.text.indexOf('data-review-need="reply"') < res.text.indexOf('data-review-need="decide"'), 'reply needed comes first');
    const total = (await crm.listRecords({ waiting: '1' })).total;
    assert.match(res.text, new RegExp(`Inquiries waiting for a reply \\(${total}\\)`), 'the same count as the CRM list it links to');
    assert.match(res.text, /href="\/admin\/crm\?filter=1&amp;waiting=1"/);
    assert.match(res.text, new RegExp(`href="/admin/crm/${fresh}#inquiries"`));
    assert.match(res.text, new RegExp(`href="/admin/crm/${late}#inquiries"`));
    // Oldest first, with the one wording for states, and who is responsible.
    assert.ok(res.text.indexOf(`/admin/crm/${late}#`) < res.text.indexOf(`/admin/crm/${fresh}#`));
    const row = (id) => new RegExp(`/admin/crm/${id}#inquiries[\\s\\S]*?</tr>`).exec(res.text)[0];
    assert.match(row(late), /data-state="overdue">Overdue</);
    assert.match(row(fresh), /data-state="waiting_reply">Waiting for a reply</);
    const editorName = (await db('users').where({ id: editor.id }).first('display_name', 'email'));
    assert.ok(row(fresh).includes(editorName.display_name || editorName.email), 'the record owner is shown as responsible');
    assert.match(row(fresh), />Reply<span class="visually-hidden">/);
    // Viewers can't reply, and can't open the queue.
    await page(viewer, '/admin/review').expect(403);
  });

  test('filters: reply needed, decision needed, and one kind', async () => {
    const reply = (await page(editor, '/admin/review?need=reply').expect(200)).text;
    assert.match(reply, /data-approvals-section="crm_inquiries"/);
    assert.doesNotMatch(reply, /data-approvals-section="field_entries"/);
    const decide = (await page(editor, '/admin/review?need=decide').expect(200)).text;
    assert.doesNotMatch(decide, /data-approvals-section="crm_inquiries"/);
    assert.match(decide, /data-approvals-section="field_entries"/);
    const one = (await page(editor, '/admin/review?type=stories').expect(200)).text;
    assert.match(one, /data-approvals-section="stories"/);
    assert.doesNotMatch(one, /data-approvals-section="field_entries"/);
    // A filter that doesn't parse is dropped, not refused.
    const odd = (await page(editor, '/admin/review?need=nonsense&type=Bad%20Key').expect(200)).text;
    assert.match(odd, /data-approvals-section="field_entries"/);
  });

  test('every section says what one item is and what to do next', async () => {
    const res = await page(admin, '/admin/review').expect(200);
    const list = await approvals.approvalsFor({ id: admin.id, roles: ['admin'] }, { limit: 1 });
    for (const s of list) {
      assert.ok(s.typeLabel && s.nextAction, s.key);
      assert.ok(['reply', 'decide'].includes(s.need), s.key);
    }
    assert.match(res.text, /Review entry/);
  });
});
