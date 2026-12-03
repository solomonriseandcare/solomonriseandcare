// Staff-only data never reaches the public website (brief house rules, 2.3.2; DECISIONS
// "Project progress: a goal or ongoing" and the privacy rows): a project's exact point
// and address, an entry's GPS, a photo's GPS and the name a field story is about stay
// in the admin and the field app. This guard catches a leak from any change:
//   1. no database view reads those columns (the public site reads only views or
//      checked tables), and the public routes and views never name them;
//   2. every public page (as a visitor, and as staff with ?preview=1 and ?edit=1), both
//      public APIs and Home's #pins-data carry none of the sentinel values planted on a
//      featured demo project;
//   3. the public APIs keep their documented key sets (no progress or location field
//      sneaks in) and pins keep the 2-decimal public point;
//   4. public pages' CSP names no third-party host (map tiles are for /admin and
//      /field/ only);
//   5. a field story shows its title and body, never its about_name;
//   6. the staff-only "Where does this number come from?" links under public figures
//      lead to admin pages that answer (they catch a moved Numbers or entry page).
//
// Set-up: createTestApp with the demo seed. before() plants "sentinel" values (an
// exact point, a street address, an entry's GPS fix and a story subject's name) on a
// project that is a stop on the Home tour, so it appears in every public place. The
// crawler from the end-to-end helpers (tests/e2e/helpers/site-pages.js) then lists
// every public route and follows links to find every public page. The tests search
// each response for the sentinels' text, so any future change that prints one of
// them, however it gets there, fails here. Why sentinels: a value like "9.4372" is
// the exact point's own digits; the public point is rounded to 2 decimals (-9.44), so
// the sentinel can only appear if the exact value leaked.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';
import { discoverPages, publicRoutes } from '../e2e/helpers/site-pages.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const { ROOT_DIR } = await import('../../src/config.js');

// Values nothing else on the site could print: a point near Honiara to 6 decimals, its
// address, an entry's GPS fix, and a story subject's own name.
const EXACT = { lat: -9.437219, lon: 159.958341 };
const ENTRY_GPS = { lat: -9.436611, lon: 159.957733 };
const ADDRESS = 'Sentinel Lane 42, Kola Ridge';
const ABOUT_NAME = 'Zebedee Sentinel';
const SENTINELS = ['9.4372', '159.9583', '9.4366', '159.9577', 'Sentinel Lane', 'Zebedee'];

// The staff-only columns, by table. Views and public code must never read them.
const STAFF_ONLY_COLUMNS = {
  projects: ['exact_lat', 'exact_lon', 'address'],
  field_reports: ['gps_lat', 'gps_lon', 'gps_accuracy_m', 'about_name'],
  media: ['gps_lat', 'gps_lon'],
};

const get = (p, cookie) => {
  const r = request.get(p);
  if (cookie) r.set('Cookie', cookie);
  return r;
};
const isHtml = (res) => /text\/html/.test(res.headers['content-type'] ?? '');
const leaks = (body) => SENTINELS.filter((s) => body.includes(s));

const ctx = {};

