// Regression tests for the final security and privacy sweep (2026-12-03):
//   - an ended session stays ended: a request on it that was already running when
//     Sign out everywhere or Team → Reset sign-in codes deleted its row used to save
//     the session again when it finished (the store's save inserted the row back), so
//     the stolen device stayed signed in;
//   - the Website editor's source lookup (GET /api/admin/content/sources/:type/:id)
//     names Projects records (projects, stories, photos waiting for review, indicators)
//     only to people who may open Projects;
//   - an approved field photo stops being public (/media/:id) once its project is in
//     Recently deleted or hidden from the website, unless a live website record of
//     another live project (or a website image) still shows it;
//   - a quarterly report whose words still name a project or story that left the
//     website after the draft was made cannot be sent until that part is taken out;
//   - Settings → Organization writes only the switches (and reply settings) a person
//     changed, so a page opened before another admin saved cannot undo their change.
//
// Set-up: one database with seed-demo.sql (a withdrawn story, a photo waiting for
// review, pins); sessions from signedInCookie().

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { randomBytes, randomUUID, createHmac, createHash } from 'node:crypto';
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

// ---------------------------------------------------------------------------------

describe('a field photo leaves the public with its project (DECISIONS §104)', () => {
  const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(200), Buffer.from([0xff, 0xd9])]);

  async function approvedPhoto(projectId, fieldUserId, adminId) {
    const reportId = randomUUID();
    await db('field_reports').insert({
      id: reportId,
      project_id: projectId,
      entry_type: 'visit',
      submitted_by: fieldUserId,
      device_created_at: new Date(),
      visit_date: '2026-11-01',
      gps_status: 'skipped',
      status: 'approved',
      reviewed_by: adminId,
      reviewed_at: new Date(),
      client_app_version: 'test',
    });
    const data = jpeg();
    const [m] = await db('media')
      .insert({ kind: 'field_photo', mime_type: 'image/jpeg', width: 800, height: 600, byte_size: data.length, sha256: createHash('sha256').update(data).digest('hex'), people_in_photo: 'none', review_status: 'approved', report_id: reportId, uploaded_by: fieldUserId })
      .returning('id');
    await db('media_blobs').insert({ media_id: m.id, data, thumb: jpeg() });
    return m.id;
  }

  /** Make `mediaId` the live cover of this project (a published project version). */
  async function coverOf(projectId, mediaId) {
    const [v] = await db('project_versions').insert({ project_id: projectId, version_no: 1, summary: 'Cover test', cover_media_id: mediaId }).returning('id');
    await db('projects').where({ id: projectId }).update({ published_version_id: v.id, draft_version_id: v.id });
  }

  const visitor = (id) => request.get(`/media/${id}`);

  test('Delete and Hide from the website make its photos 404 to visitors; staff still get them privately', async () => {
    const projects = await import('../../src/services/projects.js');
    const [admin, field] = await Promise.all([signedInCookie(['admin']), signedInCookie(['field'])]);
    const adminUser = { id: admin.id, roles: ['admin'] };

    const deleted = await makeProject();
    const deletedPhoto = await approvedPhoto(deleted.id, field.id, admin.id);
    // Its own cover does not keep it public once the project is deleted.
    await coverOf(deleted.id, deletedPhoto);
    const hidden = await makeProject();
    const hiddenPhoto = await approvedPhoto(hidden.id, field.id, admin.id);

    for (const id of [deletedPhoto, hiddenPhoto]) {
      const res = await visitor(id).expect(200);
      assert.equal(res.headers['cache-control'], 'public, max-age=300');
    }

    await projects.deleteProject(deleted.id, { user: adminUser });
    await projects.setProjectShown(hidden.id, false, { user: adminUser });

    for (const id of [deletedPhoto, hiddenPhoto]) {
      await visitor(id).expect(404);
      await visitor(id).query({ size: 'thumb' }).expect(404);
      const staff = await request.get(`/media/${id}`).set('Cookie', admin.cookie).expect(200);
      assert.equal(staff.headers['cache-control'], 'private, no-store', 'staff get it privately, never cached');
    }

    // Shown on the website again: public again.
    await projects.restoreProject(deleted.id, { user: adminUser });
    await projects.setProjectShown(hidden.id, true, { user: adminUser });
    await visitor(deletedPhoto).expect(200);
    await visitor(hiddenPhoto).expect(200);
  });

  test('a live project that uses the photo as its cover keeps it public', async () => {
    const projects = await import('../../src/services/projects.js');
    const [admin, field] = await Promise.all([signedInCookie(['admin']), signedInCookie(['field'])]);
    const adminUser = { id: admin.id, roles: ['admin'] };
    const owner = await makeProject();
    const photo = await approvedPhoto(owner.id, field.id, admin.id);
    const other = await makeProject();
    await coverOf(other.id, photo);

    await projects.deleteProject(owner.id, { user: adminUser });
    await visitor(photo).expect(200);

    // Once that project leaves the website too, nothing live shows it.
    await projects.setProjectShown(other.id, false, { user: adminUser });
    await visitor(photo).expect(404);
  });
});

