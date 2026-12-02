// Check-in plans (§21.1 #5, §11.3, §12): the generator is idempotent, v_checkins gives
// the right state for every case around a fixed "today", progress follows §5.3
// (completion vs on schedule), and editing a rule changes only future check-ins. Then
// the /api/admin/checkin-rules API: preview, roles, CSRF, skip, templates.
//
// "Today" is fixed with the schema's own override (SET LOCAL srca.today, see
// srca_today() in db/schema.sql) inside a transaction that is always rolled back, so
// the view and the services see the same day and nothing leaks into other tests.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp();

// Overdue check-ins that can still be acted on, as the overdue digest and the old Needs
// review line counted them: tracked check-ins of active projects, example projects
// left out once example data is hidden.
const overdueCount = async () =>
  Number(
    (
      await db('v_checkins')
        .where({ state: 'overdue', is_tracked: true, project_status: 'active' })
        .first(db.raw('(count(*) filter (where srca_show_example_data() or not project_is_example))::int as n'))
    ).n,
  );
const checkins = await import('../../src/services/checkins.js');
const { progressFor } = await import('../../src/services/progress.js');
const { createProject } = await import('../../src/services/projects.js');
const { loadJobs, runJobNow, listJobs } = await import('../../src/jobs.js');
const { signedInCookie } = await import('../helpers/auth.js');

let seq = 0;
let reporter;

before(async () => {
  await loadJobs();
  [reporter] = await db('users').insert({ email: `reporter-${process.pid}@example.org`, status: 'invited' }).returning('id');
});

/** Run fn in a transaction where "today" is `today`; everything is rolled back. */
async function atToday(today, fn) {
  const trx = await db.transaction();
  try {
    await trx.raw('select set_config(?, ?, true)', ['srca.today', today]);
    return await fn(trx);
  } finally {
    await trx.rollback();
  }
}

async function makeProject(q, { start, end = null, status = 'active', typeName = 'Other' }) {
  seq += 1;
  const type = await q('project_types').where({ name: typeName }).first();
  const focus = await q('focus_areas').where({ key: 'edu' }).first();
  const province = await q('provinces').first();
  const [project] = await q('projects')
    .insert({
      slug: `check-${process.pid}-${seq}`,
      name: `Check-in test ${seq}`,
      project_type_id: type.id,
      focus_area_id: focus.id,
      province_id: province.id,
      area_label: 'Test area',
      status,
      start_date: start,
      end_date: end,
    })
    .returning('*');
  return project;
}

async function makeRule(q, project, fields = {}) {
  const [rule] = await q('project_checkin_rules')
    .insert({
      project_id: project.id,
      name: fields.name ?? 'Monthly check-in',
      entry_type: 'visit',
      schedule: 'monthly',
      start_date: project.start_date,
      ...fields,
    })
    .returning('*');
  return rule;
}

async function addCheckin(q, rule, dueDate, extra = {}) {
  const [row] = await q('checkins').insert({ rule_id: rule.id, due_date: dueDate, ...extra }).returning('*');
  return row;
}

async function addReport(q, project, status, checkinRows) {
  const [report] = await q('field_reports')
    .insert({
      project_id: project.id,
      entry_type: 'visit',
      submitted_by: reporter.id,
      device_created_at: new Date(),
      visit_date: '2026-01-01',
      gps_status: 'skipped',
      status,
      // A sent-back entry always has a reason (field_reports_needs_changes_has_comment).
      review_comment: status === 'needs_changes' ? 'Please add the date.' : null,
      client_app_version: 'test',
    })
    .returning('id');
  await q('field_report_checkins').insert(checkinRows.map((c) => ({ report_id: report.id, checkin_id: c.id })));
  return report.id;
}

const stateOf = async (q, row) => (await q('v_checkins').where({ id: row.id }).first()).state;

// ---------------------------------------------------------------------------------
// §12: the generator

describe('check-in generator', () => {
  test('is registered as the daily 02:00 staff-time job', () => {
    const job = listJobs().find((j) => j.name === 'checkins.generate');
    assert.ok(job, 'checkins.generate is registered');
    assert.deepEqual(job.schedule, { every: 'day', at: '02:00', tz: 'staff' });
  });

  test('running the job twice adds nothing the second time', async () => {
    const today = await checkins.staffToday();
    const type = await db('project_types').where({ name: 'School / education' }).first();
    const province = await db('provinces').first();
    const start = new Date(Date.parse(today) - 100 * 86400e3).toISOString().slice(0, 10);
    const { project } = await createProject(
      { name: `Generator test ${process.pid}`, projectTypeId: type.id, provinceId: province.id, areaLabel: 'Test area', status: 'active', startDate: start },
      { user: { id: null, roles: ['admin'] } },
    );
    const ruleIds = await db('project_checkin_rules').where({ project_id: project.id }).pluck('id');
    // Remove the upcoming check-ins so the nightly run has something to write.
    const removed = await db('checkins').whereIn('rule_id', ruleIds).where('due_date', '>', today).del();
    assert.ok(removed > 0);
    const count = async () => Number((await db('checkins').whereIn('rule_id', ruleIds).count({ n: '*' }).first()).n);
    const before = await count();

    const first = await runJobNow('checkins.generate');
    assert.equal(first.ran, true);
    assert.ok(first.result.inserted >= removed, 'the first run writes the missing upcoming check-ins');
    const afterFirst = await count();
    assert.equal(afterFirst, before + removed);

    const second = await runJobNow('checkins.generate');
    assert.equal(second.ran, true);
    assert.equal(second.result.inserted, 0, 'the second run writes nothing');
    assert.equal(await count(), afterFirst);
    assert.equal((await db.raw('select count(*)::int as n from (select rule_id, due_date from checkins group by 1, 2 having count(*) > 1) d')).rows[0].n, 0);
  });

  test('the nightly run never writes past dates; a new plan does (backfill)', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project, { first_due_offset_days: 4 });
      assert.equal(await checkins.generateForProject(project.id, { trx }), 2, 'nightly: Apr 5 and May 5 only');
      const backfilled = await checkins.generateForProject(project.id, { trx, backfill: true });
      assert.equal(backfilled, 3, 'a new plan also writes Jan 5, Feb 5 and Mar 5');
      const dates = await trx('checkins').where({ rule_id: rule.id }).orderBy('due_date').pluck('due_date');
      assert.deepEqual(dates, ['2026-01-05', '2026-02-05', '2026-03-05', '2026-04-05', '2026-05-05']);
      assert.equal(await checkins.generateForProject(project.id, { trx, backfill: true }), 0, 'idempotent');
    });
  });

  test('stops at the 60-day window and at the rule and project end dates; only active projects', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-03-01', end: '2026-04-20' });
      const weekly = await makeRule(trx, project, { schedule: 'weekly', end_date: '2026-04-01' });
      const monthly = await makeRule(trx, project, { name: 'Monthly' });
      await checkins.generateForProject(project.id, { trx, backfill: true });
      assert.deepEqual(await trx('checkins').where({ rule_id: weekly.id }).orderBy('due_date').pluck('due_date'), [
        '2026-03-01',
        '2026-03-08',
        '2026-03-15',
        '2026-03-22',
        '2026-03-29',
      ]);
      assert.deepEqual(await trx('checkins').where({ rule_id: monthly.id }).orderBy('due_date').pluck('due_date'), ['2026-03-01', '2026-04-01']);

      const long = await makeProject(trx, { start: '2026-03-15' });
      const daily = await makeRule(trx, long, { schedule: 'weekly' });
      await checkins.generateForProject(long.id, { trx, backfill: true });
      const last = await trx('checkins').where({ rule_id: daily.id }).max({ d: 'due_date' }).first();
      assert.ok(last.d <= '2026-05-14', 'never past today + 60 days');

      const planned = await makeProject(trx, { start: '2026-03-01', status: 'planned' });
      await makeRule(trx, planned);
      assert.equal(await checkins.generateForProject(planned.id, { trx, backfill: true }), 0);
    });
  });

  test('parallel runs for one project never duplicate a check-in', async () => {
    const project = await makeProject(db, { start: '2026-01-01' });
    await makeRule(db, project, { schedule: 'weekly' });
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        db.transaction(async (trx) => {
          await checkins.lockProject(trx, project.id);
          return checkins.generateForProject(project.id, { trx, backfill: true });
        }),
      ),
    );
    const total = Number((await db('checkins as c').join('project_checkin_rules as r', 'r.id', 'c.rule_id').where('r.project_id', project.id).count({ n: '*' }).first()).n);
    assert.equal(results.reduce((a, b) => a + b, 0), total, 'exactly one run wrote each check-in');
    assert.equal(results.filter((n) => n > 0).length, 1);
  });
});

