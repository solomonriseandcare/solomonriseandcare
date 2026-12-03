// Regression tests for the final security and privacy sweep (2026-12-03):
//   - an ended session stays ended: a request on it that was already running when
//     Sign out everywhere or Team → Reset sign-in codes deleted its row used to save
//     the session again when it finished (the store's save inserted the row back), so
//     the stolen device stayed signed in;
//   - the Website editor's source lookup (GET /api/admin/content/sources/:type/:id)
//     names Projects records (projects, stories, photos waiting for review, indicators)
//     only to people who may open Projects.
//
// Set-up: one database with seed-demo.sql (a withdrawn story, a photo waiting for
// review, pins); sessions from signedInCookie().

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { randomBytes, createHmac } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { app, request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const { default: config } = await import('../../src/config.js');
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let projectSeq = 0;
/** A real (not example) project; published and not a draft unless asked. */
async function makeProject({ name, published = true, draft = false } = {}) {
  projectSeq += 1;
  const type = await db('project_types').first('id', 'default_focus_area_id');
  const province = await db('provinces').first('id');
  const [p] = await db('projects')
    .insert({
      slug: `final-sec-${process.pid}-${projectSeq}`,
      name: name ?? `Final sweep project ${projectSeq}`,
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id,
      province_id: province.id,
      area_label: 'Auki area, Malaita',
      status: 'active',
      start_date: '2026-06-01',
      is_published: published,
      is_draft: draft,
    })
    .returning('*');
  return p;
}

beforeEach(async () => {
  await resetRateLimits();
});

// ---------------------------------------------------------------------------------

describe('an ended session is not saved back by a request that was already running', () => {
  /** Another signed-in session (same shape as helpers/auth.js signedInCookie) for this account. */
  async function sessionFor(userId) {
    const sid = randomBytes(24).toString('base64url');
    const expires = new Date(Date.now() + 60 * 60 * 1000);
    await db('session').insert({
      sid,
      sess: JSON.stringify({
        cookie: { originalMaxAge: 3600000, expires: expires.toISOString(), httpOnly: true, path: '/', sameSite: 'lax' },
        userId,
        mfaAt: Date.now(),
      }),
      expire: db.raw('to_timestamp(?)', [Math.floor(expires.getTime() / 1000)]),
    });
    const sig = createHmac('sha256', config.sessionSecret).update(sid).digest('base64').replace(/=+$/, '');
    return { sid, cookie: `srca.sid=${encodeURIComponent(`s:${sid}.${sig}`)}` };
  }

  const sidOf = (cookie) => /^s:([^.]+)\./.exec(decodeURIComponent(cookie.split('=')[1]))[1];
  const rowsFor = async (userId) => Number((await db('session').whereRaw(`sess ->> 'userId' = ?`, [String(userId)]).count({ n: '*' }).first()).n);
  const whoIs = async (cookie) => (await request.get('/api/auth/session').set('Cookie', cookie).expect(200)).body.user;
  const csrfOf = async (cookie) => (await request.get('/api/auth/session').set('Cookie', cookie).expect(200)).body.csrfToken;

  /**
   * A field "Contact us" upload on `cookie` that sends its headers and the start of its
   * body, then waits: the session is read (and changed: touchLastSeen marks the field
   * app) before multer reads the body, so the request holds a loaded session until
   * finish() sends the rest. The answer comes after express-session has saved.
   */
  async function heldUpload(server, cookie, userId) {
    await db('users').where({ id: userId }).update({ last_seen_app: null });
    const boundary = `----sweep${randomBytes(6).toString('hex')}`;
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="meta"\r\n\r\n`);
    const rest = Buffer.from(`{}\r\n--${boundary}--\r\n`);
    const client = http.request({
      host: '127.0.0.1',
      port: server.address().port,
      method: 'POST',
      path: '/api/field/help',
      headers: {
        Cookie: cookie,
        'X-SRCA-Client': 'field',
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': head.length + rest.length,
      },
    });
    const answered = new Promise((resolve, reject) => {
      client.once('response', (res) => {
        res.resume();
        res.once('end', () => resolve(res.statusCode));
      });
      client.once('error', reject);
    });
    client.write(head);
    for (let i = 0; i < 200; i += 1) {
      const row = await db('users').where({ id: userId }).first('last_seen_app');
      if (row.last_seen_app === 'field') break;
      await sleep(10);
    }
    assert.equal((await db('users').where({ id: userId }).first('last_seen_app')).last_seen_app, 'field', 'the held request has read its session');
    return {
      finish: () => {
        client.end(rest);
        return answered;
      },
    };
  }

  async function withServer(fn) {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      return await fn(server);
    } finally {
      // A request left half-sent by a failed assertion must not keep the process alive.
      server.closeAllConnections();
      server.close();
    }
  }

  test('Sign out everywhere: the stolen session stays signed out', async () => {
    const stolen = await signedInCookie(['admin']);
    const owner = await sessionFor(stolen.id);
    assert.equal(await rowsFor(stolen.id), 2);

    await withServer(async (server) => {
      const held = await heldUpload(server, stolen.cookie, stolen.id);
      await request
        .post('/logout')
        .set('Cookie', owner.cookie)
        .set('X-CSRF-Token', await csrfOf(owner.cookie))
        .set('Accept', 'application/json')
        .send({ everywhere: '1' })
        .expect(204);
      assert.equal(await rowsFor(stolen.id), 0, 'every session of the account was deleted');
      await held.finish();
    });

    assert.equal(await db('session').where({ sid: sidOf(stolen.cookie) }).first(), undefined, 'the held request did not put its row back');
    assert.equal(await whoIs(stolen.cookie), null, 'the stolen session is signed out');
  });

  test('Team → Reset sign-in codes: the person’s running request does not keep them signed in', async () => {
    const person = await signedInCookie(['admin']);
    const other = await signedInCookie(['admin']);

    await withServer(async (server) => {
      const held = await heldUpload(server, person.cookie, person.id);
      await request
        .post(`/admin/team/${person.id}/reset-mfa`)
        .set('Cookie', other.cookie)
        .set('X-CSRF-Token', await csrfOf(other.cookie))
        .type('form')
        .send({})
        .expect(303);
      assert.equal((await db('users').where({ id: person.id }).first('mfa_enabled')).mfa_enabled, false);
      assert.equal(await rowsFor(person.id), 0);
      await held.finish();
    });

    assert.equal(await rowsFor(person.id), 0, 'no session row came back');
    assert.equal(await whoIs(person.cookie), null);
  });

  test('a session nobody ended still keeps what each request changed', async () => {
    const live = await signedInCookie(['admin']);
    const sid = sidOf(live.cookie);
    const seenApp = async () => (await db('session').where({ sid }).first('sess')).sess.seen?.app;

    await request.get('/api/field/bootstrap').set('Cookie', live.cookie).set('X-SRCA-Client', 'field');
    assert.equal(await seenApp(), 'field', 'the update reached the row');
    await request.get('/admin/settings/display').set('Cookie', live.cookie).expect(200);
    assert.equal(await seenApp(), 'admin');
    assert.equal((await whoIs(live.cookie)).id, live.id);

    // A held request on a live session also saves normally when it ends.
    await withServer(async (server) => {
      const held = await heldUpload(server, live.cookie, live.id);
      await held.finish();
    });
    assert.equal(await seenApp(), 'field');
    assert.equal((await whoIs(live.cookie)).id, live.id);
  });
});

// ---------------------------------------------------------------------------------

describe('the content source lookup names Projects records only to people who may open Projects', () => {
  const ask = (who, type, id) => request.get(`/api/admin/content/sources/${type}/${id}`).set('Cookie', who.cookie).expect(200).then((r) => r.body.source);
  const nothing = (type, id) => ({ type, id: String(id), area: null, name: null, href: null });

  test('a Website editor gets no name or link for a draft project, a withdrawn story, a photo waiting for review or an indicator', async () => {
    const [editor, viewer, admin] = await Promise.all([signedInCookie(['editor']), signedInCookie(['viewer']), signedInCookie(['admin'])]);
    const draft = await makeProject({ name: 'A draft nobody has seen', published: false, draft: true });
    const story = await db('stories').where({ status: 'withdrawn' }).first('id');
    const pending = await db('media').where({ kind: 'field_photo', review_status: 'pending' }).whereNotNull('report_id').first('id');
    const metric = await db('metric_definitions').first('id');
    const pin = await db('map_pins').whereNull('deleted_at').first('id');
    assert.ok(story && pending && metric && pin, 'the demo data has a withdrawn story, a pending photo, an indicator and a pin');

    const records = [['project', draft.id], ['story', story.id], ['media', pending.id], ['metric', metric.id]];
    for (const [kind, id] of records) {
      assert.deepEqual(await ask(editor, kind, id), nothing(kind, id), `Website editor: ${kind}`);
      // View only and admins hold projects.view: they still get the name and the link.
      for (const [label, who] of [['viewer', viewer], ['admin', admin]]) {
        const seen = await ask(who, kind, id);
        assert.ok(seen.name && seen.href?.startsWith('/admin/projects'), `${label}: ${kind}`);
      }
    }
    // The pending photo's description is what used to leak; the library already hides it.
    await request.get(`/api/admin/media/${pending.id}`).set('Cookie', editor.cookie).expect(404);

    // A pin links to the Website, which the editor opens: it keeps its name.
    const pinned = await ask(editor, 'pin', pin.id);
    assert.ok(pinned.name);
    assert.equal(pinned.href, '/admin/website?page=projects');
  });
});
