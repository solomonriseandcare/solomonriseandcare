// Projects → Stories (brief 2.3 "Stories tab"; overnight decision: stories from the
// field app arrive as stories waiting for consent): every story with its project,
// source and consent; a field story is confirmed with the consent of the person it is
// about (the story consent gate, §2.5), and only then can it go on the website.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() signs in an admin (named `editor` in the tests: since R23 only
// admins work on projects) and a viewer, makes a field worker account and a published
// project. fieldStory() inserts a story the way the field app's post leaves it (an
// entry of type story waiting for consent), and consent() a consent record, so each
// test starts from exactly the state it needs. Confirming goes through the real
// confirm page's POST.
// Why it matters: a story is about a real person, often by name. It may reach the
// website only with that person's recorded consent to a story (§2.5), and the name of
// who it is about stays staff-only.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { createUser, signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const stories = await import('../../src/services/stories.js');
const reports = await import('../../src/services/reports.js');
const review = await import('../../src/services/review.js');

let editor;
let viewer;
let fieldUser;
let editorUser;
let projectId;
let projectSlug;

// A signed-in staff member plus their CSRF token, read from the session API.
async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, roles, cookie, csrf: res.body.csrfToken };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

before(async () => {
  // Final polish R23: the Website editor opens only the Website now, so the staff member who does this work here is an admin (team lane's list, integration).
  editor = await session(['admin']);
  editorUser = { id: editor.id, roles: ['admin'] };
  viewer = await session(['viewer']);
  fieldUser = await createUser({ roles: ['field'] });
  const type = await db('project_types').orderBy('id').first('id', 'default_focus_area_id');
  projectSlug = `field-stories-${randomBytes(3).toString('hex')}`;
  const [p] = await db('projects')
    .insert({
      slug: projectSlug,
      name: 'Field stories example project',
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

// A story from the field app, inserted as the post stores it: waiting, with the first
// name of the person it is about.
async function fieldStory({ note = 'An example story from the field: the new tank saves two hours a day.', aboutName = 'Example Mary', by = fieldUser.id } = {}) {
  const [r] = await db('field_reports')
    .insert({
      project_id: projectId,
      entry_type: 'story',
      submitted_by: by,
      device_created_at: new Date(),
      visit_date: '2026-11-01',
      gps_status: 'skipped',
      status: 'pending_review',
      note,
      about_name: aboutName,
      client_app_version: 'test',
      is_example: true,
    })
    .returning('id');
  return r.id;
}

// A consent record for an adult, allowing a story (not a photo or the name) unless told
// otherwise.
async function consent(overrides = {}) {
  const [c] = await db('consent_records')
    .insert({
      consenter_name: `Example person ${randomBytes(2).toString('hex')}`,
      relationship: 'self',
      subject_kind: 'adult',
      allows_photo: false,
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

// POST the confirm page as staff would, with the story's title and text.
const confirmForm = (who, reportId, body) => form(who, `/admin/projects/stories/confirm/${reportId}`, { expectedVersion: 1, title: 'A tank at home', body: 'The new tank saves two hours a day.', ...body });

// A field story lands on the Stories tab as "To confirm", not in the entries review
// queue, because what it needs is consent, not a number check.
describe('a field story waits for consent on the Stories tab', () => {
  test('listed as To confirm, counted in the Stories badge, not in To review', async () => {
    const before = await review.countsForTabs();
    const r = await fieldStory();
    const after = await review.countsForTabs();
    assert.equal(after.stories, before.stories + 1);
    assert.equal(after.entries, before.entries, 'not an entry to review');
    const tab = await page(editor, `/admin/projects/stories?project=${projectId}`).expect(200);
    assert.match(tab.text, new RegExp(`href="/admin/projects/stories/confirm/${r}"`));
    assert.match(tab.text, /To confirm/);
    assert.match(tab.text, /Story about Example Mary/, 'staff with consent.manage see who it is about');
    assert.match(tab.text, /Rise On The Go · /);
    const toReview = await page(editor, `/admin/projects/review?project=${projectId}`).expect(200);
    assert.doesNotMatch(toReview.text, new RegExp(`id="entry-${r}"`));
    // Viewers see the row without the name and can't open the confirm page.
    const asViewer = await page(viewer, `/admin/projects/stories?project=${projectId}`).expect(200);
    assert.doesNotMatch(asViewer.text, /Example Mary/);
    await page(viewer, `/admin/projects/stories/confirm/${r}`).expect(403);
  });

  test('the confirm page offers the project’s story consents and prefills the new-consent dialog with who it is about', async () => {
    const r = await fieldStory({ aboutName: 'Example Prefill' });
    const c = await consent({ report_id: r });
    const res = await page(editor, `/admin/projects/stories/confirm/${r}`).expect(200);
    assert.match(res.text, new RegExp(`<option value="${c}" selected>`));
    assert.match(res.text, /data-about-name="Example Prefill"/);
    assert.match(res.text, /\+ Record new consent/);
    assert.match(res.text, /id="consent-dialog"/);
    assert.doesNotMatch(res.text, /style=/);
    assert.doesNotMatch(res.text, /<script>(?!<)/);
  });
});

// The consent gate: only a consent that allows stories confirms one; confirming
// approves the entry and makes a draft story, and staff can't approve their own story
// unless they are an admin (then it is flagged in the audit trail).
describe('confirming consent (the story consent gate, §2.5)', () => {
  test('with a consent that allows stories: the entry is approved and the story is a draft with that consent', async () => {
    const r = await fieldStory();
    const c = await consent();
    const res = await confirmForm(editor, r, { consentRecordId: c }).expect(303);
    const story = await db('stories').where({ report_id: r }).first();
    assert.ok(story);
    assert.equal(res.headers.location, `/admin/projects/${projectId}/stories/${story.id}`);
    assert.equal(story.consent_record_id, c);
    assert.equal(story.status, 'draft');
    assert.equal((await db('field_reports').where({ id: r }).first()).status, 'approved');
    assert.ok(await db('audit_log').where({ action: 'report.approve', entity_id: r }).first());
    assert.ok(await db('audit_log').where({ action: 'story.create', entity_id: story.id }).first());
    // It is a story now: a story row, not a "to confirm" row.
    const rows = await stories.listAllStories({ projectId }, { user: editorUser });
    assert.ok(rows.some((x) => x.kind === 'story' && x.id === story.id && x.consent === 'on_file' && x.canSwitch));
    assert.ok(!rows.some((x) => x.kind === 'to_confirm' && x.id === r));
    // The From column names the worker who sent it, not "Unknown" (FA-3).
    const row = rows.find((x) => x.id === story.id);
    assert.deepEqual(row.from, { source: 'field', name: fieldUser.displayName });
    const written = await stories.createStory(projectId, { consentRecordId: await consent(), title: 'Written in the admin', body: 'An example story.' }, { user: editorUser });
    const editorName = (await db('users').where({ id: editor.id }).first('display_name')).display_name;
    const adminRow = (await stories.listAllStories({ projectId }, { user: editorUser })).find((x) => x.id === written.id);
    assert.deepEqual(adminRow.from, { source: 'admin', name: editorName });
  });

  test('“Put it on the website now” publishes it; the name it is about never reaches the public page', async () => {
    const r = await fieldStory({ aboutName: 'Example Secretname' });
    const c = await consent();
    await confirmForm(editor, r, { consentRecordId: c, onWebsite: '1', title: 'Water at home', body: 'A family story about the new tank.' }).expect(303);
    const story = await db('stories').where({ report_id: r }).first();
    assert.equal(story.status, 'published');
    assert.ok((await stories.listPublicStories({ projectId, limit: 50 })).some((s) => s.id === story.id));
    const pub = await request.get(`/projects/${projectSlug}`);
    assert.doesNotMatch(pub.text, /Example Secretname/);
  });

  test('a consent that does not allow stories, or none, is refused and nothing changes', async () => {
    const r = await fieldStory();
    const photosOnly = await consent({ allows_story: false, allows_photo: true });
    const res = await confirmForm(editor, r, { consentRecordId: photosOnly }).expect(422);
    assert.match(res.text, /does not allow their story to be shared/);
    await confirmForm(editor, r, { consentRecordId: '' }).expect(422);
    assert.equal(await db('stories').where({ report_id: r }).first(), undefined);
    assert.equal((await db('field_reports').where({ id: r }).first()).status, 'pending_review');
    const withdrawn = await consent({ withdrawn_at: new Date(), withdrawn_by: fieldUser.id, withdrawal_reason: 'Asked' });
    await assert.rejects(reports.confirmFieldStory(r, { expectedVersion: 1, consentRecordId: withdrawn, title: 't', body: 'b' }, { user: editorUser }), { status: 422, code: 'consent_withdrawn' });
  });

  // R20 (Julian, Round 2): only an admin may confirm their own story (flagged ownEntry).
  test('a Website editor does not confirm their own story; an admin may, flagged', async () => {
    // R23: the Website editor (here also field staff) is not an admin, so the service
    // refuses their own story; the confirm page itself is closed to them (403).
    const websiteEditor = await session(['editor', 'field']);
    const own = await fieldStory({ by: websiteEditor.id });
    const c = await consent();
    await assert.rejects(reports.confirmFieldStory(own, { expectedVersion: 1, consentRecordId: c, title: 't', body: 'b' }, { user: { id: websiteEditor.id, roles: ['editor', 'field'] } }), { status: 403 });
    await page(websiteEditor, `/admin/projects/stories/confirm/${own}`).expect(403);
    const adminInField = await session(['admin', 'field']);
    const adminOwn = await fieldStory({ by: adminInField.id });
    const c2 = await consent();
    await reports.confirmFieldStory(adminOwn, { expectedVersion: 1, consentRecordId: c2, title: 't', body: 'b' }, { user: { id: adminInField.id, roles: ['admin', 'field'] } });
    assert.equal((await db('field_reports').where({ id: adminOwn }).first()).status, 'approved');
    const audit = await db('audit_log').where({ action: 'report.approve', entity_id: String(adminOwn) }).first();
    assert.equal(audit.after.ownEntry, true);
  });

  test('sent back with a reason: listed as Sent back, no longer counted', async () => {
    const r = await fieldStory();
    const before = await review.countsForTabs();
    await form(editor, `/admin/projects/review/${r}/send-back`, { comment: 'Please ask Mary which year it was.', expectedVersion: 1, back: '/admin/projects/stories' }).expect(303);
    assert.equal((await review.countsForTabs()).stories, before.stories - 1);
    const rows = await stories.listAllStories({ projectId }, { user: editorUser });
    assert.ok(rows.some((x) => x.kind === 'sent_back' && x.id === r && x.reviewComment === 'Please ask Mary which year it was.'));
    // Its confirm page still opens (it can be confirmed after the worker's fix).
    await page(editor, `/admin/projects/stories/confirm/${r}`).expect(200);
  });
});

// The On website switch: a story goes public only while its consent is on file, and a
// withdrawn consent keeps it off.
describe('the On website switch needs consent on file', () => {
  test('on and off from the tab; a withdrawn consent can’t go back on', async () => {
    const r = await fieldStory();
    const c = await consent();
    await reports.confirmFieldStory(r, { expectedVersion: 1, consentRecordId: c, title: 'Switch story', body: 'A short example story.' }, { user: editorUser });
    const story = await db('stories').where({ report_id: r }).first();
    await form(editor, `/admin/projects/stories/${story.id}/website`, { on: '1' }).expect(303);
    assert.equal((await db('stories').where({ id: story.id }).first()).status, 'published');
    await form(viewer, `/admin/projects/stories/${story.id}/website`, { on: '0' }).expect(403);
    await form(editor, `/admin/projects/stories/${story.id}/website`, { on: '0' }).expect(303);
    assert.equal((await db('stories').where({ id: story.id }).first()).status, 'draft');

    const consentService = await import('../../src/services/consent.js');
    await consentService.withdrawConsent(c, { reason: 'Asked to be removed' }, { user: editorUser });
    const rows = await stories.listAllStories({ projectId }, { user: editorUser });
    const row = rows.find((x) => x.id === story.id);
    assert.equal(row.consent, 'withdrawn');
    assert.equal(row.canSwitch, false);
    await assert.rejects(stories.setStoryOnWebsite(story.id, true, { user: editorUser }), (err) => err.status === 409 || err.status === 422);
  });

  test('+ Add a story goes to the chosen project’s story form; consent can be recorded there', async () => {
    const res = await page(editor, `/admin/projects/stories/new?project=${projectId}`).expect(303);
    assert.equal(res.headers.location, `/admin/projects/${projectId}/stories/new`);
    assert.equal((await page(editor, '/admin/projects/stories/new').expect(303)).headers.location, '/admin/projects/stories');
    const formPage = await page(editor, `/admin/projects/${projectId}/stories/new`).expect(200);
    assert.match(formPage.text, /\+ Record new consent/);
    assert.match(formPage.text, /data-consent-kind="story"/);
    await page(viewer, `/admin/projects/stories/new?project=${projectId}`).expect(403);
  });
});