// ---------------------------------------------------------------------------------
// §5.3 v_checkins: every state around a fixed today

describe('v_checkins states (today = 2026-03-15, overdue 7 days after due)', () => {
  test('upcoming, due, overdue, submitted, done and skipped, evaluated in §5.3 order', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project, { schedule: 'weekly', due_window_days: 7 });
      const c = {};
      for (const [key, date] of Object.entries({
        upcoming: '2026-03-20',
        dueToday: '2026-03-15',
        dueLastDay: '2026-03-08',
        overdue: '2026-03-07',
        done: '2026-03-01',
        submitted: '2026-03-02',
        needsChanges: '2026-03-03',
        rejectedOnly: '2026-02-01',
        skippedAndApproved: '2026-02-02',
        approvedAndPending: '2026-03-04',
        submittedEarly: '2026-03-25',
        skipped: '2026-02-03',
      })) {
        c[key] = await addCheckin(trx, rule, date);
      }
      await trx('checkins').whereIn('id', [c.skippedAndApproved.id, c.skipped.id]).update({ skipped_at: trx.fn.now(), skipped_reason: 'School holiday' });
      await addReport(trx, project, 'approved', [c.done, c.skippedAndApproved, c.approvedAndPending]);
      await addReport(trx, project, 'pending_review', [c.submitted, c.approvedAndPending, c.submittedEarly]);
      await addReport(trx, project, 'needs_changes', [c.needsChanges]);
      await addReport(trx, project, 'rejected', [c.rejectedOnly]);
      await addReport(trx, project, 'withdrawn', [c.overdue]);

      const expected = {
        upcoming: 'upcoming',
        dueToday: 'due',
        dueLastDay: 'due', // due_date + window = today: not yet overdue
        overdue: 'overdue', // a withdrawn entry covers nothing
        done: 'done',
        submitted: 'submitted',
        needsChanges: 'submitted',
        rejectedOnly: 'overdue', // a rejection sends it back (§9.7)
        skippedAndApproved: 'skipped', // skipping wins over everything
        approvedAndPending: 'done', // done before submitted
        submittedEarly: 'submitted',
        skipped: 'skipped',
      };
      for (const [key, state] of Object.entries(expected)) assert.equal(await stateOf(trx, c[key]), state, key);

      const row = await trx('v_checkins').where({ id: c.upcoming.id }).first();
      assert.equal(row.today, '2026-03-15');
      assert.equal(row.days_until_due, 5);
      assert.equal(row.due_by, '2026-03-27');

      // One day later the last due day has passed.
      await trx.raw('select set_config(?, ?, true)', ['srca.today', '2026-03-16']);
      assert.equal(await stateOf(trx, c.dueLastDay), 'overdue');
      assert.equal(await stateOf(trx, c.dueToday), 'due');
    });
  });
});

// ---------------------------------------------------------------------------------
// §5.3 v_project_progress: completion vs on schedule

describe('progress (today = 2026-06-15)', () => {
  test('completion: done weight ÷ the weight of every completion check-in, skipped left out, future ones counted', async () => {
    await atToday('2026-06-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const once = (name, offset, weight, extra = {}) =>
        makeRule(trx, project, { name, schedule: 'once', first_due_offset_days: offset, weight, counts_toward_completion: true, ...extra });
      const before = await once('Before photos', 0, 2);
      const after = await once('After photos', 30, 1);
      const middle = await once('Middle photos', 150, 3);
      await once('Final report', 300, 1); // due 2026-10-28: beyond the 60-day window, not written yet
      await once('Removed milestone', 10, 5, { is_active: false });
      await makeRule(trx, project, { name: 'Monthly visit' }); // ongoing: not part of completion
      await checkins.generateForProject(project.id, { trx, backfill: true });
      const byRule = async (rule) => trx('checkins').where({ rule_id: rule.id }).first();
      await addReport(trx, project, 'approved', [await byRule(before)]);
      await addReport(trx, project, 'pending_review', [await byRule(after)]);
      await trx('checkins').where({ id: (await byRule(middle)).id }).update({ skipped_at: trx.fn.now(), skipped_reason: 'Not needed' });
      // A completion check-in added after its date had passed never gets a check-in,
      // so it must not hold the project below 100% for good.
      await once('Added late', 5, 4);

      const p = (await progressFor([project.id], { trx })).get(project.id);
      assert.equal(p.kind, 'completion');
      assert.equal(p.completionPct, 50, 'done 2 of 2 + 1 + 1');
      assert.equal(p.completionPctWithSubmitted, 75);
      assert.equal(p.pct, 50);
      assert.equal(p.pctWithSubmitted, 75);
      assert.equal(p.label, '50% complete');
    });
  });

  test('on schedule: (done + submitted) ÷ (done + submitted + overdue) over the last 12 months', async () => {
    await atToday('2026-06-15', async (trx) => {
      const project = await makeProject(trx, { start: '2025-01-01' });
      const rule = await makeRule(trx, project, { due_window_days: 7 });
      const at = (d, extra) => addCheckin(trx, rule, d, extra);
      await addReport(trx, project, 'approved', [await at('2026-05-01'), await at('2026-03-01')]);
      await addReport(trx, project, 'pending_review', [await at('2026-04-01')]);
      await at('2026-02-01'); // overdue
      await at('2025-05-01'); // overdue, but more than 12 months ago
      await at('2026-01-01', { skipped_at: new Date(), skipped_reason: 'Holiday' });
      await at('2026-06-10'); // due: counts in neither part
      await at('2026-07-01'); // upcoming
      // A rule taken out of the plan on May 1 keeps a later check-in only for its entry;
      // once that entry is rejected it counts nowhere (v_checkins.is_tracked).
      const removed = await makeRule(trx, project, { name: 'Removed', is_active: false, end_date: '2026-05-01' });
      await addReport(trx, project, 'rejected', [await addCheckin(trx, removed, '2026-05-15')]);

      const p = (await progressFor([project.id], { trx })).get(project.id);
      assert.equal(p.kind, 'on_schedule');
      assert.equal(p.onSchedulePct, 75, '3 kept of 3 kept + 1 overdue');
      assert.equal(p.completionPct, null);
      assert.equal(p.pct, 75);
      assert.equal(p.label, 'On schedule 75%');
      assert.equal(p.nextDue, '2026-06-10', 'the earliest due or upcoming check-in');
      assert.equal(p.overdueCount, 2);
    });
  });

  test('a removed rule’s past check-ins keep counting; a later one kept for a rejected entry does not', async () => {
    await atToday('2026-06-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project, { due_window_days: 7 });
      await addReport(trx, project, 'approved', [await addCheckin(trx, rule, '2026-05-01')]);
      const retired = await makeRule(trx, project, { name: 'Retired', is_active: false, end_date: '2026-05-01' });
      await addCheckin(trx, retired, '2026-04-15'); // missed before it was retired: still overdue
      await addReport(trx, project, 'rejected', [await addCheckin(trx, retired, '2026-05-20')]);
      const p = (await progressFor([project.id], { trx })).get(project.id);
      assert.equal(p.onSchedulePct, 50, '1 kept of 1 kept + 1 overdue');
      assert.equal(p.overdueCount, 1);
      assert.deepEqual(
        (await checkins.listCheckins({ projectId: project.id, states: ['overdue'], trx })).map((c) => c.dueDate),
        ['2026-04-15'],
      );
    });
  });

  test('a project with nothing measured yet says so instead of 0%', async () => {
    await atToday('2026-06-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-06-01' });
      await makeRule(trx, project, { first_due_offset_days: 30 });
      const p = (await progressFor([project.id], { trx })).get(project.id);
      assert.equal(p.pct, null);
      assert.equal(p.label, 'No check-ins sent yet');
    });
  });
});

