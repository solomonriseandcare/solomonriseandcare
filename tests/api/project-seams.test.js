// Final polish F9 seams: the live-project rule and the public example rule
// (src/services/project-state.js, D7/D8), the map-pin seams for Recently deleted
// (removeProjectPin / restoreProjectPin in src/services/pins.js, R18) and project
// follows (src/services/project-follow.js, call 9 / R12).
//
// How it sets up: createTestApp({ files: ['seed-demo.sql'] }) builds this file's own
// database with the example build, so there are published example projects with pins
// to work on (books-by-canoe and others, by slug). The services are called directly.
// setSetting() writes a switch straight into the settings table, which the SQL
// functions srca_show_example_data() and srca_show_example_projects() read on every
// query, so no cache needs clearing. Tests that change a project put it back.
// Why it matters: these small shared rules ("is this project live?", "may the public
// see this example?") are used by every public page, total, email and the field app.
// Testing them once here means every caller gets the same answer.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp({ files: ['seed-demo.sql'] });
const { LIVE_PROJECT_SQL, liveProjectSql, isLiveProject, exampleProjectVisible, exampleProjectVisibleSql } = await import('../../src/services/project-state.js');
const { removeProjectPin, restoreProjectPin } = await import('../../src/services/pins.js');
const follow = await import('../../src/services/project-follow.js');

// Write a settings row directly (insert or update).
async function setSetting(key, value) {
  await db.raw(`insert into settings (key, value) values (?, ?::jsonb) on conflict (key) do update set value = excluded.value`, [key, JSON.stringify(value)]);
}
const projectIdBySlug = async (slug) => (await db('projects').where({ slug }).first('id')).id;

// D8: a project is live when it is neither a draft nor deleted. The SQL fragment takes
// only a plain table alias, so it can never carry injected SQL.
describe('the live rule (D8)', () => {
  test('the SQL fragment and the row check', () => {
    assert.equal(LIVE_PROJECT_SQL, '(not p.is_draft and p.deleted_at is null)');
    assert.equal(liveProjectSql('proj'), '(not proj.is_draft and proj.deleted_at is null)');
    assert.throws(() => liveProjectSql('p; drop table x'));
    assert.equal(isLiveProject({ is_draft: false, deleted_at: null }), true);
    assert.equal(isLiveProject({ is_draft: true, deleted_at: null }), false);
    assert.equal(isLiveProject({ is_draft: false, deleted_at: new Date() }), false);
    assert.equal(isLiveProject({ isDraft: false, deletedAt: null }), true);
    assert.equal(isLiveProject({ isDraft: false, deletedAt: '2026-12-01T00:00:00Z' }), false);
    assert.equal(isLiveProject(null), false);
  });

  test('drafts and deleted projects leave a query that applies it', async () => {
    const count = async () => (await db('projects as p').whereRaw(LIVE_PROJECT_SQL).count({ n: '*' }).first()).n;
    const all = Number(await count());
    const [a, b] = await db('projects').orderBy('id').limit(2).pluck('id');
    await db('projects').where({ id: a }).update({ is_published: false, is_draft: true });
    await db('projects').where({ id: b }).update({ is_published: false, deleted_at: db.fn.now() });
    assert.equal(Number(await count()), all - 2);
    await db('projects').whereIn('id', [a, b]).update({ is_draft: false, deleted_at: null, is_published: true });
    assert.equal(Number(await count()), all);
  });
});

// D7: an example project is public while either switch (example data, or example
// projects) is on, and never when both are off.
describe('the public example rule (D7)', () => {
  test('example projects show when either switch is on, never when both are off', async () => {
    assert.equal(exampleProjectVisibleSql('p.is_example'), '(srca_show_example_data() or srca_show_example_projects() or not p.is_example)');
    assert.throws(() => exampleProjectVisibleSql('p.is_example) or (true'));
    const visible = async () => Number((await db('projects as p').where(exampleProjectVisible('p.is_example')).count({ n: '*' }).first()).n);
    const examples = Number((await db('projects').where({ is_example: true }).count({ n: '*' }).first()).n);
    assert.ok(examples > 0);
    await setSetting('show_example_data', false);
    await setSetting('show_example_projects', false);
    assert.equal(await visible(), 0);
    await setSetting('show_example_projects', true);
    assert.equal(await visible(), examples);
    await setSetting('show_example_projects', false);
    await setSetting('show_example_data', true);
    assert.equal(await visible(), examples);
  });
});

