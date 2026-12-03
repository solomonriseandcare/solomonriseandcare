// GET /api/public/results (§11.1) and the rules behind every public figure (§21.1 #6):
// only approved, non-withdrawn entries count; example data counts only while the
// show_example_data setting allows it; asOf is the latest visit date among the
// entries counted. Entries are written straight to the database in each state a
// review can leave them in, so these tests pin the public side of the rule whatever
// screen did the reviewing.
//
// Set-up: one app and database for the file. The fixture in before() is chosen so a
// mistake shows twice: the two approved entries add to 15 with a latest date of Apr 15,
// while every other review state carries 1000 on Jun 1, so letting any one of them
// count would change both the value and the date. Each test reads the public API
// anonymously; example data is switched back on before each test.

import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();

const ctx = {};

async function setShowExamples(on) {
  await db('settings').insert({ key: 'show_example_data', value: JSON.stringify(on) }).onConflict('key').merge();
}

/** A public metric approved by an admin, with published text (what v_public_metrics needs). */
async function makeMetric({ key, unit = 'people', valueType = 'integer', aggregation = 'sum', period = 'all_time', isPublic = true, approved = true, isExample = false, pillarKey = null }) {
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
      approved_at: approved ? db.fn.now() : null,
      is_example: isExample,
    })
    .returning('id');
  const [v] = await db('metric_definition_versions')
    .insert({ metric_definition_id: m.id, version_no: 1, label: `Label of ${key}`, definition_text: `What ${key} means.`, dedupe_rule_text: `How ${key} avoids double counting.` })
    .returning('id');
  await db('metric_definitions').where({ id: m.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return m.id;
}

async function makeProject(slug, { isExample = false } = {}) {
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const [focus] = await db('focus_areas').where({ key: 'water' }).select('id');
  const [province] = await db('provinces').orderBy('id').limit(1).select('id');
  const [p] = await db('projects')
    .insert({
      slug,
      name: `Project ${slug}`,
      project_type_id: type.id,
      focus_area_id: focus.id,
      province_id: province.id,
      area_label: 'Test area',
      status: 'active',
      start_date: '2026-01-05',
      is_published: true,
      is_example: isExample,
    })
    .returning('id');
  return p.id;
}

/** One field entry in a given review state, carrying one value of one metric. */
// A sent-back entry needs a review comment (database CHECK), so one is filled in
// for that state.
async function entry({ projectId, metricId, value, visitDate, status = 'approved', isExample = false }) {
  const id = randomUUID();
  await db('field_reports').insert({
    id,
    project_id: projectId,
    entry_type: 'people_served',
    submitted_by: ctx.fieldUser,
    device_created_at: new Date(),
    visit_date: visitDate,
    gps_status: 'skipped',
    status,
    reviewed_by: status === 'pending_review' ? null : ctx.reviewer,
    reviewed_at: status === 'pending_review' ? null : new Date(),
    // A sent-back entry always has a reason (field_reports_needs_changes_has_comment).
    review_comment: status === 'needs_changes' ? 'Please check the number.' : null,
    client_app_version: 'test',
    is_example: isExample,
  });
  await db('field_metric_values').insert({ report_id: id, metric_definition_id: metricId, value });
  return id;
}

// The whole public results list, and one figure from it by key.
const results = async () => (await request.get('/api/public/results').expect(200).expect('Content-Type', /json/)).body;
const byKey = async (key) => (await results()).find((r) => r.key === key);

before(async () => {
  const users = await db('users')
    .insert([
      { email: `field-${randomUUID()}@example.org`, status: 'invited' },
      { email: `reviewer-${randomUUID()}@example.org`, status: 'invited' },
    ])
    .returning('id');
  ctx.fieldUser = users[0].id;
  ctx.reviewer = users[1].id;
  ctx.project = await makeProject('results-real');
  ctx.exampleProject = await makeProject('results-example', { isExample: true });
  ctx.metric = await makeMetric({ key: 'test_people', pillarKey: 'basic_needs' });

  // Only the two approved entries count: 10 + 5, latest visit Apr 15.
  await entry({ projectId: ctx.project, metricId: ctx.metric, value: 10, visitDate: '2026-03-01' });
  ctx.lateApproved = await entry({ projectId: ctx.project, metricId: ctx.metric, value: 5, visitDate: '2026-04-15' });
  // Every other state is newer and bigger, so any leak would change both value and date.
  for (const status of ['pending_review', 'needs_changes', 'rejected', 'withdrawn']) {
    await entry({ projectId: ctx.project, metricId: ctx.metric, value: 1000, visitDate: '2026-06-01', status });
  }
});

beforeEach(() => setShowExamples(true));

describe('GET /api/public/results (§11.1, §21.1 #6)', () => {
  test('answers the §11.1 shape for each public, approved metric with data', async () => {
    const res = await request.get('/api/public/results').expect(200);
    assert.match(res.headers['cache-control'], /max-age=30/);
    const r = res.body.find((x) => x.key === 'test_people');
    assert.ok(r, 'the approved public metric is listed');
    for (const field of ['label', 'value', 'unit', 'asOf', 'sourceCount', 'pillar', 'definition']) assert.ok(field in r, `has ${field}`);
    assert.equal(r.label, 'Label of test_people');
    assert.equal(r.unit, 'people');
    assert.equal(r.pillar, 'basic_needs');
    assert.equal(r.definition, 'What test_people means.');
    assert.equal(typeof r.value, 'number');
  });

  test('only approved entries count; pending, needs-changes, rejected and withdrawn do not', async () => {
    await setShowExamples(false); // keep the example-data test's rows out of this sum
    const r = await byKey('test_people');
    assert.equal(r.value, 15);
    assert.equal(r.sourceCount, 2);
    assert.equal(r.isExample, false);
  });

  test('asOf is the latest visit date among the entries counted', async () => {
    await setShowExamples(false);
    const r = await byKey('test_people');
    assert.equal(r.asOf, '2026-04-15');
  });

  test('withdrawing an approved entry takes it out of the figure and its date', async () => {
    const metric = await makeMetric({ key: 'test_withdraw' });
    await entry({ projectId: ctx.project, metricId: metric, value: 3, visitDate: '2026-02-01' });
    const later = await entry({ projectId: ctx.project, metricId: metric, value: 4, visitDate: '2026-02-20' });
    let r = await byKey('test_withdraw');
    assert.deepEqual([r.value, r.asOf, r.sourceCount], [7, '2026-02-20', 2]);
    await db('field_reports').where({ id: later }).update({ status: 'withdrawn', review_comment: 'Counted by mistake' });
    r = await byKey('test_withdraw');
    assert.deepEqual([r.value, r.asOf, r.sourceCount], [3, '2026-02-01', 1]);
  });

  // Example rows count only while the switch is on, and then the figure is flagged
  // isExample so the page can show the Example badge next to it.
  test('example entries count only while show_example_data is on, and flag the figure', async () => {
    // An example entry on the real project and an approved entry on an example project,
    // both newer than the real data.
    await entry({ projectId: ctx.project, metricId: ctx.metric, value: 7, visitDate: '2026-05-20', isExample: true });
    await entry({ projectId: ctx.exampleProject, metricId: ctx.metric, value: 20, visitDate: '2026-05-25' });

    let r = await byKey('test_people');
    assert.deepEqual([r.value, r.asOf, r.sourceCount, r.isExample], [42, '2026-05-25', 4, true]);

    await setShowExamples(false);
    r = await byKey('test_people');
    assert.deepEqual([r.value, r.asOf, r.sourceCount, r.isExample], [15, '2026-04-15', 2, false]);
  });

  test('an example metric is listed only while show_example_data is on', async () => {
    const metric = await makeMetric({ key: 'test_example_metric', isExample: true });
    await entry({ projectId: ctx.project, metricId: metric, value: 9, visitDate: '2026-03-03' });
    const r = await byKey('test_example_metric');
    assert.equal(r.value, 9);
    assert.equal(r.isExample, true);
    await setShowExamples(false);
    assert.equal(await byKey('test_example_metric'), undefined);
  });

  test('metrics not public, not approved, or with no counted entry are left out', async () => {
    const notApproved = await makeMetric({ key: 'test_not_approved', approved: false });
    const notPublic = await makeMetric({ key: 'test_not_public', isPublic: false });
    await makeMetric({ key: 'test_no_data' });
    const onlyPending = await makeMetric({ key: 'test_only_pending' });
    await entry({ projectId: ctx.project, metricId: notApproved, value: 1, visitDate: '2026-03-01' });
    await entry({ projectId: ctx.project, metricId: notPublic, value: 1, visitDate: '2026-03-01' });
    await entry({ projectId: ctx.project, metricId: onlyPending, value: 1, visitDate: '2026-03-01', status: 'pending_review' });
    const keys = (await results()).map((r) => r.key);
    for (const key of ['test_not_approved', 'test_not_public', 'test_no_data', 'test_only_pending']) {
      assert.ok(!keys.includes(key), `${key} is not public`);
    }
    // Every listed figure carries a number and a date (§2.2).
    for (const r of await results()) {
      assert.equal(typeof r.value, 'number', r.key);
      assert.match(r.asOf, /^\d{4}-\d{2}-\d{2}$/, r.key);
      assert.ok(r.sourceCount > 0, r.key);
    }
  });

  // A percentage cannot be added up across projects: each project's latest value is
  // averaged instead (60 and 90 give 75, not 150).
  test('percentages are averaged across projects, never added', async () => {
    const metric = await makeMetric({ key: 'test_percent', unit: 'percent', valueType: 'decimal', aggregation: 'latest' });
    const other = await makeProject('results-real-2');
    await entry({ projectId: ctx.project, metricId: metric, value: 40, visitDate: '2026-03-01' });
    await entry({ projectId: ctx.project, metricId: metric, value: 60, visitDate: '2026-04-01' });
    await entry({ projectId: other, metricId: metric, value: 90, visitDate: '2026-03-15' });
    const r = await byKey('test_percent');
    // Each project's latest (60 and 90), averaged.
    assert.deepEqual([r.value, r.asOf, r.sourceCount], [75, '2026-04-01', 2]);
  });
});
