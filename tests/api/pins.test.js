// Map pins (§21.1 #7, §9.5, §11.1, §11.3): the public pins API and its gate, coordinate
// rounding and bounds, ETag/304, and the pin editor's API (who may do what, conflicts,
// the publish rules, approval, versions, order, removal) plus the Approvals section.
//
// Every project and pin here is made by the test (no demo data), so each assertion is
// about exactly the rows it set up. Pins are created through the admin API wherever
// the API can make them, so the tests exercise the same path the editor uses.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { setSetting } = await import('../../src/services/settings.js');
const approvals = await import('../../src/services/approvals.js');
const pinsService = await import('../../src/services/pins.js');

const people = {};

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, roles, user: { id, roles } };
}

const send = (who, method, url, body) => {
  const r = request[method](url).set('Cookie', who.cookie);
  if (method !== 'get') r.set('X-CSRF-Token', who.csrf);
  return body === undefined ? r : r.send(body);
};

let seq = 0;
/** A published project with a public location; no entries yet. */
async function makeProject({ focusKey = 'water', lat = -8.77, lon = 160.7, isPublished = true, isExample = false } = {}) {
  seq += 1;
  const slug = `pin-test-${seq}-${randomBytes(2).toString('hex')}`;
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const focus = await db('focus_areas').where({ key: focusKey }).first('id');
  const province = await db('provinces').where({ name: 'Malaita' }).first('id');
  const [p] = await db('projects')
    .insert({
      slug,
      name: `Pin test project ${seq}`,
      project_type_id: type.id,
      focus_area_id: focus.id,
      province_id: province.id,
      area_label: `Test area ${seq}, Malaita`,
      public_lat: lat,
      public_lon: lon,
      status: 'active',
      start_date: '2026-01-05',
      is_published: isPublished,
      is_example: isExample,
    })
    .returning(['id', 'slug']);
  return p;
}

/** One field entry on a project (approved by default), optionally with a public figure. */
async function entry(projectId, { status = 'approved', visitDate = '2026-03-02', reached = null, isExample = false } = {}) {
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId,
    entry_type: 'visit',
    submitted_by: people.field.id,
    device_created_at: new Date(),
    visit_date: visitDate,
    gps_status: 'skipped',
    status,
    reviewed_by: status === 'approved' ? people.admin.id : null,
    reviewed_at: status === 'approved' ? new Date() : null,
    client_app_version: 'test',
    is_example: isExample,
  });
  if (reached != null) {
    const metric = await db('metric_definitions').where({ key: 'example_people_reached' }).first('id');
    await db('field_metric_values').insert({ report_id: id, metric_definition_id: metric.id, value: reached });
  }
  return id;
}

async function siteImage({ reviewStatus = 'approved' } = {}) {
  const [m] = await db('media')
    .insert({
      kind: 'site_image',
      mime_type: 'image/jpeg',
      width: 1200,
      height: 800,
      byte_size: 1234,
      sha256: randomBytes(32).toString('hex'),
      people_in_photo: 'none',
      review_status: reviewStatus,
      alt_text: 'A test picture',
    })
    .returning('id');
  return m.id;
}

/** Feature a project through the API as `who`; returns the response body. */
async function feature(who, project, fields = {}, expect = 201) {
  const res = await send(who, 'post', '/api/admin/map-pins', { projectId: project.id, cardText: 'Two short sentences about this place.', ...fields });
  assert.equal(res.status, expect, JSON.stringify(res.body));
  return res.body;
}

const patch = (who, pin, body) => send(who, 'patch', `/api/admin/map-pins/${pin.id}`, { updatedAt: pin.updatedAt, ...body });

async function publicIds() {
  const res = await request.get('/api/public/map-pins').expect(200);
  return res.body.features.map((f) => f.properties.id);
}

before(async () => {
  people.admin = await session(['admin']);
  people.editor = await session(['editor']);
  people.viewer = await session(['viewer']);
  people.field = await session(['field']);
});

after(async () => {
  await setSetting('require_publish_approval', false, null).catch(() => {});
  await setSetting('show_example_data', true, null).catch(() => {});
});

// -------------------------------------------------------------------------------------