// R18: deleting a project soft-deletes its map pin, and restoring it brings the pin
// back at the end of the tour, without touching another live pin the project has since
// gained.
describe('map pin seams (R18)', () => {
  test('removeProjectPin soft-deletes the live pin and returns its id; none left gives null', async () => {
    const pid = await projectIdBySlug('books-by-canoe');
    const pin = await db('map_pins').where({ project_id: pid }).whereNull('deleted_at').first('id', 'status');
    const removed = await db.transaction((trx) => removeProjectPin(trx, pid));
    assert.equal(removed, Number(pin.id));
    const row = await db('map_pins').where({ id: pin.id }).first('deleted_at', 'status');
    assert.ok(row.deleted_at);
    assert.equal(row.status, pin.status);
    assert.equal(await db.transaction((trx) => removeProjectPin(trx, pid)), null);
  });

  test('restoreProjectPin puts it back last in the tour with its status; a second restore does nothing', async () => {
    const pid = await projectIdBySlug('books-by-canoe');
    const pin = await db('map_pins').where({ project_id: pid }).whereNotNull('deleted_at').first('id', 'status');
    const [{ max }] = await db('map_pins').whereNull('deleted_at').max({ max: 'tour_order' });
    assert.equal(await db.transaction((trx) => restoreProjectPin(trx, pin.id)), Number(pin.id));
    const row = await db('map_pins').where({ id: pin.id }).first('deleted_at', 'tour_order', 'status');
    assert.equal(row.deleted_at, null);
    assert.equal(row.tour_order, max + 1);
    assert.equal(row.status, pin.status);
    assert.equal(await db.transaction((trx) => restoreProjectPin(trx, pin.id)), null);
    assert.equal(await db.transaction((trx) => restoreProjectPin(trx, 987654)), null);
    assert.equal(await db.transaction((trx) => restoreProjectPin(trx, 'nope')), null);
  });

  test('a project that has another live pin keeps it; the old pin stays deleted', async () => {
    const pid = await projectIdBySlug('bakery-training-kitchen');
    const old = await db.transaction((trx) => removeProjectPin(trx, pid));
    const [fresh] = await db('map_pins').insert({ project_id: pid, status: 'draft', tour_order: 99, is_example: true }).returning('id');
    assert.equal(await db.transaction((trx) => restoreProjectPin(trx, old)), null);
    assert.ok((await db('map_pins').where({ id: old }).first('deleted_at')).deleted_at);
    await db('map_pins').where({ id: fresh.id }).del();
  });
});

