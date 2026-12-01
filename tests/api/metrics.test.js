// Metric definitions (§9.6, §4: admins edit and approve, editors and viewers view) and
// the approval gate in front of v_public_results (§5.3, §21.1 #6): only an approved,
// public metric with published text reaches the public results, and changing how a
// number is counted takes its approval away. Also "Where does this number come from?"
// (§9.7 provenance).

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
const flashOf = async (who, url) => /class="toast__text">([^<]*)</.exec((await page(who, url).expect(200)).text)?.[1] ?? '';

const metric = (key) => db('metric_definitions').where({ key }).first();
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
  await form(reviewer, `/admin/entries/${id}/approve`, { expectedVersion: 1 }).expect(303);
  assert.equal((await db('field_reports').where({ id }).first('status')).status, 'approved');
  return id;
}

before(async () => {
  await resetRateLimits();
  admin = await session(['admin']);
  editor = await session(['editor']);
  viewer = await session(['viewer']);
  reviewer = await session(['editor']);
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
  await db('project_assignments').insert({ project_id: project, user_id: worker.id });
});

describe('who may do what (§4)', () => {
  test('admins, editors and viewers can read the numbers; only admins change or approve them', async () => {
    const people = await metric('people_served');
    for (const who of [admin, editor, viewer]) {
      const list = await page(who, '/admin/projects/numbers').expect(200);
      assert.match(list.text, /People served/);
      await page(who, `/admin/projects/numbers/${people.id}`).expect(200);
    }
    const asEditor = await page(editor, `/admin/projects/numbers/${people.id}`).expect(200);
    assert.doesNotMatch(asEditor.text, /Approve for the public site/);
    assert.match(asEditor.text, /Only admins change how a number is counted/);
    for (const who of [editor, viewer]) {
      await form(who, `/admin/projects/numbers/${people.id}/settings`, settingsForm(people, { isPublic: 'on' })).expect(403);
      await form(who, `/admin/projects/numbers/${people.id}/approve`).expect(403);
      await form(who, `/admin/projects/numbers/${people.id}/text`, { label: 'Changed', action: 'publish' }).expect(403);
      await page(who, '/admin/projects/numbers/new').expect(403);
    }
    const after = await metric('people_served');
    assert.equal(after.is_public, false);
    assert.equal(after.approved_at, null);
  });
});