describe('GET /api/public/map-pins: the public gate (§7.10, §21.1 #7)', () => {
  const ctx = {};

  before(async () => {
    // One project per case; every one but `noEntry` has an approved entry.
    for (const key of ['live', 'draft', 'review', 'withdrawn', 'deleted', 'noEntry', 'hiddenProject', 'example']) {
      ctx[key] = await makeProject({ isPublished: key !== 'hiddenProject', isExample: key === 'example' });
      if (key !== 'noEntry') await entry(ctx[key].id, { reached: key === 'live' ? 40 : null });
    }
    // Waiting entries don't count: the gate wants an approved one.
    await entry(ctx.noEntry.id, { status: 'pending_review' });

    ctx.livePin = (await feature(people.admin, ctx.live, { status: 'published' })).pin;
    ctx.draftPin = (await feature(people.admin, ctx.draft, { status: 'draft' })).pin;
    ctx.reviewPin = (await feature(people.editor, ctx.review, { status: 'in_review' })).pin;
    ctx.withdrawnPin = (await feature(people.admin, ctx.withdrawn, { status: 'withdrawn' })).pin;
    ctx.deletedPin = (await feature(people.admin, ctx.deleted, { status: 'published' })).pin;
    await send(people.admin, 'delete', `/api/admin/map-pins/${ctx.deletedPin.id}`).expect(200);
    ctx.hiddenPin = (await feature(people.admin, ctx.hiddenProject, { status: 'published' })).pin;
    ctx.examplePin = (await feature(people.admin, ctx.example, { status: 'published' })).pin;

    // "No approved entry": publishing is refused outright (§9.5 rule 5)…
    const refused = await send(people.admin, 'post', '/api/admin/map-pins', { projectId: ctx.noEntry.id, cardText: 'Waiting for its first entry.', status: 'published' }).expect(422);
    assert.equal(refused.body.error.code, 'needs_approved_entry');
    assert.equal(refused.body.error.message, 'This project needs at least one approved field entry before it can go on the public map.');
    assert.equal(await db('map_pins').where({ project_id: ctx.noEntry.id }).first(), undefined, 'a refused publish leaves no pin behind');
    // …and a pin whose only approved entry is withdrawn later drops off the map.
    const lateEntry = await entry(ctx.noEntry.id);
    ctx.noEntryPin = (await feature(people.admin, ctx.noEntry, { status: 'published' })).pin;
    await db('field_reports').where({ id: lateEntry }).update({ status: 'withdrawn' });
  });

  test('only published, live pins whose project is published and has an approved entry', async () => {
    const ids = await publicIds();
    assert.ok(ids.includes(ctx.livePin.id), 'the published pin is on the map');
    assert.ok(ids.includes(ctx.examplePin.id), 'example pins show while show_example_data is on');
    for (const [name, pin] of Object.entries({
      draft: ctx.draftPin,
      'in review': ctx.reviewPin,
      withdrawn: ctx.withdrawnPin,
      deleted: ctx.deletedPin,
      'no approved entry': ctx.noEntryPin,
      'project not published': ctx.hiddenPin,
    })) {
      assert.ok(!ids.includes(pin.id), `${name} pin excluded`);
    }
    const admin = await send(people.viewer, 'get', '/api/admin/map-pins').expect(200);
    const noEntry = admin.body.pins.find((p) => p.id === ctx.noEntryPin.id);
    assert.equal(noEntry.isPublic, false);
    assert.ok(noEntry.problems.some((p) => p.code === 'no_approved_entry' && p.message === 'Waiting for a first approved field entry.'));
  });

  test('example pins disappear when show_example_data is off (§2.3)', async () => {
    await setSetting('show_example_data', false, null);
    try {
      const ids = await publicIds();
      assert.ok(!ids.includes(ctx.examplePin.id));
      assert.ok(ids.includes(ctx.livePin.id));
    } finally {
      await setSetting('show_example_data', true, null);
    }
  });

  test('each Feature has the §11.1 shape: Point [lon, lat] and the card properties', async () => {
    const res = await request.get('/api/public/map-pins').expect(200);
    assert.match(res.headers['content-type'], /^application\/geo\+json/);
    assert.equal(res.body.type, 'FeatureCollection');
    const f = res.body.features.find((x) => x.properties.id === ctx.livePin.id);
    assert.deepEqual(f.geometry, { type: 'Point', coordinates: [160.7, -8.77] });
    const p = f.properties;
    for (const key of ['id', 'title', 'area', 'desc', 'focus', 'focusName', 'span', 'art', 'photo', 'photoAlt', 'metric', 'order', 'projectUrl', 'updatedAt', 'isExample']) {
      assert.ok(key in p, `property ${key}`);
    }
    assert.equal(p.title, (await db('projects').where({ id: ctx.live.id }).first('name')).name, 'no card title → the project name');
    assert.equal(p.focus, 'water');
    assert.equal(p.art, 'tank', 'water projects default to the tank illustration (§9.5)');
    assert.equal(p.span, 330);
    assert.equal(p.photo, null, 'no usable photo → the illustration');
    assert.equal(p.projectUrl, `/projects/${ctx.live.slug}`);
    // A real pin showing a sample figure is badged too (§2.3): the only public metric
    // in the base seed is the example one.
    assert.equal(p.isExample, true, 'the figure on the card is example data');
    assert.deepEqual(
      { label: p.metric.label, value: p.metric.value, unit: p.metric.unit, asOf: p.metric.asOf },
      { label: p.metric.label, value: 40, unit: 'people', asOf: '2026-03-02' },
      "the project's first public figure from approved entries, with its date",
    );
    // Visitors never see staff-only fields.
    assert.equal(JSON.stringify(res.body).includes('gps'), false);

    // Nothing sample on the card: no badge.
    const plain = await makeProject();
    await entry(plain.id);
    const { pin } = await feature(people.admin, plain, { status: 'published' });
    const again = await request.get('/api/public/map-pins').expect(200);
    const q = again.body.features.find((x) => x.properties.id === pin.id).properties;
    assert.equal(q.metric, null, 'no public figure yet');
    assert.equal(q.isExample, false);
  });

  test('tour order, then title', async () => {
    const res = await request.get('/api/public/map-pins').expect(200);
    const orders = res.body.features.map((f) => f.properties.order);
    assert.deepEqual(orders, [...orders].sort((a, b) => a - b));
  });
});