// ---------------------------------------------------------------------------------
// §9.6 / §21.1: editing a rule changes only future check-ins

const tally = (rows) => rows.reduce((m, r) => ((m[r.state] = (m[r.state] ?? 0) + 1), m), {});

describe('editing a rule (today = 2026-03-15)', () => {
  test('changes only future check-ins: the past keeps its dates, skips, entries, states and requirements', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project, { first_due_offset_days: 4, photos_required: 1 }); // the 5th of each month
      await checkins.generateForProject(project.id, { trx, backfill: true });
      const original = await trx('checkins').where({ rule_id: rule.id }).orderBy('due_date').select('id', 'due_date');
      assert.deepEqual(original.map((c) => c.due_date), ['2026-01-05', '2026-02-05', '2026-03-05', '2026-04-05', '2026-05-05']);
      const [jan, feb, mar, apr, may] = original;
      await addReport(trx, project, 'approved', [jan]);
      await trx('checkins').where({ id: feb.id }).update({ skipped_at: trx.fn.now(), skipped_reason: 'School holiday' });
      await addReport(trx, project, 'pending_review', [apr]); // sent early: an upcoming check-in with an entry
      const past = [jan, feb, mar].map((c) => c.id);
      const seen = (ids) =>
        trx('v_checkins').whereIn('id', ids).orderBy('due_date').select('id', 'due_date', 'skipped_at', 'state', 'photos_required', 'due_window_days', 'is_tracked');
      const pastBefore = await seen(past);

      const { rule: saved, impact, earlierVersionId } = await checkins.updateProjectRule(rule.id, { schedule: 'weekly', photosRequired: 2 }, { trx, user: { id: reporter.id } });
      assert.equal(saved.id, rule.id, 'the rule keeps its id');
      assert.equal(saved.schedule, 'weekly');
      assert.equal(saved.firstDueOffsetDays, 4, 'a partial change keeps the other fields');

      assert.deepEqual(await seen(past), pastBefore, 'past check-ins: same rows, dates, skips, states and requirements');
      const earlier = await trx('project_checkin_rules').where({ id: earlierVersionId }).first();
      assert.equal(earlier.is_active, false);
      assert.equal(earlier.schedule, 'monthly');
      assert.equal(earlier.photos_required, 1, 'the earlier version keeps what the past asked for');
      assert.equal(earlier.end_date, '2026-03-15', 'the last day it applied');
      assert.deepEqual(await trx('checkins').whereIn('id', past).pluck('rule_id'), [earlierVersionId, earlierVersionId, earlierVersionId]);
      const aprNow = await trx('v_checkins').where({ id: apr.id }).first();
      assert.equal(aprNow.state, 'submitted', 'the upcoming check-in with an entry stays');
      assert.equal(aprNow.rule_id, earlierVersionId, 'off the new schedule, it stays with the plan it was sent under');
      assert.equal(await trx('checkins').where({ id: may.id }).first(), undefined, 'the upcoming check-in without an entry and off the new schedule goes');

      const live = await trx('v_checkins').where({ rule_id: rule.id }).orderBy('due_date').select('due_date', 'photos_required');
      // Weekly from Monday Jan 5: the Mondays after today, up to today + 60.
      assert.deepEqual(live.map((c) => c.due_date), ['2026-03-16', '2026-03-23', '2026-03-30', '2026-04-06', '2026-04-13', '2026-04-20', '2026-04-27', '2026-05-04', '2026-05-11']);
      assert.ok(live.every((c) => c.photos_required === 2), 'upcoming check-ins ask for the new details');
      assert.equal(impact.removed, 1);
      assert.equal(impact.added, 9);
      assert.match(impact.summary, /^This changes \d+ upcoming check-ins\. Past check-ins stay as they were\.$/);

      // The audit trail has the change with what it was before.
      const row = await trx('audit_log').where({ action: 'checkin_rule.update', entity_id: String(rule.id) }).first();
      assert.equal(row.before.schedule, 'monthly');
      assert.equal(row.after.schedule, 'weekly');
      assert.equal(row.after.earlierVersionId, earlierVersionId);
      // Only the live rule is in the plan.
      assert.deepEqual((await checkins.listProjectRules(project.id, { trx })).map((r) => r.id), [rule.id]);
    });
  });

  test('the overdue window: past states, overdue count and on-schedule stay as they were', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01', end: '2026-12-31' });
      const weekly = await makeRule(trx, project, { name: 'Weekly', schedule: 'weekly', due_window_days: 7 });
      await checkins.generateForProject(project.id, { trx, backfill: true });
      const pastStates = () => trx('v_checkins').where({ project_id: project.id }).where('due_date', '<=', '2026-03-15').orderBy(['due_date', 'id']).select('id', 'state');
      const statesBefore = await pastStates();
      assert.deepEqual(tally(statesBefore), { overdue: 10, due: 1 });
      const progressBefore = (await progressFor([project.id], { trx })).get(project.id);
      assert.equal(progressBefore.label, 'On schedule 0%');

      const { impact } = await checkins.updateProjectRule(weekly.id, { dueWindowDays: 120 }, { trx });
      assert.match(impact.summary, /Past check-ins stay as they were\.$/);
      assert.deepEqual(await pastStates(), statesBefore);
      const progressAfter = (await progressFor([project.id], { trx })).get(project.id);
      assert.equal(progressAfter.label, progressBefore.label);
      assert.equal(progressAfter.onSchedulePct, progressBefore.onSchedulePct);
      assert.equal(progressAfter.overdueCount, 10);
      const upcoming = await trx('v_checkins').where({ rule_id: weekly.id }).where('due_date', '>', '2026-03-15').pluck('due_window_days');
      assert.ok(upcoming.length > 0 && upcoming.every((w) => w === 120), 'upcoming check-ins follow the new window');
      // Admin lists and the field app still show the missed ones: they can be sent late or skipped.
      const todo = await checkins.listCheckins({ projectId: project.id, states: ['overdue'], trx });
      assert.equal(todo.length, 10);
      assert.ok(todo.every((c) => c.dueWindowDays === 7 && c.ruleIsActive === false && c.isTracked));
      const field = (await checkins.checkinsForField([project.id], { trx })).get(project.id);
      assert.equal(field.filter((c) => c.state === 'overdue').length, 10);
    });
  });

  test('weight and “counts toward completion”: past check-ins keep counting as they did', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01', end: '2026-12-31' });
      const rule = await makeRule(trx, project, { name: 'Milestones', counts_toward_completion: true, end_date: '2026-06-30', weight: 1 });
      await checkins.generateForProject(project.id, { trx, backfill: true });
      const jan = await trx('checkins').where({ rule_id: rule.id, due_date: '2026-01-01' }).first();
      await addReport(trx, project, 'approved', [jan]);
      const progress = async () => (await progressFor([project.id], { trx })).get(project.id);
      assert.equal((await progress()).completionPct, 17, '1 of 6 monthly milestones');

      await checkins.updateProjectRule(rule.id, { weight: 5 }, { trx });
      const pastWeights = await trx('v_checkins').where({ project_id: project.id }).where('due_date', '<=', '2026-03-15').pluck('weight');
      assert.deepEqual(pastWeights, [1, 1, 1], 'Jan, Feb and Mar keep weight 1');
      assert.equal((await progress()).completionPct, 6, '1 of 3 × 1 + 3 × 5');

      const { impact } = await checkins.updateProjectRule(rule.id, { countsTowardCompletion: false }, { trx });
      assert.match(impact.summary, /Past check-ins stay as they were\.$/);
      const p = await progress();
      assert.equal(p.kind, 'completion', 'the past milestones still count toward completion');
      assert.equal(p.completionPct, 33, '1 of the 3 past ones; upcoming ones no longer count');
      assert.equal(await stateOf(trx, jan), 'done');
    });
  });

  test('a skip on a date that stays on the schedule carries over; the details reach upcoming ones only', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project, { first_due_offset_days: 4 });
      await checkins.generateForProject(project.id, { trx, backfill: true });
      const apr = await trx('checkins').where({ rule_id: rule.id, due_date: '2026-04-05' }).first();
      await trx('checkins').where({ id: apr.id }).update({ skipped_at: trx.fn.now(), skipped_reason: 'Easter' });
      const { impact } = await checkins.updateProjectRule(rule.id, { dueWindowDays: 3 }, { trx });
      const kept = await trx('checkins').where({ id: apr.id }).first();
      assert.ok(kept.skipped_at, 'still skipped');
      assert.equal(kept.rule_id, rule.id);
      assert.equal(impact.removed, 0);
      assert.equal(impact.added, 0);
      assert.equal(impact.followNewDetails, 1, 'May 5 follows the new window; the skipped Apr 5 asks for nothing');
      assert.equal(impact.summary, 'This changes 1 upcoming check-in. Past check-ins stay as they were.');
    });
  });

  test('a rename alone changes nothing about any check-in', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project);
      await checkins.generateForProject(project.id, { trx, backfill: true });
      const out = await checkins.updateProjectRule(rule.id, { name: 'Monthly visit' }, { trx });
      assert.equal(out.earlierVersionId, null, 'no earlier version is kept for a new name');
      assert.equal(out.impact.changed, 0);
      assert.equal(out.impact.summary, 'This does not change any upcoming check-ins. Past check-ins stay as they were.');
    });
  });
});

