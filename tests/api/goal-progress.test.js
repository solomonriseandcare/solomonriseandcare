// Goal progress (brief 2.3.5; orchestrator amendment I3): a project working toward a
// goal shows "105 of 150 …" from APPROVED entries only: the total for an indicator
// that adds up, else the latest approved value; capped at 100 %; example entries only
// while example data is shown; "Ongoing since {year}" otherwise.
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data). before() inserts two bare user rows (invited, no roles needed) that stand
// in for the entries' author and reviewer. metric(), project() and entry() insert rows directly with the
// exact values a test needs, and goalProgressFor() is called directly.
// Why it matters: "105 of 150 wash stations" is shown to donors. It must count only
// approved entries, and add up only numbers that can be added (a latest-value number
// like staff count is read, not summed).

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp();
const { goalProgressFor, goalText, goalDateText } = await import('../../src/services/progress.js');

// The user ids made in before(): the entries' author (field) and reviewer.
const ctx = {};

// An indicator with a first published version; "wash" gets the label the words test
// reads.
async function metric(key, { aggregation = 'sum', unit = 'stations' } = {}) {
  const [m] = await db('metric_definitions').insert({ key, unit, value_type: 'integer', aggregation, period: 'all_time', is_public: false }).returning('id');
  const [v] = await db('metric_definition_versions').insert({ metric_definition_id: m.id, version_no: 1, label: key === 'wash' ? 'Wash stations built' : `Label ${key}`, definition_text: '' }).returning('id');
  await db('metric_definitions').where({ id: m.id }).update({ published_version_id: v.id, draft_version_id: v.id });
  return m.id;
}

// A project, optionally working toward a goal on one indicator (also linked as one of
// its indicators, as the project page saves it).
async function project(slug, goal = null, { isExample = false } = {}) {
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const [focus] = await db('focus_areas').where({ key: 'water' }).select('id');
  const [province] = await db('provinces').orderBy('id').limit(1).select('id');
  const [p] = await db('projects')
    .insert({
      slug, name: `P ${slug}`, project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: 'Area',
      status: 'active', start_date: '2025-03-01', is_example: isExample,
      ...(goal ? { progress_mode: 'goal', goal_metric_id: goal.metricId, goal_target: goal.target, goal_date: goal.date ?? null } : {}),
    })
    .returning('id');
  if (goal) await db('project_indicators').insert({ project_id: p.id, metric_definition_id: goal.metricId, required: false, sort_order: 10 });
  return p.id;
}

// An entry with one value, approved unless told otherwise; entryType 'adjustment' makes
// an admin's adjustment (DECISIONS §160).
async function entry(projectId, metricId, value, { status = 'approved', visitDate = '2026-06-01', isExample = false, entryType = 'visit' } = {}) {
  const id = randomUUID();
  await db('field_reports').insert({
    id, project_id: projectId, entry_type: entryType, submitted_by: ctx.field, device_created_at: new Date(), visit_date: visitDate,
    gps_status: 'skipped', status, reviewed_by: status === 'pending_review' ? null : ctx.reviewer, reviewed_at: status === 'pending_review' ? null : new Date(),
    review_comment: status === 'needs_changes' ? 'Please add the photo.' : null, client_app_version: 'test', is_example: isExample,
  });
  await db('field_metric_values').insert({ report_id: id, metric_definition_id: metricId, value });
}

before(async () => {
  const ids = await db('users').insert([{ email: `f-${randomUUID()}@example.org`, status: 'invited' }, { email: `r-${randomUUID()}@example.org`, status: 'invited' }]).returning('id');
  ctx.field = ids[0].id;
  ctx.reviewer = ids[1].id;
});