describe('coordinates: rounded to 2 decimals, out of bounds refused (§2.7, §7.12)', () => {
  let project;
  let pin;
  before(async () => {
    project = await makeProject({ lat: -9.43, lon: 159.95 });
    await entry(project.id);
    pin = (await feature(people.admin, project, { status: 'published' })).pin;
  });

  test('a dragged point is rounded on the server and moves the project', async () => {
    const res = await patch(people.editor, pin, { lat: -9.434999, lon: 159.955001, status: 'published' }).expect(200);
    pin = res.body.pin;
    assert.equal(pin.lat, -9.43);
    assert.equal(pin.lon, 159.96);
    const row = await db('projects').where({ id: project.id }).first('public_lat', 'public_lon');
    assert.deepEqual([Number(row.public_lat), Number(row.public_lon)], [-9.43, 159.96], 'the pin is the project’s public location (§9.5)');
    const f = (await request.get('/api/public/map-pins').expect(200)).body.features.find((x) => x.properties.id === pin.id);
    assert.deepEqual(f.geometry.coordinates, [159.96, -9.43]);
    for (const c of f.geometry.coordinates) assert.equal(c, Math.round(c * 100) / 100, 'never more than 2 decimals');
    const moved = await db('audit_log').where({ action: 'project.update', entity_id: String(project.id) }).orderBy('id', 'desc').first();
    assert.deepEqual(moved.after, { public_lat: -9.43, public_lon: 159.96 });
  });

  test('points outside lon 155.0–170.5, lat −12.9 to −4.9 are refused and change nothing', async () => {
    for (const point of [
      { lat: -13.2, lon: 160 },
      { lat: -4.8, lon: 160 },
      { lat: -9, lon: 154.9 },
      { lat: -9, lon: 170.6 },
      { lat: -9 }, // half a point
      { lat: 'north', lon: 160 },
    ]) {
      const res = await patch(people.editor, pin, point);
      assert.ok([400, 422].includes(res.status), `${JSON.stringify(point)} → ${res.status}`);
      if (res.status === 422) {
        assert.equal(res.body.error.code, 'invalid_location');
        assert.equal(res.body.error.message, 'Set a location inside the Solomon Islands.');
      }
    }
    const row = await db('projects').where({ id: project.id }).first('public_lat', 'public_lon');
    assert.deepEqual([Number(row.public_lat), Number(row.public_lon)], [-9.43, 159.96]);
    // A point that rounds onto the edge is inside, as the project form treats it.
    const edge = await patch(people.editor, pin, { lat: -4.904, lon: 170.504 }).expect(200);
    assert.deepEqual([edge.body.pin.lat, edge.body.pin.lon], [-4.9, 170.5]);
    pin = edge.body.pin;
  });

  test('creating a pin with an out-of-bounds point is refused', async () => {
    const other = await makeProject();
    const res = await send(people.admin, 'post', '/api/admin/map-pins', { projectId: other.id, cardText: 'Somewhere far away.', lat: -20, lon: 150 }).expect(422);
    assert.equal(res.body.error.code, 'invalid_location');
    assert.equal(await db('map_pins').where({ project_id: other.id }).first(), undefined);
  });
});

describe('ETag and 304 (§11.1)', () => {
  test('a strong ETag over the body; If-None-Match answers 304; a change gives a new tag', async () => {
    const first = await request.get('/api/public/map-pins').expect(200);
    const etag = first.headers.etag;
    assert.match(etag, /^"[A-Za-z0-9_-]+"$/, 'strong (no W/ prefix)');
    assert.equal(first.headers['cache-control'], 'public, max-age=30, must-revalidate');

    const again = await request.get('/api/public/map-pins').set('If-None-Match', etag).expect(304);
    assert.equal(again.text ?? '', '');
    assert.equal(again.headers.etag, etag);
    await request.get('/api/public/map-pins').set('If-None-Match', `"other", ${etag}`).expect(304);
    await request.get('/api/public/map-pins').set('If-None-Match', '"something-else"').expect(200);

    const project = await makeProject();
    await entry(project.id);
    await feature(people.admin, project, { status: 'published' });
    const changed = await request.get('/api/public/map-pins').set('If-None-Match', etag).expect(200);
    assert.notEqual(changed.headers.etag, etag);
  });

  test('the same body gives the same tag (nothing time-dependent in it)', async () => {
    const a = await request.get('/api/public/map-pins').expect(200);
    const b = await request.get('/api/public/map-pins').expect(200);
    assert.equal(a.headers.etag, b.headers.etag);
  });

  test('?preview=1 includes drafts for staff only, privately', async () => {
    const project = await makeProject();
    await entry(project.id);
    const { pin } = await feature(people.editor, project);
    const visitor = await request.get('/api/public/map-pins?preview=1').expect(200);
    assert.ok(!visitor.body.features.some((f) => f.properties.id === pin.id), 'visitors never get drafts');
    assert.equal(visitor.headers['cache-control'], 'public, max-age=30, must-revalidate');
    const staff = await send(people.viewer, 'get', '/api/public/map-pins?preview=1').expect(200);
    assert.ok(staff.body.features.some((f) => f.properties.id === pin.id));
    assert.equal(staff.headers['cache-control'], 'private, no-store');
  });
});