describe('a phone that already holds a check-in', () => {
  test('can still send it after the plan asks for more: what it asked for is kept (§9.6, §11.2 step 2)', async () => {
    const { randomUUID } = await import('node:crypto');
    const today = await checkins.staffToday();
    const worker = await signedInCookie(['field']);
    const project = await makeProject(db, { start: today });
    await db('project_assignments').insert({ project_id: project.id, user_id: worker.id });
    const rule = await makeRule(db, project, { name: 'Monthly visit', photos_required: 0 });
    await db.transaction(async (trx) => {
      await checkins.lockProject(trx, project.id);
      await checkins.generateForProject(project.id, { trx, backfill: true });
    });
    const dueToday = await db('checkins').where({ rule_id: rule.id, due_date: today }).first();
    assert.ok(dueToday, 'a check-in due today, as the phone downloaded it');

    // The admin edits the plan: from now on, 1 photo.
    const { impact, earlierVersionId } = await checkins.updateProjectRule(rule.id, { photosRequired: 1 }, { user: { id: null } });
    assert.match(impact.summary, /Past check-ins stay as they were\.$/);
    const held = await db('v_checkins').where({ id: dueToday.id }).first();
    assert.equal(held.rule_id, earlierVersionId);
    assert.equal(held.photos_required, 0, 'still asks for what the phone was shown');
    assert.equal(held.is_tracked, true);
    const next = await db('v_checkins').where({ rule_id: rule.id }).orderBy('due_date').first();
    assert.ok(next.due_date > today && next.photos_required === 1, 'the next one asks for the photo');

    const body = {
      id: randomUUID(),
      projectId: project.id,
      entryType: 'visit',
      visitDate: today,
      deviceCreatedAt: new Date().toISOString(),
      note: 'Visited.',
      checkinIds: [dueToday.id],
      metrics: {},
      gps: { status: 'skipped' },
      consentIds: [],
      photoIds: [],
      appVersion: 'test',
    };
    const res = await request.post('/api/field/reports').set('Cookie', worker.cookie).set('X-SRCA-Client', 'field').send(body);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal((await db('v_checkins').where({ id: dueToday.id }).first()).state, 'submitted');
    const refused = await request
      .post('/api/field/reports')
      .set('Cookie', worker.cookie)
      .set('X-SRCA-Client', 'field')
      .send({ ...body, id: randomUUID(), checkinIds: [next.id] });
    assert.equal(refused.status, 422, 'an upcoming check-in asks for the new photo');
  });

  // Each step's time must differ from the next at millisecond precision (planAsOf is
  // compared with timestamps the database wrote).
  const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

  test('a post saved under the earlier plan keeps its upcoming check-in; one saved after it is checked', async () => {
    const { randomUUID } = await import('node:crypto');
    const today = await checkins.staffToday();
    const worker = await signedInCookie(['field']);
    const project = await makeProject(db, { start: today });
    await db('project_assignments').insert({ project_id: project.id, user_id: worker.id });
    const rule = await makeRule(db, project, { name: 'Weekly visit', schedule: 'weekly', photos_required: 0 });
    await db.transaction(async (trx) => {
      await checkins.lockProject(trx, project.id);
      await checkins.generateForProject(project.id, { trx, backfill: true });
    });
    await tick();
    const boot = await request.get('/api/field/bootstrap').set('Cookie', worker.cookie).set('X-SRCA-Client', 'field').expect(200);
    const planAsOf = boot.body.serverTime;
    const upcoming = boot.body.projects.find((p) => p.id === project.id).checkins.find((c) => c.state === 'upcoming');
    assert.ok(upcoming, 'next week’s check-in, as the phone downloaded it');
    assert.equal(upcoming.photosRequired, 0);

    await tick();
    await checkins.updateProjectRule(rule.id, { photosRequired: 2 }, { user: { id: null } });
    assert.equal((await db('v_checkins').where({ id: upcoming.id }).first()).photos_required, 2, 'an upcoming check-in follows the edit');

    const send = (extra) =>
      request
        .post('/api/field/reports')
        .set('Cookie', worker.cookie)
        .set('X-SRCA-Client', 'field')
        .send({
          id: randomUUID(),
          projectId: project.id,
          entryType: 'visit',
          visitDate: today,
          deviceCreatedAt: new Date().toISOString(),
          note: 'Visited.',
          checkinIds: [upcoming.id],
          metrics: {},
          gps: { status: 'skipped' },
          consentIds: [],
          photoIds: [],
          appVersion: 'test',
          ...extra,
        });

    // Saved on the phone under the plan it had; reaches the server after the edit.
    const kept = await send({ planAsOf });
    assert.equal(kept.status, 201, JSON.stringify(kept.body));
    assert.deepEqual(await db('field_report_checkins').where({ report_id: kept.body.id }).pluck('checkin_id'), [upcoming.id]);
    // A post from an app version without planAsOf: the phone's own time stands in.
    const older = await send({ deviceCreatedAt: planAsOf });
    assert.equal(older.status, 201, JSON.stringify(older.body));

    // The phone had downloaded the new plan: the usual check applies.
    const fresh = await send({ planAsOf: new Date().toISOString() });
    assert.equal(fresh.status, 422);
    assert.equal(fresh.body.error.code, 'checkin_requirements_unmet');
    // A time before the check-in existed can't be the plan that showed it.
    const madeUp = await send({ planAsOf: '2020-01-01T00:00:00.000Z' });
    assert.equal(madeUp.status, 422);
  });

  test('the past check-ins an edit keeps stay on the phone and on admin Home (v_checkins.is_tracked)', async () => {
    const today = await checkins.staffToday();
    const daysAgo = (n) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
    const worker = await signedInCookie(['field']);
    const admin = await signedInCookie(['admin']);
    const project = await makeProject(db, { start: daysAgo(20) });
    await db('project_assignments').insert({ project_id: project.id, user_id: worker.id });
    const rule = await makeRule(db, project, { name: 'Weekly visit', schedule: 'weekly', due_window_days: 2 });
    await db.transaction(async (trx) => {
      await checkins.lockProject(trx, project.id);
      await checkins.generateForProject(project.id, { trx, backfill: true });
    });
    const missed = await db('v_checkins').where({ rule_id: rule.id, state: 'overdue' }).orderBy('due_date').pluck('id');
    assert.equal(missed.length, 3, '20, 13 and 6 days ago');

    const { earlierVersionId } = await checkins.updateProjectRule(rule.id, { photosRequired: 1 }, { user: { id: null } });
    const kept = await db('v_checkins').whereIn('id', missed).select('rule_id', 'rule_is_active', 'is_tracked', 'state');
    assert.ok(kept.every((c) => c.rule_id === earlierVersionId && !c.rule_is_active && c.is_tracked && c.state === 'overdue'));

    const boot = await request.get('/api/field/bootstrap').set('Cookie', worker.cookie).set('X-SRCA-Client', 'field').expect(200);
    const listed = boot.body.projects.find((p) => p.id === project.id).checkins;
    for (const id of missed) {
      const c = listed.find((x) => x.id === id);
      assert.ok(c, `missed check-in ${id} is still on the phone, to send late`);
      assert.equal(c.state, 'overdue');
      assert.equal(c.photosRequired, 0, 'with what it asked for then');
    }

    // The overdue count (Needs review's old "Also needs attention" rule, removed with it
    // in the admin redesign) counts tracked check-ins of active projects.
    const tile = await overdueCount();
    const overdue = (where) => db('v_checkins').where({ state: 'overdue', project_status: 'active', ...where }).count({ n: '*' }).first().then((r) => Number(r.n));
    assert.equal(tile, await overdue({ is_tracked: true }));
    assert.ok(tile >= (await overdue({ rule_is_active: true })) + missed.length, 'the kept ones are counted');
  });

  test('with example data hidden, example projects leave the overdue count and on-schedule figure, as they leave the digest (§2.3)', async () => {
    const { overallOnSchedule } = await import('../../src/services/progress.js');
    const { buildOverdueDigest } = await import('../../src/services/email.js');
    const { clearSettingsCache } = await import('../../src/services/settings.js');
    const today = await checkins.staffToday();
    const daysAgo = (n) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
    const admin = await signedInCookie(['admin']);
    const project = await makeProject(db, { start: daysAgo(20) });
    await db('projects').where({ id: project.id }).update({ is_example: true });
    await makeRule(db, project, { name: 'Weekly visit', schedule: 'weekly', due_window_days: 2 });
    await db.transaction(async (trx) => {
      await checkins.lockProject(trx, project.id);
      await checkins.generateForProject(project.id, { trx, backfill: true });
    });
    const exampleOverdue = Number(
      (await db('v_checkins').where({ state: 'overdue', is_tracked: true, project_status: 'active', project_is_example: true }).count({ n: '*' }).first()).n,
    );
    assert.ok(exampleOverdue >= 3, '20, 13 and 6 days ago');

    const card = async () => ({ count: await overdueCount() });
    const shown = await card();
    const onShown = await overallOnSchedule();
    const setExamples = async (on) => {
      await db('settings').where({ key: 'show_example_data' }).update({ value: JSON.stringify(on) });
      clearSettingsCache();
    };
    await setExamples(false);
    try {
      const hidden = await card();
      assert.equal(shown.count - hidden.count, exampleOverdue, 'the card leaves the example project out');
      const onHidden = await overallOnSchedule();
      assert.equal(onShown.overdue - onHidden.overdue, exampleOverdue, 'and so does the on-schedule figure');
      const digest = await buildOverdueDigest();
      const listed = Math.max(0, ...digest.recipients.map((r) => r.checkinCount));
      assert.equal(listed, hidden.count, 'the digest lists the check-ins the card counts');
    } finally {
      await setExamples(true);
      await db('projects').where({ id: project.id }).update({ status: 'paused' });
    }
  });
});

