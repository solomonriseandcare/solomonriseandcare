// Admin → Projects (brief 2.3) through its real pages: All projects, + New project and
// a project's page with ONE Save = one POST = one transaction (overnight decision),
// the exact spot kept staff-only with the public point derived by the database, field
// team changes audited, the goal tied to the project's indicators, the check-ins
// (several, of different types: tests/api/project-schedule.test.js has the rest), the
// stale-form lock, and the 301s of the removed screens.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() signs in an admin, a Website editor and a viewer with
// signedInCookie() (a session row written directly), makes two field workers to put on
// teams, reads the organization's "today" (staffToday()) and picks a school project
// type, the Malaita province and a live tag from the seed. Every test then drives the
// real pages: pageForm() is the full set of fields the project page posts, valid by
// default, and each test overrides only what it is about.
// Why it matters: the project page saves nine sections in one POST. If any part fails
// nothing may be written (all or nothing), the exact spot must never leave the staff
// side, and two people editing the same project must not overwrite each other.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();
const { signedInCookie, createUser } = await import('../helpers/auth.js');
const { staffToday } = await import('../../src/services/checkins.js');

const people = {};
let refs;
let today;

// A signed-in staff member plus their CSRF token, read from the session API.
async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}

const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

const daysFrom = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);

let seq = 0;
// Everything the project page posts, as a browser would send it. The *Sent markers
// ("teamSent", "indicatorsSent", "websiteSent") tell the server those sections were on
// the page, so an empty list means "none ticked" rather than "not shown".
function pageForm(overrides = {}) {
  seq += 1;
  return {
    name: `Wash stations ${process.pid}-${seq}`,
    summary: 'A water tank, toilet, shower and sink at a family’s own home.',
    projectTypeId: String(refs.school.id),
    focusAreaId: '',
    provinceId: String(refs.province.id),
    areaLabel: 'Auki area, Malaita',
    status: 'active',
    startDate: daysFrom(today, -30),
    endDate: '',
    exactLat: '-8.771234',
    exactLon: '160.704912',
    address: 'Behind the church, Auki',
    teamSent: '1',
    indicatorsSent: '1',
    websiteSent: '1',
    progressMode: 'ongoing',
    cardText: '',
    ...overrides,
  };
}

// Create a project through + New project and return its row.
async function createViaPage(who, overrides) {
  const res = await form(who, '/admin/projects', pageForm(overrides));
  assert.equal(res.status, 303, `created (got ${res.status}: ${res.text?.slice(0, 300)})`);
  const id = Number(/\/admin\/projects\/(\d+)$/.exec(res.headers.location)[1]);
  return db('projects').where({ id }).first();
}

