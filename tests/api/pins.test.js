// Map pins (§21.1 #7, §9.5, §11.1): the public pins API and its gate, coordinate
// rounding and bounds, ETag/304, and the pin services (conflicts, the publish rules,
// versions, order, removal), plus the project page's Featured switch (brief 2.3.7:
// published at once, hidden publicly until the project has an approved entry).
//
// Every project and pin here is made by the test (no demo data), so each assertion is
// about exactly the rows it set up. The pin editor's HTTP API (/api/admin/map-pins)
// went with Map & featured projects (brief 2.13); `send` below calls the same
// services with the same inputs and answers in the API's shape, so these tests keep
// pinning the rules the services own. There is no approval queue any more.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed
// only). before() signs in an admin, a second admin (named `editor` for the tests'
// wording), a viewer and a field worker with signedInCookie(). The public side is
// checked through the real routes (/api/public/map-pins and Home's #pins-data); the
// staff side through pinApi(), which maps the old API's addresses onto the pin
// services. after() puts the example-data switch back to its seed value (tidy-up only:
// the file's database is dropped when it ends).
// Why it matters: the home page map is the most public thing SRCA shows. A pin must
// never point at a draft, a deleted project, an unpublished photo or a project with
// nothing approved to show, and its point is only ever the rounded public one.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';
import { ZodError } from 'zod';

const { request, db } = await createTestApp();
const { setSetting } = await import('../../src/services/settings.js');
const pinsService = await import('../../src/services/pins.js');
const { HttpError } = await import('../../src/middleware/errors.js');

const people = {};

// A signed-in staff member with their CSRF token and the { id, roles } user object the
// services take as the actor.
async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken, roles, user: { id, roles } };
}

/** What the removed /api/admin/map-pins answered for a call, from the services. */
async function pinApi(who, method, url, body = {}) {
  const opts = { user: who.user };
  const json = (status, value) => ({ status, body: JSON.parse(JSON.stringify(value)) });
  let m;
  if (url === '/api/admin/map-pins' && method === 'get') {
    return json(200, { pins: await pinsService.listPins(), projects: await pinsService.featurableProjects(), permissions: await pinsService.editorPermissions(who.user) });
  }
  if (url === '/api/admin/map-pins' && method === 'post') return json(201, await pinsService.createPin(body, opts));
  if (url === '/api/admin/map-pins/reorder') return json(200, await pinsService.reorderPins(body, opts));
  if ((m = /^\/api\/admin\/map-pins\/(\d+)$/.exec(url))) {
    if (method === 'get') return json(200, { pin: await pinsService.getPin(m[1]) });
    if (method === 'patch') return json(200, await pinsService.updatePin(m[1], body, opts));
    if (method === 'delete') return json(200, await pinsService.removePin(m[1], body, opts));
  }
  if ((m = /^\/api\/admin\/map-pins\/(\d+)\/publish$/.exec(url))) return json(200, await pinsService.publishPin(m[1], body, opts));
  if ((m = /^\/api\/admin\/map-pins\/(\d+)\/versions$/.exec(url))) return json(200, { versions: await pinsService.pinVersions(m[1]) });
  if ((m = /^\/api\/admin\/map-pins\/(\d+)\/restore\/(\d+)$/.exec(url))) return json(200, await pinsService.restorePinVersion(m[1], m[2], body, opts));
  throw new Error(`No pin service for ${method} ${url}`);
}