describe('one-time check-ins (today = 2026-03-15)', () => {
  test('repeating → once: the new date is written even when the old plan has reported check-ins, and the plan shows it', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project, { first_due_offset_days: 4 });
      await checkins.generateForProject(project.id, { trx, backfill: true });
      await addReport(trx, project, 'approved', [await trx('checkins').where({ rule_id: rule.id, due_date: '2026-01-05' }).first()]);

      const { rule: saved, impact, earlierVersionId } = await checkins.updateProjectRule(rule.id, { schedule: 'once', firstDueOffsetDays: 100 }, { trx });
      assert.deepEqual(await trx('checkins').where({ rule_id: rule.id }).pluck('due_date'), ['2026-04-11'], 'day 100');
      assert.deepEqual(await trx('checkins').where({ rule_id: earlierVersionId }).orderBy('due_date').pluck('due_date'), ['2026-01-05', '2026-02-05', '2026-03-05']);
      assert.equal(impact.removed, 2, 'Apr 5 and May 5');
      assert.equal(impact.added, 1);
      assert.deepEqual(await checkins.plannedDueDates(saved, { projectStatus: 'active' }, { trx }), ['2026-04-11']);
      const p = (await progressFor([project.id], { trx })).get(project.id);
      assert.equal(p.nextDue, '2026-04-11');
    });
  });

  test('moving an open milestone moves its check-in (same id), even one already overdue, and says so', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project, { name: 'After photos', schedule: 'once', first_due_offset_days: 60, photos_required: 2, counts_toward_completion: true });
      await checkins.generateForProject(project.id, { trx, backfill: true });
      const c = await trx('checkins').where({ rule_id: rule.id }).first();
      assert.equal(c.due_date, '2026-03-02');
      assert.equal(await stateOf(trx, c), 'overdue');

      const { rule: saved, impact } = await checkins.updateProjectRule(rule.id, { firstDueOffsetDays: 90 }, { trx });
      const rows = await trx('checkins').where({ rule_id: rule.id }).select('id', 'due_date');
      assert.deepEqual(rows, [{ id: c.id, due_date: '2026-04-01' }], 'moved, not a second one');
      assert.equal(await stateOf(trx, c), 'upcoming');
      assert.equal(impact.moved, 1);
      assert.equal(impact.summary, 'This changes 1 check-in, including the one due Mar 2 that field staff have not sent yet.');
      assert.ok(impact.details.includes('The check-in due Mar 2 moves to Apr 1.'));
      assert.deepEqual(await checkins.plannedDueDates(saved, { projectStatus: 'active' }, { trx }), ['2026-04-01']);
      const p = (await progressFor([project.id], { trx })).get(project.id);
      assert.equal(p.kind, 'completion');
      assert.equal(p.completionPct, 0, 'one milestone, not two');
    });
  });

  test('a milestone field staff reported on is finished: only its name can change', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project, { name: 'Before photos', schedule: 'once', photos_required: 2, counts_toward_completion: true, weight: 2 });
      await checkins.generateForProject(project.id, { trx, backfill: true });
      await addReport(trx, project, 'approved', [await trx('checkins').where({ rule_id: rule.id }).first()]);
      for (const change of [{ photosRequired: 1 }, { weight: 5 }, { firstDueOffsetDays: 30 }, { schedule: 'monthly' }]) {
        await assert.rejects(checkins.updateProjectRule(rule.id, change, { trx }), (err) => err.status === 409 && err.code === 'checkin_finished', JSON.stringify(change));
      }
      const renamed = await checkins.updateProjectRule(rule.id, { name: 'Photos before work' }, { trx });
      assert.equal(renamed.rule.name, 'Photos before work');
      assert.equal(Number((await trx('checkins').where({ rule_id: rule.id }).count({ n: '*' }).first()).n), 1);
    });
  });

  test('a skipped milestone moved to a later date gets its new check-in', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project, { name: 'Mid-term visit', schedule: 'once', first_due_offset_days: 30 });
      await checkins.generateForProject(project.id, { trx, backfill: true });
      await trx('checkins').where({ rule_id: rule.id }).update({ skipped_at: trx.fn.now(), skipped_reason: 'Cyclone' });
      await checkins.updateProjectRule(rule.id, { firstDueOffsetDays: 100 }, { trx });
      assert.deepEqual(await trx('checkins').where({ rule_id: rule.id }).orderBy('due_date').pluck('due_date'), ['2026-01-31', '2026-04-11']);
    });
  });
});

