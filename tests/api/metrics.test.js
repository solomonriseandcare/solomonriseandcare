// Metric definitions (§9.6, §4: admins edit and approve, editors and viewers view) and
// the approval gate in front of v_public_results (§5.3, §21.1 #6): only an approved,
// public metric with published text reaches the public results, and changing how a
// number is counted takes its approval away. Also "Where does this number come from?"
// (§9.7 provenance). The Numbers we count screens went (brief 2.13: Projects → Tags &
// indicators, tests/api/tags-indicators.test.js), so the gate is tested on the
// services those screens and the field app share.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() signs in an admin, a second admin standing in for the old editor
// and reviewer roles (R23), a viewer and a field worker, and makes a school project with
// the worker on its team. Numbers reach the public results only through approved field
// entries, so approvedEntry() posts an entry through the real field API and approves it,
// the way real numbers arrive. act() calls the metrics services the way the removed
// screens did and keeps a refusal's message, so a test can check what a person would
// have been told.
// Why it matters: a public figure is a promise to donors. It may show only when an
// admin has approved what it counts and how, and changing how it is counted must take it
// off the website until approved again.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function session(roles) {
  const { id, cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  return { id, cookie, csrf: res.body.csrfToken };
}
const page = (who, url) => request.get(url).set('Cookie', who.cookie);
const form = (who, url, body = {}) => request.post(url).set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).type('form').send(body);

// The metric row by key, and the metrics service the tests call.
const metric = (key) => db('metric_definitions').where({ key }).first();
const M = await import('../../src/services/metrics.js');
let asAdmin;
let lastMessage = '';
/** A service call as the old form made it: a refusal (4xx) is kept as the message the page showed. */
async function act(fn) {
  try {
    const out = await fn();
    lastMessage = '';
    return out;
  } catch (err) {
    if (!(err.status >= 400 && err.status < 500) && err.name !== 'ZodError') throw err;
    lastMessage = err.issues?.[0]?.message ?? err.message;
    return null;
  }
}
// Shortcuts for the actions an admin takes on a number, each through act().
const approve = (id) => act(() => M.approveMetric(id, asAdmin));
const unapprove = (id) => act(() => M.removeMetricApproval(id, asAdmin));
const settings = (id, body) => act(() => M.updateMetricSettings(id, body, { ...asAdmin, expectedUpdatedAt: body.expectedUpdatedAt }));
async function text(id, { action, ...body }) {
  return act(async () => {
    await M.saveMetricText(id, body, asAdmin);
    return action === 'publish' ? M.publishMetricText(id, asAdmin) : null;
  });
}
// The public figure for a metric, or undefined when the gate keeps it off the website.
const publicResult = (id) => db('v_public_results').where({ metric_definition_id: id }).first();

/** The settings form as the page sends it, from the stored row. */
function settingsForm(row, overrides = {}) {
  return {
    unit: row.unit,
    valueType: row.value_type,
    currency: row.currency ?? '',
    aggregation: row.aggregation,
    period: row.period,
    pillarId: row.pillar_id ?? '',
    ...(row.is_public ? { isPublic: 'on' } : {}),
    expectedUpdatedAt: row.updated_at.toISOString(),
    ...overrides,
  };
}

let admin;
let editor;
let viewer;
let worker;
let reviewer;
let project;

/** An approved field entry with one value of the metric, made through the real API. */
async function approvedEntry(metricId, value, visitDate = today) {
  const id = randomUUID();
  await request
    .post('/api/field/reports')
    .set('Cookie', worker.cookie)
    .set('X-SRCA-Client', 'field')
    .send({
      id,
      projectId: project,
      entryType: 'visit',
      visitDate,
      deviceCreatedAt: new Date().toISOString(),
      note: 'Example visit',
      checkinIds: [],
      metrics: { [metricId]: value },
      gps: { status: 'denied' },
      consentIds: [],
      photoIds: [],
      appVersion: 'test-1',
    })
    .expect(201);
  await form(reviewer, `/admin/projects/review/${id}/approve`, { expectedVersion: 1 }).expect(303);
  assert.equal((await db('field_reports').where({ id }).first('status')).status, 'approved');
  return id;
}