describe('approval gate (§5.3 v_public_results, §21.1 #6)', () => {
  test('a placeholder meaning cannot be approved', async () => {
    const m = await metric('attendance');
    await form(admin, `/admin/projects/numbers/${m.id}/approve`).expect(303);
    assert.equal((await metric('attendance')).approved_at, null);
    assert.match(await flashOf(admin, `/admin/projects/numbers/${m.id}`), /in SRCA’s own words/);
  });

  test('only an approved, public number reaches the public results, and a counting change takes approval away', async () => {
    const m = await metric('attendance');
    await approvedEntry(m.id, 30, addDays(today, -1));
    await approvedEntry(m.id, 34, today);
    assert.equal(await publicResult(m.id), undefined, 'a draft metric is not public');

    // Switched public but not approved: still not shown.
    await form(admin, `/admin/projects/numbers/${m.id}/settings`, settingsForm(m, { isPublic: 'on' })).expect(303);
    assert.equal((await metric('attendance')).is_public, true);
    assert.equal(await publicResult(m.id), undefined, 'public but not approved');

    // SRCA's own meaning, published, then approved.
    await form(admin, `/admin/projects/numbers/${m.id}/text`, {
      label: 'Attendance',
      definitionText: 'Example meaning written for the test: learners present on the visit day.',
      dedupeRuleText: 'Example: each visit counts once.',
      action: 'publish',
    }).expect(303);
    await form(admin, `/admin/projects/numbers/${m.id}/approve`).expect(303);
    const approved = await metric('attendance');
    assert.equal(approved.approved_by, admin.id);
    assert.ok(approved.approved_at);
    const result = await publicResult(m.id);
    assert.ok(result, 'approved and public');
    // Attendance is "latest within the month": the project's newest value.
    assert.equal(Number(result.value), 34);
    assert.equal(result.as_of_date, today);
    assert.equal(result.source_report_count, 1);
    const [a] = await db('audit_log').where({ action: 'metric.approve', entity_id: String(m.id) });
    assert.equal(a.actor_user_id, admin.id);

    // The public API reads the same view.
    const api = await request.get('/api/public/results').expect(200);
    assert.ok(Array.isArray(api.body), 'the API answers a list');
    assert.ok(
      api.body.some((r) => r.key === 'attendance' && r.value === 34 && r.asOf === today && r.definition.startsWith('Example meaning')),
      'the public results API lists it with its value, date and meaning',
    );

    // Showing it publicly is not a counting change: approval stays.
    await form(admin, `/admin/projects/numbers/${m.id}/settings`, settingsForm(approved, { pillarId: '' })).expect(303);
    assert.ok((await metric('attendance')).approved_at, 'moving it to another pillar keeps approval');

    // Adding entries up instead of taking the latest changes the figure: approval goes.
    const now = await metric('attendance');
    await form(admin, `/admin/projects/numbers/${m.id}/settings`, settingsForm(now, { aggregation: 'sum' })).expect(303);
    const cleared = await metric('attendance');
    assert.equal(cleared.aggregation, 'sum');
    assert.equal(cleared.approved_at, null);
    assert.equal(await publicResult(m.id), undefined);
    assert.match(await flashOf(admin, `/admin/projects/numbers/${m.id}`), /approval was removed/);

    // Removing approval by hand also takes it off at once.
    await form(admin, `/admin/projects/numbers/${m.id}/approve`).expect(303);
    assert.ok(await publicResult(m.id));
    await form(admin, `/admin/projects/numbers/${m.id}/unapprove`).expect(303);
    assert.equal(await publicResult(m.id), undefined);
    assert.equal((await db('audit_log').where({ action: 'metric.unapprove', entity_id: String(m.id) })).length, 1);
  });

  test('an approved number can’t publish the setup placeholder or an empty meaning', async () => {
    const [{ id }] = await db('metric_definitions')
      .insert({ key: 'placeholder_guard_test', unit: 'people', value_type: 'integer', aggregation: 'sum', period: 'all_time', is_public: true, is_example: true })
      .returning('id');
    // Version 1 is the seed's kind of placeholder text, published but never approvable.
    await form(admin, `/admin/projects/numbers/${id}/text`, {
      label: 'Placeholder guard',
      definitionText: 'Needs SRCA definition: who is counted.',
      dedupeRuleText: 'Needs SRCA definition: how we avoid counting twice.',
      action: 'publish',
    }).expect(303);
    const v1 = (await db('metric_definitions').where({ id }).first()).published_version_id;
    // A real meaning with the placeholder counting rule is not approvable either.
    await form(admin, `/admin/projects/numbers/${id}/text`, { label: 'Placeholder guard', definitionText: 'Example meaning for the test.', dedupeRuleText: 'Needs SRCA definition: how we avoid counting twice.', action: 'publish' }).expect(303);
    await form(admin, `/admin/projects/numbers/${id}/approve`).expect(303);
    assert.equal((await db('metric_definitions').where({ id }).first()).approved_at, null, 'the placeholder counting rule blocks approval');
    assert.match(await flashOf(admin, `/admin/projects/numbers/${id}`), /how you avoid counting twice/);
    // An empty counting rule is fine.
    await form(admin, `/admin/projects/numbers/${id}/text`, { label: 'Placeholder guard', definitionText: 'Example meaning for the test.', dedupeRuleText: '', action: 'publish' }).expect(303);
    await form(admin, `/admin/projects/numbers/${id}/approve`).expect(303);
    assert.ok((await db('metric_definitions').where({ id }).first()).approved_at);
    await approvedEntry(id, 9);
    assert.equal((await request.get('/api/public/results').expect(200)).body.find((r) => r.key === 'placeholder_guard_test')?.definition, 'Example meaning for the test.');

    // Restoring the placeholder version and publishing it is refused: the draft is kept,
    // the website keeps SRCA's words.
    await form(admin, `/admin/projects/numbers/${id}/text/restore/${v1}`).expect(303);
    const restored = await db('metric_definition_versions').where({ id: (await db('metric_definitions').where({ id }).first()).draft_version_id }).first();
    const res = await form(admin, `/admin/projects/numbers/${id}/text`, {
      label: restored.label,
      definitionText: restored.definition_text,
      dedupeRuleText: restored.dedupe_rule_text,
      action: 'publish',
    }).expect(422);
    assert.match(res.text, /This number is approved, so its text is on the website/);
    // So is an emptied meaning.
    await form(admin, `/admin/projects/numbers/${id}/text`, { label: 'Placeholder guard', definitionText: '', action: 'publish' }).expect(422);
    const row = await db('metric_definitions').where({ id }).first();
    assert.ok(row.approved_at, 'still approved');
    assert.notEqual(row.draft_version_id, row.published_version_id, 'the refused text stays a draft');
    const live = await db('metric_definition_versions').where({ id: row.published_version_id }).first();
    assert.equal(live.definition_text, 'Example meaning for the test.');
    const api = (await request.get('/api/public/results').expect(200)).body.find((r) => r.key === 'placeholder_guard_test');
    assert.equal(api.definition, 'Example meaning for the test.');
    assert.equal(api.countingRule, null);
    const impact = await request.get('/about/impact').expect(200);
    assert.match(impact.text, /Example meaning for the test\./, 'Our impact shows the approved meaning');
    assert.doesNotMatch(impact.text, /Needs SRCA definition/);

    // A number that isn't approved may still publish draft wording (the field app shows its label).
    await form(admin, `/admin/projects/numbers/${id}/unapprove`).expect(303);
    await form(admin, `/admin/projects/numbers/${id}/text`, { label: 'Placeholder guard', definitionText: '', action: 'publish' }).expect(303);
  });

  test('a stale settings form is refused instead of overwriting someone else’s change', async () => {
    const m = await metric('hours_worked');
    const res = await form(admin, `/admin/projects/numbers/${m.id}/settings`, settingsForm(m, { unit: 'hours of work', expectedUpdatedAt: new Date(0).toISOString() })).expect(422);
    assert.match(res.text, /Someone else changed this number/);
    assert.equal((await metric('hours_worked')).unit, 'hours');
  });
});