// A new indicator (metric definition with a published first version), made directly so
// a test can tick it on a project.
async function metric(key, { aggregation = 'sum', unit = 'stations' } = {}) {
  const [m] = await db('metric_definitions').insert({ key, unit, value_type: 'integer', aggregation, period: 'all_time', is_public: false }).returning('id');
  const [v] = await db('metric_definition_versions').insert({ metric_definition_id: m.id, version_no: 1, label: `Label ${key}`, definition_text: '' }).returning('id');
  await db('metric_definitions').where({ id: m.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return m.id;
}

before(async () => {
  people.admin = await session(['admin']);
  people.editor = await session(['editor']);
  people.viewer = await session(['viewer']);
  people.field = await createUser({ roles: ['field'], displayName: 'John Kiko' });
  people.field2 = await createUser({ roles: ['field'], displayName: 'Mary Tega' });
  today = await staffToday();
  refs = {
    school: await db('project_types').where({ name: 'School / education' }).first(),
    province: await db('provinces').where({ name: 'Malaita' }).first(),
    tag: await db('project_tags').whereNull('retired_at').orderBy('id').first(),
  };
});

// + New project: one Save creates the project and everything ticked on the form in one
// transaction. Only admins may create projects (R23).
describe('+ New project', () => {
  test('one Save creates the project with its tags, a new tag, indicators, a new indicator, team, check-ins and goal', async () => {
    const m1 = await metric(`wash_${process.pid}_a`);
    const tagName = `Tag ${randomUUID().slice(0, 8)}`;
    const project = await createViaPage(people.admin, {
      tag: String(refs.tag.id),
      newTag: tagName,
      ind: [String(m1)],
      req: [String(m1)],
      'newIndLabel-1': `Trees planted ${process.pid}`,
      'newIndUnit-1': 'trees',
      team: [String(people.field.id)],
      progressMode: 'goal',
      goalMetricId: String(m1),
      goalTarget: '150',
      goalDate: daysFrom(today, 365),
      checkinsSent: '1',
      'ckAdd-1': '1',
      'ckName-1': 'Update every 2 weeks',
      'ckType-1': 'entry',
      'ckEvery-1': 'two_weeks',
      'ckStart-1': daysFrom(today, -30),
      // The blank row offered without JavaScript: no name, so it is not added.
      'ckName-2': '',
      'ckType-2': 'entry',
      'ckEvery-2': 'month',
      'ckStart-2': daysFrom(today, -30),
      // R21: a page loaded before the deploy posts the old Photos type: taken as an
      // Entry with at least one photo, named as an Entry.
      'ckAdd-3': '1',
      'ckName-3': '',
      'ckType-3': 'photos',
      'ckEvery-3': 'once',
      'ckStart-3': daysFrom(today, 20),
    });
    assert.equal(project.exact_lat, '-8.771234');
    assert.equal(project.exact_lon, '160.704912');
    assert.equal(project.public_lat, '-8.77', 'the public point is derived and rounded to 2 decimals');
    assert.equal(project.public_lon, '160.70');
    assert.equal(project.address, 'Behind the church, Auki');
    assert.equal(project.progress_mode, 'goal');
    assert.equal(Number(project.goal_metric_id), m1);
    assert.equal(Number(project.goal_target), 150);

    const tags = await db('project_tag_links as l').join('project_tags as t', 't.id', 'l.tag_id').where('l.project_id', project.id).pluck('t.name');
    assert.ok(tags.includes(refs.tag.name) && tags.includes(tagName), `both tags linked (${tags})`);
    const inds = await db('project_indicators').where({ project_id: project.id }).orderBy('sort_order').select('*');
    assert.equal(inds.length, 2);
    assert.equal(Number(inds[0].metric_definition_id), m1);
    assert.equal(inds[0].required, true);
    assert.equal(inds[0].sort_order, 10);
    const created = await db('metric_definitions').where({ id: inds[1].metric_definition_id }).first();
    assert.equal(created.unit, 'trees');
    assert.equal(created.aggregation, 'sum');
    const team = await db('project_assignments').where({ project_id: project.id }).pluck('user_id');
    assert.deepEqual(team.map(Number), [people.field.id]);
    const rules = await db('project_checkin_rules').where({ project_id: project.id, is_active: true }).orderBy('sort_order').select('*');
    assert.equal(rules.length, 2, 'the two check-ins the page added, not the blank row');
    assert.deepEqual(
      rules.map((r) => [r.name, r.entry_type, r.schedule, r.interval_count, r.photos_required, r.first_due_offset_days]),
      [
        ['Update every 2 weeks', 'visit', 'weekly', 2, 0, 0],
        ['One-time update', 'visit', 'once', 1, 1, 50],
      ],
    );
    const text = await db('project_versions').where({ id: project.published_version_id }).first();
    assert.match(text.summary, /water tank/);
    const audit = await db('audit_log').where({ action: 'project.create', entity_id: String(project.id) }).first('after');
    const json = JSON.stringify(audit.after);
    assert.ok(!json.includes('8.771234') && !json.includes('Behind the church'), 'the audit row holds no coordinates or address');
    assert.equal(audit.after.exactPoint, 'set');
  });

  // R23: a Website editor no longer opens Projects at all (403, before the page's own
  // "Only an admin can add a new indicator" check, which no role reaches now).
  test('a Website editor cannot add a project or a new indicator, and nothing is created', async () => {
    const before = await db('projects').count({ n: '*' }).first();
    const res = await form(people.editor, '/admin/projects', pageForm({ 'newIndLabel-1': 'Editors cannot', 'newIndUnit-1': 'things' }));
    assert.equal(res.status, 403);
    assert.equal(await db('metric_definition_versions').where({ label: 'Editors cannot' }).first('id'), undefined, 'no indicator added');
    const after = await db('projects').count({ n: '*' }).first();
    assert.equal(Number(after.n), Number(before.n));
  });

  test('a goal must count one of the ticked indicators', async () => {
    const m = await metric(`goal_${process.pid}_x`);
    const res = await form(people.admin, '/admin/projects', pageForm({ progressMode: 'goal', goalMetricId: String(m), goalTarget: '10' }));
    assert.equal(res.status, 422);
    assert.match(res.text, /Choose one of the indicators ticked in What workers report/);
  });

  test('a point outside the Solomon Islands is refused', async () => {
    const res = await form(people.admin, '/admin/projects', pageForm({ exactLat: '-20.5', exactLon: '150' }));
    assert.equal(res.status, 422);
    assert.match(res.text, /inside the Solomon Islands/);
  });
});

// An existing project's page: its sections, read-only view for viewers, team changes
// in the audit trail, the stale-form lock (409) and the all-or-nothing Save.
describe('a project’s page', () => {
  let project;
  before(async () => {
    project = await createViaPage(people.admin, { team: [String(people.field.id)] });
  });

  test('has the nine sections in order with their section list, no inline style or script', async () => {
    const res = await page(people.admin, `/admin/projects/${project.id}`).expect(200);
    const ids = [...res.text.matchAll(/<section class="card proj-sec" id="([a-z]+)"/g)].map((m) => m[1]);
    const expected = ['basics', 'location', 'team', 'indicators', 'progress', 'checkins', 'website'];
    assert.deepEqual(ids.slice(0, 7), expected);
    for (const id of [...expected, 'entries', 'stories']) assert.match(res.text, new RegExp(`href="#${id}"`), `the section list links #${id}`);
    assert.match(res.text, /id="entries"/);
    assert.match(res.text, /id="stories"/);
    assert.doesNotMatch(res.text, /\sstyle="/);
    assert.doesNotMatch(res.text, /<script>(?!\s*<\/script>)|<script(?![^>]*\b(src|type="application\/json")\b)[^>]*>/);
    assert.match(res.text, /John Kiko/);
    // Check-ins: the new project's one Monthly update, "+ Add a check-in" and the row
    // template the script copies.
    assert.match(res.text, /<input type="hidden" name="checkinsSent" value="1">/);
    assert.match(res.text, /name="ckName-1" type="text" maxlength="80" autocomplete="off" value="Monthly update"/);
    assert.match(res.text, /<option value="month" selected>Every month<\/option>/);
    assert.match(res.text, /<summary class="button">\+ Add a check-in<\/summary>/);
    assert.match(res.text, /<template data-ck-template>[\s\S]*name="ckName-__N__"[\s\S]*<\/template>/);
    assert.match(res.text, /What workers are asked now/);
  });

  test('a goal whose indicator was removed: the page says the goal still shows on the website', async () => {
    const m = await metric(`goal_${process.pid}_retired`);
    const p = await createViaPage(people.admin, { ind: [String(m)], progressMode: 'goal', goalMetricId: String(m), goalTarget: '40' });
    await db('metric_definitions').where({ id: m }).update({ retired_at: db.fn.now() });
    const res = await page(people.admin, `/admin/projects/${p.id}`).expect(200);
    const note = /<p class="notice notice--warning" data-goal-retired>([^<]+)<\/p>/.exec(res.text)?.[1] ?? '';
    assert.match(note, /The goal still shows here and on the website, counting the entries already approved/);
    assert.doesNotMatch(note, /Ongoing since/);
  });

  test('a viewer sees every control disabled and no Save', async () => {
    const res = await page(people.viewer, `/admin/projects/${project.id}`).expect(200);
    assert.match(res.text, /<fieldset class="proj-form__all" disabled>/);
    assert.doesNotMatch(res.text, /form="project-form" type="submit"/);
    // No toggles that still open (a disabled fieldset doesn't disable <summary>), and
    // the read-only note is under the header, not at the bottom (FA-10).
    assert.doesNotMatch(res.text, /\+ New tag|\+ Add team member|\+ Add a new indicator|\+ Add a check-in|data-ck-template/);
    // Check-ins read-only: the rows, without Remove.
    assert.match(res.text, /name="ckName-1"[^>]*value="Monthly update"/);
    assert.doesNotMatch(res.text, /name="ckRemove-/);
    const note = res.text.indexOf('You can look at this project but not change it.');
    assert.ok(note > 0 && note < res.text.indexOf('id="basics"'), 'the note comes before the first section');
    const own = await page(people.admin, `/admin/projects/${project.id}`).expect(200);
    assert.match(own.text, /\+ New tag/);
    assert.doesNotMatch(own.text, /<option value="\d+"[^>]*>([^<(]+) \(\1\)<\/option>/, 'no “Education (Education)” focus areas (F-22)');
    await form(people.viewer, `/admin/projects/${project.id}`, pageForm()).expect(403);
  });

  test('the team changes in one Save, each audited', async () => {
    const fresh = await db('projects').where({ id: project.id }).first();
    const body = pageForm({ name: fresh.name, team: [String(people.field2.id)], expectedUpdatedAt: fresh.updated_at.toISOString() });
    // A Save that redirects loads no Entries or Stories section (LC-14).
    const seen = [];
    const watch = (q) => seen.push(q.sql);
    db.on('query', watch);
    let res;
    try {
      res = await form(people.admin, `/admin/projects/${project.id}`, body);
    } finally {
      db.removeListener('query', watch);
    }
    assert.equal(res.status, 303, res.text?.slice(0, 300));
    assert.ok(!seen.some((q) => /from "?story_versions"? fv join users cu/.test(q)), 'the Stories section was not loaded');
    const team = await db('project_assignments').where({ project_id: project.id }).pluck('user_id');
    assert.deepEqual(team.map(Number), [people.field2.id]);
    const actions = await db('audit_log').where({ entity_type: 'project', entity_id: String(project.id) }).whereIn('action', ['project.assign', 'project.unassign']).pluck('action');
    assert.ok(actions.includes('project.assign') && actions.includes('project.unassign'));
  });

  test('a stale form is refused (409) and keeps what the person typed', async () => {
    const res = await form(people.admin, `/admin/projects/${project.id}`, pageForm({ name: 'Typed but stale', expectedUpdatedAt: '2001-01-01T00:00:00.000Z' }));
    assert.equal(res.status, 409);
    assert.match(res.text, /Someone else saved this project/);
    assert.match(res.text, /value="Typed but stale"/);
  });

  test('all or nothing: Featured without card text refuses the whole Save', async () => {
    const before = await db('projects').where({ id: project.id }).first();
    const teamBefore = await db('project_assignments').where({ project_id: project.id }).pluck('user_id');
    const res = await form(
      people.admin,
      `/admin/projects/${project.id}`,
      pageForm({ name: 'Renamed but refused', team: [], featured: '1', cardText: '', expectedUpdatedAt: before.updated_at.toISOString() }),
    );
    assert.equal(res.status, 422);
    const after = await db('projects').where({ id: project.id }).first();
    assert.equal(after.name, before.name);
    assert.deepEqual(await db('project_assignments').where({ project_id: project.id }).pluck('user_id'), teamBefore);
  });

  test('a failure inside the transaction rolls every section back', async () => {
    const before = await db('projects').where({ id: project.id }).first();
    const m = await metric(`rollback_${process.pid}`);
    const teamBefore = await db('project_assignments').where({ project_id: project.id }).pluck('user_id');
    // Featured needs a public point; with the exact spot cleared and none stored, the
    // pin step fails after the name, team and indicators were already written.
    await db('projects').where({ id: project.id }).update({ exact_lat: null, exact_lon: null, public_lat: null, public_lon: null });
    const fresh = await db('projects').where({ id: project.id }).first();
    const res = await form(
      people.admin,
      `/admin/projects/${project.id}`,
      pageForm({ name: 'Should not stick', exactLat: '', exactLon: '', team: [String(people.field.id)], ind: [String(m)], featured: '1', cardText: 'One sentence.', expectedUpdatedAt: fresh.updated_at.toISOString() }),
    );
    assert.equal(res.status, 422, res.text?.slice(0, 200));
    assert.match(res.text, /Place the project on the map in Location first/);
    const after = await db('projects').where({ id: project.id }).first();
    assert.equal(after.name, before.name);
    assert.deepEqual(await db('project_assignments').where({ project_id: project.id }).pluck('user_id'), teamBefore);
    assert.equal(await db('project_indicators').where({ project_id: project.id, metric_definition_id: m }).first(), undefined);
    await db('projects').where({ id: project.id }).update({ exact_lat: before.exact_lat, exact_lon: before.exact_lon });
  });

  test('the exact spot and address stay off the public site', async () => {
    const p = await db('projects').where({ id: project.id }).first();
    await db('projects').where({ id: project.id }).update({ is_published: true });
    // 200, not "200 or 404": an error page holds no project text, so a 404 would let the
    // check below pass without looking at the project page at all.
    const pub = await request.get(`/projects/${p.slug}`);
    assert.equal(pub.status, 200);
    assert.doesNotMatch(pub.text, /771234|704912|Behind the church/);
    const pins = await request.get('/api/public/map-pins').expect(200);
    assert.doesNotMatch(JSON.stringify(pins.body), /771234|704912|Behind the church/);
  });
});

// The All projects list: what staff see at a glance (tags, team, progress, whether it
// is on the website).
describe('All projects', () => {
  test('lists tags, team initials with hidden names, progress and website state', async () => {
    const m = await metric(`list_${process.pid}`);
    const project = await createViaPage(people.admin, { ind: [String(m)], team: [String(people.field.id)], progressMode: 'goal', goalMetricId: String(m), goalTarget: '150', isPublished: '1' });
    const reportId = randomUUID();
    await db('field_reports').insert({
      id: reportId, project_id: project.id, entry_type: 'visit', submitted_by: people.field.id, device_created_at: new Date(), visit_date: today,
      gps_status: 'skipped', status: 'approved', reviewed_by: people.admin.id, reviewed_at: new Date(), client_app_version: 'test',
    });
    await db('field_metric_values').insert({ report_id: reportId, metric_definition_id: m, value: 105 });
    const res = await page(people.admin, `/admin/projects?q=${encodeURIComponent(project.name)}`).expect(200);
    assert.match(res.text, /JK<\/span>/);
    assert.match(res.text, /John Kiko/);
    assert.match(res.text, /105 \/ 150/);
    assert.match(res.text, />Showing</);
    assert.match(res.text, new RegExp(`data-row-link="/admin/projects/${project.id}"`));
    const all = await page(people.admin, '/admin/projects').expect(200);
    assert.match(all.text, /Ongoing since \d{4}/);
    // The sprite's plus, never a typed one (F-22).
    assert.match(all.text, /<a class="button button--primary" href="\/admin\/projects\/new"><svg class="button__icon" aria-hidden="true" focusable="false"><use href="#i-plus"><\/use><\/svg>New project<\/a>/);
    assert.doesNotMatch(all.text, /\+ New project/);
    assert.match(all.text, /Tags &amp; indicators/);
    const viewer = await page(people.viewer, '/admin/projects').expect(200);
    assert.doesNotMatch(viewer.text, /href="\/admin\/projects\/new"/);
  });
});

// Screens removed in the redesign answer 301 to their new place, so bookmarks and links
// in old emails still work.
describe('old addresses (brief 2.13)', () => {
  test('answer 301 with the new place', async () => {
    const [p] = await db('projects').orderBy('id').limit(1).select('id');
    const cases = [
      ['/admin/projects/plans', '/admin/projects'],
      ['/admin/projects/progress', '/admin/projects'],
      ['/admin/projects/templates', '/admin/projects'],
      ['/admin/projects/templates/rules/3', '/admin/projects'],
      ['/admin/projects/checkins', '/admin/projects'],
      [`/admin/projects/${p.id}/text`, `/admin/projects/${p.id}#basics`],
      [`/admin/projects/${p.id}/plan`, `/admin/projects/${p.id}#checkins`],
      [`/admin/projects/${p.id}/plan/rules/new`, `/admin/projects/${p.id}#checkins`],
      [`/admin/projects/${p.id}/team`, `/admin/projects/${p.id}#team`],
      [`/admin/projects/${p.id}/progress`, `/admin/projects/${p.id}#progress`],
      ['/admin/map', '/admin/website?page=projects'],
    ];
    for (const [from, to] of cases) {
      const res = await page(people.admin, from);
      assert.equal(res.status, 301, `${from} → 301`);
      assert.equal(res.headers.location, to, from);
    }
    const visitor = await request.get('/admin/projects/plans');
    assert.notEqual(visitor.status, 301, 'visitors are sent to sign in, not redirected');
  });
});

// The Website section: the cover picture is chosen from the project's approved photos
// and published at once, with framing (DECISIONS §62) saved on the picture.
describe('the Website section', () => {
  test('the cover is chosen from the project’s approved photos, published at once, with its framing', async () => {
    const project = await createViaPage(people.admin);
    const reportId = randomUUID();
    await db('field_reports').insert({
      id: reportId, project_id: project.id, entry_type: 'visit', submitted_by: people.field.id, device_created_at: new Date(), visit_date: today,
      gps_status: 'skipped', status: 'approved', reviewed_by: people.admin.id, reviewed_at: new Date(), client_app_version: 'test',
    });
    const [photo] = await db('media')
      .insert({ kind: 'field_photo', mime_type: 'image/jpeg', width: 800, height: 600, byte_size: 100, sha256: randomUUID().replaceAll('-', '').padEnd(64, '0'), people_in_photo: 'none', review_status: 'approved', alt_text: 'A new wash station', report_id: reportId, uploaded_by: people.field.id })
      .returning('id');
    const [hidden] = await db('media')
      .insert({ kind: 'field_photo', mime_type: 'image/jpeg', width: 800, height: 600, byte_size: 100, sha256: randomUUID().replaceAll('-', '').padEnd(64, '1'), people_in_photo: 'unknown', review_status: 'pending', report_id: reportId, uploaded_by: people.field.id })
      .returning('id');

    const page1 = await page(people.admin, `/admin/projects/${project.id}`).expect(200);
    assert.match(page1.text, new RegExp(`name="coverMediaId" value="${photo.id}"`), 'an approved, usable photo is offered');
    assert.doesNotMatch(page1.text, new RegExp(`value="${hidden.id}"`), 'a photo waiting for review is not');

    let fresh = await db('projects').where({ id: project.id }).first();
    const refused = await form(people.admin, `/admin/projects/${project.id}`, pageForm({ name: fresh.name, coverMediaId: hidden.id, expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(refused.status, 422);
    assert.match(refused.text, /can’t be shown on the website/);

    const saved = await form(people.admin, `/admin/projects/${project.id}`, pageForm({ name: fresh.name, coverMediaId: photo.id, expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(saved.status, 303);
    fresh = await db('projects').where({ id: project.id }).first();
    const live = await db('project_versions').where({ id: fresh.published_version_id }).first();
    assert.equal(live.cover_media_id, photo.id, 'published straight away');

    const page2 = await page(people.admin, `/admin/projects/${project.id}`).expect(200);
    assert.match(page2.text, /data-media-framing data-cover-framing/);
    const framed = await form(people.admin, `/admin/projects/${project.id}`, pageForm({ name: fresh.name, coverMediaId: photo.id, coverFramingSent: '1', coverFocalX: '30', coverFocalY: '70', expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(framed.status, 303);
    const m = await db('media').where({ id: photo.id }).first('focal_x', 'focal_y');
    assert.deepEqual([m.focal_x, m.focal_y], [30, 70]);
    assert.ok(await db('audit_log').where({ action: 'media.update', entity_id: photo.id }).first(), 'the framing change is audited');
  });

  // Julian (2026-12-02): framing like the Website editor's, for a picture just chosen
  // too. The page's script points coverFramingFor at the chosen picture; the framing is
  // saved onto that picture in the same Save, and never onto another.
  test('a newly chosen cover is framed in the same Save; framing drawn for another picture is left alone', async () => {
    const project = await createViaPage(people.admin);
    const reportId = randomUUID();
    await db('field_reports').insert({
      id: reportId, project_id: project.id, entry_type: 'visit', submitted_by: people.field.id, device_created_at: new Date(), visit_date: today,
      gps_status: 'skipped', status: 'approved', reviewed_by: people.admin.id, reviewed_at: new Date(), client_app_version: 'test',
    });
    const photo = async (n, focal = {}) =>
      (await db('media')
        .insert({ kind: 'field_photo', mime_type: 'image/jpeg', width: 800, height: 600, byte_size: 100, sha256: randomUUID().replaceAll('-', '').padEnd(64, String(n)), people_in_photo: 'none', review_status: 'approved', alt_text: `Photo ${n}`, report_id: reportId, uploaded_by: people.field.id, ...focal })
        .returning('id'))[0].id;
    const first = await photo(2);
    const second = await photo(3, { focal_x: 60, focal_y: 40 });

    // No cover yet: the framing is drawn hidden (its fields name no picture, so the
    // server frames nothing); each choice carries its picture and its own framing for
    // the script. Not a disabled fieldset: that means a read-only page to the script.
    const before = (await page(people.admin, `/admin/projects/${project.id}`).expect(200)).text;
    assert.match(before, /id="proj-framing" data-media-framing data-cover-framing="" data-shapes="cover" data-src=""[^>]* hidden>/);
    assert.match(before, /name="coverFramingFor" value=""/);
    assert.doesNotMatch(before.slice(before.indexOf('id="project-form"')), /<fieldset[^>]* disabled/, 'an editor’s page has no disabled fieldset');
    assert.match(before, new RegExp(`value="${second}" data-cover-radio data-src="/media/${second}\\?size=thumb" data-focal-x="60" data-focal-y="40"`));

    let fresh = await db('projects').where({ id: project.id }).first();
    const chosen = await form(people.admin, `/admin/projects/${project.id}`, pageForm({ name: fresh.name, coverMediaId: first, coverFramingSent: '1', coverFramingFor: first, coverFocalX: '20', coverFocalY: '80', expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(chosen.status, 303);
    fresh = await db('projects').where({ id: project.id }).first();
    assert.equal((await db('project_versions').where({ id: fresh.published_version_id }).first()).cover_media_id, first, 'the new cover is live');
    assert.deepEqual(Object.values(await db('media').where({ id: first }).first('focal_x', 'focal_y')), [20, 80], 'and framed in the same Save');
    const after = (await page(people.admin, `/admin/projects/${project.id}`).expect(200)).text;
    assert.match(after, new RegExp(`data-cover-framing="${first}" data-shapes="cover" data-src="/media/${first}\\?size=thumb"`));
    assert.match(after, /id="proj-focal-x"[^>]*value="20"/);

    // A different cover, with framing the page drew for the old one: the new cover is
    // chosen, its own framing kept.
    const stale = await form(people.admin, `/admin/projects/${project.id}`, pageForm({ name: fresh.name, coverMediaId: second, coverFramingSent: '1', coverFramingFor: first, coverFocalX: '5', coverFocalY: '5', expectedUpdatedAt: fresh.updated_at.toISOString() }));
    assert.equal(stale.status, 303);
    assert.deepEqual(Object.values(await db('media').where({ id: second }).first('focal_x', 'focal_y')), [60, 40]);
    assert.deepEqual(Object.values(await db('media').where({ id: first }).first('focal_x', 'focal_y')), [20, 80]);

    // "Use the usual framing" clears the picture's own.
    fresh = await db('projects').where({ id: project.id }).first();
    await form(people.admin, `/admin/projects/${project.id}`, pageForm({ name: fresh.name, coverMediaId: second, coverFramingSent: '1', coverFramingFor: second, coverFramingUsual: '1', coverFocalX: '60', coverFocalY: '40', expectedUpdatedAt: fresh.updated_at.toISOString() })).expect(303);
    assert.deepEqual(Object.values(await db('media').where({ id: second }).first('focal_x', 'focal_y')), [null, null]);
  });
});

// Verification fixes (lane C, 2026-12-02): the cover's framing is saved only when the
// person changed it, a refused Save keeps a cover chosen through "upload one", a cover
// radio group that posts nothing keeps the cover, and framing numbers out of range are
// refused in the app's own words.
describe('the Website section after the release check', () => {
  let project;
  let cover;
  let upload;
  const ids = {};

  before(async () => {
    project = await createViaPage(people.admin);
    const reportId = randomUUID();
    await db('field_reports').insert({
      id: reportId, project_id: project.id, entry_type: 'visit', submitted_by: people.field.id, device_created_at: new Date(), visit_date: today,
      gps_status: 'skipped', status: 'approved', reviewed_by: people.admin.id, reviewed_at: new Date(), client_app_version: 'test',
    });
    const media = async (row) =>
      (await db('media')
        .insert({ mime_type: 'image/jpeg', width: 800, height: 600, byte_size: 100, sha256: randomUUID().replaceAll('-', '').padEnd(64, 'a'), people_in_photo: 'none', review_status: 'approved', ...row })
        .returning('id'))[0].id;
    cover = await media({ kind: 'field_photo', alt_text: 'The wash station', report_id: reportId, uploaded_by: people.field.id });
    // A library picture, as "upload one" (the media picker) gives: not one of the project's photos.
    upload = await media({ kind: 'site_image', alt_text: 'A picture uploaded for the cover' });
    ids.unusable = await media({ kind: 'site_image', alt_text: 'Not reviewed yet', review_status: 'pending' });
    const fresh = await db('projects').where({ id: project.id }).first();
    await form(people.admin, `/admin/projects/${project.id}`, pageForm({ name: fresh.name, coverMediaId: cover, expectedUpdatedAt: fresh.updated_at.toISOString() })).expect(303);
  });

  const fresh = () => db('projects').where({ id: project.id }).first();
  const liveCover = async () => (await db('project_versions').where({ id: (await fresh()).published_version_id }).first()).cover_media_id;
  const focal = async (id) => Object.values(await db('media').where({ id }).first('focal_x', 'focal_y'));
  const save = async (fields) => {
    const p = await fresh();
    return form(people.admin, `/admin/projects/${project.id}`, pageForm({ name: p.name, expectedUpdatedAt: p.updated_at.toISOString(), ...fields }));
  };
  // The framing fields as the page posts them for the saved cover.
  const framingFields = (x, y, wasX, wasY) => ({ coverMediaId: cover, coverFramingSent: '1', coverFramingFor: cover, coverFocalX: x, coverFocalY: y, coverFocalXWas: wasX, coverFocalYWas: wasY });

  test('the page carries the framing as drawn, beside the numbers', async () => {
    await db('media').where({ id: cover }).update({ focal_x: 25, focal_y: 75 });
    const html = (await page(people.admin, `/admin/projects/${project.id}`).expect(200)).text;
    assert.match(html, /name="coverFocalXWas" value="25" data-focal-was="x"/);
    assert.match(html, /name="coverFocalYWas" value="75" data-focal-was="y"/);
    await db('media').where({ id: cover }).update({ focal_x: null, focal_y: null });
  });

  test('a Save that leaves the framing alone keeps framing set elsewhere since the page was opened', async () => {
    // The page was opened with the usual framing; someone frames the cover elsewhere.
    await db('media').where({ id: cover }).update({ focal_x: 15, focal_y: 85 });
    const res = await save({ summary: 'Only the summary changed.', ...framingFields('', '', '', '') });
    assert.equal(res.status, 303, res.text?.slice(0, 300));
    assert.deepEqual(await focal(cover), [15, 85], 'the framing set elsewhere is kept');
    assert.equal(await db('audit_log').where({ action: 'media.update', entity_id: cover }).whereRaw("reason = 'Framing set on a project page'").first('id'), undefined, 'nothing recorded as this person’s framing');
  });

  test('a Save that changes the framing over a framing set elsewhere is refused as stale; nothing is saved', async () => {
    const before = await fresh();
    // Drawn as 15/85 … but someone set 40/40 meanwhile.
    await db('media').where({ id: cover }).update({ focal_x: 40, focal_y: 40 });
    const res = await save({ summary: 'Should not stick.', ...framingFields('30', '70', '15', '85') });
    assert.equal(res.status, 409);
    // Nobody saved this project: the headline says what changed.
    assert.match(res.text, /<p>Someone else changed the cover picture’s framing while you were working. Your changes are below and were not saved. Reload to see it.<\/p>/);
    assert.doesNotMatch(res.text, /Someone else saved this project/);
    assert.match(res.text, /id="proj-framing-error">Someone else changed this picture’s framing while you were working. Reload the page to see it.</);
    assert.deepEqual(await focal(cover), [40, 40]);
    assert.equal((await fresh()).updated_at.getTime(), before.updated_at.getTime(), 'nothing else saved either');
    // Typed and drawn framing stay on the page for the person to see.
    assert.match(res.text, /id="proj-focal-x"[^>]*value="30"/);
    assert.match(res.text, /name="coverFocalXWas" value="15"/);
  });

  test('a changed framing over the framing the page drew is saved', async () => {
    const res = await save(framingFields('30', '70', '40', '40'));
    assert.equal(res.status, 303);
    assert.deepEqual(await focal(cover), [30, 70]);
    // Back to the usual framing, drawn as 30/70.
    assert.equal((await save(framingFields('', '', '30', '70'))).status, 303);
    assert.deepEqual(await focal(cover), [null, null]);
  });

  test('framing numbers out of range, fractions and words are refused in plain words', async () => {
    for (const bad of ['150', '-5', '12.5', 'abc', '1e9']) {
      const res = await save(framingFields(bad, '50', '', ''));
      assert.equal(res.status, 422, bad);
      assert.match(res.text, /<p class="field__error" id="proj-framing-error">Use a whole number from 0 to 100.<\/p>/, bad);
      assert.doesNotMatch(res.text, /Too big|Too small|expected number|Invalid input/, bad);
      // The summary links to the box itself.
      assert.match(res.text, /<a href="#proj-focal-x">Use a whole number from 0 to 100.<\/a>/, bad);
    }
    const y = await save({ ...framingFields('50', '101', '', '') });
    assert.match(y.text, /<a href="#proj-focal-y">Use a whole number from 0 to 100.<\/a>/);
    assert.deepEqual(await focal(cover), [null, null]);
  });

  test('after a refused Save, a cover chosen through "upload one" is still offered and chosen, with its framing', async () => {
    const res = await save({ coverMediaId: upload, coverFramingSent: '1', coverFramingFor: upload, coverFocalX: '150', coverFocalY: '20', coverFocalXWas: '', coverFocalYWas: '' });
    assert.equal(res.status, 422);
    assert.match(res.text, new RegExp(`<input type="radio" name="coverMediaId" value="${upload}" checked data-cover-radio`), 'the uploaded picture is offered, checked');
    assert.match(res.text, /<input type="radio" name="coverMediaId" value="" data-cover-radio>/, '“No cover” is there, not checked');
    assert.match(res.text, new RegExp(`data-cover-framing="${upload}"`), 'the framing is the uploaded picture’s');
    assert.match(res.text, new RegExp(`name="coverFramingFor" value="${upload}"`));
    assert.equal(await liveCover(), cover, 'nothing saved');
    // Fixed and saved again: the uploaded picture is the cover, framed.
    const ok = await save({ coverMediaId: upload, coverFramingSent: '1', coverFramingFor: upload, coverFocalX: '60', coverFocalY: '20', coverFocalXWas: '', coverFocalYWas: '' });
    assert.equal(ok.status, 303);
    assert.equal(await liveCover(), upload);
    assert.deepEqual(await focal(upload), [60, 20]);
    // Back to the project's photo for the tests after this one.
    assert.equal((await save({ coverMediaId: cover })).status, 303);
  });

  test('a refused Save with a picture the website can’t show offers the saved cover again', async () => {
    const res = await save({ coverMediaId: ids.unusable });
    assert.equal(res.status, 422);
    assert.match(res.text, /can’t be shown on the website/);
    assert.doesNotMatch(res.text, new RegExp(`value="${ids.unusable}"`));
    assert.match(res.text, new RegExp(`<input type="radio" name="coverMediaId" value="${cover}" checked data-cover-radio`), 'the saved cover is chosen: what the next Save keeps');
  });

  // Second review (2026-12-02): after a refused Save the page must draw the cover it
  // chose with that picture's own framing, so posting the page back as drawn changes
  // nothing. These post back exactly what the re-drawn page shows.
  const framingOnPage = (html) => {
    const get = (re) => re.exec(html)?.[1];
    return {
      coverMediaId: get(/<input type="radio" name="coverMediaId" value="([^"]*)" checked data-cover-radio/),
      coverFramingSent: '1',
      coverFramingFor: get(/name="coverFramingFor" value="([^"]*)"/),
      coverFocalX: get(/id="proj-focal-x"[^>]*value="([^"]*)"/),
      coverFocalY: get(/id="proj-focal-y"[^>]*value="([^"]*)"/),
      coverFocalXWas: get(/name="coverFocalXWas" value="([^"]*)"/),
      coverFocalYWas: get(/name="coverFocalYWas" value="([^"]*)"/),
    };
  };
  const framingAudits = async () => Number((await db('audit_log').where({ action: 'media.update', entity_id: cover }).count({ n: '*' }).first()).n);

  test('a picture the website can’t show, framed and refused: the saved cover comes back with its own framing', async () => {
    for (const [x, y] of [[30, 40], [null, null]]) {
      await db('media').where({ id: cover }).update({ focal_x: x, focal_y: y });
      const audits = await framingAudits();
      const refused = await save({ coverMediaId: ids.unusable, coverFramingSent: '1', coverFramingFor: ids.unusable, coverFocalX: '70', coverFocalY: '70', coverFocalXWas: '', coverFocalYWas: '' });
      assert.equal(refused.status, 422);
      const drawn = framingOnPage(refused.text);
      const shown = (v) => (v == null ? '' : String(v));
      assert.deepEqual(drawn, {
        coverMediaId: cover,
        coverFramingSent: '1',
        coverFramingFor: cover,
        coverFocalX: shown(x),
        coverFocalY: shown(y),
        coverFocalXWas: shown(x),
        coverFocalYWas: shown(y),
      }, 'the saved cover, with its own framing (not the refused picture’s 70/70)');
      // Saved again as drawn: the cover's framing is not touched.
      const again = await save(drawn);
      assert.equal(again.status, 303, again.text?.slice(0, 300));
      assert.deepEqual(await focal(cover), [x, y]);
      assert.equal(await framingAudits(), audits, 'nothing recorded as this person’s framing');
    }
  });

  test('a refused Save whose cover radio group posted nothing: the next Save leaves the cover’s framing alone', async () => {
    await db('media').where({ id: cover }).update({ focal_x: 30, focal_y: 70 });
    const audits = await framingAudits();
    // No radio checked (the page's script turns the framing fields off then), and the
    // Save refused for something else.
    const refused = await save({ name: '' });
    assert.equal(refused.status, 422);
    const drawn = framingOnPage(refused.text);
    assert.deepEqual(drawn, { coverMediaId: cover, coverFramingSent: '1', coverFramingFor: cover, coverFocalX: '30', coverFocalY: '70', coverFocalXWas: '30', coverFocalYWas: '70' });
    const again = await save(drawn);
    assert.equal(again.status, 303, again.text?.slice(0, 300));
    assert.deepEqual(await focal(cover), [30, 70], 'not reset to the usual framing');
    assert.equal(await framingAudits(), audits);
    await db('media').where({ id: cover }).update({ focal_x: null, focal_y: null });
  });

  test('a cover radio group that posts nothing keeps the cover; only “No cover” clears it', async () => {
    // Every other field as the page posts it, but no radio checked.
    const kept = await save({ summary: 'A Save with no cover radio checked.' });
    assert.equal(kept.status, 303);
    assert.equal(await liveCover(), cover, 'the cover stays');
    // The same after a refused Save: the page shows the saved cover chosen.
    const refused = await save({ name: '' });
    assert.equal(refused.status, 422);
    assert.match(refused.text, new RegExp(`<input type="radio" name="coverMediaId" value="${cover}" checked data-cover-radio`));
    // "No cover" posts an empty value: the cover is cleared.
    const cleared = await save({ coverMediaId: '' });
    assert.equal(cleared.status, 303);
    assert.equal(await liveCover(), null);
    const html = (await page(people.admin, `/admin/projects/${project.id}`).expect(200)).text;
    assert.match(html, /<input type="radio" name="coverMediaId" value="" checked data-cover-radio>/);
  });
});