before(async () => {
  await resetRateLimits();
  admin = await session(['admin']);
  // Final polish R23: the Website editor opens only the Website now, so the staff member who does this work here is an admin (team lane's list, integration).
  editor = await session(['admin']);
  viewer = await session(['viewer']);
  // Final polish R23: the Website editor opens only the Website now, so the staff member who does this work here is an admin (team lane's list, integration).
  reviewer = await session(['admin']);
  worker = await signedInCookie(['field']);
  const type = await db('project_types').where({ name: 'School / education' }).first();
  const [p] = await db('projects')
    .insert({
      slug: 'metrics-test-school',
      name: 'Metrics test school',
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id,
      province_id: (await db('provinces').first('id')).id,
      area_label: 'Example area',
      start_date: addDays(today, -30),
      status: 'active',
      is_example: true,
    })
    .returning('id');
  project = p.id;
  asAdmin = { user: { id: admin.id, roles: ['admin'] } };
  await db('project_assignments').insert({ project_id: project, user_id: worker.id });
});

// §4: admins change and approve; viewers read; a Website editor can't open the
// indicator screens at all since R23.
describe('who may do what (§4)', () => {
  test('admins and viewers can read an indicator; only admins change or approve it; a Website editor opens neither (R23)', async () => {
    const people = await metric('people_served');
    for (const who of [admin, viewer]) {
      await page(who, `/admin/projects/indicators/${people.id}`).expect(200);
      await page(who, '/admin/projects/tags').expect(200);
    }
    const websiteEditor = await session(['editor']);
    await page(websiteEditor, `/admin/projects/indicators/${people.id}`).expect(403);
    await page(websiteEditor, '/admin/projects/tags').expect(403);
    for (const who of [websiteEditor, viewer]) {
      await form(who, `/admin/projects/indicators/${people.id}`, { label: 'Changed', unit: 'people', aggregation: 'sum' }).expect(403);
      await form(who, `/admin/projects/indicators/${people.id}/website`, { on: '1' }).expect(403);
      await form(who, '/admin/projects/indicators', { label: 'New', unit: 'things' }).expect(403);
    }
    // The old Numbers we count addresses lead to their new place.
    assert.equal((await page(viewer, '/admin/projects/numbers').expect(301)).headers.location, '/admin/projects/tags#indicators');
    assert.equal((await page(viewer, `/admin/projects/numbers/${people.id}`).expect(301)).headers.location, `/admin/projects/indicators/${people.id}`);
  });
});

