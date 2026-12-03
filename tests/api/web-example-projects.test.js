// Example projects on the public site (final polish R56, D7, Julian's call 20).
//
// With "Show example projects on the website" on (and "show example data" off, as on
// production), an example project shows on its own page (badged, with its figures,
// goal, photos and business), on Our impact and on its Our work page, and stays out of
// the totals, the three headline figures and Donate. With it off, nothing example shows.
// The switch on the Website page is admins' (settings.manage): a Website editor gets 403
// and sees it read-only; a change writes a settings.update audit row.
//
// Set-up: one app and database for the file, example data off as on production. Two
// projects are written straight to the tables: a real one (4 tanks) and an example one
// (50 tanks, a goal, a photo and a business). Each test then reads the public pages
// anonymously and checks which numbers and cards appear. The switch tests sign in
// real users (createUser + signIn) because the switch is a form with CSRF. Why two
// switches: show_example_data shows every example row (for demos), while
// show_example_projects shows only whole example projects as showcases, always badged
// and never added into the real totals.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
import { createUser, signIn } from '../helpers/auth.js';
import { impactCards, impactPages } from '../helpers/impact.js';

const { request, db, agent } = await createTestApp();
const { clearSettingsCache } = await import('../../src/services/settings.js');

const html = (res) => parse(res.text, { comment: false });
const get = async (path) => html(await request.get(path).expect(200));

async function setSetting(key, on) {
  await db('settings').insert({ key, value: JSON.stringify(on) }).onConflict('key').merge();
  clearSettingsCache();
}

const ctx = {};