describe('removing a rule (today = 2026-06-15)', () => {
  test('its upcoming check-ins without an entry go; its past stays and keeps counting', async () => {
    await atToday('2026-06-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project);
      await checkins.generateForProject(project.id, { trx, backfill: true });
      const progress = async () => (await progressFor([project.id], { trx })).get(project.id);
      const before = await progress();
      assert.equal(before.label, 'On schedule 0%');
      assert.equal(before.overdueCount, 6);

      const preview = await checkins.previewDeleteProjectRule(rule.id).catch(() => null); // needs a committed rule; covered over HTTP
      assert.equal(preview, null);
      const out = await checkins.deleteProjectRule(rule.id, { trx });
      assert.equal(out.outcome, 'retired');
      assert.equal(out.removedCheckins, 2, 'Jul 1 and Aug 1');
      assert.equal(out.keptCheckins, 6);
      assert.match(out.impact.summary, /Past check-ins stay as they were\. 6 past check-ins nobody sent still count as due or overdue/);
      const retired = await trx('project_checkin_rules').where({ id: rule.id }).first();
      assert.equal(retired.is_active, false);
      assert.equal(retired.end_date, '2026-06-15');
      assert.equal((await progress()).overdueCount, 6);

      // Taking a check-in out and adding it back cannot wipe the record.
      await checkins.createProjectRule(project.id, { name: 'Monthly check-in', entryType: 'visit', schedule: 'monthly' }, { trx });
      const after = await progress();
      assert.equal(after.label, 'On schedule 0%');
      assert.equal(after.overdueCount, 6);
    });
  });

  test('reported check-ins are kept; a rule with nothing left is deleted', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project, { first_due_offset_days: 4 });
      const later = await makeRule(trx, project, { name: 'Later', schedule: 'once', first_due_offset_days: 120 });
      await checkins.generateForProject(project.id, { trx, backfill: true });
      const jan = await trx('checkins').where({ rule_id: rule.id, due_date: '2026-01-05' }).first();
      await addReport(trx, project, 'approved', [jan]);

      const out = await checkins.deleteProjectRule(rule.id, { trx });
      assert.equal(out.outcome, 'retired');
      assert.deepEqual(await trx('checkins').where({ rule_id: rule.id }).orderBy('due_date').pluck('due_date'), ['2026-01-05', '2026-02-05', '2026-03-05']);
      assert.equal(await stateOf(trx, jan), 'done');

      const gone = await checkins.deleteProjectRule(later.id, { trx });
      assert.equal(gone.outcome, 'deleted');
      assert.equal(await trx('project_checkin_rules').where({ id: later.id }).first(), undefined);
    });
  });

  test('only an admin may also remove the past check-ins nobody sent, and it is audited', async () => {
    await atToday('2026-06-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project);
      await checkins.generateForProject(project.id, { trx, backfill: true });
      await assert.rejects(checkins.deleteProjectRule(rule.id, { trx, removePast: true, user: { id: reporter.id, roles: ['editor'] } }), (err) => err.status === 403);
      const out = await checkins.deleteProjectRule(rule.id, { trx, removePast: true, user: { id: reporter.id, roles: ['admin'] } });
      assert.equal(out.outcome, 'deleted');
      assert.equal(out.removedCheckins, 8);
      assert.equal((await progressFor([project.id], { trx })).get(project.id).overdueCount, 0);
      assert.ok(await trx('audit_log').where({ action: 'checkin_rule.delete_with_history', entity_id: String(rule.id) }).first());
    });
  });
});

describe('a plan set up again never writes the past twice', () => {
  test('backfill writes past dates only while the project has none', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-01-01' });
      const rule = await makeRule(trx, project, { first_due_offset_days: 4 });
      await checkins.generateForProject(project.id, { trx, backfill: true });
      const { earlierVersionId } = await checkins.updateProjectRule(rule.id, { photosRequired: 2 }, { trx });
      // e.g. the project is set back to planned and then to active again
      assert.equal(await checkins.generateForProject(project.id, { trx, backfill: true }), 0);
      const dates = await trx('checkins').whereIn('rule_id', [rule.id, earlierVersionId]).orderBy('due_date').pluck('due_date');
      assert.deepEqual(dates, ['2026-01-05', '2026-02-05', '2026-03-05', '2026-04-05', '2026-05-05']);
    });
  });
});

describe('the preview and the plan show the dates saving writes', () => {
  test('a once check-in added on its due day: preview, save and plan card agree', async () => {
    const today = await checkins.staffToday();
    const start = new Date(Date.parse(today) - 10 * 86400e3).toISOString().slice(0, 10);
    const project = await makeProject(db, { start });
    const rule = { name: 'Kick-off photos', entryType: 'visit', schedule: 'once', firstDueOffsetDays: 10, photosRequired: 1 };
    const preview = await checkins.previewRule({ rule, projectId: project.id });
    assert.deepEqual(preview.nextDueDates, [today]);
    assert.equal(preview.impact.summary, 'This adds 1 check-in, the first due today.');
    const { rule: saved } = await checkins.createProjectRule(project.id, rule, { user: { id: null } });
    assert.deepEqual(await db('checkins').where({ rule_id: saved.id }).pluck('due_date'), [today]);
    assert.deepEqual(await checkins.plannedDueDates(saved, { projectStatus: 'active' }), [today]);

    // Moving it to a date already passed: the preview says no date, and saving keeps the
    // open milestone with it rather than promising one that is never written.
    const moved = await checkins.previewRule({ rule: { firstDueOffsetDays: 5 }, ruleId: saved.id });
    await checkins.updateProjectRule(saved.id, { firstDueOffsetDays: 5 }, { user: { id: null } });
    assert.deepEqual(await checkins.plannedDueDates(saved, { projectStatus: 'active' }), moved.nextDueDates);
  });
});

describe('dates that fall today (today = 2026-03-15)', () => {
  test('a check-in added on its due day gets it; an edit never writes today beside an earlier version', async () => {
    await atToday('2026-03-15', async (trx) => {
      const project = await makeProject(trx, { start: '2026-03-05' });
      const { rule: once, impact } = await checkins.createProjectRule(project.id, { name: 'Kick-off photos', entryType: 'visit', schedule: 'once', firstDueOffsetDays: 10, photosRequired: 1 }, { trx });
      assert.deepEqual(await trx('checkins').where({ rule_id: once.id }).pluck('due_date'), ['2026-03-15']);
      assert.equal(impact.summary, 'This adds 1 check-in, the first due today.');
      assert.deepEqual(await checkins.plannedDueDates(once, { projectStatus: 'active' }, { trx }), ['2026-03-15']);

      const { rule: weekly } = await checkins.createProjectRule(project.id, { name: 'Weekly', entryType: 'visit', schedule: 'weekly', firstDueOffsetDays: 3 }, { trx });
      const dates = await trx('checkins').where({ rule_id: weekly.id }).orderBy('due_date').pluck('due_date');
      assert.equal(dates[0], '2026-03-15', 'Mar 8 has passed; Mar 15 is today');
      assert.deepEqual(await checkins.plannedDueDates(weekly, { projectStatus: 'active' }, { trx }), ['2026-03-15', '2026-03-22', '2026-03-29']);

      // Changing what it asks for keeps today's check-in, as sent to phones, on the earlier version.
      const { earlierVersionId } = await checkins.updateProjectRule(weekly.id, { photosRequired: 2 }, { trx });
      assert.deepEqual(await trx('checkins').where({ rule_id: earlierVersionId }).pluck('due_date'), ['2026-03-15']);
      assert.equal(await trx('checkins').where({ rule_id: weekly.id, due_date: '2026-03-15' }).first(), undefined, 'no second check-in today');
      assert.deepEqual(await checkins.plannedDueDates(weekly, { projectStatus: 'active' }, { trx }), ['2026-03-22', '2026-03-29', '2026-04-05']);
    });
  });
});

