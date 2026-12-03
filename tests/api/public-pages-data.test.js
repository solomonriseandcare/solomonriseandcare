// The public pages fed by approved field data (§6.3, phase 3): Our impact, Our work,
// Our businesses and project pages. The phase 3 check (§19): an approved entry updates
// the project cards, Our impact and the business figures, with as-of dates. Also:
// example rows carry the "Example" badge and vanish with the setting (§2.3), only
// consented photos and stories appear (§2.5), and every word on these pages is CMS
// text or marked data (§8.1). The project cards are checked on each project's Our work
// page (the public Project board that also listed them was removed, 2026-12-01).
//
// Entries are approved by writing the status the review screen writes, so these tests
// pin what the public sees whichever admin screen did the approving.
//
// Set-up: one app and database for the whole file (createTestApp). The fixtures are
// written straight into the tables (projects, check-in rules and check-ins, metric
// definitions with a published version, field_reports with their metric values,
// media, consents, stories, business profiles), so each test controls exactly which
// rows are approved, example or consented. Pages are fetched anonymously with
// supertest and parsed with node-html-parser; the assertions read data-cms-key and
// data-cms-source markers rather than CSS layout. The tests share state through ctx
// and run in file order: later blocks rely on the bakery entry approved earlier.
// Groups: approval moves the public pages; on-schedule projects; the staff-only
// "Where does this number come from?" link; project cards; example data, photos and
// stories; CMS coverage and CSP; each pillar's share of the figures.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();
// Imported after the test app has pointed the config at the test database.
const { publicResults } = await import('../../src/routes/public.js');

// Small readers: parse a page, fetch-and-parse a page that must answer 200, and the
// visible text of an element with white space collapsed (null for a missing one).
const html = (res) => parse(res.text, { comment: false });
const get = async (path) => html(await request.get(path).expect(200));
const text = (el) => el?.text.replace(/\s+/g, ' ').trim() ?? null;

// The §2.3 switch that shows or hides example data everywhere, written as the
// Settings screen saves it.
async function setShowExamples(on) {
  await db('settings').insert({ key: 'show_example_data', value: JSON.stringify(on) }).onConflict('key').merge();
}

// Ids shared between tests (users, projects, entries), filled in by before() hooks.
const ctx = {};

