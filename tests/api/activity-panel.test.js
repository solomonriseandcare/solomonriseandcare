// Activity history in the redesigned admin (brief §2.8): the chips (Everything,
// Website, Projects, Inquiries, Team), routine sign-ins left out of Everything, what
// happened for each kind (a website change before and after, the reply that was sent,
// the entry approved or sent back, the invite sent), and Undo through the website
// editor's undo service (src/services/website-undo.js). Undo was first offered to anyone
// who may publish the website; since final polish D4 Activity history is the admins'
// alone, so only admins see and use it (the Undo test below checks the editor's 403).
//
// Set-up: one database (plain seed); admin, editor and viewer sessions from
// signedInCookie(). The before() hook writes one audit row of each kind through the
// real audit() service. The undo service is replaced per test with
// setWebsiteUndoForTests (put back in after()), so the panel's Undo button and the POST
// can be tested without depending on the website editor's own undo rules.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { audit } = await import('../../src/services/audit.js');
const activity = await import('../../src/services/activity.js');

const reqAs = (userId) => ({ user: userId ? { id: userId } : null, ip: '203.0.113.9', id: `req-${Math.random().toString(36).slice(2, 10)}` });
const lastId = async () => (await db('audit_log').orderBy('id', 'desc').first('id')).id;
const shownIds = (html) => [...html.matchAll(/data-activity-id="(\d+)"/g)].map((m) => Number(m[1]));

async function session(roles, displayName) {
  const { id, cookie } = await signedInCookie(roles, { displayName });
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, get: (url) => request.get(url).set('Cookie', cookie), post: (url, body = {}) => request.post(url).set('Cookie', cookie).set('X-CSRF-Token', res.body.csrfToken).type('form').send(body) };
}

const people = {};
const ids = {};

before(async () => {
  people.admin = await session(['admin'], 'Ada Admin');
  people.editor = await session(['editor'], 'Eddie Editor');
  people.viewer = await session(['viewer'], 'Vera Viewer');
  await audit(reqAs(people.admin.id), { action: 'auth.login_success', entityType: 'user', entityId: people.admin.id, actorUserId: people.admin.id, after: { method: 'password+code' } });
  ids.login = await lastId();
  await audit(reqAs(people.admin.id), { action: 'crm.status_change', entityType: 'crm_record', entityId: 1, before: { status: 'new' }, after: { status: 'contacted' } });
  ids.crm = await lastId();
  const [block] = await db('content_blocks')
    .insert({ key: `test.activity_panel_${Date.now()}`, page: 'about', section: 'mission', label: 'Our mission', block_type: 'text' })
    .returning(['id', 'page', 'label']);
  ids.block = block;
  await audit(reqAs(people.editor.id), { action: 'content.publish', entityType: 'content_block', entityId: block.id, before: { versionId: 1, versionNo: 1, textValue: 'Our old mission words' }, after: { versionId: 2, versionNo: 2, textValue: 'Our new mission words' } });
  ids.website = await lastId();
  await audit(reqAs(people.admin.id), { action: 'user.invite', entityType: 'user', entityId: people.viewer.id, after: { email: 'new.field@example.org', roles: ['field'], expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString() } });
  ids.invite = await lastId();
  await audit(reqAs(people.admin.id), { action: 'board.problem_update', entityType: 'open_problem', entityId: 1, before: { status: 'draft' }, after: { status: 'open' } });
  ids.board = await lastId();
});

after(() => activity.setWebsiteUndoForTests(undefined));

