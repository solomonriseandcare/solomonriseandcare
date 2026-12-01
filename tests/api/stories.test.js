// Stories (§5.2, §9.6, §9.7, §2.5) through the admin's real pages: a story starts only
// with a consent that allows it, publishing is refused unless that consent allows the
// story and is in force (and the text doesn't name someone whose consent forbids it),
// the public list shows a name only when allowed, an editor's Publish becomes Send for
// approval when the setting is on, versions round-trip, and who may do what.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();
const { signedInCookie } = await import('../helpers/auth.js');
const { createProject } = await import('../../src/services/projects.js');
const { setSetting } = await import('../../src/services/settings.js');
const stories = await import('../../src/services/stories.js');

const people = {};
let project;
let otherProject;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, roles, cookie, csrf: res.body.csrfToken };
}

const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

let seq = 0;
async function newProject(overrides = {}) {
  seq += 1;
  const type = await db('project_types').where({ name: 'School / education' }).first();
  const province = await db('provinces').where({ name: 'Temotu' }).first();
  const { project: p } = await createProject(
    { name: `Story project ${process.pid}-${seq}`, projectTypeId: type.id, provinceId: province.id, areaLabel: 'Lata area, Temotu', status: 'active', startDate: '2026-01-05', isPublished: true, ...overrides },
    { user: { id: people.admin.id, roles: ['admin'] } },
  );
  return p;
}

/** An approved (by default) story entry from the field account. */
async function storyEntry(projectId, { note = 'A story told in the field.', status = 'approved' } = {}) {
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId,
    entry_type: 'story',
    submitted_by: people.field.id,
    device_created_at: new Date(),
    visit_date: '2026-11-02',
    note,
    gps_status: 'unavailable',
    status,
    reviewed_by: status === 'approved' ? people.editor.id : null,
    reviewed_at: status === 'approved' ? new Date() : null,
    client_app_version: 'test',
  });
  return id;
}

async function consent({ reportId = null, story = true, name = false, consenter = `Person ${randomUUID().slice(0, 6)}`, child = false, subject = null } = {}) {
  const id = randomUUID();
  await db('consent_records').insert({
    id,
    consenter_name: consenter,
    relationship: child ? 'parent_or_guardian' : 'self',
    subject_kind: child ? 'child' : 'adult',
    subject_name: subject,
    allows_photo: false,
    allows_story: story,
    allows_name: name,
    method: 'signed_paper',
    obtained_by: people.field.id,
    obtained_at: new Date(),
    report_id: reportId,
  });
  return { id, consenter };
}

async function withdraw(consentId) {
  await db('consent_records').where({ id: consentId }).update({ withdrawn_at: new Date(), withdrawn_by: people.admin.id, withdrawal_reason: 'Test withdrawal' });
}

/** Start a story from scratch through the form; returns its id. */
async function startStory(who, { consentId, title = 'A story', body = 'What happened, in their words.', projectId = project.id } = {}) {
  const res = await form(who, `/admin/projects/${projectId}/stories`, { consentRecordId: consentId, title, body });
  assert.equal(res.status, 303, `story created (got ${res.status}: ${res.text.slice(0, 200)})`);
  const id = /\/stories\/([0-9a-f-]{36})$/.exec(res.headers.location)?.[1];
  assert.ok(id, `redirected to the new story (${res.headers.location})`);
  return id;
}

const storyRow = (id) => db('stories').where({ id }).first();
const publishForm = (who, id, values = {}, projectId = project.id) =>
  form(who, `/admin/projects/${projectId}/stories/${id}`, { title: 'A story', body: 'What happened, in their words.', ...values, action: 'publish' });

before(async () => {
  people.admin = await session(['admin']);
  people.editor = await session(['editor']);
  people.viewer = await session(['viewer']);
  people.field = await session(['field']);
  project = await newProject();
  otherProject = await newProject();
});