describe('photo on the card (§7.10)', () => {
  test('the chosen photo while usable and consented; otherwise the next one', async () => {
    const project = await makeProject();
    await entry(project.id);
    const photo = await siteImage();
    // Publishing a chosen photo without the consent tick is refused (§9.5 rule 4).
    const refused = await send(people.admin, 'post', '/api/admin/map-pins', {
      projectId: project.id,
      cardText: 'With a photo.',
      photoMediaId: photo,
      status: 'published',
    }).expect(422);
    assert.equal(refused.body.error.code, 'photo_consent_required');
    assert.equal(refused.body.error.message, 'Record consent for the photo before publishing it.');

    const { pin } = await feature(people.admin, project, { photoMediaId: photo, photoConsentConfirmed: true, status: 'published' });
    const feat = async () => (await request.get('/api/public/map-pins').expect(200)).body.features.find((f) => f.properties.id === pin.id);
    assert.equal((await feat()).properties.photo, `/media/${photo}?size=full`);
    assert.equal((await feat()).properties.photoAlt, 'A test picture');
    // §16 explicit width and height: the stored size travels with the photo.
    assert.deepEqual([(await feat()).properties.photoWidth, (await feat()).properties.photoHeight], [1200, 800]);

    // The picture stops being usable: the card falls back (no project photo → none).
    await db('media').where({ id: photo }).update({ review_status: 'rejected' });
    assert.equal((await feat()).properties.photo, null);
  });

  test('choosing a different photo unticks the consent box (§9.5)', async () => {
    const project = await makeProject();
    await entry(project.id);
    const [a, b] = [await siteImage(), await siteImage()];
    const { pin } = await feature(people.admin, project, { photoMediaId: a, photoConsentConfirmed: true });
    assert.equal(pin.photoConsentConfirmed, true);
    const res = await patch(people.admin, pin, { photoMediaId: b }).expect(200);
    assert.equal(res.body.pin.photoMediaId, b);
    assert.equal(res.body.pin.photoConsentConfirmed, false);
    const missing = await patch(people.admin, res.body.pin, { photoMediaId: randomUUID() }).expect(422);
    assert.equal(missing.body.error.code, 'invalid_photo');

    // A photo the public may not see can't be published or even sent for approval.
    const pending = await siteImage({ reviewStatus: 'pending' });
    const saved = await patch(people.admin, res.body.pin, { photoMediaId: pending, photoConsentConfirmed: true }).expect(200);
    assert.ok(saved.body.pin.problems.some((p) => p.code === 'photo_not_usable'));
    for (const status of ['published', 'in_review']) {
      const refused = await patch(people.editor, saved.body.pin, { status }).expect(422);
      assert.equal(refused.body.error.code, 'media_not_usable');
    }
  });
});

// -------------------------------------------------------------------------------------

describe('a chosen photo needs a description to be published (§8.7)', () => {
  test('publishing or sending for approval is refused until the library photo is described', async () => {
    const project = await makeProject();
    await entry(project.id);
    const photo = await siteImage();
    await db('media').where({ id: photo }).update({ alt_text: '  ' });
    // A draft may hold it: the description can be added later in Photos & files.
    const { pin } = await feature(people.admin, project, { photoMediaId: photo, photoConsentConfirmed: true });
    for (const status of ['published', 'in_review']) {
      const refused = await patch(people.admin, pin, { status }).expect(422);
      assert.deepEqual([refused.body.error.code, refused.body.error.message], ['missing_alt', 'Add a description to this photo in Photos & files before publishing it.']);
    }
    await send(people.admin, 'post', `/api/admin/map-pins/${pin.id}/publish`, { updatedAt: pin.updatedAt }).expect(422);
    assert.ok(!(await publicIds()).includes(pin.id));

    await db('media').where({ id: photo }).update({ alt_text: 'Students fill cups at the new tank' });
    await patch(people.admin, pin, { status: 'published' }).expect(200);
    assert.ok((await publicIds()).includes(pin.id));
  });
});

