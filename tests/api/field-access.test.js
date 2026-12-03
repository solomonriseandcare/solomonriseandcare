// Who may use the field API (§4, §11.2, §15) and the data-level rule that field
// accounts see and post only to their assigned projects and their own entries
// (§21.1 #3).
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() signs in two field workers, Alice and Bob, with signedInCookie()
// and makes two projects: one with Alice alone, one shared by both. Staff roles are
// signed in inside the tests that need them. Requests go to the real field routes, with
// the X-SRCA-Client: field header unless a test is about leaving it out.
// Why it matters: the field API is reachable from any phone on the internet. Only field
// accounts (and admins testing) may use it, a worker only reaches projects they are
// assigned to, and nobody can read, change or add photos to another worker's entries.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
const PHOTO = readFileSync(new URL('../fixtures/photo-clean.jpg', import.meta.url));
let seq = 0;

// A project with these accounts on its field team.
async function project(members) {
  seq += 1;
  const type = await db('project_types').where({ name: 'Other' }).first();
  const [p] = await db('projects')
    .insert({
      slug: `access-test-${seq}`,
      name: `Access test ${seq}`,
      project_type_id: type.id,
      focus_area_id: (await db('focus_areas').where({ key: 'water' }).first('id')).id,
      province_id: (await db('provinces').first('id')).id,
      area_label: 'Example area',
      start_date: today,
      status: 'active',
      is_example: true,
    })
    .returning('id');
  if (members.length) await db('project_assignments').insert(members.map((m) => ({ project_id: p.id, user_id: m.id })));
  const [rule] = await db('project_checkin_rules')
    .insert({ project_id: p.id, name: `Visit ${seq}`, entry_type: 'visit', schedule: 'monthly', start_date: today })
    .returning('id');
  await db('checkins').insert({ rule_id: rule.id, due_date: today });
  return p.id;
}

// A valid post on a project, as the field app builds it.
const report = (projectId) => ({
  id: randomUUID(),
  projectId,
  entryType: 'visit',
  visitDate: today,
  deviceCreatedAt: new Date().toISOString(),
  note: 'Access test',
  gps: { status: 'skipped' },
  appVersion: 'test-1',
});

// Requests as the field app makes them.
const as = (cookie) => ({
  get: (url) => request.get(url).set('Cookie', cookie).set('X-SRCA-Client', 'field'),
  post: (url, body) => request.post(url).set('Cookie', cookie).set('X-SRCA-Client', 'field').send(body),
});

let alice;
let bob;
let aliceOnly;
let shared;
before(async () => {
  await resetRateLimits();
  alice = await signedInCookie(['field']);
  bob = await signedInCookie(['field']);
  aliceOnly = await project([alice]);
  shared = await project([alice, bob]);
});

// Authentication and CSRF on the field API: signed-out callers get 401, the wrong role
// 403, a request without the field header 400, and a cross-site Origin is refused. The
// custom header stands in for a CSRF token, which only works because a cross-site page
// can't set it (and a plain form post can't carry it, hence JSON or multipart only).
describe('who may call the field API', () => {
  test('signed-out callers get 401 on every route', async () => {
    const id = randomUUID();
    for (const [method, url] of [
      ['get', '/api/field/bootstrap'],
      ['post', '/api/field/consents'],
      ['post', '/api/field/reports'],
      ['post', `/api/field/reports/${id}/revisions`],
      ['put', `/api/field/photos/${id}`],
    ]) {
      const res = await request[method](url).set('X-SRCA-Client', 'field').set('Content-Type', 'application/json').send('{}');
      assert.equal(res.status, 401, `${method} ${url}`);
      assert.equal(res.body.error.code, 'unauthenticated');
    }
  });

  test('editors and viewers are refused (403); admins may use it for testing', async () => {
    for (const role of ['editor', 'viewer']) {
      const { cookie } = await signedInCookie([role]);
      const res = await as(cookie).get('/api/field/bootstrap').expect(403);
      assert.equal(res.body.error.code, 'forbidden');
      await as(cookie).post('/api/field/reports', report(shared)).expect(403);
    }
    const admin = await signedInCookie(['admin']);
    const res = await as(admin.cookie).get('/api/field/bootstrap').expect(200);
    // Admins see every project in the field app (Julian, 2026-12-02), example ones only
    // while example data is shown, and may post to any of them …
    const { show } = (await db.raw('select srca_show_example_data() as show')).rows[0];
    // Live ones (D8): drafts and deleted projects never reach the phone.
    const expected = (await db('projects').where({ is_draft: false }).whereNull('deleted_at').modify((q) => { if (!show) q.where({ is_example: false }); }).pluck('id')).map(Number);
    assert.deepEqual(res.body.projects.map((p) => Number(p.id)).sort((a, b) => a - b), expected.sort((a, b) => a - b));
    // … but To do, Due and Late stay their own: no check-ins for projects they are not on.
    assert.ok(res.body.projects.every((p) => p.checkins.length === 0), 'no check-ins from other teams');
    // No server To do list at all since field app 2.2.0 (R46).
    assert.ok(!('todo' in res.body));
    await as(admin.cookie).post('/api/field/reports', report(shared)).expect(201);
    // An unknown project is still refused, with the same answer as before.
    await as(admin.cookie).post('/api/field/reports', report(999999)).expect(403);
  });

  test('an admin on a project field team gets its check-ins like anyone on the team', async () => {
    const admin = await signedInCookie(['admin']);
    const mine = await project([{ id: admin.id }]);
    const res = await as(admin.cookie).get('/api/field/bootstrap').expect(200);
    const p = res.body.projects.find((x) => Number(x.id) === Number(mine));
    assert.ok(p, 'the project is listed');
    assert.ok(p.checkins.length >= 1, 'its check-in is listed');
  });

  test('the X-SRCA-Client header is required (400)', async () => {
    const res = await request.get('/api/field/bootstrap').set('Cookie', alice.cookie).expect(400);
    assert.equal(res.body.error.code, 'field_client_required');
  });

  test('without the header a field POST needs a CSRF token like any other (403)', async () => {
    const res = await request.post('/api/field/reports').set('Cookie', alice.cookie).send(report(shared)).expect(403);
    assert.equal(res.body.error.code, 'csrf_failed');
  });

  test('a cross-site Origin is refused even with the header (§15)', async () => {
    const res = await as(alice.cookie).post('/api/field/reports', report(shared)).set('Origin', 'https://evil.example').expect(403);
    assert.equal(res.body.error.code, 'csrf_failed');
  });

  test('field writes must be JSON or multipart (a plain form post is refused)', async () => {
    await request
      .post('/api/field/reports')
      .set('Cookie', alice.cookie)
      .set('X-SRCA-Client', 'field')
      .type('form')
      .send({ id: randomUUID() })
      .expect(415);
  });
});