// ---------------------------------------------------------------------------------

describe('a quarterly report that names something no longer on the website is not sent', () => {
  test('a deleted project and a withdrawn story block Send until their words are taken out', async () => {
    const qr = await import('../../src/services/quarterly-reports.js');
    const projects = await import('../../src/services/projects.js');
    const [admin, field] = await Promise.all([signedInCookie(['admin']), signedInCookie(['field'])]);
    const adminUser = { id: admin.id, roles: ['admin'] };
    const req = { ip: '203.0.113.91', id: `final-sec-${randomBytes(3).toString('hex')}`, get: () => undefined, headers: {}, session: null, user: adminUser };

    // Last quarter: a real published project with an approved visit and a published story.
    const period = (await qr.quarterOptions())[1];
    const mid = `${period.start.slice(0, 8)}15`;
    const project = await makeProject({ name: `Final sweep kitchen ${process.pid}` });
    const keep = await makeProject({ name: `Final sweep garden ${process.pid}` });
    for (const p of [project, keep]) {
      await db('field_reports').insert({ id: randomUUID(), project_id: p.id, entry_type: 'visit', submitted_by: field.id, device_created_at: new Date(), visit_date: mid, gps_status: 'skipped', status: 'approved', reviewed_by: admin.id, reviewed_at: new Date(), client_app_version: 'test' });
    }
    const [consent] = await db('consent_records')
      .insert({ consenter_name: 'Story teller', relationship: 'self', subject_kind: 'adult', allows_story: true, method: 'signed_paper', obtained_by: field.id, obtained_at: new Date(`${mid}T00:00:00Z`) })
      .returning('id');
    const [story] = await db('stories').insert({ project_id: keep.id, consent_record_id: consent.id, status: 'published', published_at: new Date(`${mid}T02:00:00Z`), published_by: admin.id }).returning('id');
    const storyTitle = `A morning at the garden ${process.pid}`;
    const [version] = await db('story_versions').insert({ story_id: story.id, version_no: 1, title: storyTitle, body: 'We planted.', created_by: admin.id }).returning('id');
    await db('stories').where({ id: story.id }).update({ published_version_id: version.id });

    const id = await qr.createReport({ quarter: period.key }, { req });
    let report = await qr.getReport(id);
    const text = qr.reportText(report);
    assert.ok(text.includes(project.name) && text.includes(`“${storyTitle}”`), 'the template names the project and the story');
    await db('quarterly_reports').where({ id }).update({ test_sent_at: db.fn.now(), test_sent_to_user: admin.id, edited_after_test: false });
    const notPublic = async () => (await qr.sendBlockers(await qr.getReport(id), { numbers: { remaining: 1, done: 0 } })).filter((b) => b.code === 'not_public');
    assert.deepEqual(await notPublic(), [], 'nothing is blocked while both are on the website');

    // After the test: the project is deleted and the story's consent withdrawn.
    await projects.deleteProject(project.id, { user: adminUser });
    await db('consent_records').where({ id: consent.id }).update({ withdrawn_at: db.fn.now(), withdrawn_by: admin.id, withdrawal_reason: 'Asked in person' });
    const blocked = await notPublic();
    assert.deepEqual(blocked.map((b) => b.text).sort(), [
      `“${project.name}” is no longer on the website. Take it out of the report, then send a new test to yourself.`,
      `“${storyTitle}” is no longer on the website. Take it out of the report, then send a new test to yourself.`,
    ].sort());

    // Send itself is refused with the same reasons.
    await db.raw('insert into settings (key, value) values (?, ?::jsonb) on conflict (key) do update set value = excluded.value', ['news_sending_enabled', 'true']);
    const { clearSettingsCache } = await import('../../src/services/settings.js');
    clearSettingsCache();
    await assert.rejects(qr.startSend(id, { req }), (err) => err.status === 409 && err.details.blockers.some((b) => b.code === 'not_public'));

    // Take both out (the project's section; the story line in the garden's section).
    report = await qr.getReport(id);
    const sections = report.body.sections
      .filter((sec) => sec.project !== project.name)
      .map((sec) => ({ ...sec, body: sec.body.split('\n\n').filter((part) => !part.includes(storyTitle)).join('\n\n') }));
    await qr.saveReport(id, { title: report.title, subject: report.subject, preview: report.preview, intro: report.body.intro, closing: report.body.closing, sections }, { req });
    assert.deepEqual(await notPublic(), []);
  });
});

