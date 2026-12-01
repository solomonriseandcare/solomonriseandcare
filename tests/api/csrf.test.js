// CSRF (§15, §21.1 #10): every non-GET request needs this site's Origin/Referer and
// the session's token; field sync APIs use the X-SRCA-Client header instead of the
// token. /api/admin/anything and /api/field/anything have no handler, so a request
// that gets past CSRF answers 404 (or 401) and one that doesn't answers 403.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn, csrfFrom } from '../helpers/auth.js';

const { request, agent, db } = await createTestApp();
const { default: config } = await import('../../src/config.js');

const admin = await createUser({ roles: ['admin'] });
const adminAgent = agent();
const { csrfToken } = await signIn(adminAgent, admin);

const field = await createUser({ roles: ['field'] });
const phone = agent();
await signIn(phone, field);

describe('admin requests (§21.1 #10)', () => {
  test('an admin POST without a token is refused with 403', async () => {
    const res = await adminAgent.post('/api/admin/anything').send({ a: 1 }).expect(403);
    assert.equal(res.body.error.code, 'csrf_failed');
  });

  test('a wrong token is refused', async () => {
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', `${csrfToken}x`).send({ a: 1 }).expect(403);
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', 'short').send({ a: 1 }).expect(403);
  });

  test('a cross-origin Origin is refused even with the right token', async () => {
    const res = await adminAgent
      .post('/api/admin/anything')
      .set('X-CSRF-Token', csrfToken)
      .set('Origin', 'https://evil.example')
      .send({ a: 1 })
      .expect(403);
    assert.equal(res.body.error.code, 'csrf_failed');
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', csrfToken).set('Origin', 'null').send({}).expect(403);
  });

  test('a cross-origin Referer (with no Origin) is refused', async () => {
    await adminAgent
      .post('/api/admin/anything')
      .set('X-CSRF-Token', csrfToken)
      .set('Referer', 'https://evil.example/page')
      .send({})
      .expect(403);
  });

  test('the right token from this site gets through (header or form field)', async () => {
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', csrfToken).set('Origin', config.publicOrigin).send({}).expect(404);
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', csrfToken).send({}).expect(404);
    await adminAgent.post('/api/admin/anything').type('form').send({ _csrf: csrfToken }).expect(404);
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', csrfToken).set('Referer', `${config.publicOrigin}/admin`).send({}).expect(404);
  });

  test('PUT, PATCH and DELETE are checked too', async () => {
    for (const method of ['put', 'patch', 'delete']) {
      await adminAgent[method]('/api/admin/anything').send({}).expect(403);
      await adminAgent[method]('/api/admin/anything').set('X-CSRF-Token', csrfToken).send({}).expect(404);
    }
  });

  test('page form posts without a token get the 403 page', async () => {
    const res = await adminAgent.post('/logout').type('form').send({}).expect(403);
    assert.match(res.text, /data-cms-key="errors\.forbidden\.title"/);
    // Still signed in: the forged sign-out did nothing.
    assert.ok((await adminAgent.get('/api/auth/session')).body.user);
  });

  test('a token from another session does not work', async () => {
    const other = agent();
    const page = await other.get('/login').expect(200);
    const foreign = csrfFrom(page.text);
    await adminAgent.post('/api/admin/anything').set('X-CSRF-Token', foreign).send({}).expect(403);
  });

  test('multipart uploads may carry the token in the query string', async () => {
    await adminAgent.post(`/api/admin/anything?_csrf=${csrfToken}`).attach('file', Buffer.from('x'), 'x.txt').expect(404);
    await adminAgent.post('/api/admin/anything').attach('file', Buffer.from('x'), 'x.txt').expect(403);
    // …but not for ordinary bodies, where the query string is not accepted.
    await adminAgent.post(`/api/admin/anything?_csrf=${csrfToken}`).send({}).expect(403);
  });
});

describe('anonymous forms', () => {
  test('the sign-in form needs its token', async () => {
    const res = await request.post('/login').type('form').send({ email: 'a@example.org', password: 'whatever whatever' }).expect(403);
    assert.match(res.text, /data-cms-key="errors\.forbidden\.title"/);
  });

  test('a visitor gets a session only when a page shows a form', async () => {
    const page = await request.get('/login').expect(200);
    assert.ok(page.headers['set-cookie']?.some((c) => c.startsWith('srca.sid=')));
    const token = csrfFrom(page.text);
    assert.equal(token.length, 43);
    const stored = await db('session').whereRaw("sess ->> 'csrfToken' = ?", [token]).first();
    assert.ok(stored, 'token kept in the session (synchronizer pattern)');
    assert.equal(stored.sess.userId, undefined);
  });
});

describe('field sync APIs', () => {
  test('need no token with X-SRCA-Client: field and a JSON body', async () => {
    const res = await phone.post('/api/field/anything').set('X-SRCA-Client', 'field').send({ id: 'x' });
    assert.notEqual(res.status, 403);
    assert.notEqual(res.status, 415);
  });

  test('…or a multipart body', async () => {
    const res = await phone.put('/api/field/photos/x').set('X-SRCA-Client', 'field').attach('photo', Buffer.from([0xff, 0xd8, 0xff]), 'p.jpg');
    assert.notEqual(res.status, 403);
    assert.notEqual(res.status, 415);
  });

  test('without the header they need a token like any other request', async () => {
    const res = await phone.post('/api/field/anything').send({ id: 'x' }).expect(403);
    assert.equal(res.body.error.code, 'csrf_failed');
  });

  test('a form-encoded (or empty) body is refused even with the header', async () => {
    await phone.post('/api/field/anything').set('X-SRCA-Client', 'field').type('form').send({ id: 'x' }).expect(415);
    await phone.post('/api/field/anything').set('X-SRCA-Client', 'field').expect(415);
  });

  test('a cross-origin Origin is refused even with the header', async () => {
    const res = await phone
      .post('/api/field/anything')
      .set('X-SRCA-Client', 'field')
      .set('Origin', 'https://evil.example')
      .send({ id: 'x' })
      .expect(403);
    assert.equal(res.body.error.code, 'csrf_failed');
  });

  test('the exemption covers /api/field only', async () => {
    await phone.post('/api/admin/anything').set('X-SRCA-Client', 'field').send({}).expect(403);
    await phone.post('/logout').set('X-SRCA-Client', 'field').send({}).expect(403);
  });
});

describe('safe methods', () => {
  test('GET and HEAD are never blocked', async () => {
    await adminAgent.get('/api/auth/session').set('Origin', 'https://evil.example').expect(200);
    await request.head('/login').expect(200);
  });
});