// The chips filter by area. Routine sign-ins are left out of Everything (they would drown
// the real changes) but can still be found through More filters.
describe('chips', () => {
  test('Everything leaves out sign-ins; each chip shows its own families; More filters still finds sign-ins', async () => {
    const all = shownIds((await people.admin.get('/admin/activity').expect(200)).text);
    assert.ok(!all.includes(ids.login), 'routine sign-in left out of Everything');
    for (const id of [ids.crm, ids.website, ids.invite, ids.board]) assert.ok(all.includes(id));
    const page = await people.admin.get('/admin/activity').expect(200);
    for (const label of ['Everything', 'Website', 'Projects', 'Inquiries', 'Team']) assert.match(page.text, new RegExp(`class="chip"[^>]*>${label}</a>`));
    assert.match(page.text, /href="\/admin\/activity" aria-current="true">Everything</);
    assert.match(page.text, /Sign-ins and sign-outs are left out/);

    const on = async (group) => shownIds((await people.admin.get(`/admin/activity?group=${group}`).expect(200)).text);
    assert.ok((await on('website')).includes(ids.website));
    assert.ok(!(await on('website')).includes(ids.crm));
    assert.ok((await on('inquiries')).includes(ids.crm));
    assert.ok(!(await on('inquiries')).includes(ids.website));
    const team = await on('team');
    assert.ok(team.includes(ids.invite));
    assert.ok(!team.includes(ids.login), 'sign-ins are not Team changes');
    assert.ok(!(await on('projects')).includes(ids.board), 'the board shows under Everything only');
    const chosen = await people.admin.get('/admin/activity?group=website').expect(200);
    assert.match(chosen.text, /href="\/admin\/activity\?group=website" aria-current="true">Website</);

    const signins = shownIds((await people.admin.get('/admin/activity?what=auth.login_success').expect(200)).text);
    assert.ok(signins.includes(ids.login));
    // An unknown chip is a plain message, never an error page.
    const bad = await people.admin.get('/admin/activity?group=nonsense').expect(400);
    assert.match(bad.text, /Part of this filter could not be used/);
  });

  // Note: the two SET statements and the EXPLAIN run as separate pool queries, so they
  // may land on different connections (activity.test.js uses SET LOCAL inside one
  // transaction for this reason). The test can pass without the setting applied.
  test('the chips are served by the action index, never a scan of the whole log', async () => {
    const qb = activity.applyActivityFilter(db('audit_log as a'), { group: 'inquiries' }, 'UTC').orderBy('a.at', 'desc').limit(50).select('a.id');
    await db.raw('set enable_seqscan = off');
    try {
      const plan = (await db.raw(`explain ${qb.toString()}`)).rows.map((r) => r['QUERY PLAN']).join('\n');
      assert.match(plan, /ix_audit_log_(action|at)/);
    } finally {
      await db.raw('set enable_seqscan = on');
    }
  });
});