// ---------------------------------------------------------------------------------

describe('Settings → Organization: a page opened before another admin saved does not undo their change', () => {
  /** An admin with the page as drawn now: post() sends that card with its was_ fields. */
  async function openPage() {
    const { cookie } = await signedInCookie(['admin']);
    const csrf = await csrfOf(cookie);
    const page = await request.get('/admin/settings/organization').set('Cookie', cookie).expect(200);
    const was = Object.fromEntries([...page.text.matchAll(/name="(was_[A-Za-z_]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    return {
      was,
      post: (form, fields) => request.post('/admin/settings/organization').set('Cookie', cookie).set('X-CSRF-Token', csrf).type('form').send({ form, ...was, ...fields }).expect(303),
    };
  }
  const csrfOf = async (cookie) => (await request.get('/api/auth/session').set('Cookie', cookie).expect(200)).body.csrfToken;

  test('the sending switches and the replies keep the other admin’s change', async () => {
    const { setSettings, getSettings } = await import('../../src/services/settings.js');
    await setSettings({ news_sending_enabled: false, project_updates_enabled: false, ai_features_enabled: false, auto_reply_enabled: true, inquiry_response_business_days: 3 }, null);

    // B opens the page; A then turns news sending on.
    const b = await openPage();
    assert.equal(b.was.was_news_sending_enabled, '');
    const a = await openPage();
    await a.post('sending', { news_sending_enabled: 'on' });
    assert.equal((await getSettings()).news_sending_enabled, true);

    // B, on the older page, ticks only project updates: news stays on.
    await b.post('sending', { project_updates_enabled: 'on' });
    let now = await getSettings();
    assert.equal(now.news_sending_enabled, true, 'B did not touch news, so A’s change stands');
    assert.equal(now.project_updates_enabled, true);

    // The reverse: A switches news off (mail failing); C, whose page still shows it on,
    // turns AI on and leaves news ticked as it was drawn: news stays off.
    const c = await openPage();
    const a2 = await openPage();
    await a2.post('sending', { project_updates_enabled: 'on' });
    now = await getSettings();
    assert.equal(now.news_sending_enabled, false);
    await c.post('sending', { news_sending_enabled: 'on', project_updates_enabled: 'on', ai_features_enabled: 'on' });
    now = await getSettings();
    assert.equal(now.news_sending_enabled, false, 'an older page does not switch sending back on');
    assert.equal(now.ai_features_enabled, true);

    // Replies: A changes the days; B's older page only switches the automatic reply off.
    const rb = await openPage();
    const ra = await openPage();
    await ra.post('replies', { autoReply: 'on', replyWithin: '7' });
    await rb.post('replies', { replyWithin: '3' });
    now = await getSettings();
    assert.equal(now.inquiry_response_business_days, 7, 'B did not change the days');
    assert.equal(now.auto_reply_enabled, false);

    // A post without was_ fields (a page from before this change) writes everything.
    const { cookie } = await signedInCookie(['admin']);
    await request.post('/admin/settings/organization').set('Cookie', cookie).set('X-CSRF-Token', await csrfOf(cookie)).type('form').send({ form: 'sending' }).expect(303);
    now = await getSettings();
    assert.deepEqual([now.news_sending_enabled, now.project_updates_enabled, now.ai_features_enabled], [false, false, false]);
  });
});