describe('starting a story', () => {
  test('needs a consent that allows a story and is in force', async () => {
    const noStory = await consent({ story: false });
    const gone = await consent();
    await withdraw(gone.id);
    for (const c of [noStory, gone]) {
      const before = await db('stories').count({ n: '*' }).first();
      const res = await form(people.editor, `/admin/projects/${project.id}/stories`, { consentRecordId: c.id, title: 'T', body: 'B' });
      assert.equal(res.status, 422);
      assert.match(res.text, c === gone ? /withdrew their consent/ : /does not allow their story/);
      assert.deepEqual(await db('stories').count({ n: '*' }).first(), before, 'nothing was created');
    }
    const none = await form(people.editor, `/admin/projects/${project.id}/stories`, { title: 'T', body: 'B' });
    assert.equal(none.status, 422);
    assert.match(none.text, /Choose whose consent covers this story/);
  });

  test('refuses a consent given for another project’s entry', async () => {
    const elsewhere = await storyEntry(otherProject.id);
    const c = await consent({ reportId: elsewhere });
    const res = await form(people.editor, `/admin/projects/${project.id}/stories`, { consentRecordId: c.id, title: 'T', body: 'B' });
    assert.equal(res.status, 422);
    assert.match(res.text, /another project/);
    const options = await stories.storyConsentOptions(project.id);
    assert.ok(!options.some((o) => o.id === c.id), 'not offered in the picker either');
  });

  test('from an approved story entry: the entry’s text and consent are offered, and it starts as a draft', async () => {
    const reportId = await storyEntry(project.id, { note: 'The day the new books came.' });
    const c = await consent({ reportId });
    const list = await page(people.editor, `/admin/projects/${project.id}/stories`).expect(200);
    assert.match(list.text, new RegExp(`stories/new\\?entry=${reportId}`), 'the entry is listed with "Make a story"');

    const form1 = await page(people.editor, `/admin/projects/${project.id}/stories/new?entry=${reportId}`).expect(200);
    assert.match(form1.text, /The day the new books came\./);
    assert.match(form1.text, new RegExp(`value="${c.id}" checked`), 'the entry’s own consent is preselected');

    const res = await form(people.editor, `/admin/projects/${project.id}/stories`, { reportId, consentRecordId: c.id, title: 'New books', body: 'The day the new books came.' });
    assert.equal(res.status, 303);
    const story = await db('stories').where({ report_id: reportId }).first();
    assert.equal(story.status, 'draft');
    assert.equal(story.published_version_id, null);
    const v = await db('story_versions').where({ id: story.draft_version_id }).first();
    assert.equal(v.body, 'The day the new books came.');
    assert.ok(await db('audit_log').where({ action: 'story.create', entity_id: story.id }).first());

    const again = await form(people.editor, `/admin/projects/${project.id}/stories`, { reportId, consentRecordId: c.id, title: 'Twice', body: 'x' });
    assert.equal(again.status, 303, 'a second story for the same entry goes to the first');
    assert.equal(again.headers.location, `/admin/projects/${project.id}/stories/${story.id}`);
  });

  test('an entry that is not approved can’t become a story', async () => {
    const reportId = await storyEntry(project.id, { status: 'pending_review' });
    const c = await consent({ reportId });
    await page(people.editor, `/admin/projects/${project.id}/stories/new?entry=${reportId}`).expect(404);
    const res = await form(people.editor, `/admin/projects/${project.id}/stories`, { reportId, consentRecordId: c.id, title: 'T', body: 'B' });
    assert.equal(res.status, 422);
    assert.match(res.text, /Only an approved story entry can become a story/);
    assert.equal(await db('stories').where({ report_id: reportId }).first(), undefined);
  });

  test('approving a story entry can make its draft story once (createStoryFromEntry)', async () => {
    const photoConsent = await consent({ reportId: null });
    const reportId = await storyEntry(project.id, { note: 'x'.repeat(1990) });
    const subject = await consent({ reportId });
    // A photo subject's consent on the same entry also allows stories; the story subject's wins.
    await db('consent_records').where({ id: photoConsent.id }).update({ report_id: reportId, obtained_at: new Date(Date.now() - 86400e3) });
    const mediaId = randomUUID();
    await db('media').insert({ id: mediaId, kind: 'field_photo', mime_type: 'image/jpeg', width: 10, height: 10, byte_size: 10, sha256: 'a'.repeat(64), report_id: reportId });
    await db('media_consents').insert({ media_id: mediaId, consent_record_id: photoConsent.id });

    const first = await stories.createStoryFromEntry(reportId, { user: { id: people.editor.id, roles: ['editor'] } });
    assert.equal(first.created, true);
    const story = await storyRow(first.storyId);
    assert.equal(story.consent_record_id, subject.id, 'the story subject’s consent, not the photo’s');
    const v = await db('story_versions').where({ id: story.draft_version_id }).first();
    assert.ok(v.body.length <= 1500 && v.body.endsWith('…'), 'the 2000-character note is shortened to the story limit');
    assert.match(v.change_note, /shortened/);

    const second = await stories.createStoryFromEntry(reportId, { user: { id: people.editor.id, roles: ['editor'] } });
    assert.deepEqual(second, { storyId: first.storyId, created: false });

    const noConsent = await storyEntry(project.id);
    assert.deepEqual(await stories.createStoryFromEntry(noConsent, {}), { storyId: null, created: false, reason: 'no_story_consent' });
  });
});