// §21.1 #3: a worker posts to, and sees, only projects they are assigned to.
describe('assigned projects only (§4, §21.1 #3)', () => {
  test('posting to a project you are not assigned to is a 403, and so is an unknown project', async () => {
    const res = await as(bob.cookie).post('/api/field/reports', report(aliceOnly)).expect(403);
    assert.equal(res.body.error.code, 'not_assigned');
    await as(bob.cookie).post('/api/field/reports', report(999_999)).expect(403);
    assert.equal(Number((await db('field_reports').where({ project_id: aliceOnly }).count({ n: '*' }))[0].n), 0);
  });

  test('bootstrap lists only your projects and their check-ins', async () => {
    const res = await as(bob.cookie).get('/api/field/bootstrap').expect(200);
    assert.deepEqual(res.body.projects.map((p) => p.id), [shared]);
    const ids = res.body.projects.flatMap((p) => p.checkins.map((c) => c.id));
    const sharedCheckins = await db('v_checkins').where({ project_id: shared }).pluck('id');
    assert.deepEqual(ids.sort(), sharedCheckins.sort());
  });
});

// §21.1 #3: on a shared project a worker still sees only their own entries' statuses and
// can't revise, add photos to or replay someone else's entry.
describe("other people's entries (§21.1 #3)", () => {
  let alicesPost;
  before(async () => {
    alicesPost = report(shared);
    await as(alice.cookie).post('/api/field/reports', alicesPost).expect(201);
  });

  test("bootstrap shows only your own posts' statuses", async () => {
    const bobs = report(shared);
    await as(bob.cookie).post('/api/field/reports', bobs).expect(201);
    const res = await as(bob.cookie).get('/api/field/bootstrap').expect(200);
    assert.deepEqual(res.body.myReports.map((r) => r.id), [bobs.id]);
    const mine = await as(alice.cookie).get('/api/field/bootstrap').expect(200);
    assert.ok(mine.body.myReports.some((r) => r.id === alicesPost.id));
    assert.ok(!mine.body.myReports.some((r) => r.id === bobs.id));
  });

  test("you can't revise someone else's post, even on a shared project", async () => {
    const res = await as(bob.cookie)
      .post(`/api/field/reports/${alicesPost.id}/revisions`, { ...report(shared), id: alicesPost.id, revisionId: randomUUID(), baseVersion: 1, note: 'not mine' })
      .expect(403);
    assert.equal(res.body.error.code, 'not_your_report');
    assert.equal((await db('field_reports').where({ id: alicesPost.id }).first()).note, 'Access test');
  });

  test("you can't add photos to someone else's post", async () => {
    const res = await request
      .put(`/api/field/photos/${randomUUID()}`)
      .set('Cookie', bob.cookie)
      .set('X-SRCA-Client', 'field')
      .attach('photo', PHOTO, { filename: 'p.jpg', contentType: 'image/jpeg' })
      .field(
        'meta',
        JSON.stringify({ reportId: alicesPost.id, sha256: createHash('sha256').update(PHOTO).digest('hex'), peopleInPhoto: 'none', keepInternal: false, consentIds: [] }),
      )
      .expect(403);
    assert.equal(res.body.error.code, 'not_your_report');
  });

  test("re-sending someone else's post id is a 409, not a copy of their status", async () => {
    const res = await as(bob.cookie).post('/api/field/reports', { ...alicesPost }).expect(409);
    assert.equal(res.body.error.code, 'id_conflict');
    assert.equal(res.body.status, undefined);
  });
});