before(async () => {
  // A published project that is a stop on the tour, so its pin, card, page and
  // Our impact card all render.
  const project = await db('projects as p')
    .join('map_pins as mp', 'mp.project_id', 'p.id')
    .where({ 'p.is_published': true, 'mp.status': 'published' })
    .whereNull('mp.deleted_at')
    .orderBy('mp.tour_order')
    .first('p.id', 'p.slug');
  assert.ok(project, 'the demo data has a published project on the tour');
  ctx.project = project;
  await db('projects').where({ id: project.id }).update({ exact_lat: EXACT.lat, exact_lon: EXACT.lon, address: ADDRESS });

  const users = await db('users')
    .insert([
      { email: `guard-field-${randomUUID()}@example.org`, status: 'invited' },
      { email: `guard-reviewer-${randomUUID()}@example.org`, status: 'invited' },
    ])
    .returning('id');
  ctx.fieldUser = users[0].id;
  ctx.reviewer = users[1].id;

  // An approved entry with a GPS fix, and a usable photo carrying the same fix.
  const entryId = randomUUID();
  await db('field_reports').insert({
    id: entryId,
    project_id: project.id,
    entry_type: 'visit',
    submitted_by: ctx.fieldUser,
    device_created_at: new Date(),
    visit_date: '2026-03-10',
    gps_status: 'captured',
    gps_lat: ENTRY_GPS.lat,
    gps_lon: ENTRY_GPS.lon,
    gps_accuracy_m: 4.2,
    status: 'approved',
    reviewed_by: ctx.reviewer,
    reviewed_at: new Date(),
    client_app_version: 'test',
  });
  const usable = await db('v_media_public_usable as u').join('media as m', 'm.id', 'u.media_id').where('m.kind', 'field_photo').first('m.id');
  if (usable) await db('media').where({ id: usable.id }).update({ gps_lat: ENTRY_GPS.lat, gps_lon: ENTRY_GPS.lon });
  // Every other approved entry of the project carries the fix too.
  await db('field_reports')
    .where({ project_id: project.id, status: 'approved' })
    .whereNot('id', entryId)
    .update({ gps_status: 'captured', gps_lat: ENTRY_GPS.lat, gps_lon: ENTRY_GPS.lon });

  // A field story about a named person, published with a consent that does not allow
  // the name.
  const storyEntry = randomUUID();
  await db('field_reports').insert({
    id: storyEntry,
    project_id: project.id,
    entry_type: 'story',
    submitted_by: ctx.fieldUser,
    device_created_at: new Date(),
    visit_date: '2026-03-11',
    note: 'A story from the field.',
    about_name: ABOUT_NAME,
    gps_status: 'skipped',
    status: 'approved',
    reviewed_by: ctx.reviewer,
    reviewed_at: new Date(),
    client_app_version: 'test',
  });
  const [consent] = await db('consent_records')
    .insert({
      consenter_name: 'Guard consenter',
      relationship: 'self',
      subject_kind: 'adult',
      allows_photo: true,
      allows_story: true,
      allows_name: false,
      method: 'verbal_recorded_by_staff',
      obtained_by: ctx.fieldUser,
      obtained_at: new Date(),
      report_id: storyEntry,
    })
    .returning('id');
  const [story] = await db('stories')
    .insert({ project_id: project.id, report_id: storyEntry, consent_record_id: consent.id, status: 'published', published_at: new Date() })
    .returning('id');
  const [version] = await db('story_versions').insert({ story_id: story.id, version_no: 1, title: 'Guard story title', body: 'Guard story body.' }).returning('id');
  await db('stories').where({ id: story.id }).update({ published_version_id: version.id, draft_version_id: version.id });
  ctx.story = { id: story.id, consentId: consent.id };

  ctx.routes = await publicRoutes(ROOT_DIR);
  const found = await discoverPages({
    routes: ctx.routes,
    samples: {
      '/invite/:token': ['/invite/this-link-does-not-exist'],
      '/get-involved/universities/my/:token': ['/get-involved/universities/my/this-link-does-not-exist'],
      '/unsubscribe/:token': ['/unsubscribe/this-link-does-not-exist'],
      '/our-work/:pillar': ['/our-work/education', '/our-work/basic-needs', '/our-work/job-creation'],
      '/our-businesses/:slug': (await db('business_profiles').where({ is_published: true }).orderBy('id').pluck('slug')).slice(0, 1).map((s) => `/our-businesses/${s}`),
    },
    get: async (p) => {
      const res = await get(p);
      return { status: res.status, html: isHtml(res) && res.status === 200 ? res.text : null };
    },
  });
  ctx.pages = found.pages;
  assert.ok(ctx.pages.some((p) => p.path === `/projects/${project.slug}`), 'the sentinel project’s page is crawled');
});

// Layer 1, the database: if no view reads these columns, no public query built on
// the views can print them.
test('no database view reads an exact point, an address, GPS or a story’s about_name', async () => {
  // Read from pg_depend, not information_schema.view_column_usage: that view lists only
  // columns of tables the current role owns, and the app's role (srca_app) owns none,
  // so it would always answer "nothing" and the check would pass whatever the views read.
  const { rows } = await db.raw(
    `select distinct v.relname as view_name, t.relname as table_name, a.attname as column_name
       from pg_depend d
       join pg_rewrite rw on rw.oid = d.objid
       join pg_class v on v.oid = rw.ev_class
       join pg_namespace n on n.oid = v.relnamespace
       join pg_class t on t.oid = d.refobjid
       join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
      where d.classid = 'pg_rewrite'::regclass
        and d.refclassid = 'pg_class'::regclass
        and v.relkind in ('v', 'm')
        and n.nspname = 'public'
        and v.oid <> t.oid
        and t.relname = any(?)`,
    [Object.keys(STAFF_ONLY_COLUMNS)],
  );
  // The catalog is really read: the goal view reads the project's goal and status.
  const reads = new Set(rows.map((r) => `${r.view_name}:${r.table_name}.${r.column_name}`));
  for (const known of ['v_project_goal_progress:projects.goal_target', 'v_project_goal_progress:projects.is_published', 'v_media_public_usable:media.kind']) {
    assert.ok(reads.has(known), `the dependency query sees ${known}`);
  }
  const bad = rows.filter((r) => STAFF_ONLY_COLUMNS[r.table_name].includes(r.column_name)).map((r) => `${r.view_name} reads ${r.table_name}.${r.column_name}`);
  assert.deepEqual(bad, []);
});