// The gate in front of v_public_results (§21.1 #6): only an approved, public metric
// with a real published meaning reaches the public, and a counting change removes the
// approval.
describe('approval gate (§5.3 v_public_results, §21.1 #6)', () => {
  test('a placeholder meaning cannot be approved', async () => {
    const m = await metric('attendance');
    await approve(m.id);
    assert.equal((await metric('attendance')).approved_at, null);
    assert.match(lastMessage, /in SRCA’s own words/);
  });

  test('only an approved, public number reaches the public results, and a counting change takes approval away', async () => {
    const m = await metric('attendance');
    await approvedEntry(m.id, 30, addDays(today, -1));
    await approvedEntry(m.id, 34, today);
    assert.equal(await publicResult(m.id), undefined, 'a draft metric is not public');

    await settings(m.id, settingsForm(m, { isPublic: 'on' }));
    assert.equal((await metric('attendance')).is_public, true);
    assert.equal(await publicResult(m.id), undefined, 'public but not approved');

    await text(m.id, {
      label: 'Attendance',
      definitionText: 'Example meaning written for the test: learners present on the visit day.',
      dedupeRuleText: 'Example: each visit counts once.',
      action: 'publish',
    });
    await approve(m.id);
    const approved = await metric('attendance');
    assert.equal(approved.approved_by, admin.id);
    const result = await publicResult(m.id);
    assert.ok(result, 'approved and public');
    assert.equal(Number(result.value), 34);
    assert.equal(result.as_of_date, today);
    const api = await request.get('/api/public/results').expect(200);
    assert.ok(api.body.some((r) => r.key === 'attendance' && r.value === 34 && r.definition.startsWith('Example meaning')));

    await settings(m.id, settingsForm(approved, { pillarId: '' }));
    assert.ok((await metric('attendance')).approved_at, 'moving it to another pillar keeps approval');
    const now = await metric('attendance');
    await settings(m.id, settingsForm(now, { aggregation: 'sum' }));
    const cleared = await metric('attendance');
    assert.equal(cleared.aggregation, 'sum');
    assert.equal(cleared.approved_at, null);
    assert.equal(await publicResult(m.id), undefined);

    await approve(m.id);
    assert.ok(await publicResult(m.id));
    await unapprove(m.id);
    assert.equal(await publicResult(m.id), undefined);
    assert.equal((await db('audit_log').where({ action: 'metric.unapprove', entity_id: String(m.id) })).length, 1);
  });

  test('an approved number can’t publish the setup placeholder or an empty meaning', async () => {
    const [{ id }] = await db('metric_definitions')
      .insert({ key: 'placeholder_guard_test', unit: 'people', value_type: 'integer', aggregation: 'sum', period: 'all_time', is_public: true, is_example: true })
      .returning('id');
    await text(id, { label: 'Placeholder guard', definitionText: 'Needs SRCA definition: who is counted.', dedupeRuleText: 'Needs SRCA definition: how we avoid counting twice.', action: 'publish' });
    const v1 = (await db('metric_definitions').where({ id }).first()).published_version_id;
    await text(id, { label: 'Placeholder guard', definitionText: 'Example meaning for the test.', dedupeRuleText: 'Needs SRCA definition: how we avoid counting twice.', action: 'publish' });
    await approve(id);
    assert.equal((await db('metric_definitions').where({ id }).first()).approved_at, null, 'the placeholder counting rule blocks approval');
    assert.match(lastMessage, /how you avoid counting twice/);
    await text(id, { label: 'Placeholder guard', definitionText: 'Example meaning for the test.', dedupeRuleText: '', action: 'publish' });
    await approve(id);
    assert.ok((await db('metric_definitions').where({ id }).first()).approved_at);
    await approvedEntry(id, 9);

    await act(() => M.restoreMetricText(id, v1, asAdmin));
    const restored = await db('metric_definition_versions').where({ id: (await db('metric_definitions').where({ id }).first()).draft_version_id }).first();
    await text(id, { label: restored.label, definitionText: restored.definition_text, dedupeRuleText: restored.dedupe_rule_text, action: 'publish' });
    assert.match(lastMessage, /This number is approved, so its text is on the website/);
    await text(id, { label: 'Placeholder guard', definitionText: '', action: 'publish' });
    assert.match(lastMessage, /This number is approved/);
    const row = await db('metric_definitions').where({ id }).first();
    assert.ok(row.approved_at, 'still approved');
    const live = await db('metric_definition_versions').where({ id: row.published_version_id }).first();
    assert.equal(live.definition_text, 'Example meaning for the test.');
    const home = await request.get('/').expect(200);
    assert.doesNotMatch(home.text, /Needs SRCA definition/);
  });

  test('a stale settings form is refused instead of overwriting someone else’s change', async () => {
    const m = await metric('hours_worked');
    await settings(m.id, settingsForm(m, { unit: 'hours of work', expectedUpdatedAt: new Date(0).toISOString() }));
    assert.match(lastMessage, /Someone else changed this number/);
    assert.equal((await metric('hours_worked')).unit, 'hours');
  });
});