describe('publishing is gated by consent', () => {
  test('a consent that allows the story: published, and on the public list', async () => {
    const c = await consent();
    const id = await startStory(people.editor, { consentId: c.id });
    const res = await publishForm(people.editor, id);
    assert.equal(res.status, 303);
    const row = await storyRow(id);
    assert.equal(row.status, 'published');
    assert.equal(row.published_version_id, row.draft_version_id);
    assert.equal(row.published_by, people.editor.id);
    assert.ok(await db('audit_log').where({ action: 'story.publish', entity_id: id }).first());
    const pub = await stories.listPublicStories({ projectId: project.id, limit: 50 });
    assert.ok(pub.some((s) => s.id === id));
  });

  test('a withdrawn consent: publishing is refused and the story stays a draft', async () => {
    const c = await consent();
    const id = await startStory(people.editor, { consentId: c.id });
    await withdraw(c.id);
    const res = await publishForm(people.editor, id);
    assert.equal(res.status, 422);
    assert.match(res.text, /Saved as a draft, but not published/);
    assert.match(res.text, /withdrew their consent/);
    const row = await storyRow(id);
    assert.equal(row.status, 'draft');
    assert.equal(row.published_version_id, null);
    await assert.rejects(stories.publishStory(id, { user: { id: people.admin.id, roles: ['admin'] } }), (e) => e.status === 422 && e.code === 'consent_withdrawn');
  });

  test('a consent that does not allow stories: publishing is refused', async () => {
    const c = await consent();
    const id = await startStory(people.editor, { consentId: c.id });
    // Consents are never edited in the app; this stands in for a mistaken record fixed
    // through the Data screen after the story was started.
    await db('consent_records').where({ id: c.id }).update({ allows_story: false });
    await assert.rejects(stories.publishStory(id, { user: { id: people.admin.id, roles: ['admin'] } }), (e) => e.status === 422 && e.code === 'consent_not_for_story');
    assert.equal((await storyRow(id)).status, 'draft');
  });

  test('withdrawing the consent withdraws a published story for good, and the public list drops it at once', async () => {
    const c = await consent();
    const id = await startStory(people.editor, { consentId: c.id });
    await publishForm(people.editor, id).expect(303);

    // The list checks the consent itself, so it is gone even before the cascade runs.
    await withdraw(c.id);
    assert.ok(!(await stories.listPublicStories({ projectId: project.id, limit: 50 })).some((s) => s.id === id));

    const withdrawn = await db.transaction((trx) => stories.withdrawStoriesForConsent(trx, c.id, { user: { id: people.admin.id }, reason: 'Asked us to' }));
    assert.deepEqual(withdrawn, [id]);
    assert.equal((await storyRow(id)).status, 'withdrawn');
    assert.ok(await db('audit_log').where({ action: 'story.withdraw', entity_id: id }).first());

    await assert.rejects(stories.publishStory(id, { user: { id: people.admin.id, roles: ['admin'] } }), (e) => e.status === 409);
    const edit = await form(people.editor, `/admin/projects/${project.id}/stories/${id}`, { title: 'Back', body: 'again', action: 'save' });
    assert.equal(edit.status, 422, 'a withdrawn story can’t be edited');
    assert.match(edit.text, /can’t be changed/);
    assert.equal((await db('story_versions').where({ story_id: id }).count({ n: '*' }).first()).n, 1);
    const view = await page(people.editor, `/admin/projects/${project.id}/stories/${id}`).expect(200);
    assert.match(view.text, /can’t be changed/);
    assert.doesNotMatch(view.text, /name="action" value="publish"/);
  });

  test('a name the consent does not allow blocks publishing', async () => {
    const c = await consent({ consenter: 'Mary Example', name: false });
    const id = await startStory(people.editor, { consentId: c.id });
    const res = await publishForm(people.editor, id, { body: 'Yesterday mary example told us about the tank.' });
    assert.equal(res.status, 422);
    assert.match(res.text, /does not allow their name/);
    assert.equal((await storyRow(id)).status, 'draft');
    await publishForm(people.editor, id, { body: 'Yesterday a neighbour told us about the tank.' }).expect(303);
    assert.equal((await storyRow(id)).status, 'published');
  });

  test('a parent’s or guardian’s name blocks publishing, even when the child may be named', async () => {
    const hidden = await consent({ consenter: 'Mary Guardianperson', child: true, subject: 'Tom Childperson', name: false });
    const id = await startStory(people.editor, { consentId: hidden.id });
    for (const body of ['Mary Guardianperson told us how her son learned to read.', 'Tom Childperson learned to read this year.']) {
      const res = await publishForm(people.editor, id, { body });
      assert.equal(res.status, 422, body);
      assert.match(res.text, /Take the name out/);
      assert.equal((await storyRow(id)).status, 'draft');
    }
    const page1 = await page(people.editor, `/admin/projects/${project.id}/stories/${id}`).expect(200);
    assert.match(page1.text, /Do not name the parent or guardian/);

    // allows_name speaks for the child: their name may be used, the guardian's still not.
    const named = await consent({ consenter: 'Ruth Guardianperson', child: true, subject: 'Sam Childperson', name: true });
    const namedId = await startStory(people.editor, { consentId: named.id });
    const refused = await publishForm(people.editor, namedId, { title: 'Reading', body: 'Sam Childperson’s mother, ruth guardianperson, walked him to class.' });
    assert.equal(refused.status, 422);
    assert.match(refused.text, /parent or guardian who gave consent/);
    await assert.rejects(
      stories.publishStory(namedId, { user: { id: people.admin.id, roles: ['admin'] } }),
      (e) => e.status === 422 && e.code === 'name_not_allowed',
    );
    await publishForm(people.editor, namedId, { title: 'Reading', body: 'Sam Childperson walked to class with his mother.' }).expect(303);
    assert.equal((await storyRow(namedId)).status, 'published');
    const shown = (await stories.listPublicStories({ projectId: project.id, limit: 50 })).find((s) => s.id === namedId);
    assert.equal(shown.name, 'Sam Childperson');
    assert.doesNotMatch(`${shown.title} ${shown.body}`, /Guardianperson/);
  });
});