// Layer 1, the code: a text scan of the public routes and views (comments removed)
// for the column names, so a raw query in a public route is caught too.
test('the public routes and views never name a staff-only column', async () => {
  const files = [path.join(ROOT_DIR, 'src/routes/public.js'), path.join(ROOT_DIR, 'src/routes/api/public.js')];
  for (const f of await readdir(path.join(ROOT_DIR, 'src/routes/site'))) if (f.endsWith('.js')) files.push(path.join(ROOT_DIR, 'src/routes/site', f));
  for (const dir of ['src/views/public', 'src/views/partials/public']) {
    for (const f of await readdir(path.join(ROOT_DIR, dir), { recursive: true })) if (f.endsWith('.ejs')) files.push(path.join(ROOT_DIR, dir, f));
  }
  // Comments may explain the rule; code may not break it. The address column is named
  // as a property or a quoted column ("address" also means a web or email address).
  const COLUMN = /\b(exact_lat|exact_lon|about_name|gps_lat|gps_lon|gps_accuracy_m)\b|\.address\b|['"`]address['"`]/;
  const bad = [];
  for (const file of files) {
    const code = (await readFile(file, 'utf8'))
      .replace(/<%#[\s\S]*?%>/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    const m = COLUMN.exec(code);
    if (m) bad.push(`${path.relative(ROOT_DIR, file)}: ${m[0]}`);
  }
  assert.ok(files.length > 20, 'the scan covers the public routes and views');
  assert.deepEqual(bad, []);
});

// Layer 2, the rendered pages: every crawled page as a visitor, and as signed-in
// staff in preview and edit modes (which show more), must contain no sentinel.
test('every public page, as a visitor and as staff previewing or editing, carries no staff-only value', async () => {
  const { cookie } = await signedInCookie(['admin']);
  const problems = [];
  let checked = 0;
  for (const { path: p, pattern } of ctx.pages) {
    const visitor = await get(p);
    assert.ok(visitor.status < 500, `${p} answers (${visitor.status})`);
    if (visitor.text) for (const s of leaks(visitor.text)) problems.push(`visitor ${p}: ${s}`);
    checked += 1;
    // A signed-in person is sent on from the sign-in steps and invites.
    if (pattern && ['/login', '/mfa', '/mfa/recovery', '/invite', '/invite/:token'].includes(pattern)) continue;
    for (const mode of ['preview=1', 'edit=1']) {
      const url = `${p}${p.includes('?') ? '&' : '?'}${mode}`;
      const res = await get(url, cookie);
      assert.ok(res.status < 500, `${url} answers (${res.status})`);
      if (res.text) for (const s of leaks(res.text)) problems.push(`staff ${url}: ${s}`);
      checked += 1;
    }
  }
  assert.ok(checked >= 60, `the whole site was checked (${checked} renders)`);
  assert.deepEqual(problems, []);
});

// Layer 3, the APIs: no sentinel in the JSON, and each object has exactly the
// documented keys, so a new field (a location, a note) cannot slip in unnoticed.
test('the public APIs and Home’s #pins-data carry no staff-only value and keep their key sets', async () => {
  const { cookie } = await signedInCookie(['admin']);
  const results = await get('/api/public/results').expect(200);
  assert.deepEqual(leaks(results.text), []);
  assert.ok(results.body.length > 0, 'the demo data has public results');
  for (const item of results.body) {
    assert.deepEqual(Object.keys(item).sort(), ['asOf', 'countingRule', 'definition', 'isExample', 'key', 'label', 'pillar', 'sourceCount', 'unit', 'value']);
  }

  // The keys services/pins.js toFeature documents (snapshot, 2026-12-02).
  const PIN_KEYS = ['area', 'art', 'desc', 'focus', 'focusName', 'id', 'isExample', 'metric', 'order', 'photo', 'photoAlt', 'photoFocus', 'photoHeight', 'photoWidth', 'projectSlug', 'projectUrl', 'span', 'title', 'updatedAt'];
  const decimals = (n) => (String(n).split('.')[1] ?? '').length;
  for (const [who, url, c] of [
    ['visitor', '/api/public/map-pins', null],
    ['staff preview', '/api/public/map-pins?preview=1', cookie],
  ]) {
    const res = await get(url, c).expect(200);
    assert.deepEqual(leaks(res.text), [], who);
    assert.ok(res.body.features.length > 0, `${who}: the demo tour has pins`);
    for (const f of res.body.features) {
      assert.deepEqual(Object.keys(f.properties).sort(), PIN_KEYS, `${who}: pin ${f.id}`);
      if (f.properties.metric) assert.deepEqual(Object.keys(f.properties.metric).sort(), ['asOf', 'asOfText', 'label', 'unit', 'unitText', 'value', 'valueText']);
      for (const c2 of f.geometry.coordinates) assert.ok(decimals(c2) <= 2, `${who}: pin ${f.id} is at the rounded public point (${c2})`);
    }
  }

  for (const [who, c] of [
    ['visitor', null],
    ['staff preview', cookie],
  ]) {
    const home = await get(c ? '/?preview=1' : '/', c).expect(200);
    const data = parse(home.text).querySelector('#pins-data');
    assert.ok(data, `${who}: Home embeds the tour's data`);
    assert.deepEqual(leaks(data.text), [], who);
  }
});

// Public pages load nothing from another host, so a visitor's browser never tells a
// third party which page they read. Map tiles from an outside server are for staff
// screens only.
test('public pages’ CSP names no other host', async () => {
  for (const p of ['/', '/about/impact', `/projects/${ctx.project.slug}`, '/our-work/basic-needs', '/get-involved/donate']) {
    const res = await get(p).expect(200);
    const csp = res.headers['content-security-policy'];
    assert.ok(csp, `${p} has a CSP`);
    assert.doesNotMatch(csp, /https?:\/\//, `${p}: no third-party source`);
  }
});

test('a field story shows its title and body, never the name it is about', async () => {
  const page = await get(`/projects/${ctx.project.slug}`).expect(200);
  const impact = await get('/about/impact').expect(200);
  assert.ok(impact.text.includes('Guard story title'), 'the published field story is on Our impact');
  for (const res of [page, impact]) assert.ok(!res.text.includes(ABOUT_NAME));

  // With a consent that allows the name, the name shown is the consent's, never the
  // entry's about_name.
  await db('consent_records').where({ id: ctx.story.consentId }).update({ allows_name: true, subject_name: 'Consented Name' });
  try {
    const again = await get('/about/impact').expect(200);
    assert.ok(!again.text.includes(ABOUT_NAME));
  } finally {
    await db('consent_records').where({ id: ctx.story.consentId }).update({ allows_name: false, subject_name: null });
  }
});

test('as staff, every "Where does this number come from?" link under a public figure answers', async () => {
  const { cookie } = await signedInCookie(['admin']);
  const paths = ['/about/impact', '/our-work/education', '/our-work/basic-needs', '/our-work/job-creation', ...ctx.pages.map((p) => p.path).filter((p) => /^\/(projects|our-businesses)\//.test(p))];
  const hrefs = new Set();
  for (const p of paths) {
    const res = await get(p, cookie).expect(200);
    for (const a of parse(res.text).querySelectorAll('.figure__source a')) hrefs.add(a.getAttribute('href'));
  }
  assert.ok([...hrefs].some((h) => h.startsWith('/admin/projects/numbers/')), 'figures link to their sources');
  const broken = [];
  for (const href of hrefs) {
    let res = await get(href, cookie);
    // A moved page may answer with a redirect to its new admin address; that address must answer.
    if (res.status >= 300 && res.status < 400 && res.headers.location?.startsWith('/admin')) res = await get(res.headers.location, cookie);
    if (res.status !== 200) broken.push(`${href}: ${res.status}`);
  }
  assert.deepEqual(broken, []);
});