describe('goalProgressFor', () => {
  test('adjustments alone are no reading: a summed goal needs an entry, in goalProgressFor and v_project_goal_progress (DECISIONS §161)', async () => {
    const m = await metric(`adjonly_${randomUUID().slice(0, 6)}`);
    const p = await project(`adj-${randomUUID().slice(0, 6)}`, { metricId: m, target: 12 });
    await entry(p, m, 6, { entryType: 'adjustment' });
    const view = () => db('v_project_goal_progress').where({ project_id: p }).first('goal_total', 'goal_pct');
    assert.equal((await goalProgressFor([p])).get(p).value, 0);
    assert.deepEqual(await view(), { goal_total: '0', goal_pct: 0 });
    // Once an entry is approved, the adjustment counts with it.
    await entry(p, m, 3);
    assert.equal((await goalProgressFor([p])).get(p).value, 9);
    assert.deepEqual(await view(), { goal_total: '9', goal_pct: 75 });
  });

  test('a summed indicator: the total of approved entries only', async () => {
    const m = await metric('wash');
    const p = await project(`sum-${randomUUID().slice(0, 6)}`, { metricId: m, target: 150, date: '2026-12-15' });
    await entry(p, m, 60);
    await entry(p, m, 45, { visitDate: '2026-07-01' });
    await entry(p, m, 500, { status: 'pending_review' });
    await entry(p, m, 500, { status: 'needs_changes' });
    await entry(p, m, 500, { status: 'withdrawn' });
    const g = (await goalProgressFor([p])).get(p);
    assert.equal(g.hasGoal, true);
    assert.equal(g.value, 105);
    assert.equal(g.target, 150);
    assert.equal(g.pct, 70);
    assert.equal(g.text, '105 of 150 wash stations built');
    assert.equal(g.dateText, 'by Dec 2026');
    assert.equal(goalText(g), '105 of 150 wash stations built');
  });

  test('any other indicator: the latest approved value', async () => {
    const m = await metric(`latest_${randomUUID().slice(0, 6)}`, { aggregation: 'latest', unit: 'people' });
    const p = await project(`latest-${randomUUID().slice(0, 6)}`, { metricId: m, target: 40 });
    await entry(p, m, 12, { visitDate: '2026-05-01' });
    await entry(p, m, 30, { visitDate: '2026-08-01' });
    await entry(p, m, 25, { visitDate: '2026-07-01' });
    await entry(p, m, 99, { visitDate: '2026-09-01', status: 'pending_review' });
    const g = (await goalProgressFor([p])).get(p);
    assert.equal(g.value, 30);
    assert.equal(g.pct, 75);
  });

  test('the bar stops at 100 %', async () => {
    const m = await metric(`cap_${randomUUID().slice(0, 6)}`);
    const p = await project(`cap-${randomUUID().slice(0, 6)}`, { metricId: m, target: 10 });
    await entry(p, m, 25);
    const g = (await goalProgressFor([p])).get(p);
    assert.equal(g.value, 25);
    assert.equal(g.pct, 100);
  });

  test('example entries count only while example data is shown', async () => {
    const m = await metric(`ex_${randomUUID().slice(0, 6)}`);
    const p = await project(`ex-${randomUUID().slice(0, 6)}`, { metricId: m, target: 100 });
    await entry(p, m, 10);
    await entry(p, m, 20, { isExample: true });
    await db('settings').insert({ key: 'show_example_data', value: 'true' }).onConflict('key').merge();
    assert.equal((await goalProgressFor([p])).get(p).value, 30);
    await db('settings').insert({ key: 'show_example_data', value: 'false' }).onConflict('key').merge();
    assert.equal((await goalProgressFor([p])).get(p).value, 10);
    await db('settings').insert({ key: 'show_example_data', value: 'true' }).onConflict('key').merge();
  });

  test('a project without a goal is ongoing since its start year', async () => {
    const p = await project(`ongoing-${randomUUID().slice(0, 6)}`);
    const g = (await goalProgressFor([p])).get(p);
    assert.equal(g.hasGoal, false);
    assert.equal(g.mode, 'ongoing');
    assert.equal(g.pct, null);
    assert.equal(g.text, 'Ongoing since 2025');
  });

  test('switching to ongoing keeps the goal stored but shows no bar', async () => {
    const m = await metric(`keep_${randomUUID().slice(0, 6)}`);
    const p = await project(`keep-${randomUUID().slice(0, 6)}`, { metricId: m, target: 5 });
    await db('projects').where({ id: p }).update({ progress_mode: 'ongoing' });
    const g = (await goalProgressFor([p])).get(p);
    assert.equal(g.hasGoal, false);
    assert.equal(g.metricId, m);
  });

  test('a goal whose indicator was removed keeps showing, here and on the website, with its approved entries', async () => {
    const m = await metric(`retired_${randomUUID().slice(0, 6)}`);
    const p = await project(`retired-${randomUUID().slice(0, 6)}`, { metricId: m, target: 50 });
    await db('projects').where({ id: p }).update({ is_published: true });
    await entry(p, m, 20);
    await db('metric_definitions').where({ id: m }).update({ retired_at: db.fn.now() });
    const g = (await goalProgressFor([p])).get(p);
    assert.equal(g.hasGoal, true);
    assert.equal(g.retired, true, 'the project page warns about it');
    assert.equal(g.value, 20);
    assert.equal(g.text, `20 of 50 label ${(await db('metric_definitions').where({ id: m }).first()).key}`);
    const pub = await db('v_project_goal_progress').where({ project_id: p }).first();
    assert.equal(pub.public_goal_shown, true, 'the website still shows the goal, not "Ongoing since"');
    assert.equal(Number(pub.public_goal_total), 20);
  });

  test('words', () => {
    assert.equal(goalDateText('2027-01-31'), 'by Jan 2027');
    assert.equal(goalDateText(null), '');
    assert.equal(goalText({ hasGoal: true, value: 1050, target: 1500, label: 'People served' }), '1,050 of 1,500 people served');
    assert.equal(goalText({ hasGoal: false, sinceYear: 2024 }), 'Ongoing since 2024');
  });
});