// send() is the tests' one way to make a request. Map-pin addresses go to pinApi() and
// service errors are turned into the status and JSON body the API used to answer (an
// HttpError keeps its status and code; a zod validation error is a 400); every other
// address is a real HTTP request with the session cookie and, for writes, the CSRF
// token. The returned promise also has .expect(status), like supertest's.
const send = (who, method, url, body) => {
  if (url.startsWith('/api/admin/map-pins')) {
    const p = pinApi(who, method, url, body).catch((err) => {
      if (err instanceof HttpError) return { status: err.status, body: { error: { code: err.code, message: err.message, ...(err.details ?? {}) } } };
      if (err instanceof ZodError) return { status: 400, body: { error: { code: 'invalid_input', message: err.issues[0]?.message } } };
      throw err;
    });
    p.expect = async (code) => {
      const r = await p;
      assert.equal(r.status, code, JSON.stringify(r.body));
      return r;
    };
    return p;
  }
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

// A library picture inserted directly, approved (usable on the website) by default,
// with a description so it can be published on a card.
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

// A pin edit always carries the updatedAt the form was loaded with, so a stale form is
// caught as a conflict (409) instead of silently overwriting someone's change.
const patch = (who, pin, body) => send(who, 'patch', `/api/admin/map-pins/${pin.id}`, { updatedAt: pin.updatedAt, ...body });

// The ids of the pins the public API shows right now.
async function publicIds() {
  const res = await request.get('/api/public/map-pins').expect(200);
  return res.body.features.map((f) => f.properties.id);
}

before(async () => {
  people.admin = await session(['admin']);
  // Final polish R23: the Website editor opens only the Website now, so the staff member who does this work here is an admin (team lane's list, integration).
  people.editor = await session(['admin']);
  people.viewer = await session(['viewer']);
  people.field = await session(['field']);
});

after(async () => {
  await setSetting('show_example_data', true, null).catch(() => {});
});

// -------------------------------------------------------------------------------------

// The public gate: a pin reaches the map only when it is published and live, its
// project is published (not draft, not deleted) and has at least one approved entry, and
// example pins only while example data is shown. This is the §21.1 #7 acceptance rule.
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

  test('example projects show through “Show example projects on the website”, badged; an example pin on a real project does not (D7, R39)', async () => {
    // An example pin on a real project: the views' rule (v_public_metric_entries) keeps
    // it off the map unless example data itself is on.
    const real = await makeProject();
    await entry(real.id);
    const { pin: stray } = await feature(people.admin, real, { status: 'published' });
    await db('map_pins').where({ id: stray.id }).update({ is_example: true });
    const problemsOf = async (pin) => {
      const res = await send(people.viewer, 'get', '/api/admin/map-pins').expect(200);
      return res.body.pins.find((p) => p.id === pin.id).problems;
    };
    try {
      await setSetting('show_example_data', false, null);
      await setSetting('show_example_projects', true, null);
      const res = await request.get('/api/public/map-pins').expect(200);
      const byId = new Map(res.body.features.map((f) => [f.properties.id, f.properties]));
      assert.ok(byId.has(ctx.examplePin.id), 'the example project’s pin is on the map');
      assert.equal(byId.get(ctx.examplePin.id).isExample, true, 'with its Example badge');
      assert.ok(byId.has(ctx.livePin.id), 'beside the real ones');
      // No "Help with this project" on it (D7): the inquiry form doesn't offer it.
      assert.equal(byId.get(ctx.examplePin.id).projectSlug, null);
      assert.equal(byId.get(ctx.livePin.id).projectSlug, ctx.live.slug);
      assert.ok(!byId.has(stray.id), 'an example pin on a real project stays off');
      assert.deepEqual(await problemsOf(ctx.examplePin), [], 'the editor has nothing to warn about');
      // The stray pin's cause is its own example flag, not the project: the editor says
      // so rather than pointing at a switch that is already on.
      const strayProblems = await problemsOf(stray);
      assert.deepEqual(strayProblems.map((p) => p.code), ['example_row_hidden']);
      assert.equal(
        strayProblems[0].message,
        'This pin is marked as example data on a real project, so it stays off the map while example data is switched off. “Show example projects on the website” doesn’t change that.',
      );

      await setSetting('show_example_projects', false, null);
      assert.ok(!(await publicIds()).includes(ctx.examplePin.id), 'switched off, it leaves the map');
      const exampleCodes = (await problemsOf(ctx.examplePin)).map((p) => p.code);
      assert.ok(exampleCodes.includes('examples_hidden') && !exampleCodes.includes('example_row_hidden'), `the project rule, named once: ${exampleCodes}`);
      const hidden = (await problemsOf(ctx.examplePin)).find((p) => p.code === 'examples_hidden');
      assert.equal(
        hidden?.message,
        'Example projects are hidden on the website, so this example pin stays off the map. An admin can show them with “Show example projects on the website” on the Website page.',
      );
      assert.deepEqual((await problemsOf(stray)).map((p) => p.code), ['example_row_hidden'], 'both switches off: still its own flag');
    } finally {
      await setSetting('show_example_projects', false, null);
      await setSetting('show_example_data', true, null);
      await db('map_pins').where({ id: stray.id }).update({ deleted_at: new Date() });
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

// §2.7: the map shows a project's area, never its exact spot, so every point is rounded
// to 2 decimals (about 1 km) on the server, and points outside the Solomon Islands are
// refused.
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

// The map script polls the pins API. A strong ETag lets the browser ask "has it
// changed?" and get a 304 with no body, which matters on slow island connections.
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

// The card photo must be one the public may see (approved, consented). When it stops
// being usable the card falls back to another photo rather than showing a broken or
// private one.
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
    // A draft may hold it: the description can be added later, where the photo is chosen.
    const { pin } = await feature(people.admin, project, { photoMediaId: photo, photoConsentConfirmed: true });
    for (const status of ['published', 'in_review']) {
      const refused = await patch(people.admin, pin, { status }).expect(422);
      assert.deepEqual([refused.body.error.code, refused.body.error.message], ['missing_alt', 'Give this photo a description where you choose it before publishing it.']);
    }
    await send(people.admin, 'post', `/api/admin/map-pins/${pin.id}/publish`, { updatedAt: pin.updatedAt }).expect(422);
    assert.ok(!(await publicIds()).includes(pin.id));

    await db('media').where({ id: photo }).update({ alt_text: 'Students fill cups at the new tank' });
    await patch(people.admin, pin, { status: 'published' }).expect(200);
    assert.ok((await publicIds()).includes(pin.id));
  });
});