describe('names on the public site', () => {
  test('shown only when the consent allows it, and never a guardian’s', async () => {
    const named = await consent({ consenter: 'Ann Named', name: true });
    const unnamed = await consent({ consenter: 'Ben Unnamed', name: false });
    const child = await consent({ consenter: 'Guardian Person', child: true, subject: 'Child Person', name: true });
    const childNoSubject = await consent({ consenter: 'Other Guardian', child: true, name: true });
    const ids = {};
    for (const [k, c] of Object.entries({ named, unnamed, child, childNoSubject })) {
      ids[k] = await startStory(people.admin, { consentId: c.id, title: `Story ${k}`, body: 'No names in here.' });
      await publishForm(people.admin, ids[k], { title: `Story ${k}`, body: 'No names in here.' }).expect(303);
    }
    const pub = new Map((await stories.listPublicStories({ projectId: project.id, limit: 50 })).map((s) => [s.id, s]));
    assert.equal(pub.get(ids.named).name, 'Ann Named');
    assert.equal(pub.get(ids.unnamed).name, null);
    assert.equal(pub.get(ids.child).name, 'Child Person');
    assert.equal(pub.get(ids.childNoSubject).name, null, 'the guardian is not the subject');
  });

  test('example data and unpublished projects stay off the public list', async () => {
    const hidden = await newProject({ isPublished: false });
    const c = await consent();
    const id = await startStory(people.admin, { consentId: c.id, projectId: hidden.id });
    await publishForm(people.admin, id, {}, hidden.id).expect(303);
    assert.ok(!(await stories.listPublicStories({ limit: 50 })).some((s) => s.id === id));

    const ex = await newProject({ isExample: true });
    const c2 = await consent();
    const exId = await startStory(people.admin, { consentId: c2.id, projectId: ex.id });
    await publishForm(people.admin, exId, {}, ex.id).expect(303);
    const shown = (await stories.listPublicStories({ projectId: ex.id })).find((s) => s.id === exId);
    assert.equal(shown?.isExample, true);
    await setSetting('show_example_data', false, { id: people.admin.id });
    try {
      assert.ok(!(await stories.listPublicStories({ projectId: ex.id })).some((s) => s.id === exId));
    } finally {
      await setSetting('show_example_data', true, { id: people.admin.id });
    }
  });
});