// ---------------------------------------------------------------------------------
// Sentences (§9.6, §10.1)

describe('plain-language sentences', () => {
  test('“Checks in monthly with a photo and attendance” and what field staff see', async () => {
    const catalog = await checkins.metricCatalog();
    const attendance = catalog.byKey.get('attendance').id;
    const d = checkins.describeRule(
      { name: 'Monthly check-in', entryType: 'visit', schedule: 'monthly', intervalCount: 1, firstDueOffsetDays: 30, dueWindowDays: 7, photosRequired: 1, reportRequired: false, metricIds: [attendance] },
      catalog,
    );
    assert.equal(d.sentence, 'Checks in monthly with a photo and attendance.');
    assert.equal(d.fieldStaffText, 'Monthly check-in — needs 1 photo and attendance.');
    assert.equal(d.overdueText, 'It is overdue 7 days after it is due.');

    const business = checkins.describeRule({ name: 'Business numbers', entryType: 'business_metrics', schedule: 'quarterly', intervalCount: 1, photosRequired: 0, reportRequired: true, metricIds: [] }, catalog);
    assert.equal(business.sentence, 'Checks in every 3 months with employees, hours worked, monthly revenue, progress toward self-sustaining and a written report.');

    const once = checkins.describeRule({ name: 'After photos', entryType: 'visit', schedule: 'once', firstDueOffsetDays: 60, photosRequired: 2, metricIds: [], countsTowardCompletion: true, weight: 2 }, catalog);
    assert.equal(once.sentence, 'Checks in once, 60 days after the project starts, with 2 photos.');
    assert.equal(once.completionText, 'Counts toward project completion (weight 2).');
  });
});

// ---------------------------------------------------------------------------------
// §11.3 /api/admin/checkin-rules