// The pin form's rules, checked in the order §9.5 lists them, so the first message a
// person sees is the one they would fix first.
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

// Two people editing the same pin: the second save with a stale updatedAt gets 409, so
// nobody's change is lost without them knowing.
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

// Removing a pin is a soft delete: the row stays (audited) and the project itself is
// untouched, so it can be featured again later.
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

// Every save writes a version, and Restore copies an old version into a new draft
// rather than rewriting history.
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

// The order the home page tour visits the pins. A reorder sent from a stale list is
// refused so two editors can't scramble each other's order.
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

// Home embeds the first pins answer in the page (#pins-data) so the map draws without a
// second request; it must match the API exactly, ETag included.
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

// The project page's Featured switch is the way staff put a project on the home map
// today. It publishes the pin at once, but the public gate above still hides it until
// the project has an approved entry.
describe('Featured on the home page map (the project page, brief 2.3.7)', () => {
  const featureFrom = (project, featured, cardText, who = people.editor) =>
    db.transaction((trx) => pinsService.setProjectFeature(trx, project.id, { featured, cardText }, { user: who.user }));

  test('on: published at once, hidden publicly until the project has an approved entry, then shown', async () => {
    const project = await makeProject();
    const out = await featureFrom(project, true, 'A water tank at a family’s own home.');
    assert.equal(out.live, true);
    assert.equal(out.waitingForEntry, true);
    const pin = await db('map_pins').where({ id: out.pinId }).first();
    assert.equal(pin.status, 'published', 'no approval queue');
    assert.ok((await pinsService.featuredProjectIds()).has(project.id));
    assert.ok(!(await publicIds()).includes(out.pinId), 'not on the public map without an approved entry');
    await entry(project.id);
    assert.ok((await publicIds()).includes(out.pinId));
  });

  test('off: back to draft, keeping its card text and place in the tour', async () => {
    const project = await makeProject();
    await entry(project.id);
    const on = await featureFrom(project, true, 'First words.');
    const before = await db('map_pins').where({ id: on.pinId }).first();
    const off = await featureFrom(project, false, 'First words.');
    assert.equal(off.changed, true);
    const after = await db('map_pins').where({ id: on.pinId }).first();
    assert.equal(after.status, 'draft');
    assert.equal(after.tour_order, before.tour_order);
    assert.equal((await pinsService.projectPin(project.id)).cardText, 'First words.');
    assert.ok(!(await pinsService.featuredProjectIds()).has(project.id));
    const again = await featureFrom(project, true, 'Second words.');
    assert.equal(again.pinId, on.pinId, 'the same pin comes back');
    assert.equal((await pinsService.projectPin(project.id)).cardText, 'Second words.');
  });

  test('card text is required, and the project needs a point on the map', async () => {
    const project = await makeProject();
    await assert.rejects(featureFrom(project, true, '  '), (err) => err.status === 422 && err.details?.field === 'cardText');
    const nowhere = await makeProject();
    await db('projects').where({ id: nowhere.id }).update({ public_lat: null, public_lon: null });
    await assert.rejects(featureFrom(nowhere, true, 'Somewhere.'), (err) => err.status === 422 && err.details?.field === 'featured');
    assert.equal(await db('map_pins').where({ project_id: nowhere.id }).first(), undefined);
  });

  test('viewers cannot feature a project', async () => {
    const project = await makeProject();
    await assert.rejects(featureFrom(project, true, 'Words.', people.viewer), (err) => err.status === 403);
  });
});

// A project with an exact spot (brief 2.3.2): the public point is derived from it by
// the database, so a pin drag can't move the project to somewhere else.
describe('a project with its exact spot (brief 2.3.2)', () => {
  test('a pin cannot move it: the public point follows the exact one', async () => {
    const project = await makeProject();
    await entry(project.id);
    await db('projects').where({ id: project.id }).update({ exact_lat: -8.771234, exact_lon: 160.704912 });
    const res = await send(people.editor, 'post', '/api/admin/map-pins', { projectId: project.id, cardText: 'Elsewhere.', lat: -9.43, lon: 159.95 }).expect(422);
    assert.equal(res.body.error.code, 'location_from_project');
    const p = await db('projects').where({ id: project.id }).first('public_lat', 'public_lon');
    assert.deepEqual([p.public_lat, p.public_lon], ['-8.77', '160.70']);
  });
});