describe('approval, unpublishing and versions', () => {
  test('with approval required, an editor sends for approval; an admin sends back, then publishes', async () => {
    const c = await consent();
    const id = await startStory(people.editor, { consentId: c.id });
    await setSetting('require_publish_approval', true, { id: people.admin.id });
    try {
      const sent = await publishForm(people.editor, id);
      assert.equal(sent.status, 303);
      let row = await storyRow(id);
      assert.equal(row.status, 'in_review');
      assert.equal(row.approval_requested_by, people.editor.id);
      assert.equal(row.published_version_id, null);
      assert.ok((await stories.listStoriesAwaitingDecision()).some((s) => s.id === id && s.reason === 'approval'));

      await form(people.editor, `/admin/projects/${project.id}/stories/${id}/send-back`, { note: 'no' }).expect(403);
      await form(people.admin, `/admin/projects/${project.id}/stories/${id}/send-back`, { note: 'Shorten the second sentence.' }).expect(303);
      row = await storyRow(id);
      assert.equal(row.status, 'draft');
      assert.equal(row.approval_note, 'Shorten the second sentence.');
      const shown = await page(people.editor, `/admin/projects/${project.id}/stories/${id}`).expect(200);
      assert.match(shown.text, /Shorten the second sentence\./);

      await publishForm(people.editor, id).expect(303);
      const approve = await page(people.admin, `/admin/projects/${project.id}/stories/${id}`).expect(200);
      assert.match(approve.text, /Approve and publish/);
      await publishForm(people.admin, id).expect(303);
      row = await storyRow(id);
      assert.equal(row.status, 'published');
      assert.equal(row.approval_requested_at, null);
      assert.equal(row.approval_note, null);
    } finally {
      await setSetting('require_publish_approval', false, { id: people.admin.id });
    }
  });

  test('cancelling the approval request of a story that was never live says so', async () => {
    const c = await consent();
    const id = await startStory(people.editor, { consentId: c.id });
    await setSetting('require_publish_approval', true, { id: people.admin.id });
    try {
      await publishForm(people.editor, id).expect(303);
      assert.equal((await storyRow(id)).status, 'in_review');
      const view = await page(people.editor, `/admin/projects/${project.id}/stories/${id}`).expect(200);
      assert.match(view.text, /href="[^"]+\/unpublish">Cancel the approval request<\/a>/);
      assert.doesNotMatch(view.text, /Take off the website/, 'it was never on the website');
      // The question is its own page, so it is asked without JavaScript too.
      const ask = await page(people.editor, `/admin/projects/${project.id}/stories/${id}/unpublish`).expect(200);
      assert.match(ask.text, /Cancel the approval request\?/);
      assert.match(ask.text, /The story stays a draft and is not on the website\./);
      assert.match(ask.text, /Yes, cancel the request/);
      assert.doesNotMatch(ask.text, /Take this story off the website/);
      assert.equal((await storyRow(id)).status, 'in_review', 'opening the question changes nothing');

      await form(people.editor, `/admin/projects/${project.id}/stories/${id}/unpublish`).expect(303);
      const row = await storyRow(id);
      assert.equal(row.status, 'draft');
      assert.equal(row.approval_requested_at, null);
      assert.ok(await db('audit_log').where({ action: 'story.cancel_approval', entity_id: id }).first());
      assert.equal(await db('audit_log').where({ action: 'story.unpublish', entity_id: id }).first(), undefined);
      const after = await page(people.editor, `/admin/projects/${project.id}/stories/${id}`).expect(200);
      assert.match(after.text, /Approval request cancelled\. The story is a draft and is not on the website\./);
      assert.doesNotMatch(after.text, /Taken off the website/);
    } finally {
      await setSetting('require_publish_approval', false, { id: people.admin.id });
    }
  });

  test('take off the website, then publish the same version again', async () => {
    const c = await consent();
    const id = await startStory(people.editor, { consentId: c.id });
    await publishForm(people.editor, id).expect(303);
    const live = (await storyRow(id)).published_version_id;
    const ask = await page(people.editor, `/admin/projects/${project.id}/stories/${id}/unpublish`).expect(200);
    assert.match(ask.text, /Take this story off the website\?/);
    assert.match(ask.text, /It becomes a draft again and keeps all its versions\./);
    assert.match(ask.text, /action="[^"]+\/unpublish"/);
    await form(people.editor, `/admin/projects/${project.id}/stories/${id}/unpublish`).expect(303);
    let row = await storyRow(id);
    assert.equal(row.status, 'draft');
    assert.equal(row.published_version_id, live, 'versions are kept');
    assert.ok(!(await stories.listPublicStories({ projectId: project.id, limit: 50 })).some((s) => s.id === id));
    assert.ok(await db('audit_log').where({ action: 'story.unpublish', entity_id: id }).first());
    assert.match((await page(people.editor, `/admin/projects/${project.id}/stories/${id}`).expect(200)).text, /Taken off the website\./);

    const out = await stories.publishStory(id, { user: { id: people.editor.id, roles: ['editor'] } });
    assert.deepEqual(out, { published: true, sentForApproval: false, changed: true });
    row = await storyRow(id);
    assert.equal(row.status, 'published');
    assert.equal(row.published_version_id, live);
  });

  test('versions: save draft, publish, see earlier versions, restore, discard', async () => {
    const c = await consent();
    const id = await startStory(people.editor, { consentId: c.id, title: 'First title', body: 'First text.' });
    await publishForm(people.editor, id, { title: 'First title', body: 'First text.' }).expect(303);
    await form(people.editor, `/admin/projects/${project.id}/stories/${id}`, { title: 'Second title', body: 'Second text.', changeNote: 'Tightened', action: 'save' }).expect(303);

    let row = await storyRow(id);
    assert.notEqual(row.draft_version_id, row.published_version_id, 'the website keeps the first version');
    const pub = (await stories.listPublicStories({ projectId: project.id, limit: 50 })).find((s) => s.id === id);
    assert.equal(pub.title, 'First title');

    const view = await page(people.editor, `/admin/projects/${project.id}/stories/${id}`).expect(200);
    assert.match(view.text, /See earlier versions/);
    assert.match(view.text, /Tightened/);

    const first = await db('story_versions').where({ story_id: id, version_no: 1 }).first();
    await form(people.editor, `/admin/projects/${project.id}/stories/${id}/restore/${first.id}`).expect(303);
    row = await storyRow(id);
    const restored = await db('story_versions').where({ id: row.draft_version_id }).first();
    assert.equal(restored.version_no, 3);
    assert.equal(restored.title, 'First title');
    assert.ok(await db('audit_log').where({ action: 'story.restore', entity_id: id }).first());

    await form(people.editor, `/admin/projects/${project.id}/stories/${id}/discard`).expect(303);
    row = await storyRow(id);
    assert.equal(row.draft_version_id, row.published_version_id);

    // Another story's version can't be restored into this one.
    const other = await startStory(people.editor, { consentId: c.id });
    const foreign = await db('story_versions').where({ story_id: other }).first();
    await form(people.editor, `/admin/projects/${project.id}/stories/${id}/restore/${foreign.id}`).expect(404);
  });

  test('a story never published has no draft to discard', async () => {
    const c = await consent();
    const id = await startStory(people.editor, { consentId: c.id });
    await assert.rejects(stories.discardStoryDraft(id), (e) => e.status === 409 && e.code === 'never_published');
  });
});