describe('/api/admin/map-pins: who may do what (§4, §11.3)', () => {
  let pin;
  before(async () => {
    const project = await makeProject();
    await entry(project.id);
    pin = (await feature(people.editor, project)).pin;
  });

  test('visitors 401, field accounts 403, viewers read only', async () => {
    await request.get('/api/admin/map-pins').expect(401);
    await send(people.field, 'get', '/api/admin/map-pins').expect(403);
    const list = await send(people.viewer, 'get', '/api/admin/map-pins').expect(200);
    assert.ok(Array.isArray(list.body.pins) && Array.isArray(list.body.projects));
    assert.deepEqual(list.body.permissions, { canEdit: false, canPublish: false, canApprove: false, sendForApproval: false });
    await send(people.viewer, 'get', `/api/admin/map-pins/${pin.id}`).expect(200);
    await send(people.viewer, 'get', `/api/admin/map-pins/${pin.id}/versions`).expect(200);

    const project = await makeProject();
    await send(people.viewer, 'post', '/api/admin/map-pins', { projectId: project.id, cardText: 'x' }).expect(403);
    await patch(people.viewer, pin, { cardText: 'Viewer words' }).expect(403);
    await send(people.viewer, 'post', `/api/admin/map-pins/${pin.id}/publish`, {}).expect(403);
    await send(people.viewer, 'post', '/api/admin/map-pins/reorder', { id: pin.id, move: 1 }).expect(403);
    await send(people.viewer, 'delete', `/api/admin/map-pins/${pin.id}`).expect(403);
    await send(people.field, 'patch', `/api/admin/map-pins/${pin.id}`, { updatedAt: pin.updatedAt, cardText: 'x' }).expect(403);
    assert.equal((await db('map_pins').where({ id: pin.id }).first('deleted_at')).deleted_at, null);
  });

  test('changes need the CSRF header', async () => {
    const res = await request.patch(`/api/admin/map-pins/${pin.id}`).set('Cookie', people.editor.cookie).send({ updatedAt: pin.updatedAt, cardText: 'No token' }).expect(403);
    assert.equal(res.body.error.code, 'csrf_failed');
  });

  test('only admins send back', async () => {
    await send(people.editor, 'post', `/api/admin/map-pins/${pin.id}/send-back`, { note: 'No' }).expect(403);
  });
});

describe('the pin form (§9.5)', () => {
  test('feature a project: defaults, one pin per project, validation in §9.5 order', async () => {
    const missing = await send(people.editor, 'post', '/api/admin/map-pins', { cardText: 'No project' }).expect(422);
    assert.deepEqual([missing.body.error.code, missing.body.error.message], ['project_required', 'Choose the project or business for this pin.']);

    const project = await makeProject({ focusKey: 'edu' });
    const noText = await send(people.editor, 'post', '/api/admin/map-pins', { projectId: project.id, cardText: '  ', lat: -40, lon: 0 }).expect(422);
    assert.deepEqual([noText.body.error.code, noText.body.error.message], ['text_required', 'Add the text shown on the card.'], 'text is checked before the location');

    const before = Number((await db('map_pins').whereNull('deleted_at').max({ m: 'tour_order' }).first()).m ?? 0);
    const { pin, message } = await feature(people.editor, project);
    assert.equal(pin.status, 'draft');
    assert.equal(pin.artKey, 'solar', 'education → the solar classroom');
    assert.equal(pin.span, 330);
    assert.equal(pin.order, before + 1, 'added at the end of the tour');
    assert.equal(pin.cardTitle, null);
    assert.equal(pin.title, (await db('projects').where({ id: project.id }).first('name')).name);
    assert.equal(message, 'Saved. Drafts and withdrawn pins stay off the public map.');
    assert.ok(pin.problems.some((p) => p.code === 'no_approved_entry'));

    const twice = await send(people.editor, 'post', '/api/admin/map-pins', { projectId: project.id, cardText: 'Again' }).expect(409);
    assert.equal(twice.body.error.code, 'already_featured');

    const tooLong = await patch(people.editor, pin, { cardText: 'x'.repeat(281) }).expect(400);
    assert.equal(tooLong.body.error.code, 'invalid_input');
    await patch(people.editor, pin, { span: 900 }).expect(400);
    await patch(people.editor, pin, { artKey: 'castle' }).expect(400);
    await patch(people.editor, pin, { surprise: true }).expect(400);
  });

  test('publishing: messages, the audit trail, and re-publishing after Withdrawn', async () => {
    const project = await makeProject();
    await entry(project.id);
    let { pin } = await feature(people.editor, project, { cardTitle: 'Tanks for two schools' });

    let res = await patch(people.editor, pin, { status: 'published' }).expect(200);
    assert.equal(res.body.message, 'Saved. The public map will update for visitors within a minute.');
    assert.equal(res.body.pin.status, 'published');
    assert.equal(res.body.pin.isPublic, true);
    pin = res.body.pin;
    const audited = await db('audit_log').where({ action: 'pin.publish', entity_id: String(pin.id) }).first();
    assert.ok(audited, 'pin.publish audited');
    assert.equal(audited.actor_user_id, people.editor.id);

    // A saved change to a live pin stays a draft until published.
    res = await patch(people.editor, pin, { cardText: 'New words, not yet live.' }).expect(200);
    assert.equal(res.body.message, 'Saved. Publish the pin to show these changes on the public map.');
    assert.equal(res.body.pin.hasUnpublishedChanges, true);
    assert.equal(res.body.pin.live.cardText, 'Two short sentences about this place.');
    pin = res.body.pin;
    res = await send(people.editor, 'post', `/api/admin/map-pins/${pin.id}/publish`, { updatedAt: pin.updatedAt }).expect(200);
    assert.equal(res.body.pin.hasUnpublishedChanges, false);
    pin = res.body.pin;
    const f = (await request.get('/api/public/map-pins')).body.features.find((x) => x.properties.id === pin.id);
    assert.equal(f.properties.desc, 'New words, not yet live.');
    assert.equal(f.properties.title, 'Tanks for two schools');

    res = await patch(people.editor, pin, { status: 'withdrawn' }).expect(200);
    assert.equal(res.body.message, 'Saved. Drafts and withdrawn pins stay off the public map.');
    assert.ok(!(await publicIds()).includes(pin.id));
    assert.ok(await db('audit_log').where({ action: 'pin.withdraw', entity_id: String(pin.id) }).first());
    pin = res.body.pin;

    res = await patch(people.editor, pin, { status: 'published' }).expect(200);
    assert.ok((await publicIds()).includes(pin.id), 'the same version goes back on the map');
    assert.equal(await db('audit_log').where({ action: 'pin.publish', entity_id: String(pin.id) }).count({ n: '*' }).first().then((r) => Number(r.n)), 3);
  });
});