// Following a project's updates: only live, real projects; one follow per contact and
// project; a stop keeps the row, and a new follow starts from now with no backlog of old
// updates.
describe('project follows (call 9, R12)', () => {
  let realId;
  let exampleId;
  let contacts;
  let inquiryId;
  before(async () => {
    realId = await projectIdBySlug('rainwater-tanks-for-village-schools');
    exampleId = await projectIdBySlug('cyclone-ready-home-repairs');
    await db('projects').where({ id: realId }).update({ is_example: false });
    contacts = await db('crm_contacts').orderBy('id').limit(2).pluck('id');
    inquiryId = (await db('inquiries').orderBy('id').first('id')).id;
  });

  test('a live, real project can be followed once; following again changes nothing', async () => {
    const first = await db.transaction((trx) => follow.recordFollow(trx, { projectId: realId, contactId: contacts[0], inquiryId }));
    assert.equal(first.followed, true);
    assert.equal(first.already, false);
    const again = await db.transaction((trx) => follow.recordFollow(trx, { projectId: realId, contactId: contacts[0] }));
    assert.deepEqual([again.followed, again.already, again.followerId], [true, true, first.followerId]);
    assert.equal(await follow.countFollowers(realId), 1);
    const audits = await db('audit_log').where({ action: 'project.follow', entity_type: 'project_follower', entity_id: String(first.followerId) });
    assert.equal(audits.length, 1);
    assert.deepEqual(audits[0].after, { projectId: Number(realId), contactId: Number(contacts[0]), inquiryId: Number(inquiryId) });
  });

  test('example, draft and deleted projects cannot be followed', async () => {
    const tryFollow = (projectId) => db.transaction((trx) => follow.recordFollow(trx, { projectId, contactId: contacts[1] }));
    assert.deepEqual(await tryFollow(exampleId), { followed: false, reason: 'not_followable' });
    await db('projects').where({ id: realId }).update({ is_published: false, is_draft: true });
    assert.deepEqual(await tryFollow(realId), { followed: false, reason: 'not_followable' });
    await db('projects').where({ id: realId }).update({ is_draft: false, deleted_at: db.fn.now() });
    assert.deepEqual(await tryFollow(realId), { followed: false, reason: 'not_followable' });
    await db('projects').where({ id: realId }).update({ deleted_at: null, is_published: true });
    assert.equal(await follow.countFollowers(realId), 1);
    await assert.rejects(tryFollow('x'), TypeError);
  });

  test('listFollows by contact and by project', async () => {
    const byContact = await follow.listFollows({ contactId: contacts[0] });
    assert.equal(byContact.length, 1);
    assert.equal(byContact[0].projectId, Number(realId));
    assert.equal(typeof byContact[0].projectName, 'string');
    assert.equal(byContact[0].inquiryId, Number(inquiryId));
    assert.ok(byContact[0].lastSentThrough instanceof Date);
    const byProject = await follow.listFollows({ projectId: realId });
    assert.deepEqual(byProject.map((f) => f.contactId), [Number(contacts[0])]);
    await assert.rejects(follow.listFollows({}), TypeError);
  });

  test('stopping keeps the row; following again starts from now, with no backlog', async () => {
    const before = await db('project_followers').where({ project_id: realId, contact_id: contacts[0] }).first();
    await db('project_followers').where({ id: before.id }).update({ last_sent_through: '2026-01-01T00:00:00Z' });
    const stopped = await db.transaction((trx) => follow.stopFollow(trx, { contactId: contacts[0], projectId: realId, reason: 'unsubscribe' }));
    assert.equal(stopped, 1);
    assert.equal(await follow.countFollowers(realId), 0);
    assert.deepEqual(await follow.listFollows({ contactId: contacts[0] }), []);
    const row = await db('project_followers').where({ id: before.id }).first();
    assert.ok(row.stopped_at);
    assert.equal(row.stop_reason, 'unsubscribe');
    const unfollow = await db('audit_log').where({ action: 'project.unfollow', entity_type: 'project_follower', entity_id: String(before.id) }).first();
    assert.deepEqual(unfollow.after, { projectId: Number(realId), contactId: Number(contacts[0]), reason: 'unsubscribe' });
    assert.equal(await db.transaction((trx) => follow.stopFollow(trx, { contactId: contacts[0], projectId: realId, reason: 'unsubscribe' })), 0);

    const again = await db.transaction((trx) => follow.recordFollow(trx, { projectId: realId, contactId: contacts[0] }));
    assert.deepEqual([again.followed, again.already, again.followerId], [true, false, Number(before.id)]);
    const back = await db('project_followers').where({ id: before.id }).first();
    assert.equal(back.stopped_at, null);
    assert.equal(back.stop_reason, null);
    assert.ok(back.last_sent_through > new Date('2026-06-01T00:00:00Z'), 'the watermark moved to now');
    assert.equal(back.inquiry_id, before.inquiry_id, 'the first inquiry stays linked');
  });

  test('stopping every project for a contact, and bad input', async () => {
    const otherId = await projectIdBySlug('books-by-canoe');
    await db('projects').where({ id: otherId }).update({ is_example: false });
    await db.transaction((trx) => follow.recordFollow(trx, { projectId: otherId, contactId: contacts[0] }));
    assert.equal((await follow.listFollows({ contactId: contacts[0] })).length, 2);
    assert.equal(await db.transaction((trx) => follow.stopFollow(trx, { contactId: contacts[0], reason: 'contact_deleted' })), 2);
    assert.equal((await follow.listFollows({ contactId: contacts[0] })).length, 0);
    await assert.rejects(follow.stopFollow(db, { contactId: contacts[0], reason: 'bored' }), TypeError);
    assert.equal(await follow.countFollowers('nope'), 0);
  });
});