// A published project in a focus area and province. A summary or goals creates
// version 1 and makes it both the published and the draft version, as publishing does.
async function makeProject(slug, { focusKey = 'jobs', provinceName = 'Malaita', isExample = false, status = 'active', summary = null, goals = null } = {}) {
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
      status,
      start_date: '2026-01-05',
      is_published: true,
      is_example: isExample,
    })
    .returning('id');
  if (summary || goals) {
    const [v] = await db('project_versions').insert({ project_id: p.id, version_no: 1, summary, goals }).returning('id');
    await db('projects').where({ id: p.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  }
  return p.id;
}

/** A plan of two one-time check-ins that count toward completion, both already due. */
async function makePlan(projectId) {
  const rules = await db('project_checkin_rules')
    .insert(
      [
        ['Opening visit', 0, 2],
        ['Follow-up visit', 30, 0],
      ].map(([name, offset, photos], i) => ({
        project_id: projectId,
        name,
        entry_type: 'business_metrics',
        schedule: 'once',
        first_due_offset_days: offset,
        photos_required: photos,
        report_required: i === 1,
        counts_toward_completion: true,
        weight: 1,
        sort_order: i,
        start_date: '2026-01-05',
      })),
    )
    .returning('id');
  const checkins = await db('checkins')
    .insert([
      { rule_id: rules[0].id, due_date: '2026-01-05' },
      { rule_id: rules[1].id, due_date: '2026-02-04' },
    ])
    .returning('id');
  return { rules: rules.map((r) => r.id), checkins: checkins.map((c) => c.id) };
}

// A metric with a published label and definition. Public metrics need approved_at to
// reach the website; existing keys (seeded ones such as employees) are reused.
async function makeMetric(key, { unit = 'people', isPublic = true, valueType = 'integer', aggregation = 'sum', period = 'all_time', pillarKey = null } = {}) {
  const existing = await db('metric_definitions').where({ key }).first('id');
  if (existing) return existing.id;
  const pillar = pillarKey ? await db('pillars').where({ key: pillarKey }).first('id') : null;
  const [m] = await db('metric_definitions')
    .insert({
      key,
      unit,
      value_type: valueType,
      aggregation,
      period,
      pillar_id: pillar?.id ?? null,
      is_public: isPublic,
      approved_at: isPublic ? db.fn.now() : null,
    })
    .returning('id');
  const [v] = await db('metric_definition_versions')
    .insert({ metric_definition_id: m.id, version_no: 1, label: `Label of ${key}`, definition_text: `What ${key} means.`, dedupe_rule_text: `Rule for ${key}.` })
    .returning('id');
  await db('metric_definitions').where({ id: m.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return m.id;
}

/** A goal as the admin's Progress section saves it (brief 2.3.5): the project's progress line. */
async function setGoal(projectId, metricKey, target) {
  const metric = await db('metric_definitions').where({ key: metricKey }).first('id');
  await db('project_indicators').insert({ project_id: projectId, metric_definition_id: metric.id, required: false, sort_order: 1 }).onConflict(['project_id', 'metric_definition_id']).ignore();
  await db('projects').where({ id: projectId }).update({ progress_mode: 'goal', goal_metric_id: metric.id, goal_target: target });
}

// A field entry as the phone would send it, with optional metric values and the
// check-ins it covers. status 'approved' also fills reviewed_by and reviewed_at, as the
// review screen does.
async function entry({ projectId, visitDate, status = 'pending_review', values = {}, checkinIds = [], isExample = false }) {
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId,
    entry_type: 'business_metrics',
    submitted_by: ctx.fieldUser,
    device_created_at: new Date(),
    visit_date: visitDate,
    gps_status: 'skipped',
    status,
    reviewed_by: status === 'approved' ? ctx.reviewer : null,
    reviewed_at: status === 'approved' ? new Date() : null,
    client_app_version: 'test',
    is_example: isExample,
  });
  const metricRows = await Promise.all(
    Object.entries(values).map(async ([key, value]) => ({ report_id: id, metric_definition_id: (await db('metric_definitions').where({ key }).first('id')).id, value })),
  );
  if (metricRows.length) await db('field_metric_values').insert(metricRows);
  if (checkinIds.length) await db('field_report_checkins').insert(checkinIds.map((c) => ({ report_id: id, checkin_id: c })));
  return id;
}

/** Today in the staff time zone, as v_checkins sees it ('YYYY-MM-DD'). */
const staffToday = async () => (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const approve = (id) => db('field_reports').where({ id }).update({ status: 'approved', reviewed_by: ctx.reviewer, reviewed_at: new Date() });

// A field photo on an entry. people_in_photo, review_status and an optional linked
// consent are the three things the public photo rule looks at (§2.5).
async function photo(reportId, { people = 'none', reviewStatus = 'approved', consentId = null, alt = 'A photo' } = {}) {
  const [m] = await db('media')
    .insert({
      kind: 'field_photo',
      mime_type: 'image/jpeg',
      width: 1600,
      height: 1200,
      byte_size: 1000,
      sha256: randomBytes(32).toString('hex'),
      alt_text: alt,
      people_in_photo: people,
      report_id: reportId,
      review_status: reviewStatus,
    })
    .returning('id');
  if (consentId) await db('media_consents').insert({ media_id: m.id, consent_record_id: consentId });
  return m.id;
}

// A consent record with the three separate permissions: photo, story and name.
async function consent({ allowsPhoto = true, allowsStory = true, allowsName = false, name = 'Test person' } = {}) {
  const [c] = await db('consent_records')
    .insert({
      consenter_name: name,
      relationship: 'self',
      subject_kind: 'adult',
      allows_photo: allowsPhoto,
      allows_story: allowsStory,
      allows_name: allowsName,
      method: 'verbal_recorded_by_staff',
      obtained_by: ctx.fieldUser,
      obtained_at: new Date(),
    })
    .returning('id');
  return c.id;
}

async function publishedStory(projectId, consentId, title) {
  const [s] = await db('stories').insert({ project_id: projectId, consent_record_id: consentId, status: 'published', published_at: new Date() }).returning('id');
  const [v] = await db('story_versions').insert({ story_id: s.id, version_no: 1, title, body: 'First paragraph.\n\nSecond paragraph.' }).returning('id');
  await db('stories').where({ id: s.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return s.id;
}

/** Visible text outside any element marked as CMS content or dynamic data (§8.1). */
function unmarkedText(doc) {
  const found = [];
  const walk = (node, marked) => {
    if (node.nodeType === 3) {
      if (!marked && node.text.trim()) found.push(node.text.trim());
      return;
    }
    const tag = node.rawTagName?.toLowerCase();
    if (tag === 'head' || tag === 'script' || tag === 'template') return;
    const here = marked || (node.attributes && ('data-cms-key' in node.attributes || 'data-cms-source' in node.attributes));
    for (const child of node.childNodes) walk(child, here);
  };
  walk(doc, false);
  return found;
}

/** Images outside marked elements: the content-coverage rule counts them too (§8.1). */
function unmarkedImages(doc) {
  return doc
    .querySelectorAll('main img')
    .filter((img) => !img.closest('[data-cms-key]') && !img.closest('[data-cms-source]') && !('data-cms-source' in img.attributes))
    .map((img) => img.getAttribute('src'));
}

// The CSP (§15) refuses inline style, inline event handlers and inline script, so the
// pages must contain none. JSON data blocks (type="application/json") are allowed.
function cspProblems(doc) {
  const problems = [];
  for (const el of doc.querySelectorAll('*')) {
    for (const name of Object.keys(el.attributes)) {
      if (name.toLowerCase() === 'style') problems.push(`style= on <${el.rawTagName}>`);
      if (/^on/i.test(name)) problems.push(`${name}= on <${el.rawTagName}>`);
    }
    if (el.rawTagName?.toLowerCase() === 'script' && el.getAttribute('type') !== 'application/json' && el.text.trim() !== '') problems.push('inline <script>');
  }
  return problems;
}

const cardIn = (doc, projectId) => doc.querySelector(`.project-card[data-cms-source="project:${projectId}"]`);

/** The Our work page of a project's pillar, where its card is listed. */
async function pillarPageOf(projectId) {
  const { page_slug: slug } = await db('projects as p')
    .join('focus_areas as fa', 'fa.id', 'p.focus_area_id')
    .join('pillars as pl', 'pl.id', 'fa.pillar_id')
    .where('p.id', projectId)
    .first('pl.page_slug');
  return get(`/our-work/${slug}`);
}

/** A project's card on its pillar's Our work page. */
const cardOf = async (projectId) => cardIn(await pillarPageOf(projectId), projectId);

// Two plain user rows (the field worker and the reviewer) so entries have real
// foreign keys; nobody signs in as them.
before(async () => {
  const users = await db('users')
    .insert([
      { email: `field-${randomUUID()}@example.org`, status: 'invited' },
      { email: `reviewer-${randomUUID()}@example.org`, status: 'invited' },
    ])
    .returning('id');
  ctx.fieldUser = users[0].id;
  ctx.reviewer = users[1].id;
  // A public, approved metric for Our impact, plus the two business figures' metrics
  // (seeded, not public: v_business_figures doesn't wait for public approval).
  await makeMetric('pages_people');

  ctx.bakery = await makeProject('pages-bakery', { summary: 'An example summary of the bakery.', goals: 'Goal one.\n\nGoal two.' });
  ctx.plan = await makePlan(ctx.bakery);
  // The bakery works toward a goal on the public number (brief 2.3.5).
  await setGoal(ctx.bakery, 'pages_people', 24);
  const [bp] = await db('business_profiles').insert({ project_id: ctx.bakery, slug: 'pages-bakery-co', started_on: '2026-01-05', stage: 'operating', is_published: true }).returning('id');
  const [bv] = await db('business_profile_versions').insert({ business_profile_id: bp.id, version_no: 1, name: 'Pages Bakery Co', what_it_does: 'Bakes bread.' }).returning('id');
  await db('business_profiles').where({ id: bp.id }).update({ published_version_id: bv.id, draft_version_id: bv.id });
  ctx.business = bp.id;
});

describe('an approved entry updates the public pages, with as-of dates (§19 phase 3)', () => {
  test('before approval: nothing counts yet', async () => {
    ctx.entry = await entry({
      projectId: ctx.bakery,
      visitDate: '2026-03-10',
      values: { employees: 6, self_sustaining_progress: 40, pages_people: 12 },
      checkinIds: [ctx.plan.checkins[0]],
    });

    const card = await cardOf(ctx.bakery);
    assert.ok(card, 'the published project has its card on its Our work page');
    assert.equal(card.querySelector('progress').getAttribute('value'), '0', 'a waiting entry does not move the public bar');
    assert.equal(text(card.querySelector('.progress__label')), '0 of 24 label of pages_people');
    assert.equal(card.querySelector('[data-cms-key="project_card.last_update"]'), null);

    const projectPage = await get('/projects/pages-bakery');
    assert.equal(projectPage.querySelector('[aria-labelledby="project-results-heading"] [data-cms-source^="metric:"]'), null, 'no figure from a waiting entry');

    const business = await get('/our-businesses/pages-bakery-co');
    assert.equal(business.querySelectorAll('[data-cms-key="businesses.profile.not_reported"]').length, 2);
  });

  test('after approval: the project card, Our impact and the business figures change', async () => {
    await approve(ctx.entry);

    const card = await cardOf(ctx.bakery);
    assert.equal(card.querySelector('progress').getAttribute('value'), '12', 'the approved total of the goal’s number');
    assert.equal(card.querySelector('progress').getAttribute('max'), '24');
    assert.equal(text(card.querySelector('.progress__label')), '12 of 24 label of pages_people', 'the words say what is counted');
    assert.equal(text(card.querySelector('[data-cms-key="project_card.last_update"]')), 'Last approved update Mar 10, 2026');

    // The project's dashboard shows the number and its label only: no "As of" date and
    // no "How we count this" (user request, 2026-12-01).
    const projectPage = await get('/projects/pages-bakery');
    const figure = projectPage.querySelector('[aria-labelledby="project-results-heading"] [data-cms-source^="metric:"]');
    assert.ok(figure, 'the figure appears');
    assert.equal(text(figure.querySelector('.figure__label')), 'Label of pages_people');
    assert.equal(text(figure.querySelector('.figure__number')), '12');
    assert.equal(figure.querySelector('[data-cms-key="impact.results.as_of"]'), null);
    assert.equal(figure.querySelector('details'), null);
    assert.equal(projectPage.querySelector('main [data-cms-key="project_card.last_update"]'), null, 'no last update date under a goal’s bar');
    assert.equal(projectPage.querySelector('main [data-cms-key="project_card.next_due"]'), null, 'no next check-in date');

    // The project page is a dashboard now (DECISIONS §49): the business's figures are on
    // the business's own page.
    for (const path of ['/our-businesses/pages-bakery-co']) {
      const doc = await get(path);
      const figures = doc.querySelector(`.business-figures[data-cms-source="business:${ctx.business}"]`);
      assert.ok(figures, `${path}: business figures`);
      const numbers = figures.querySelectorAll('.figure__number').map(text);
      assert.deepEqual(numbers, ['6', '40%'], `${path}: people employed and self-sustaining progress`);
      assert.deepEqual(figures.querySelectorAll('[data-cms-key="impact.results.as_of"]').map(text), ['As of Mar 10, 2026', 'As of Mar 10, 2026']);
      assert.equal(figures.querySelector('progress').getAttribute('value'), '40');
    }

    // A newer approved entry moves the figures and their dates.
    const later = await entry({ projectId: ctx.bakery, visitDate: '2026-04-02', values: { employees: 8 }, status: 'approved' });
    const doc = await get('/our-businesses/pages-bakery-co');
    const items = doc.querySelectorAll('.business-figures__item');
    assert.equal(text(items[0].querySelector('.figure__number')), '8');
    assert.equal(text(items[0].querySelector('[data-cms-key="impact.results.as_of"]')), 'As of Apr 2, 2026');
    assert.equal(text(items[1].querySelector('[data-cms-key="impact.results.as_of"]')), 'As of Mar 10, 2026', 'each figure keeps its own date');
    await db('field_reports').where({ id: later }).update({ status: 'withdrawn' });
  });

  test('the project page is a dashboard: summary, results, progress and the map, nothing else', async (t) => {
    // A public location, so the location card shows (a project without one has none).
    await db('projects').where({ id: ctx.bakery }).update({ public_lat: -9.43, public_lon: 159.95 });
    t.after(() => db('projects').where({ id: ctx.bakery }).update({ public_lat: null, public_lon: null }));
    const doc = await get('/projects/pages-bakery');
    assert.equal(text(doc.querySelector('main h1')), 'Project pages-bakery');
    assert.equal(text(doc.querySelector('.page-hero__intro')), 'An example summary of the bakery.');
    // No status or "Featured on the map" badges, no area pill (user request, 2026-12-01).
    assert.equal(doc.querySelector('.page-hero [data-cms-key^="project_card.status."]'), null);
    assert.equal(doc.querySelector('.page-hero [data-cms-key="project_card.featured"]'), null);
    assert.equal(doc.querySelector(`.page-hero .pill[data-cms-source="project:${ctx.bakery}"]`), null);
    // Goals, the check-in plan, recent check-ins, stories and the business are gone.
    for (const sel of ['#project-goals-heading', '.plan-list', '.checkin-list', '#project-stories-heading', '#project-business-heading']) {
      assert.equal(doc.querySelector(sel), null, `${sel} is not on the page`);
    }
    const dash = doc.querySelector('.project-dash');
    assert.deepEqual(dash.querySelectorAll(':scope > .dash-card h2').map((h) => h.getAttribute('id')), ['project-results-heading', 'project-progress-heading', 'project-location-heading']);

    const help = doc.querySelector('a[data-cms-key="project.help.label"]');
    assert.equal(help.getAttribute('href'), '/get-involved?project=pages-bakery');

    const figure = doc.querySelector('[aria-labelledby="project-results-heading"] [data-cms-source^="metric:"]');
    assert.equal(text(figure.querySelector('.figure__number')), '12');
    assert.ok(doc.querySelector('[data-project-map] canvas[data-static-map]'), 'the location card draws the static map');
  });

  test('the Our work page of the project’s pillar lists it with its results', async () => {
    const doc = await get('/our-work/job-creation');
    assert.ok(doc.querySelector(`.project-card[data-cms-source="project:${ctx.bakery}"]`));
    const other = await get('/our-work/education');
    assert.equal(other.querySelector(`.project-card[data-cms-source="project:${ctx.bakery}"]`), null, 'only that pillar’s projects');
    // pages_people has no pillar ("Any pillar"), so each pillar page shows it counted
    // over that pillar's own projects: the bakery's 12 here, nothing on Education.
    const figure = doc.querySelector('[aria-labelledby="our-work-results-heading"] [data-cms-source^="metric:"]');
    assert.ok(figure, 'the job creation page shows its share of the figure');
    assert.equal(text(figure.querySelector('.figure__number')), '12');
    assert.equal(text(figure.querySelector('[data-cms-key="impact.results.as_of"]')), 'As of Mar 10, 2026');
    assert.equal(other.querySelector('[aria-labelledby="our-work-results-heading"] [data-cms-source^="metric:"]'), null);
    assert.equal(text(other.querySelector('[data-cms-key="our_work.common.results_empty"]')), 'Results for this area will appear here once SRCA publishes figures for it.');
    assert.ok(doc.querySelector('[data-cms-key="our_work.jobs.goals.body"][data-cms-placeholder]'), 'goals are an editable placeholder (§8.8)');
  });
});

// §5.3's on-schedule share counts check-ins sent but not yet reviewed; staff and the
// phone see that, and v_project_progress's public reading moves only on approval. The
// website no longer shows it: a project without a goal reads "Ongoing since {year}"
// (brief 2.3.5; tests/api/public-progress.test.js covers the goal bar).
describe('on-schedule projects: check-ins no longer move the public progress (§2.2, brief 2.3.5)', () => {
  test('a waiting entry leaves the public reading alone; approving it moves it, and the website says "Ongoing since"', async () => {
    const projectId = await makeProject('pages-ongoing', { focusKey: 'jobs' });
    const [rule] = await db('project_checkin_rules')
      .insert({ project_id: projectId, name: 'Monthly visit', entry_type: 'visit', schedule: 'monthly', due_window_days: 7, start_date: '2026-01-05', weight: 1 })
      .returning('id');
    const checkins = await db('checkins')
      .insert([
        { rule_id: rule.id, due_date: '2026-06-01' },
        { rule_id: rule.id, due_date: '2026-07-01' },
      ])
      .returning('id');
    const waiting = await entry({ projectId, visitDate: '2026-06-02', checkinIds: [checkins[0].id] });

    const staff = await db('v_project_progress').where({ project_id: projectId }).first();
    assert.equal(staff.progress_kind, 'on_schedule');
    assert.equal(staff.on_schedule_pct, 50, 'staff see the sent check-in as kept (§5.3)');
    assert.equal(staff.public_progress_pct, 0);
    let card = await cardOf(projectId);
    assert.equal(card.querySelector('progress'), null, 'no check-in bar on the website');
    assert.equal(text(card.querySelector('.progress__label')), 'Ongoing since 2026');

    await approve(waiting);
    assert.equal((await db('v_project_progress').where({ project_id: projectId }).first()).public_progress_pct, 50);
    card = await cardOf(projectId);
    assert.equal(card.querySelector('progress'), null);
    assert.equal(text(card.querySelector('.progress__label')), 'Ongoing since 2026');
    const doc = await get('/projects/pages-ongoing');
    assert.equal(doc.querySelector('main progress'), null, 'the project page agrees');
    assert.equal(text(doc.querySelector('[aria-labelledby="project-progress-heading"] .progress__meta')), 'Last approved update Jun 2, 2026');
  });

  // A check-in still inside its window counts nowhere until it is done; an entry
  // waiting for review must not make it count against the project either.
  test('an entry sent inside the check-in’s window leaves the bar and the next due month alone', async () => {
    const projectId = await makeProject('pages-on-time', { focusKey: 'jobs' });
    const today = await staffToday();
    const dayOffset = (n) => addDays(today, n);
    const [rule] = await db('project_checkin_rules')
      .insert({ project_id: projectId, name: 'Monthly visit', entry_type: 'visit', schedule: 'monthly', due_window_days: 7, start_date: '2026-01-05', weight: 1 })
      .returning('id');
    const [kept, missed, current] = await db('checkins')
      .insert([
        { rule_id: rule.id, due_date: dayOffset(-70) },
        { rule_id: rule.id, due_date: dayOffset(-40) },
        { rule_id: rule.id, due_date: dayOffset(-2) },
      ])
      .returning('id');
    await entry({ projectId, visitDate: dayOffset(-69), checkinIds: [kept.id], status: 'approved' });
    const before = await db('v_project_progress').where({ project_id: projectId }).first();
    assert.equal(before.public_progress_pct, 50, 'one kept, one missed, the current one not yet late');

    const waiting = await entry({ projectId, visitDate: today, checkinIds: [current.id] });
    const after = await db('v_project_progress').where({ project_id: projectId }).first();
    assert.equal(after.on_schedule_pct, 67, 'staff see the sent check-in as kept (§5.3)');
    assert.equal(after.public_progress_pct, 50, 'the public share does not drop to 33%');
    assert.equal(String(after.public_next_due_date), String(before.public_next_due_date), 'nor does the next due month move');
    const card = await cardOf(projectId);
    assert.equal(card.querySelector('progress'), null, 'no check-in bar on the website');
    const page = await get('/projects/pages-on-time');
    assert.equal(page.querySelector('main progress'), null, 'the project page agrees');
    assert.ok(missed, 'a missed check-in counts against the project');

    await approve(waiting);
    const approved = await db('v_project_progress').where({ project_id: projectId }).first();
    assert.equal(approved.public_progress_pct, 67, 'approval moves the bar');
  });
});

// §9.7: every public figure has a staff-only link to the entries behind it.
describe('"Where does this number come from?" (§9.7)', () => {
  test('signed-in staff see it under each figure; visitors never do', async () => {
    const { signedInCookie } = await import('../helpers/auth.js');
    const { cookie } = await signedInCookie(['viewer']);
    const metricId = (await db('metric_definitions').where({ key: 'pages_people' }).first('id')).id;

    const visitor = await get('/projects/pages-bakery');
    assert.equal(visitor.querySelector('[data-cms-key="impact.results.source_link"]'), null);

    const staffProject = html(await request.get('/projects/pages-bakery').set('Cookie', cookie).expect(200));
    const link = staffProject.querySelector(`[aria-labelledby="project-results-heading"] a[data-cms-key="impact.results.source_link"]`);
    assert.ok(link, 'the project’s figure links to its sources');
    assert.equal(link.getAttribute('href'), `/admin/projects/numbers/${metricId}/sources?projectId=${ctx.bakery}`);
    assert.equal(text(link), 'Where does this number come from?');
    const staffBusiness = html(await request.get('/our-businesses/pages-bakery-co').set('Cookie', cookie).expect(200));
    const businessLinks = staffBusiness.querySelectorAll(`.business-figures a[data-cms-key="impact.results.source_link"]`);
    assert.equal(businessLinks.length, 2, 'each business figure links to the entry behind it');
    assert.match(businessLinks[0].getAttribute('href'), /^\/admin\/entries\/[0-9a-f-]{36}$/);

    // The link leads somewhere real: the sources page lists the approved entry.
    const sources = await request.get(link.getAttribute('href')).set('Cookie', cookie).expect(200);
    assert.match(sources.text, /Project pages-bakery/);

    // A pillar's share of a metric about all of SRCA's work links to its own list:
    // Our impact's would name entries from other pillars' projects.
    const jobs = await db('pillars').where({ page_slug: 'job-creation' }).first('id', 'name');
    const staffPillar = html(await request.get('/our-work/job-creation').set('Cookie', cookie).expect(200));
    const pillarLink = staffPillar.querySelector(`[aria-labelledby="our-work-results-heading"] [data-cms-source="metric:${metricId}"] a[data-cms-key="impact.results.source_link"]`);
    assert.equal(pillarLink.getAttribute('href'), `/admin/projects/numbers/${metricId}/sources?pillarId=${jobs.id}`);
    const pillarSources = html(await request.get(pillarLink.getAttribute('href')).set('Cookie', cookie).expect(200));
    assert.match(text(pillarSources.querySelector('.page-header__lede')), new RegExp(`${jobs.name} page of Our work`));
    assert.deepEqual(
      pillarSources.querySelectorAll('tbody tr').map((tr) => text(tr.querySelector('td'))),
      ['Project pages-bakery'],
      'only the job-creation project’s entry',
    );
  });
});

describe('Project cards on the Our work pages (§6.3)', () => {
  before(async () => {
    ctx.school = await makeProject('pages-school', { focusKey: 'edu', provinceName: 'Western', summary: 'x'.repeat(500) });
    ctx.paused = await makeProject('pages-paused', { focusKey: 'water', provinceName: 'Temotu', status: 'paused' });
    ctx.featured = await makeProject('pages-featured', { focusKey: 'water', provinceName: 'Western' });
    // A public location, as the tour needs: without one the pin is off the map and the
    // card gets no star (featured follows listPublicPins' gate).
    await db('projects').where({ id: ctx.featured }).update({ public_lat: -8.1, public_lon: 156.84 });
    await entry({ projectId: ctx.featured, visitDate: '2026-02-02', status: 'approved' });
    const [pin] = await db('map_pins').insert({ project_id: ctx.featured, status: 'published', tour_order: 1, published_at: new Date() }).returning('id');
    const [pv] = await db('map_pin_versions').insert({ map_pin_id: pin.id, version_no: 1, card_text: 'Card', art_key: 'tank' }).returning('id');
    await db('map_pins').where({ id: pin.id }).update({ published_version_id: pv.id, draft_version_id: pv.id });
    // A published pin on a project without an approved entry: the map leaves it out,
    // so its card must not star it either.
    ctx.unfeatured = await makeProject('pages-pin-no-entry', { focusKey: 'water', provinceName: 'Western' });
    const [pin2] = await db('map_pins').insert({ project_id: ctx.unfeatured, status: 'published', tour_order: 0, published_at: new Date() }).returning('id');
    const [pv2] = await db('map_pin_versions').insert({ map_pin_id: pin2.id, version_no: 1, card_text: 'Card', art_key: 'tank' }).returning('id');
    await db('map_pins').where({ id: pin2.id }).update({ published_version_id: pv2.id, draft_version_id: pv2.id });
  });

  test('projects featured on the map get a star and come first', async () => {
    const doc = await pillarPageOf(ctx.featured);
    const cards = doc.querySelectorAll('.project-card');
    assert.equal(cards[0].getAttribute('data-cms-source'), `project:${ctx.featured}`);
    assert.ok(cards[0].querySelector('[data-cms-key="project_card.featured"]'));
    assert.equal(cardIn(doc, ctx.unfeatured).querySelector('[data-cms-key="project_card.featured"]'), null);
  });

  test('each card has its tags, area, status, summary and a prefilled help link', async () => {
    // Cards show the project's tags, as Our impact's cards do (one labelling everywhere).
    const education = await db('project_tags').where({ slug: 'education' }).first('id');
    await db('project_tag_links').insert({ project_id: ctx.school, tag_id: education.id }).onConflict(['project_id', 'tag_id']).ignore();
    const card = await cardOf(ctx.school);
    assert.equal(text(card.querySelector('.content-card__title a')), 'Project pages-school');
    assert.equal(card.querySelector('.content-card__title a').getAttribute('href'), '/projects/pages-school');
    assert.equal(text(card.querySelector('.pill[data-cms-source^="project_tag:"]')), 'Education');
    assert.equal(card.querySelector('.pill[data-cms-source^="focus_area:"]'), null, 'no focus-area pill');
    assert.ok(text(card).includes('Area of pages-school'));
    assert.equal(text(card.querySelector('[data-cms-key="project_card.status.active"]')), 'Active');
    assert.ok(text(card).includes('x'.repeat(100)), 'summary shown');
    assert.ok(!text(card).includes('x'.repeat(300)), 'long summaries are shortened on cards');
    const help = card.querySelector('[data-cms-key="project_card.help"]');
    assert.equal(help.getAttribute('href'), '/get-involved?project=pages-school');
    assert.equal(help.getAttribute('class'), 'button button--primary', 'the same primary button as the project page (DP-3)');
    // An active project without a goal (brief 2.3.5): "Ongoing since" its start year,
    // and no bar.
    assert.equal(text(card.querySelector('.progress__label')), 'Ongoing since 2026');
    assert.equal(card.querySelector('progress'), null);
  });
});

describe('example data, photos and stories (§2.3, §2.5)', () => {
  before(async () => {
    ctx.example = await makeProject('pages-example', { focusKey: 'water', isExample: true });
    const [bp] = await db('business_profiles').insert({ project_id: ctx.example, slug: 'pages-example-co', started_on: '2026-01-05', is_published: true, is_example: true }).returning('id');
    ctx.exampleBusiness = bp.id;
    await entry({ projectId: ctx.example, visitDate: '2026-02-02', values: { pages_people: 100 }, status: 'approved' });
  });

  test('example projects show the Example badge and disappear when the setting is off', async () => {
    await setShowExamples(true);
    assert.ok((await cardOf(ctx.example)).querySelector('[data-cms-key="global.example_badge"]'));
    assert.equal((await cardOf(ctx.bakery)).querySelector('[data-cms-key="global.example_badge"]'), null, 'real projects have no badge');
    // The all-projects figure, as the public results API serves it.
    const people = async () => (await request.get('/api/public/results').expect(200)).body.find((r) => r.key === 'pages_people');
    const on = await people();
    assert.equal(on.value, 112);
    assert.equal(on.isExample, true, 'a figure that includes example entries is flagged for its badge');
    assert.ok((await get('/our-businesses/pages-example-co')).querySelector(`[data-cms-source="business:${ctx.exampleBusiness}"]`));

    await setShowExamples(false);
    try {
      assert.equal(await cardOf(ctx.example), null);
      assert.equal((await get('/our-work/basic-needs')).querySelector(`[data-cms-source="project:${ctx.example}"]`), null);
      const off = await people();
      assert.equal(off.value, 12);
      assert.equal(off.isExample, false);
      await request.get('/projects/pages-example').expect(404);
      await request.get('/our-businesses/pages-example-co').expect(404);
    } finally {
      await setShowExamples(true);
    }
  });

  test('a real business’s figure taken from a sample entry carries its own badge', async () => {
    const sample = await entry({ projectId: ctx.bakery, visitDate: '2026-05-01', values: { employees: 9 }, status: 'approved', isExample: true });
    try {
      let items = (await get('/our-businesses/pages-bakery-co')).querySelectorAll('.business-figures__item');
      assert.equal(text(items[0].querySelector('.figure__number')), '9');
      assert.ok(items[0].querySelector('[data-cms-key="global.example_badge"]'), 'people employed comes from a sample entry');
      assert.equal(items[1].querySelector('[data-cms-key="global.example_badge"]'), null, 'self-sustaining progress does not');
      await setShowExamples(false);
      items = (await get('/our-businesses/pages-bakery-co')).querySelectorAll('.business-figures__item');
      assert.equal(text(items[0].querySelector('.figure__number')), '6', 'back to the latest real entry');
    } finally {
      await db('field_reports').where({ id: sample }).update({ status: 'withdrawn' });
      await setShowExamples(true);
    }
  });

  // §2.3: hiding example data hides everything built from it, progress included, and
  // while shown, progress made of sample entries carries the badge on a real project.
  test('a real project’s progress from sample entries is badged, and hidden with the setting', async () => {
    const projectId = await makeProject('pages-real-sampled', { focusKey: 'jobs' });
    await makeMetric('pages_goal_sampled');
    await setGoal(projectId, 'pages_goal_sampled', 10);
    const today = await staffToday();
    await entry({ projectId, visitDate: addDays(today, -39), values: { pages_goal_sampled: 4 }, status: 'approved', isExample: true });

    await setShowExamples(true);
    let card = await cardOf(projectId);
    assert.equal(card.querySelector('progress').getAttribute('value'), '4');
    assert.ok(card.querySelector('[data-cms-key="global.example_badge"]'), 'the card says its progress is sample data');
    let page = await get('/projects/pages-real-sampled');
    assert.ok(page.querySelector('[aria-labelledby="project-progress-heading"] [data-cms-key="global.example_badge"]'));
    assert.equal(page.querySelector('[aria-labelledby="project-progress-heading"] progress').getAttribute('value'), '4');

    await setShowExamples(false);
    try {
      card = await cardOf(projectId);
      assert.equal(card.querySelector('progress').getAttribute('value'), '0', 'as if the sample entry did not exist');
      assert.equal(card.querySelector('[data-cms-key="global.example_badge"]'), null);
      assert.equal(card.querySelector('[data-cms-key="project_card.last_update"]'), null, 'no last update from a hidden entry');
      page = await get('/projects/pages-real-sampled');
      assert.equal(page.querySelector('[aria-labelledby="project-progress-heading"] progress').getAttribute('value'), '0');
      assert.equal(page.querySelector('main [data-cms-key="global.example_badge"]'), null);
    } finally {
      await setShowExamples(true);
    }
  });

  test('only consented, approved photos from approved entries are shown', async () => {
    const report = await entry({ projectId: ctx.school, visitDate: '2026-03-01', status: 'approved' });
    const pending = await entry({ projectId: ctx.school, visitDate: '2026-03-02' });
    const okConsent = await consent();
    const noPhotoConsent = await consent({ allowsPhoto: false });
    const shown = [await photo(report, { people: 'none', alt: 'A school roof' }), await photo(report, { people: 'yes', consentId: okConsent })];
    const hidden = [
      await photo(report, { people: 'yes' }), // nobody's consent recorded
      await photo(report, { people: 'unknown' }),
      await photo(report, { people: 'yes', consentId: noPhotoConsent }),
      await photo(report, { people: 'none', reviewStatus: 'pending' }),
      await photo(pending, { people: 'none' }), // its entry isn't approved
      // "No people" yet linked to someone who refused photos: a linked consent means
      // someone is shown, and their refusal wins (§2.5).
      await photo(report, { people: 'none', consentId: noPhotoConsent }),
    ];
    const doc = await get('/projects/pages-school');
    const ids = doc.querySelectorAll('.slider__track [data-cms-source^="media:"]').map((el) => el.getAttribute('data-cms-source').slice(6));
    assert.deepEqual(ids.sort(), [...shown].sort());
    for (const id of hidden) assert.ok(!doc.text.includes(id) && !doc.toString().includes(id), `photo ${id} is not on the page`);
    const img = doc.querySelector(`[data-cms-source="media:${shown[0]}"] img`);
    assert.equal(img.getAttribute('src'), `/media/${shown[0]}?size=thumb`);
    assert.equal(img.getAttribute('alt'), 'A school roof');
    assert.deepEqual([img.getAttribute('width'), img.getAttribute('height')], ['400', '300']);
    // The field updates at the foot of the page: the approved entry with its first
    // usable photo, its date and kind; never the entry still waiting for review, and
    // never the field worker's note (user request, 2026-12-01).
    await db('field_reports').where({ id: report }).update({ note: 'Private note: Test person was there.' });
    const withUpdates = await get('/projects/pages-school');
    const update = withUpdates.querySelector(`.updates-track .update-card[data-cms-source="field_report:${report}"]`);
    assert.ok(update, 'the approved entry is an update');
    assert.equal(withUpdates.querySelector(`[data-cms-source="field_report:${pending}"]`), null, 'not the waiting one');
    assert.equal(text(update.querySelector('[data-cms-key="project.updates.date"]')), 'Mar 1, 2026');
    assert.equal(text(update.querySelector('[data-cms-key="project.updates.type.business_metrics"]')), 'Business numbers');
    // A record type, so the neutral badge, not the focus-area pill (DP-17).
    assert.equal(update.querySelector('[data-cms-key="project.updates.type.business_metrics"]').getAttribute('class'), 'badge');
    assert.ok(shown.includes(update.querySelector('figure').getAttribute('data-cms-source').slice(6)), 'one of its usable photos');
    assert.ok(!withUpdates.text.includes('Private note'), 'no note');
    // The slider sits below the hero, so every photo loads lazily (§16 budgets,
    // tests/api/budgets.test.js): the first as it nears the screen, the rest as needed.
    assert.deepEqual(doc.querySelectorAll('.slider__track img').map((i) => i.getAttribute('loading')), ['lazy', 'lazy']);
    assert.ok(doc.querySelector('[data-slider-controls] [data-slider-next]'), 'two photos: the arrows');

    // Withdrawing the consent removes the photo at once (§9.9).
    await db('consent_records').where({ id: okConsent }).update({ withdrawn_at: new Date(), withdrawal_reason: 'Asked to be removed' });
    const after = await get('/projects/pages-school');
    assert.equal(after.querySelector(`[data-cms-source="media:${shown[1]}"]`), null);
    // The card's cover falls back to the newest usable photo.
    const card = await cardOf(ctx.school);
    assert.equal(card.querySelector('img').getAttribute('src'), `/media/${shown[0]}?size=thumb`);
  });

  test('published stories appear where their project does, until consent is withdrawn', async () => {
    const c = await consent();
    const storyId = await publishedStory(ctx.school, c, 'A story from the school');
    const noStoryConsent = await consent({ allowsStory: false });
    const hiddenStory = await publishedStory(ctx.school, noStoryConsent, 'A story without consent');

    // Stories are no longer on the project page (its dashboard, DECISIONS §49).
    assert.equal((await get('/projects/pages-school')).querySelector(`[data-cms-source="story:${storyId}"]`), null);
    for (const path of ['/about/impact', '/our-work/education']) {
      const doc = await get(path);
      const story = doc.querySelector(`[data-cms-source="story:${storyId}"]`);
      assert.ok(story, `${path}: story shown`);
      assert.equal(text(story.querySelector('h3')), 'A story from the school');
      assert.deepEqual(story.querySelectorAll('p').map(text).slice(0, 2), ['First paragraph.', 'Second paragraph.']);
      assert.equal(doc.querySelector(`[data-cms-source="story:${hiddenStory}"]`), null, `${path}: no story without story consent`);
      assert.ok(!doc.text.includes('Test person'), `${path}: no names`);
    }

    await db('consent_records').where({ id: c }).update({ withdrawn_at: new Date(), withdrawal_reason: 'Changed their mind' });
    for (const path of ['/about/impact', '/our-work/education']) {
      assert.equal((await get(path)).querySelector(`[data-cms-source="story:${storyId}"]`), null, `${path}: withdrawn story gone`);
    }
  });

  test('a story names its person only when the consent allows the name (§5.2)', async () => {
    const named = await publishedStory(ctx.school, await consent({ allowsName: true, name: 'Named Person' }), 'A named story');
    const story = (await get('/our-work/education')).querySelector(`[data-cms-source="story:${named}"]`);
    assert.equal(text(story.querySelector('[data-cms-key="project.stories.name"]')), '— Named Person');
  });
});

describe('every word is CMS text or marked data (§8.1), nothing the CSP blocks (§15)', () => {
  test('the data pages, with data on them', async () => {
    const paths = [
      '/about/impact',
      '/our-work/education',
      '/our-work/basic-needs',
      '/our-work/job-creation',
      '/our-businesses/pages-bakery-co',
      '/projects/pages-bakery',
      '/projects/pages-school',
      '/projects/pages-featured',
    ];
    for (const path of paths) {
      const doc = await get(path);
      assert.deepEqual(unmarkedText(doc.querySelector('body')), [], `${path}: text outside the CMS`);
      assert.deepEqual(unmarkedImages(doc), [], `${path}: images outside the CMS`);
      assert.deepEqual(cspProblems(doc), [], `${path}: CSP`);
      // Every figure on the page shows its date (§2.2), except on a project's dashboard,
      // which shows the numbers alone (user request, 2026-12-01).
      if (!path.startsWith('/projects/')) for (const fig of doc.querySelectorAll('.figure')) assert.ok(fig.querySelector('[data-cms-key="impact.results.as_of"]'), `${path}: figure without As of`);
    }
  });

  test('the editor sees where dynamic content comes from (?edit=1 is staff-only; public pages carry data-cms-source)', async () => {
    const doc = await get('/projects/pages-bakery');
    assert.equal(doc.querySelector('main h1').getAttribute('data-cms-source'), `project:${ctx.bakery}`);
    assert.ok(doc.querySelector('[aria-labelledby="project-results-heading"] [data-cms-source^="metric:"]'), 'results');
    assert.ok(doc.querySelector('[aria-labelledby="project-progress-heading"] .progress'), 'progress');
  });
});

// §6.3 "That pillar's results from data": a metric assigned to a pillar shows its Our
// impact figure there; a metric about all of SRCA's work (no pillar) shows on each
// pillar page counted over that pillar's projects, by the same rules as Our impact.
describe('Our work results: each pillar’s share of the figures (§6.3)', () => {
  const results = (doc) => doc.querySelector('[aria-labelledby="our-work-results-heading"]');
  const figure = (doc, key) => results(doc).querySelectorAll('.figure').find((f) => text(f.querySelector('.figure__label')) === `Label of ${key}`) ?? null;
  // The number and its date ("How we count this", with its count of entries, left the
  // public figures at the user's request, 2026-12-01).
  const shown = (f) => [text(f.querySelector('.figure__number')), text(f.querySelector('[data-cms-key="impact.results.as_of"]'))];
  const keys = ['pages_hours', 'pages_ready', 'pages_peak', 'pages_jobs_only'];

  before(async () => {
    await makeMetric('pages_hours', { unit: 'hours', aggregation: 'latest', period: 'month' });
    await makeMetric('pages_ready', { unit: 'percent', valueType: 'decimal', aggregation: 'latest' });
    await makeMetric('pages_peak', { aggregation: 'max' });
    await makeMetric('pages_jobs_only', { pillarKey: 'jobs' });
    const w1 = await makeProject('pages-split-water-1', { focusKey: 'water' });
    const w2 = await makeProject('pages-split-water-2', { focusKey: 'shelter' });
    const j1 = await makeProject('pages-split-jobs', { focusKey: 'jobs' });
    const approved = (projectId, visitDate, values) => entry({ projectId, visitDate, values, status: 'approved' });
    await approved(w1, '2026-09-10', { pages_hours: 5, pages_peak: 30 });
    await approved(w1, '2026-10-03', { pages_hours: 7, pages_ready: 40, pages_peak: 30 });
    await approved(w1, '2026-10-20', { pages_hours: 9 });
    await approved(w2, '2026-08-01', { pages_ready: 10 });
    await approved(w2, '2026-09-25', { pages_hours: 100, pages_ready: 25, pages_peak: 20 });
    await approved(j1, '2026-11-05', { pages_hours: 50, pages_ready: 90, pages_peak: 80, pages_jobs_only: 7 });
    // Waiting for review: never part of any figure.
    await entry({ projectId: w1, visitDate: '2026-11-20', values: { pages_hours: 999, pages_peak: 999 } });
  });

  after(async () => {
    // Earlier blocks read Our impact's first figure; a pillar metric would sort ahead of
    // it, so these stop being public in case this block ever moves up.
    await db('metric_definitions').whereIn('key', keys).update({ is_public: false });
  });

  test('a period metric counts only the pillar’s newest period, each project’s latest value', async () => {
    // Basic needs' newest month is October (w2's newest is September, so it is left
    // out); job creation's is November; Our impact's is November across all projects.
    assert.deepEqual(shown(figure(await get('/our-work/basic-needs'), 'pages_hours')), ['9', 'As of Oct 20, 2026']);
    assert.deepEqual(shown(figure(await get('/our-work/job-creation'), 'pages_hours')), ['50', 'As of Nov 5, 2026']);
    const all = (await publicResults()).find((r) => r.key === 'pages_hours');
    assert.equal(all.display.number, '50');
  });

  test('a percentage is averaged over the pillar’s projects, never added up', async () => {
    // Each project's latest value: 40 and 25 → 32.5%, not 65% (and not w2's older 10).
    assert.deepEqual(shown(figure(await get('/our-work/basic-needs'), 'pages_ready')), ['32.5%', 'As of Oct 3, 2026']);
    assert.deepEqual(shown(figure(await get('/our-work/job-creation'), 'pages_ready')), ['90%', 'As of Nov 5, 2026']);
  });

  test('a highest-value metric keeps the pillar’s own highest, with every entry that reached it', async () => {
    assert.deepEqual(shown(figure(await get('/our-work/basic-needs'), 'pages_peak')), ['30', 'As of Oct 3, 2026']);
    assert.deepEqual(shown(figure(await get('/our-work/job-creation'), 'pages_peak')), ['80', 'As of Nov 5, 2026']);
  });

  test('a metric assigned to a pillar shows only on that pillar’s page', async () => {
    assert.ok(figure(await get('/our-work/job-creation'), 'pages_jobs_only'));
    assert.equal(figure(await get('/our-work/basic-needs'), 'pages_jobs_only'), null);
    assert.equal(figure(await get('/our-work/education'), 'pages_jobs_only'), null);
  });

  test('example entries carry the badge on the pillar page and vanish with the setting (§2.3)', async () => {
    // pages_people: the bakery's real 12 on job creation, the example project's 100 on
    // basic needs (Our impact adds them: 112).
    const basic = figure(await get('/our-work/basic-needs'), 'pages_people');
    assert.equal(text(basic.querySelector('.figure__number')), '100');
    assert.ok(basic.querySelector('[data-cms-key="global.example_badge"]'));
    const jobs = figure(await get('/our-work/job-creation'), 'pages_people');
    assert.equal(text(jobs.querySelector('.figure__number')), '12');
    assert.equal(jobs.querySelector('[data-cms-key="global.example_badge"]'), null, 'no sample entry in this pillar’s figure');
    await setShowExamples(false);
    try {
      assert.equal(figure(await get('/our-work/basic-needs'), 'pages_people'), null);
    } finally {
      await setShowExamples(true);
    }
  });

  test('every figure still shows its date and only CMS words', async () => {
    for (const path of ['/our-work/basic-needs', '/our-work/job-creation']) {
      const doc = await get(path);
      assert.ok(results(doc).querySelectorAll('.figure').length >= 4, path);
      assert.deepEqual(unmarkedText(doc.querySelector('body')), [], `${path}: text outside the CMS`);
      for (const fig of doc.querySelectorAll('.figure')) assert.ok(fig.querySelector('[data-cms-key="impact.results.as_of"]'), `${path}: figure without As of`);
    }
  });
});