describe('conflicts (§9.5 "Conflicts")', () => {
  test('a stale updatedAt is refused with 409; a missing one with 400; a removed pin with 404', async () => {
    const project = await makeProject();
    await entry(project.id);
    const { pin } = await feature(people.editor, project);

    const first = await patch(people.editor, pin, { cardText: 'First editor’s words.' }).expect(200);
    const stale = await patch(people.admin, pin, { cardText: 'Second editor’s words.' }).expect(409);
    assert.deepEqual([stale.body.error.code, stale.body.error.message], ['stale_update', 'Someone else changed this pin. Reload to see their version.']);
    const live = await db('map_pin_versions').where({ id: (await db('map_pins').where({ id: pin.id }).first('draft_version_id')).draft_version_id }).first('card_text');
    assert.equal(live.card_text, 'First editor’s words.', 'the second save changed nothing');

    await send(people.editor, 'patch', `/api/admin/map-pins/${pin.id}`, { cardText: 'No token' }).expect(400);
    await send(people.editor, 'post', `/api/admin/map-pins/${pin.id}/publish`, { updatedAt: pin.updatedAt }).expect(409);

    // Moving the pin bumps its updatedAt too, so a form loaded before the move conflicts.
    const moved = await patch(people.editor, first.body.pin, { lat: -9.1, lon: 160.1 }).expect(200);
    assert.notEqual(moved.body.pin.updatedAt, first.body.pin.updatedAt);
    await patch(people.admin, first.body.pin, { cardText: 'Late' }).expect(409);

    await send(people.editor, 'delete', `/api/admin/map-pins/${pin.id}`, { updatedAt: pin.updatedAt }).expect(409);
    const removed = await send(people.editor, 'delete', `/api/admin/map-pins/${pin.id}`, { updatedAt: moved.body.pin.updatedAt }).expect(200);
    assert.equal(removed.body.message, 'Pin removed.');
    const gone = await patch(people.admin, moved.body.pin, { cardText: 'Too late' }).expect(404);
    assert.equal(gone.body.error.message, 'That pin was removed elsewhere.');
    await send(people.admin, 'get', `/api/admin/map-pins/${pin.id}`).expect(404);
  });
});

describe('a move made while the project moved elsewhere (§9.5 "Conflicts")', () => {
  test('the form says where its pin started; a project moved meanwhile is a 409, not a silent undo', async () => {
    const project = await makeProject({ lat: -8.77, lon: 160.7 });
    await entry(project.id);
    const { pin } = await feature(people.editor, project);
    // The Projects screen moves the project; the pin row (and its updatedAt) is untouched.
    await db('projects').where({ id: project.id }).update({ public_lat: -9.0, public_lon: 160.9 });
    const stale = await patch(people.editor, pin, { lat: -8.5, lon: 160.5, fromLat: -8.77, fromLon: 160.7 }).expect(409);
    assert.equal(stale.body.error.code, 'stale_update');
    const row = await db('projects').where({ id: project.id }).first('public_lat', 'public_lon');
    assert.deepEqual([Number(row.public_lat), Number(row.public_lon)], [-9, 160.9], 'the other move stands');

    // From the project's current point (unrounded input is rounded first), the move goes through.
    await patch(people.editor, pin, { lat: -8.5, lon: 160.5, fromLat: -9.0004, fromLon: 160.9 }).expect(200);
    const moved = await db('projects').where({ id: project.id }).first('public_lat', 'public_lon');
    assert.deepEqual([Number(moved.public_lat), Number(moved.public_lon)], [-8.5, 160.5]);
  });
});