async function makeProject(slug, { isExample = false, focusKey = 'water', provinceName = 'Western' } = {}) {
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const focus = await db('focus_areas').where({ key: focusKey }).first('id');
  const province = await db('provinces').where({ name: provinceName }).first('id');
  const [p] = await db('projects')
    .insert({
      slug,
      name: `Project ${slug}`,
      project_type_id: type.id,
      focus_area_id: focus.id,
      province_id: province.id,
      area_label: `Area of ${slug}`,
      status: 'active',
      start_date: '2026-01-05',
      is_published: true,
      is_example: isExample,
    })
    .returning('id');
  const [v] = await db('project_versions').insert({ project_id: p.id, version_no: 1, summary: `Summary of ${slug}.` }).returning('id');
  await db('projects').where({ id: p.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return p.id;
}

async function makeMetric(key) {
  const existing = await db('metric_definitions').where({ key }).first('id');
  if (existing) return existing.id;
  const [m] = await db('metric_definitions')
    .insert({ key, unit: 'people', value_type: 'integer', aggregation: 'sum', period: 'all_time', is_public: true, approved_at: db.fn.now() })
    .returning('id');
  const [v] = await db('metric_definition_versions')
    .insert({ metric_definition_id: m.id, version_no: 1, label: `Label of ${key}`, definition_text: `What ${key} means.`, dedupe_rule_text: `Rule for ${key}.` })
    .returning('id');
  await db('metric_definitions').where({ id: m.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return m.id;
}

async function approvedEntry(projectId, { visitDate, values = {}, isExample = false }) {
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId,
    entry_type: 'business_metrics',
    submitted_by: ctx.fieldUser,
    device_created_at: new Date(),
    visit_date: visitDate,
    gps_status: 'skipped',
    status: 'approved',
    reviewed_by: ctx.reviewer,
    reviewed_at: new Date(),
    client_app_version: 'test',
    is_example: isExample,
  });
  for (const [key, value] of Object.entries(values)) {
    const metric = await db('metric_definitions').where({ key }).first('id');
    await db('field_metric_values').insert({ report_id: id, metric_definition_id: metric.id, value });
  }
  return id;
}

async function photo(reportId, { isExample = false } = {}) {
  const [m] = await db('media')
    .insert({
      kind: 'field_photo',
      mime_type: 'image/jpeg',
      width: 1600,
      height: 1200,
      byte_size: 1000,
      sha256: randomBytes(32).toString('hex'),
      alt_text: 'A water tank beside a school',
      people_in_photo: 'none',
      report_id: reportId,
      review_status: 'approved',
      is_example: isExample,
    })
    .returning('id');
  return m.id;
}

before(async () => {
  const users = await db('users')
    .insert([
      { email: `field-${randomUUID()}@example.org`, status: 'invited' },
      { email: `reviewer-${randomUUID()}@example.org`, status: 'invited' },
    ])
    .returning('id');
  ctx.fieldUser = users[0].id;
  ctx.reviewer = users[1].id;
  await makeMetric('wex_tanks');

  ctx.real = await makeProject('wex-real-tank');
  await approvedEntry(ctx.real, { visitDate: '2026-03-01', values: { wex_tanks: 4 } });

  ctx.example = await makeProject('wex-example-tank', { isExample: true });
  ctx.exampleEntry = await approvedEntry(ctx.example, { visitDate: '2026-04-01', values: { wex_tanks: 50 }, isExample: true });
  ctx.examplePhoto = await photo(ctx.exampleEntry, { isExample: true });
  // A goal on the example project, as the Progress section saves it.
  const metric = await db('metric_definitions').where({ key: 'wex_tanks' }).first('id');
  await db('project_indicators').insert({ project_id: ctx.example, metric_definition_id: metric.id, required: false, sort_order: 1 });
  await db('projects').where({ id: ctx.example }).update({ progress_mode: 'goal', goal_metric_id: metric.id, goal_target: 80 });
  // A published business on the example project.
  const [bp] = await db('business_profiles').insert({ project_id: ctx.example, slug: 'wex-example-co', started_on: '2026-01-05', stage: 'operating', is_published: true, is_example: true }).returning('id');
  const [bv] = await db('business_profile_versions').insert({ business_profile_id: bp.id, version_no: 1, name: 'Wex Example Co', what_it_does: 'Sells water.' }).returning('id');
  await db('business_profiles').where({ id: bp.id }).update({ published_version_id: bv.id, draft_version_id: bv.id });

  await setSetting('show_example_data', false);
});

// The all-projects total of wex_tanks as the public API serves it.
const resultsTotal = async () => {
  const r = await request.get('/api/public/results').expect(200);
  return r.body.find((x) => x.key === 'wex_tanks')?.value ?? null;
};

// Showcase mode: the example project is visible and badged, but every total,
// headline figure and the Donate list stay real-only.
describe('show_example_projects on (production: show_example_data off)', () => {
  before(() => setSetting('show_example_projects', true));

  test('the example project page shows, badged, with its figure, goal and photo; no help link', async () => {
    const doc = await get('/projects/wex-example-tank');
    assert.ok(doc.querySelector('.page-hero [data-cms-key="global.example_badge"]'), 'Example badge in the hero');
    const text = doc.querySelector('main').text.replace(/\s+/g, ' ');
    assert.match(text, /\b50\b/, 'its figure');
    assert.match(text, /\b80\b/, 'its goal');
    assert.ok(doc.querySelector(`img[src^="/media/${ctx.examplePhoto}"]`), 'its photo');
    assert.equal(doc.querySelector('a[href^="/get-involved?project=wex-example-tank"]'), null, 'no Help with this project');
    assert.ok(await db('v_media_public_usable').where({ media_id: ctx.examplePhoto }).first(), 'usable while shown');
  });

  test('Our impact and its Our work page list it with the Example badge', async () => {
    // On whichever page of the list it falls (12 cards a page, DECISIONS §154).
    const card = (await impactCards(request)).find((a) => a.querySelector('a[href="/projects/wex-example-tank"]'));
    assert.ok(card, 'card on Our impact');
    assert.ok(card.querySelector('[data-cms-key="global.example_badge"]'), 'badged');
    assert.equal(card.querySelector('a[href^="/get-involved"]'), null, 'no help link on its card');
    const pillar = await db('focus_areas as fa').join('pillars as pl', 'pl.id', 'fa.pillar_id').where('fa.key', 'water').first('pl.page_slug');
    const work = await get(`/our-work/${pillar.page_slug}`);
    assert.ok(work.querySelector('a[href="/projects/wex-example-tank"]'), 'card on Our work');
  });

  test('its approved updates show on its page (public-safe listApprovedUpdates follows the switch; integration, web-requests 3)', async () => {
    const { listApprovedUpdates } = await import('../../src/services/public-safe.js');
    const site = await listApprovedUpdates(ctx.example, { site: true });
    assert.deepEqual(site.map((u) => u.id), [ctx.exampleEntry], 'the example project\'s update, for the website');
    await assert.rejects(listApprovedUpdates(ctx.example, { includeExamples: true }), 'never for emails, the report or flyers');
    assert.deepEqual(await listApprovedUpdates(ctx.example), [], 'real-only outside the website');
  });

  test('its business profile shows', async () => {
    await request.get('/our-businesses/wex-example-co').expect(200);
  });

  test('the totals and Donate stay real-only', async () => {
    assert.equal(await resultsTotal(), 4, 'only the real project counts');
    const donate = await request.get('/get-involved/donate').expect(200);
    assert.doesNotMatch(donate.text, /wex-example-tank/);
  });
});

describe('show_example_projects off', () => {
  before(() => setSetting('show_example_projects', false));

  test('nothing example shows: page 404, no cards, no business, no photo, totals unchanged', async () => {
    await request.get('/projects/wex-example-tank').expect(404);
    await request.get('/our-businesses/wex-example-co').expect(404);
    for (const impact of await impactPages(request)) assert.equal(impact.querySelector('a[href="/projects/wex-example-tank"]'), null, impact.path);
    assert.equal(await db('v_media_public_usable').where({ media_id: ctx.examplePhoto }).first(), undefined, 'not usable');
    assert.equal(await resultsTotal(), 4);
    // The real project is unaffected.
    await request.get('/projects/wex-real-tank').expect(200);
    const { listApprovedUpdates } = await import('../../src/services/public-safe.js');
    assert.deepEqual(await listApprovedUpdates(ctx.example, { site: true }), [], 'no example update on the website');
  });
});

describe('the Website switch (R56)', () => {
  test('an admin sees it and switches it; the change is audited settings.update', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    const { csrfToken } = await signIn(a, admin);
    const page = html(await a.get('/admin/website?page=projects').expect(200));
    assert.ok(page.querySelector('#show-example-projects'), 'the switch');
    assert.equal(page.querySelector('label[for="show-example-projects"]').text.trim(), 'Show example projects on the website');
    await a.post('/admin/website/example-projects').type('form').send({ _csrf: csrfToken, show: '1' }).expect(303);
    clearSettingsCache();
    assert.equal((await db('settings').where({ key: 'show_example_projects' }).first('value')).value, true);
    const audit = await db('audit_log').where({ action: 'settings.update', entity_id: 'show_example_projects' }).orderBy('id', 'desc').first();
    assert.ok(audit, 'audited');
    await request.get('/projects/wex-example-tank').expect(200);
    await a.post('/admin/website/example-projects').type('form').send({ _csrf: csrfToken }).expect(303);
    assert.equal((await db('settings').where({ key: 'show_example_projects' }).first('value')).value, false);
  });

  test('a Website editor sees it read-only and the route answers 403', async () => {
    const editor = await createUser({ roles: ['editor'] });
    const a = agent();
    const { csrfToken } = await signIn(a, editor);
    const page = html(await a.get('/admin/website?page=projects').expect(200));
    assert.equal(page.querySelector('#show-example-projects'), null);
    assert.match(page.querySelector('.web-examples').text, /An admin chooses this/);
    await a.post('/admin/website/example-projects').type('form').send({ _csrf: csrfToken, show: '1' }).expect(403);
    assert.equal((await db('settings').where({ key: 'show_example_projects' }).first('value')).value, false);
  });
});

// The Website screen draws links only to screens the person may open. The partial is
// rendered directly with ejs to check the case of someone without projects.view.
describe('Website editor links (D4)', () => {
  test('Automatic emails and the no-JS Framing link are drawn only for people who can follow them', async () => {
    const admin = await createUser({ roles: ['admin'] });
    const a = agent();
    await signIn(a, admin);
    const page = html(await a.get('/admin/website').expect(200));
    assert.ok(page.querySelector('a[href="/admin/inquiries/emails"]'));
    // The narrowed Website editor (team lane, D4) has neither crm.view nor projects.view;
    // the view hides the links for anyone without them.
    const ejs = (await import('ejs')).default;
    const { join } = await import('node:path');
    const { ROOT_DIR } = await import('../../src/config.js');
    const out = await ejs.renderFile(join(ROOT_DIR, 'src/views/admin/website/_projects.ejs'), {
      projects: [{ id: 1, name: 'P', thumbMediaId: '00000000-0000-4000-8000-000000000001', thumbIsCover: true, showOnWebsite: true, onMap: false, cardText: '', mapBlockers: [], updatedAt: new Date() }],
      errors: {},
      values: {},
      canPublish: true,
      cardTextMax: 120,
      canOpenProjects: false,
      csrfToken: 't',
    });
    assert.doesNotMatch(out, /href="\/admin\/projects\/1#website"/);
    assert.match(out, /data-frame-picture/);
  });
});