// Each kind of entry explains itself in the side panel: a website change shows its
// words before and after, an invite says to whom and whether it was used, a reply shows
// the message sent, an approved entry its numbers and photos.
describe('what happened', () => {
  test('a website change shows before and after; the panel offers Undo only when the undo service says so', async () => {
    activity.setWebsiteUndoForTests(null);
    const panel = await people.admin.get(`/admin/activity/${ids.website}/panel`).expect(200);
    assert.match(panel.text, /data-detail="website"/);
    assert.match(panel.text, /Our old mission words/);
    assert.match(panel.text, /Our new mission words/);
    assert.match(panel.text, new RegExp(`${ids.block.page} · ${ids.block.label}`));
    assert.doesNotMatch(panel.text, /Undo this change/);
    assert.match(panel.text, /data-undo-reason>Undo is not available for this change right now/);

    activity.setWebsiteUndoForTests({ undoInfo: () => ({ undoable: true, reason: null }), undoWebsiteChange: async () => ({ message: 'Undone: About is back to the earlier version, live now.' }) });
    const offered = await people.admin.get(`/admin/activity/${ids.website}/panel`).expect(200);
    // A Website editor no longer opens Activity (final polish D4: activity.website is the admins').
    await people.editor.get(`/admin/activity/${ids.website}/panel`).expect(403);
    assert.match(offered.text, new RegExp(`action="/admin/activity/${ids.website}/undo"[^>]*data-confirm=`));
    assert.match(offered.text, />Undo this change</);

    activity.setWebsiteUndoForTests({ undoInfo: () => ({ undoable: false, reason: 'This part was changed again after this. Undo the newer change first.' }) });
    const refused = await people.admin.get(`/admin/activity/${ids.website}`).expect(200);
    assert.match(refused.text, /This part was changed again after this/);
    assert.doesNotMatch(refused.text, />Undo this change</);
  });

  test('an invite: who, as what, and whether it was used', async () => {
    const panel = await people.admin.get(`/admin/activity/${ids.invite}/panel`).expect(200);
    assert.match(panel.text, /Invite sent to new\.field@example\.org as Field staff\./);
    assert.match(panel.text, /Not used yet\./);
  });

  test('the reply that was sent', async () => {
    const [record] = await db('crm_records').insert({ display_name: 'Reply Org', record_kind: 'organization', relationship_type: 'nonprofit', country_code: 'US' }).returning('id');
    const [contact] = await db('crm_contacts').insert({ record_id: record.id, name: 'Ben Osei', email: 'ben@example.org', is_primary: true }).returning('id');
    await db.transaction(async (trx) => {
      await trx('crm_notes').insert({ record_id: record.id, kind: 'email_out', body: 'To Ben Osei <ben@example.org>\n\nThank you for writing to us.' });
      await audit(reqAs(people.admin.id), { action: 'crm.reply_send', entityType: 'crm_record', entityId: record.id, after: { contactId: contact.id, inquiryIds: [], emailLogId: null, status: 'logged' } }, trx);
    });
    const id = await lastId();
    const panel = await people.admin.get(`/admin/activity/${id}/panel`).expect(200);
    assert.match(panel.text, /Reply sent to Ben Osei \(ben@example\.org\)\./);
    assert.match(panel.text, /Thank you for writing to us\./);
  });

  test('the entry that was approved: numbers and photos', async () => {
    const report = await db('field_reports').where({ status: 'approved' }).first('id');
    if (!report) return;
    await audit(reqAs(people.admin.id), { action: 'report.approve', entityType: 'field_report', entityId: report.id, before: { status: 'pending_review' }, after: { status: 'approved' } });
    const panel = await people.admin.get(`/admin/activity/${await lastId()}/panel`).expect(200);
    assert.match(panel.text, /data-detail="entry"/);
    assert.match(panel.text, /Entry for [A-Z][a-z]{2} \d{1,2}, \d{4}/);
    assert.match(panel.text, /\d+ photos?/);
    assert.match(panel.text, new RegExp(`href="/admin/entries/${report.id}">Open the entry`));
  });
});

// Undo is a POST with the CSRF token, admins only. It is only called when the undo
// service says the change is undoable; a refusal comes back as a plain message.
describe('Undo', () => {
  test('admins undo website changes; Website editors and viewers can’t (final polish D4); other entries can’t be undone; CSRF holds', async () => {
    const calls = [];
    activity.setWebsiteUndoForTests({
      undoInfo: (row) => ({ undoable: row.action === 'content.publish', reason: null }),
      undoWebsiteChange: async (auditId, { user }) => {
        calls.push({ auditId, userId: user.id });
        return { message: 'Undone: the earlier version is live again.' };
      },
    });
    await people.editor.post(`/admin/activity/${ids.website}/undo`).expect(403);
    assert.equal(calls.length, 0, 'a Website editor cannot undo');
    const res = await people.admin.post(`/admin/activity/${ids.website}/undo`).expect(303);
    assert.equal(res.headers.location, `/admin/activity?entry=${ids.website}#entry`);
    assert.deepEqual(calls, [{ auditId: ids.website, userId: people.admin.id }]);
    const after = await people.admin.get(`/admin/activity?entry=${ids.website}`).expect(200);
    assert.match(after.text, /Undone: the earlier version is live again\./);

    await people.viewer.post(`/admin/activity/${ids.website}/undo`).expect(403);
    await people.admin.post(`/admin/activity/${ids.crm}/undo`).expect(303);
    await request.post(`/admin/activity/${ids.website}/undo`).set('Cookie', people.admin.cookie).type('form').send({}).expect(403);
    assert.equal(calls.length, 1);

    // A refusal from the service comes back as a plain message.
    const { HttpError } = await import('../../src/middleware/errors.js');
    activity.setWebsiteUndoForTests({ undoInfo: () => ({ undoable: true }), undoWebsiteChange: async () => { throw new HttpError(409, 'changed_since', 'This part was changed again after this. Undo the newer change first.'); } });
    await people.admin.post(`/admin/activity/${ids.website}/undo`).expect(303);
    const msg = await people.admin.get(`/admin/activity?entry=${ids.website}`).expect(200);
    assert.match(msg.text, /This part was changed again after this/);

    // The website editor's own name for it: undoChange(auditId, actor, {req}).
    const viaChange = [];
    activity.setWebsiteUndoForTests({ undoInfo: () => ({ undoable: true }), undoChange: async (auditId, actor) => (viaChange.push([auditId, actor.id]), { message: 'Undone through undoChange.' }) });
    await people.admin.post(`/admin/activity/${ids.website}/undo`).expect(303);
    assert.deepEqual(viaChange, [[ids.website, people.admin.id]]);

    // Not undoable: nothing is called.
    activity.setWebsiteUndoForTests({ undoInfo: () => ({ undoable: false, reason: 'Nothing earlier.' }), undoWebsiteChange: async () => assert.fail('must not be called') });
    await people.admin.post(`/admin/activity/${ids.crm}/undo`).expect(303);
  });
});