describe('removing a pin (§9.5 "Delete")', () => {
  test('a soft delete, audited; the project is untouched and can be featured again', async () => {
    const project = await makeProject();
    await entry(project.id);
    const { pin } = await feature(people.admin, project, { status: 'published' });
    await send(people.admin, 'delete', `/api/admin/map-pins/${pin.id}`).expect(200);
    const row = await db('map_pins').where({ id: pin.id }).first('deleted_at', 'approval_requested_at');
    assert.ok(row.deleted_at, 'kept, marked removed');
    assert.ok(!(await publicIds()).includes(pin.id));
    assert.ok(await db('audit_log').where({ action: 'pin.delete', entity_id: String(pin.id) }).first());
    assert.equal((await db('projects').where({ id: project.id }).first('is_published')).is_published, true);
    await feature(people.admin, project);
  });
});

describe('versions and restore (§5.1, §9.5 "History")', () => {
  test('every save is a version; Restore copies an earlier one into a new draft', async () => {
    const project = await makeProject();
    await entry(project.id);
    let { pin } = await feature(people.editor, project, { cardText: 'Version one.' });
    pin = (await patch(people.editor, pin, { cardText: 'Version two.', span: 410 }).expect(200)).body.pin;
    const { body } = await send(people.viewer, 'get', `/api/admin/map-pins/${pin.id}/versions`).expect(200);
    assert.deepEqual(
      body.versions.map((v) => [v.versionNo, v.cardText]),
      [
        [2, 'Version two.'],
        [1, 'Version one.'],
      ],
    );
    const v1 = body.versions.find((v) => v.versionNo === 1);
    const restored = await send(people.editor, 'post', `/api/admin/map-pins/${pin.id}/restore/${v1.id}`, {}).expect(200);
    assert.equal(restored.body.restoredFrom, 1);
    assert.equal(restored.body.pin.cardText, 'Version one.');
    assert.equal(restored.body.pin.span, 330);

    // Another pin's version can't be restored into this one.
    const other = await makeProject();
    const { pin: otherPin } = await feature(people.editor, other);
    const otherVersion = (await send(people.editor, 'get', `/api/admin/map-pins/${otherPin.id}/versions`)).body.versions[0];
    await send(people.editor, 'post', `/api/admin/map-pins/${pin.id}/restore/${otherVersion.id}`, {}).expect(404);
  });
});

describe('tour order (§9.5 ↑/↓)', () => {
  test('swap with a neighbour, or send the whole order; a stale list is refused', async () => {
    const list = async () => (await send(people.admin, 'get', '/api/admin/map-pins').expect(200)).body.pins.map((p) => p.id);
    const ids = await list();
    assert.ok(ids.length >= 3);
    const [a, b] = ids;
    const res = await send(people.editor, 'post', '/api/admin/map-pins/reorder', { id: a, move: 1 }).expect(200);
    assert.deepEqual(res.body.pins.slice(0, 2).map((p) => p.id), [b, a]);
    assert.deepEqual(res.body.pins.map((p) => p.order), res.body.pins.map((_, i) => i + 1), 'order rewritten 1..n');
    assert.deepEqual((await list()).slice(0, 2), [b, a]);

    const reversed = [...(await list())].reverse();
    await send(people.editor, 'post', '/api/admin/map-pins/reorder', { ids: reversed }).expect(200);
    assert.deepEqual(await list(), reversed);
    const stale = await send(people.editor, 'post', '/api/admin/map-pins/reorder', { ids: reversed.slice(1) }).expect(409);
    assert.equal(stale.body.error.code, 'order_changed');
    assert.ok(await db('audit_log').where({ action: 'pin.reorder' }).first());

    // The public tour follows the new order.
    const pub = (await request.get('/api/public/map-pins')).body.features.map((f) => f.properties.id);
    assert.deepEqual(pub, reversed.filter((id) => pub.includes(id)));
  });
});