describe('who may do what', () => {
  test('viewers read stories without consent names and can’t change them', async () => {
    const c = await consent({ consenter: 'Private Name' });
    const id = await startStory(people.editor, { consentId: c.id });
    const list = await page(people.viewer, `/admin/projects/${project.id}/stories`).expect(200);
    assert.doesNotMatch(list.text, /Private Name/);
    assert.doesNotMatch(list.text, /Write a new story/);
    const view = await page(people.viewer, `/admin/projects/${project.id}/stories/${id}`).expect(200);
    assert.doesNotMatch(view.text, /Private Name/);
    assert.doesNotMatch(view.text, /name="title"/);
    await page(people.viewer, `/admin/projects/${project.id}/stories/new`).expect(403);
    await form(people.viewer, `/admin/projects/${project.id}/stories/${id}`, { title: 'x', body: 'y', action: 'save' }).expect(403);
    await form(people.viewer, `/admin/projects/${project.id}/stories/${id}/unpublish`).expect(403);
    await form(people.viewer, `/admin/projects/${project.id}/stories`, { consentRecordId: c.id, title: 'x', body: 'y' }).expect(403);

    const editorView = await page(people.editor, `/admin/projects/${project.id}/stories/${id}`).expect(200);
    assert.match(editorView.text, /Private Name/, 'editors manage consent, so they see who agreed');
  });

  test('field accounts can’t open stories; a story is only reachable under its own project', async () => {
    const c = await consent();
    const id = await startStory(people.editor, { consentId: c.id });
    await page(people.field, `/admin/projects/${project.id}/stories`).expect(403);
    await page(people.editor, `/admin/projects/${otherProject.id}/stories/${id}`).expect(404);
    await page(people.editor, `/admin/projects/${project.id}/stories/not-a-story`).expect(404);
  });
});