describe('adding a number and its text versions (§9.6, §5.1)', () => {
  test('a new number gets a key from its name, published text, and starts off the website', async () => {
    const res = await form(admin, '/admin/projects/numbers', {
      label: 'Wells repaired',
      definitionText: 'Example meaning for the test.',
      unit: 'wells',
      valueType: 'integer',
      aggregation: 'sum',
      period: 'all_time',
      pillarId: '',
    }).expect(303);
    const row = await metric('wells_repaired');
    assert.ok(row, 'key made from the name');
    assert.equal(res.headers.location, `/admin/projects/numbers/${row.id}`);
    assert.equal(row.is_public, false);
    assert.equal(row.approved_at, null);
    assert.equal(row.published_version_id, row.draft_version_id);
    assert.equal((await db('metric_definition_versions').where({ id: row.published_version_id }).first()).label, 'Wells repaired');

    // A second one with the same name gets its own key.
    await form(admin, '/admin/projects/numbers', { label: 'Wells repaired', unit: 'wells', valueType: 'integer', aggregation: 'sum', period: 'all_time' }).expect(303);
    assert.ok(await metric('wells_repaired_2'));

    // Money without a currency is in SBD (§5.2).
    await form(admin, '/admin/projects/numbers', { label: 'Example sales', unit: 'SBD', valueType: 'currency', aggregation: 'latest', period: 'month' }).expect(303);
    assert.equal((await metric('example_sales')).currency, 'SBD');

    // A missing name is a form error, not a crash.
    const bad = await form(admin, '/admin/projects/numbers', { label: '', unit: '', valueType: 'integer', aggregation: 'sum', period: 'all_time' }).expect(422);
    assert.match(bad.text, /Give the number a name/);
  });

  test('saving a draft keeps the published text until publish, and an earlier version can be restored', async () => {
    const m = await metric('employees');
    const liveBefore = m.published_version_id;
    await form(admin, `/admin/projects/numbers/${m.id}/text`, { label: 'People employed', definitionText: 'Example draft meaning.', action: 'save' }).expect(303);
    const drafted = await metric('employees');
    assert.equal(drafted.published_version_id, liveBefore, 'the published text stays');
    assert.notEqual(drafted.draft_version_id, liveBefore);
    const show = await page(viewer, `/admin/projects/numbers/${m.id}`).expect(200);
    assert.match(show.text, /See earlier versions/);

    await form(admin, `/admin/projects/numbers/${m.id}/text`, { label: 'People employed', definitionText: 'Example draft meaning.', action: 'publish' }).expect(303);
    const published = await metric('employees');
    assert.equal(published.published_version_id, published.draft_version_id);
    await form(admin, `/admin/projects/numbers/${m.id}/text/restore/${liveBefore}`).expect(303);
    const restored = await db('metric_definition_versions').where({ id: (await metric('employees')).draft_version_id }).first();
    assert.equal(restored.label, 'Employees');
    // Another number's version can't be restored into this one.
    const other = await metric('people_served');
    await form(admin, `/admin/projects/numbers/${m.id}/text/restore/${other.published_version_id}`).expect(404);
  });
});

describe('where a number comes from (§9.7 provenance)', () => {
  test('lists exactly the approved entries the public figure uses', async () => {
    const [{ id }] = await db('metric_definitions')
      .insert({ key: 'provenance_test', unit: 'people', value_type: 'integer', aggregation: 'sum', period: 'all_time', is_public: true, is_example: true })
      .returning('id');
    await form(admin, `/admin/projects/numbers/${id}/text`, { label: 'Provenance test', definitionText: 'Example meaning for the test.', action: 'publish' }).expect(303);
    await form(admin, `/admin/projects/numbers/${id}/approve`).expect(303);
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
