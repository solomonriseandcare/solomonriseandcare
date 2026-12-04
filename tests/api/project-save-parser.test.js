// The project page Save's large form parser (DECISIONS §158) runs only for a signed-in
// account that may save projects (W1 from the b9b35ea review; DECISIONS §165).
//
// src/app.js holds back the body of POST /admin/projects and /admin/projects/:id until
// loadUser and the visitor rate limit have run; only then does an editor or admin get the
// 3000-field / 256 kB parser. Everyone else gets the 300-field / 64 kB parser every other
// form has. Why it matters: before, a signed-out client could make the server parse a
// 250 kB form on every request before being sent to sign in.
//
// Set-up: one app and database for the file (createTestApp); accounts from
// signedInCookie(), with the CSRF token read from /api/auth/session.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { staffToday } = await import('../../src/services/checkins.js');

let admin;
let viewer;
let today;
let refs;
let seq = 0;

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}

const post = (url, who, body) => {
  let r = request.post(url).type('form');
  if (who) r = r.set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf);
  return r.send(body);
};

function projectBody(overrides = {}) {
  seq += 1;
  return {
    name: `Parser project ${process.pid}-${seq}`,
    projectTypeId: String(refs.type.id),
    provinceId: String(refs.province.id),
    areaLabel: 'Auki',
    status: 'active',
    startDate: today,
    teamSent: '1',
    indicatorsSent: '1',
    ...overrides,
  };
}

// n unknown fields of ~80 bytes each: 2800 of them is about 250 kB, just under 256 kB.
const padding = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`pad${i}`, 'x'.repeat(70)]));

before(async () => {
  admin = await session(['admin']);
  viewer = await session(['viewer']);
  today = await staffToday();
  refs = {
    type: await db('project_types').where({ name: 'School / education' }).first(),
    province: await db('provinces').where({ name: 'Malaita' }).first(),
  };
});

// A signed-out (or expired) Save too large for the small parser is not read; it gets the
// CSRF "form expired" answer (403 csrf_failed), as it did before W1, never a 413 that
// would suggest the project is too big (review of PR #31).
const expiredPage = (res) => {
  assert.equal(res.status, 403, res.text?.slice(0, 200));
  assert.match(res.text, /This form has expired/);
};

describe('signed out', () => {
  test('a 250 kB Save is not parsed and gets the form-expired answer, not 413', async () => {
    const big = padding(2800);
    const before = await db('projects').count({ n: '*' }).first();
    expiredPage(await post('/admin/projects', null, projectBody(big)));
    expiredPage(await post('/admin/projects/1', null, projectBody(big)));
    // Express routes ignore case; so does the late parser.
    expiredPage(await post('/ADMIN/Projects', null, projectBody(big)));
    const json = await request.post('/admin/projects').set('X-Requested-With', 'XMLHttpRequest').type('form').send(projectBody(big));
    assert.equal(json.status, 403);
    assert.equal(json.body.error.code, 'csrf_failed');
    const after = await db('projects').count({ n: '*' }).first();
    assert.equal(Number(after.n), Number(before.n));
  });

  test('an expired session’s large Save gets the form-expired page, not 413', async () => {
    const gone = await session(['admin']);
    await db('session').whereRaw("sess->>'userId' = ?", [String(gone.id)]).del();
    const res = await post('/admin/projects', gone, projectBody(padding(2800)));
    expiredPage(res);
    assert.doesNotMatch(res.text, /too large/i);
  });

  test('a 400-field Save under 64 kB gets the same answer', async () => {
    const fields = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`p${i}`, 'x']));
    expiredPage(await post('/admin/projects', null, projectBody(fields)));
  });

  test('a small Save still gets the usual refusal (no project made)', async () => {
    const before = await db('projects').count({ n: '*' }).first();
    const res = await post('/admin/projects', null, projectBody());
    assert.ok([303, 403].includes(res.status), `status ${res.status}`);
    if (res.status === 303) assert.match(res.headers.location, /^\/login/);
    const after = await db('projects').count({ n: '*' }).first();
    assert.equal(Number(after.n), Number(before.n));
  });
});

describe('signed in', () => {
  test('a viewer (no projects.edit) gets the small parser too', async () => {
    const res = await post('/admin/projects', viewer, projectBody(padding(400)));
    assert.equal(res.status, 413);
  });

  test("an admin's 2800-field, ~250 kB Save goes through, new and existing", async () => {
    const body = projectBody(padding(2800));
    assert.ok(new URLSearchParams(body).toString().length > 200 * 1024, 'the body is over 200 kB');
    const res = await post('/admin/projects', admin, body);
    assert.equal(res.status, 303, res.text?.slice(0, 300));
    const id = Number(/(\d+)$/.exec(res.headers.location)[1]);
    assert.ok(id > 0);

    const name = `Parser renamed ${process.pid}-${seq}`;
    const again = await post(`/admin/projects/${id}`, admin, projectBody({ ...padding(2800), name }));
    assert.equal(again.status, 303, again.text?.slice(0, 300));
    const row = await db('projects').where({ id }).first('name');
    assert.equal(row.name, name);
  });

  test('more than 3000 fields is still refused for an admin', async () => {
    const fields = Object.fromEntries(Array.from({ length: 3100 }, (_, i) => [`p${i}`, 'x']));
    const res = await post('/admin/projects', admin, projectBody(fields));
    assert.equal(res.status, 413);
  });

  test('CSRF is still checked on the large Save', async () => {
    const res = await request.post('/admin/projects').type('form').set('Cookie', admin.cookie).send(projectBody(padding(400)));
    assert.equal(res.status, 403);
  });

  test('NUL and invisible characters are still stripped from the late-parsed body', async () => {
    const res = await post('/admin/projects', admin, projectBody({ name: `Strip\u0000 me​ ${process.pid}-${seq + 1}` }));
    assert.equal(res.status, 303, res.text?.slice(0, 300));
    const id = Number(/(\d+)$/.exec(res.headers.location)[1]);
    const row = await db('projects').where({ id }).first('name');
    assert.ok(!/[\u0000​]/.test(row.name), JSON.stringify(row.name));
    assert.match(row.name, /^Strip me /);
  });

  test('other admin forms keep the 300-field limit', async () => {
    const res = await post('/admin/projects/bulk', admin, padding(400));
    assert.equal(res.status, 413);
  });
});