// Items are named the way the screens name them, even after the item is gone (from the
// name the change itself recorded).
describe('the list names things as the screens do', () => {
  // FA-8: an item is named by the name its change recorded, not "Project tag 5".
  test('an item with no live name is named from the change itself; the old "Number we count" is an Indicator', async () => {
    await audit(reqAs(people.admin.id), { action: 'project_tag.delete', entityType: 'project_tag', entityId: 987654, before: { name: 'Clean water tag' } });
    const tagId = await lastId();
    await audit(reqAs(people.admin.id), { action: 'metric.update', entityType: 'metric_definition', entityId: 987655, after: { label: 'Wash stations built' } });
    const metricId = await lastId();
    const page = await people.admin.get('/admin/activity?group=projects').expect(200);
    const row = (id) => new RegExp(`data-activity-id="${id}"[\\s\\S]*?</li>`).exec(page.text)?.[0] ?? '';
    assert.match(row(tagId), /: Clean water tag</);
    assert.doesNotMatch(row(tagId), /Project tag 987654/);
    assert.match(row(metricId), /Changed an indicator: Wash stations built</);
    const { entityLabel } = await import('../../src/services/activity-labels.js');
    assert.equal(entityLabel('metric_definition').label, 'Indicator');
  });

  // R-5: an automatic email's words are published as website text, but staff change
  // them in Inquiries → Automatic emails, so Activity says so; the action is unchanged.
  test('a change to an automatic email’s words is named so, under Inquiries', async () => {
    const [block] = await db('content_blocks')
      .insert({ key: `emails.inquiry_auto_reply.test_${Date.now()}`, page: 'emails', section: 'inquiry_auto_reply', label: 'Body', block_type: 'text' })
      .returning(['id']);
    await audit(reqAs(people.admin.id), { action: 'content.publish', entityType: 'content_block', entityId: block.id, before: { versionId: 1, versionNo: 1, textValue: 'Old thanks' }, after: { versionId: 2, versionNo: 2, textValue: 'New thanks' } });
    const id = await lastId();
    const list = await people.admin.get('/admin/activity').expect(200);
    const row = new RegExp(`data-activity-id="${id}"[\\s\\S]*?</li>`).exec(list.text)?.[0] ?? '';
    assert.match(row, /Changed an automatic email’s wording/);
    assert.match(row, /· Inquiries ·/);
    const entry = await people.admin.get(`/admin/activity/${id}`).expect(200);
    assert.match(entry.text, /Changed an automatic email’s wording/);
    assert.match(entry.text, /Inquiries → Automatic emails/);
    // The website change next to it keeps its own words.
    assert.match(list.text, new RegExp(`data-activity-id="${ids.website}"[\\s\\S]*?Published website text or an image`));
    assert.equal((await db('audit_log').where({ id }).first('action')).action, 'content.publish');
  });
});