// A number's wording is versioned like website text: a draft never changes the
// published wording until it is published, and old versions can be restored.
describe('adding a number and its text versions (§9.6, §5.1)', () => {
  test('a new number gets a key from its name, published text, and starts off the website', async () => {
    await act(() => M.createMetric({ label: 'Wells repaired', definitionText: 'Example meaning for the test.', unit: 'wells', valueType: 'integer', aggregation: 'sum', period: 'all_time', pillarId: '' }, asAdmin));
    const row = await metric('wells_repaired');
    assert.ok(row, 'key made from the name');
    assert.equal(row.is_public, false);
    assert.equal(row.approved_at, null);
    assert.equal(row.published_version_id, row.draft_version_id);
    await act(() => M.createMetric({ label: 'Wells repaired', unit: 'wells', valueType: 'integer', aggregation: 'sum', period: 'all_time' }, asAdmin));
    assert.ok(await metric('wells_repaired_2'));
    await act(() => M.createMetric({ label: 'Example sales', unit: 'SBD', valueType: 'currency', aggregation: 'latest', period: 'month' }, asAdmin));
    assert.equal((await metric('example_sales')).currency, 'SBD');
    await act(() => M.createMetric({ label: '', unit: '', valueType: 'integer', aggregation: 'sum', period: 'all_time' }, asAdmin));
    assert.match(lastMessage, /Give the number a name/);
  });

  test('saving a draft keeps the published text until publish, and an earlier version can be restored', async () => {
    const m = await metric('employees');
    const liveBefore = m.published_version_id;
    await text(m.id, { label: 'People employed', definitionText: 'Example draft meaning.', action: 'save' });
    const drafted = await metric('employees');
    assert.equal(drafted.published_version_id, liveBefore, 'the published text stays');
    assert.notEqual(drafted.draft_version_id, liveBefore);
    await text(m.id, { label: 'People employed', definitionText: 'Example draft meaning.', action: 'publish' });
    const published = await metric('employees');
    assert.equal(published.published_version_id, published.draft_version_id);
    await act(() => M.restoreMetricText(m.id, liveBefore, asAdmin));
    const restored = await db('metric_definition_versions').where({ id: (await metric('employees')).draft_version_id }).first();
    assert.equal(restored.label, 'Employees');
    const other = await metric('people_served');
    await act(() => M.restoreMetricText(m.id, other.published_version_id, asAdmin));
    assert.match(lastMessage, /no longer exists/);
  });
});

// "Where does this number come from?": the list of entries behind a public figure must
// be exactly the ones the figure counts.
describe('where a number comes from (§9.7 provenance)', () => {
  test('lists exactly the approved entries the public figure uses', async () => {
    const [{ id }] = await db('metric_definitions')
      .insert({ key: 'provenance_test', unit: 'people', value_type: 'integer', aggregation: 'sum', period: 'all_time', is_public: true, is_example: true })
      .returning('id');
    await text(id, { label: 'Provenance test', definitionText: 'Example meaning for the test.', action: 'publish' });
    await approve(id);
    const a = await approvedEntry(id, 5);
    const b = await approvedEntry(id, 7);
    const res = await page(viewer, `/admin/projects/numbers/${id}/sources`).expect(200);
    assert.match(res.text, /Entries used \(2\)/);
    assert.match(res.text, new RegExp(`/admin/entries/${a}`));
    assert.match(res.text, new RegExp(`/admin/entries/${b}`));
    assert.match(res.text, /Shown as<\/dt><dd>12 people/);
    const perProject = await page(viewer, `/admin/projects/numbers/${id}/sources?projectId=${project}`).expect(200);
    assert.match(perProject.text, /The figure for Metrics test school/);
  });
});

describe('+ Add a new indicator on a project page (inline Save, 2026-12-03)', () => {
  const json = (who, body) => request.post('/admin/projects/indicators/add').set('Cookie', who.cookie).set('X-CSRF-Token', who.csrf).set('Accept', 'application/json').send(body);
  test('creates it at once and answers its id, name and unit; the same name again gives the same one; bad input and non-admins are refused', async () => {
    const label = `Inline trees ${randomUUID().slice(0, 6)}`;
    const made = await json(admin, { label, unit: 'trees', counting: 'active_now' }).expect(201);
    assert.equal(made.body.label, label);
    assert.equal(made.body.unit, 'trees');
    assert.equal(made.body.reused, false);
    assert.equal(made.body.publicOk, false);
    const row = await db('metric_definitions').where({ id: made.body.id }).first();
    assert.equal(row.aggregation, 'latest');
    const again = await json(admin, { label: label.toUpperCase(), unit: 'trees' }).expect(200);
    assert.deepEqual([again.body.id, again.body.reused], [made.body.id, true]);
    const bad = await json(admin, { label: '', unit: 'trees' }).expect(422);
    assert.match(bad.body.error.message, /name/);
    for (const who of [viewer, await session(['editor'])]) await json(who, { label: 'Nope', unit: 'x' }).expect(403);
  });
});