describe('/api/admin/checkin-rules', () => {
  const people = {};
  let project;
  let attendance;

  async function session(roles) {
    const { id, cookie } = await signedInCookie(roles);
    const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
    return { id, cookie, csrf: res.body.csrfToken };
  }
  const send = (who, method, url, body) => {
    const r = request[method](url).set('Cookie', who.cookie);
    if (method !== 'get') r.set('X-CSRF-Token', who.csrf);
    return body === undefined ? r : r.send(body);
  };

  before(async () => {
    people.admin = await session(['admin']);
    people.editor = await session(['editor']);
    people.viewer = await session(['viewer']);
    people.field = await session(['field']);
    const today = await checkins.staffToday();
    const type = await db('project_types').where({ name: 'School / education' }).first();
    const province = await db('provinces').first();
    const start = new Date(Date.parse(today) - 45 * 86400e3).toISOString().slice(0, 10);
    ({ project } = await createProject(
      { name: `API test ${process.pid}`, projectTypeId: type.id, provinceId: province.id, areaLabel: 'Test area', status: 'active', startDate: start },
      { user: { id: people.admin.id, roles: ['admin'] } },
    ));
    attendance = (await db('metric_definitions').where({ key: 'attendance' }).first()).id;
  });

  test('preview returns the sentence and the next 3 due dates', async () => {
    const rule = { name: 'Monthly check-in', entryType: 'visit', schedule: 'monthly', photosRequired: 1, metricIds: [attendance] };
    const res = await send(people.editor, 'post', '/api/admin/checkin-rules/preview', { rule }).expect(200);
    assert.equal(res.body.sentence, 'Checks in monthly with a photo and attendance.');
    assert.equal(res.body.fieldStaffText, 'Monthly check-in — needs 1 photo and attendance.');
    assert.equal(res.body.nextDueDates.length, 3);
    assert.equal(res.body.datesFor, 'example', 'a template has no project, so dates are for one starting today');
    assert.equal(res.body.impact, null);

    assert.equal(res.body.valid, true);
    const onProject = await send(people.editor, 'post', '/api/admin/checkin-rules/preview', { rule, projectId: project.id }).expect(200);
    assert.equal(onProject.body.valid, true);
    assert.equal(onProject.body.datesFor, 'project');
    assert.match(onProject.body.impact.summary, /^This adds \d+ (upcoming check-ins?|check-ins?, the first due today)\.$/);
    // A preview writes nothing.
    assert.equal(await db('project_checkin_rules').where({ project_id: project.id, name: 'Monthly check-in' }).count({ n: '*' }).first().then((r) => Number(r.n)), 1);
  });

  test('preview answers a half-filled rule with 200 and what it is missing, so the editor logs no error', async () => {
    const preview = (body) => send(people.editor, 'post', '/api/admin/checkin-rules/preview', body);
    // What public/js/admin/checkins.js sends on load for a new rule: the name is empty.
    const fresh = { name: '', entryType: 'visit', schedule: 'monthly', reportRequired: false, countsTowardCompletion: false, metricIds: [] };
    for (const context of [{}, { projectId: project.id }]) {
      const res = await preview({ rule: fresh, ...context }).expect(200);
      assert.equal(res.body.valid, false);
      assert.equal(res.body.code, 'invalid_input');
      assert.equal(res.body.message, 'Give this check-in a name.');
      assert.deepEqual(res.body.fields, [{ path: 'name', message: 'Give this check-in a name.' }]);
      assert.equal(res.body.sentence, undefined, 'no half-made sentence');
    }
    // Any box out of range while typing: the rule's own message for that box.
    const weight = await preview({ rule: { ...fresh, name: 'Monthly visit', weight: 11 } }).expect(200);
    assert.equal(weight.body.valid, false);
    assert.equal(weight.body.fields[0].path, 'weight');
    // A rule the service refuses as a whole (422) is a half-filled form too.
    const noEnd = await preview({ rule: { ...fresh, name: 'Monthly milestone', countsTowardCompletion: true }, projectId: project.id }).expect(200);
    assert.equal(noEnd.body.valid, false);
    assert.equal(noEnd.body.code, 'completion_needs_end');
    assert.deepEqual(noEnd.body.fields.map((f) => f.path), ['endDate']);
    // What isn't about the rule is still an error.
    const missing = await preview({ rule: { ...fresh, name: 'Monthly visit' }, projectId: 999_999_999 }).expect(404);
    assert.equal(missing.body.error.code, 'not_found');
    await preview({ rule: fresh, projectId: 'abc' }).expect(400);
  });

  test('roles: viewers read, only editors and admins change, field accounts get nothing', async () => {
    await send(people.viewer, 'get', `/api/admin/checkin-rules?projectId=${project.id}`).expect(200);
    await send(people.viewer, 'post', '/api/admin/checkin-rules/preview', { rule: {} }).expect(403);
    const [ruleId] = await db('project_checkin_rules').where({ project_id: project.id }).pluck('id');
    await send(people.viewer, 'patch', `/api/admin/checkin-rules/${ruleId}`, { name: 'Nope' }).expect(403);
    await send(people.field, 'get', `/api/admin/checkin-rules?projectId=${project.id}`).expect(403);
    await request.get(`/api/admin/checkin-rules?projectId=${project.id}`).expect(401);
  });

  test('changes need the CSRF header', async () => {
    const [ruleId] = await db('project_checkin_rules').where({ project_id: project.id }).pluck('id');
    const res = await request.patch(`/api/admin/checkin-rules/${ruleId}`).set('Cookie', people.editor.cookie).send({ name: 'No token' }).expect(403);
    assert.equal(res.body.error.code, 'csrf_failed');
  });

  test('lists a project plan with sentences and next dates; PATCH changes only what it names', async () => {
    const list = await send(people.viewer, 'get', `/api/admin/checkin-rules?projectId=${project.id}`).expect(200);
    const monthly = list.body.rules.find((r) => r.name === 'Monthly check-in');
    assert.equal(monthly.description.sentence, 'Checks in monthly with a photo and attendance.');
    assert.equal(monthly.nextDueDates.length, 3);

    const res = await send(people.editor, 'patch', `/api/admin/checkin-rules/${monthly.id}`, { name: 'Monthly visit' }).expect(200);
    assert.equal(res.body.rule.name, 'Monthly visit');
    assert.equal(res.body.rule.photosRequired, 1);
    assert.deepEqual(res.body.rule.metricIds, [attendance]);
    assert.equal(res.body.rule.schedule, 'monthly');

    const bad = await send(people.editor, 'patch', `/api/admin/checkin-rules/${monthly.id}`, { weight: 11 }).expect(400);
    assert.equal(bad.body.error.code, 'invalid_input');
    await send(people.editor, 'patch', `/api/admin/checkin-rules/${monthly.id}`, { name: 'Old', expectedUpdatedAt: '2001-01-01T00:00:00.000Z' }).expect(409);
  });

  test('a change of numbers alone is a change of the rule: updated_at moves, so a stale form is refused', async () => {
    // The numbers live in their own table, and the updated_at trigger fires only when
    // the rule's row changes (services/checkins.js touchWhen). planAsOf and the review's
    // "Sent under the earlier plan" compare with this time too.
    const hours = (await db('metric_definitions').where({ key: 'hours_worked' }).first()).id;
    const created = await send(people.editor, 'post', '/api/admin/checkin-rules', { projectId: project.id, name: 'Numbers only', entryType: 'visit', schedule: 'monthly' }).expect(201);
    const first = created.body.rule.updatedAt;
    const changed = await send(people.editor, 'patch', `/api/admin/checkin-rules/${created.body.rule.id}`, { metricIds: [hours], expectedUpdatedAt: first }).expect(200);
    assert.deepEqual(changed.body.rule.metricIds, [hours]);
    assert.ok(new Date(changed.body.rule.updatedAt) > new Date(first), 'updated_at moved');
    const stale = await send(people.editor, 'patch', `/api/admin/checkin-rules/${created.body.rule.id}`, { metricIds: [], expectedUpdatedAt: first }).expect(409);
    assert.equal(stale.body.error.code, 'stale_update');
    // Saving the same numbers again changes nothing, and the time stays.
    const same = await send(people.editor, 'patch', `/api/admin/checkin-rules/${created.body.rule.id}`, { metricIds: [hours], expectedUpdatedAt: changed.body.rule.updatedAt }).expect(200);
    assert.equal(same.body.rule.updatedAt, changed.body.rule.updatedAt);

    const type = await db('project_types').where({ name: 'Other' }).first();
    const template = await send(people.admin, 'post', '/api/admin/checkin-rules/templates', { projectTypeId: type.id, name: 'Template numbers', entryType: 'visit', schedule: 'monthly' }).expect(201);
    const t1 = template.body.rule.updatedAt;
    const t2 = await send(people.admin, 'patch', `/api/admin/checkin-rules/templates/${template.body.rule.id}`, { metricIds: [hours], expectedUpdatedAt: t1 }).expect(200);
    assert.ok(new Date(t2.body.rule.updatedAt) > new Date(t1));
    await send(people.admin, 'patch', `/api/admin/checkin-rules/templates/${template.body.rule.id}`, { metricIds: [], expectedUpdatedAt: t1 }).expect(409);
    await send(people.admin, 'delete', `/api/admin/checkin-rules/templates/${template.body.rule.id}`).expect(200);
    await send(people.editor, 'delete', `/api/admin/checkin-rules/${created.body.rule.id}`).expect(200);
  });

  test('a repeating completion check-in needs a stop date', async () => {
    const res = await send(people.editor, 'post', '/api/admin/checkin-rules', {
      projectId: project.id,
      name: 'Monthly milestone',
      entryType: 'visit',
      schedule: 'monthly',
      countsTowardCompletion: true,
    }).expect(422);
    assert.equal(res.body.error.code, 'completion_needs_end');
  });

  test('skip needs a reason, is audited, and cannot skip what already has an update', async () => {
    const row = await db('v_checkins').where({ project_id: project.id }).whereIn('state', ['overdue', 'due', 'upcoming']).orderBy('due_date').first();
    const noReason = await send(people.editor, 'post', `/api/admin/checkin-rules/checkins/${row.id}/skip`, { reason: '  ' }).expect(400);
    assert.equal(noReason.body.error.code, 'invalid_input');
    const ok = await send(people.editor, 'post', `/api/admin/checkin-rules/checkins/${row.id}/skip`, { reason: 'School holiday' }).expect(200);
    assert.equal(ok.body.state, 'skipped');
    const audit = await db('audit_log').where({ action: 'checkin.skip', entity_id: String(row.id) }).first();
    assert.equal(audit.reason, 'School holiday');
    assert.equal(audit.actor_user_id, people.editor.id);
    await send(people.editor, 'post', `/api/admin/checkin-rules/checkins/${row.id}/skip`, { reason: 'Again' }).expect(409);
    const undone = await send(people.editor, 'post', `/api/admin/checkin-rules/checkins/${row.id}/unskip`, {}).expect(200);
    assert.notEqual(undone.body.state, 'skipped');

    const other = await db('v_checkins').where({ project_id: project.id }).whereIn('state', ['overdue', 'due', 'upcoming']).orderBy('due_date').first();
    const [report] = await db('field_reports')
      .insert({ project_id: project.id, entry_type: 'visit', submitted_by: reporter.id, device_created_at: new Date(), visit_date: other.due_date, gps_status: 'skipped', client_app_version: 'test' })
      .returning('id');
    await db('field_report_checkins').insert({ report_id: report.id, checkin_id: other.id });
    const refused = await send(people.editor, 'post', `/api/admin/checkin-rules/checkins/${other.id}/skip`, { reason: 'Too late' }).expect(409);
    assert.equal(refused.body.error.code, 'has_update');
  });

  test('templates: add, change and remove a template check-in', async () => {
    const type = await db('project_types').where({ name: 'Other' }).first();
    const created = await send(people.admin, 'post', '/api/admin/checkin-rules/templates', {
      projectTypeId: type.id,
      name: 'Quarterly photo',
      entryType: 'visit',
      schedule: 'quarterly',
      photosRequired: 1,
    }).expect(201);
    assert.equal(created.body.rule.description.sentence, 'Checks in every 3 months with a photo.');
    const changed = await send(people.admin, 'patch', `/api/admin/checkin-rules/templates/${created.body.rule.id}`, { photosRequired: 2 }).expect(200);
    assert.equal(changed.body.rule.photosRequired, 2);
    assert.equal(changed.body.rule.schedule, 'quarterly');
    const list = await send(people.viewer, 'get', `/api/admin/checkin-rules/templates?projectTypeId=${type.id}`).expect(200);
    assert.ok(list.body.projectTypes[0].rules.some((r) => r.id === created.body.rule.id));
    await send(people.admin, 'delete', `/api/admin/checkin-rules/templates/${created.body.rule.id}`).expect(200);
    assert.equal(await db('checkin_template_rules').where({ id: created.body.rule.id }).first(), undefined);
  });

  test('apply-template replaces the plan with a fresh copy of the type’s template', async () => {
    const type = await db('project_types').where({ id: project.projectTypeId }).first();
    const templateCount = Number((await db('checkin_template_rules').where({ project_type_id: type.id }).count({ n: '*' }).first()).n);
    const res = await send(people.editor, 'post', `/api/admin/checkin-rules/projects/${project.id}/apply-template`, {}).expect(200);
    assert.equal(res.body.copied, templateCount);
    const active = await db('project_checkin_rules').where({ project_id: project.id, is_active: true }).pluck('name');
    assert.equal(active.length, templateCount);
    assert.ok(active.includes('Monthly check-in'), 'the renamed rule was replaced by the template’s');
    const audit = await db('audit_log').where({ action: 'checkin_plan.apply_template', entity_id: String(project.id) }).first();
    assert.ok(audit);
  });
});