describe('approval before publishing (§4 note 1, §8.5, §9.3)', () => {
  before(() => setSetting('require_publish_approval', true, null));
  after(() => setSetting('require_publish_approval', false, null));

  test('an editor’s Publish becomes Send for approval; the admin approves from the inbox', async () => {
    const project = await makeProject();
    await entry(project.id);
    const list = await send(people.editor, 'get', '/api/admin/map-pins').expect(200);
    assert.equal(list.body.permissions.sendForApproval, true);

    const created = await feature(people.editor, project, { status: 'published' });
    assert.equal(created.message, 'Sent for approval.');
    assert.equal(created.pin.status, 'in_review');
    assert.ok(created.pin.approvalRequestedAt);
    assert.ok(!(await publicIds()).includes(created.pin.id), 'waiting pins stay off the map');

    // Approvals lists it for admins only.
    const inbox = await approvals.approvalsFor({ id: people.admin.id, roles: ['admin'] });
    const section = inbox.find((s) => s.key === 'map_pins');
    assert.equal(section.label, 'Map pins sent for approval');
    const item = section.items.find((i) => i.id === created.pin.id);
    assert.ok(item, 'the waiting pin is listed');
    assert.equal(item.href, `/admin/map?pin=${created.pin.id}`);
    assert.ok(!(await approvals.approvalsFor({ id: people.editor.id, roles: ['editor'] })).some((s) => s.key === 'map_pins'));

    // The admin approves (publishes); the request closes.
    const approved = await send(people.admin, 'post', `/api/admin/map-pins/${created.pin.id}/publish`, {}).expect(200);
    assert.equal(approved.body.pin.status, 'published');
    assert.equal(approved.body.pin.approvalRequestedAt, null);
    assert.ok((await publicIds()).includes(created.pin.id));
    const after = await approvals.approvalsFor({ id: people.admin.id, roles: ['admin'] });
    assert.ok(!after.find((s) => s.key === 'map_pins').items.some((i) => i.id === created.pin.id));
  });

  test('changes to a live pin wait while the live card stays; send back keeps it live', async () => {
    const project = await makeProject();
    await entry(project.id);
    await setSetting('require_publish_approval', false, null);
    let { pin } = await feature(people.editor, project, { status: 'published' });
    await setSetting('require_publish_approval', true, null);

    const res = await patch(people.editor, pin, { cardText: 'Waiting words.', status: 'published' }).expect(200);
    assert.equal(res.body.message, 'Sent for approval.');
    assert.equal(res.body.pin.status, 'published', 'still live');
    pin = res.body.pin;
    const f = (await request.get('/api/public/map-pins')).body.features.find((x) => x.properties.id === pin.id);
    assert.equal(f.properties.desc, 'Two short sentences about this place.', 'visitors keep the live card');

    await send(people.admin, 'post', `/api/admin/map-pins/${pin.id}/send-back`, { note: '' }).expect(400);
    const back = await send(people.admin, 'post', `/api/admin/map-pins/${pin.id}/send-back`, { note: 'Shorten it, please.' }).expect(200);
    assert.equal(back.body.pin.approvalNote, 'Shorten it, please.');
    assert.equal(back.body.pin.approvalRequestedAt, null);
    assert.equal(back.body.pin.status, 'published');
    await send(people.admin, 'post', `/api/admin/map-pins/${pin.id}/send-back`, { note: 'Again' }).expect(409);
  });

  test('while approval is required, editors can’t reorder the live tour, only drafts', async () => {
    const all = (await send(people.admin, 'get', '/api/admin/map-pins')).body.pins;
    const ids = all.map((p) => p.id);
    const live = all.filter((p) => p.status === 'published').map((p) => p.id);
    assert.ok(live.length >= 2);
    // Swap the first two published pins: the order visitors see changes.
    const swapped = ids.slice();
    const [i, j] = [ids.indexOf(live[0]), ids.indexOf(live[1])];
    [swapped[i], swapped[j]] = [swapped[j], swapped[i]];
    const res = await send(people.editor, 'post', '/api/admin/map-pins/reorder', { ids: swapped });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'approval_required');

    // Moving a draft past others leaves the live order as it was: allowed.
    const draft = all.find((p) => p.status !== 'published');
    const moved = ids.filter((id) => id !== draft.id).concat(draft.id);
    await send(people.editor, 'post', '/api/admin/map-pins/reorder', { ids: moved }).expect(200);

    await send(people.admin, 'post', '/api/admin/map-pins/reorder', { ids: swapped.filter((id) => id !== draft.id).concat(draft.id) }).expect(200);
  });
});

describe('Home (§7.10 "First paint")', () => {
  test('#pins-data holds the public pins in tour order', async () => {
    const res = await request.get('/').expect(200);
    const json = /<script type="application\/json" id="pins-data"[^>]*>([\s\S]*?)<\/script>/.exec(res.text)[1];
    const ids = JSON.parse(json).features.map((f) => Number(f.properties.id));
    assert.deepEqual(ids, await publicIds());
  });

  test('#pins-data carries the API’s ETag, so the tour’s first poll is a 304 (§7.10)', async () => {
    const home = await request.get('/').expect(200);
    const tag = /<script type="application\/json" id="pins-data" data-etag="([^"]+)">/.exec(home.text)?.[1]?.replaceAll('&#34;', '"');
    assert.ok(tag, 'Home prints the ETag');
    const api = await request.get('/api/public/map-pins').expect(200);
    assert.equal(tag, api.headers.etag);
    await request.get('/api/public/map-pins').set('If-None-Match', tag).expect(304);
  });

  test('the service builds Home’s #pins-data from the same rows as the API', async () => {
    const api = (await request.get('/api/public/map-pins')).body;
    const fc = await pinsService.pinFeatureCollection();
    assert.deepEqual(JSON.parse(JSON.stringify(fc)), api);
  });
});
