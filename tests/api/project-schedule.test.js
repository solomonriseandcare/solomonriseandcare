// The project page's one check-in line (brief 2.3 item 6; orchestrator amendment I6):
// "Ask for an entry every [week / 2 weeks / month / 3 months / once] starting [date]"
// maps onto the project's earliest active rule; Save takes the other rules out of the
// plan (their past check-ins stay, tracked); a schedule none of the five is kept "as
// now"; the starting day must be on or after the project's start.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp();
const checkins = await import('../../src/services/checkins.js');
const { SCHEDULE_CHOICES, projectSchedule, setProjectSchedule, createProjectRule, staffToday } = checkins;
const { createUser } = await import('../helpers/auth.js');

let admin;
let today;
const daysFrom = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);

async function project(slug, startDate) {
  const [type] = await db('project_types').orderBy('id').limit(1).select('id');
  const [focus] = await db('focus_areas').where({ key: 'water' }).select('id');
  const [province] = await db('provinces').orderBy('id').limit(1).select('id');
  const [p] = await db('projects')
    .insert({ slug, name: `P ${slug}`, project_type_id: type.id, focus_area_id: focus.id, province_id: province.id, area_label: 'Area', status: 'active', start_date: startDate })
    .returning('id');
  return p.id;
}

const save = (id, every, startOn) => db.transaction((trx) => setProjectSchedule(trx, id, { every, startOn }, { user: admin }));

before(async () => {
  admin = await createUser({ roles: ['admin'] });
  today = await staffToday();
});

describe('the one check-in line', () => {
  test('each of the five choices maps onto a rule', async () => {
    const expected = {
      week: ['weekly', 1, 'Weekly update'],
      two_weeks: ['weekly', 2, 'Update every 2 weeks'],
      month: ['monthly', 1, 'Monthly update'],
      three_months: ['quarterly', 1, 'Update every 3 months'],
      once: ['once', 1, 'One-time update'],
    };
    assert.deepEqual(Object.keys(SCHEDULE_CHOICES), Object.keys(expected));
    for (const [every, [schedule, n, name]] of Object.entries(expected)) {
      const start = daysFrom(today, -10);
      const id = await project(`s-${every.replace("_", "-")}-${process.pid}`, start);
      const out = await save(id, every, daysFrom(start, 3));
      const rules = await db('project_checkin_rules').where({ project_id: id, is_active: true }).select('*');
      assert.equal(rules.length, 1, every);
      assert.equal(rules[0].id, out.ruleId);
      assert.equal(rules[0].schedule, schedule, every);
      assert.equal(rules[0].interval_count, n, every);
      assert.equal(rules[0].name, name, every);
      assert.equal(rules[0].entry_type, 'visit');
      assert.equal(rules[0].first_due_offset_days, 3);
      const metrics = await db('project_checkin_rule_metrics').where({ rule_id: rules[0].id }).count({ n: '*' }).first();
      assert.equal(Number(metrics.n), 0, 'no numbers per rule any more');
      const read = await projectSchedule(id);
      assert.equal(read.every, every);
      assert.equal(read.startOn, daysFrom(start, 3));
      assert.deepEqual(read.otherRules, []);
    }
  });

  test('a starting day before the project starts is refused', async () => {
    const start = daysFrom(today, -5);
    const id = await project(`early-${process.pid}`, start);
    await assert.rejects(save(id, 'month', daysFrom(start, -1)), (err) => err.status === 422 && err.details?.field === 'scheduleStart');
  });

  test('an old multi-rule plan converges on one rule; past check-ins stay', async () => {
    const start = daysFrom(today, -70);
    const id = await project(`multi-${process.pid}`, start);
    await db('projects').where({ id }).update({ status: 'planned' });
    const a = await createProjectRule(id, { name: 'Monthly visit', entryType: 'visit', schedule: 'monthly' }, { user: admin });
    const b = await createProjectRule(id, { name: 'Weekly count', entryType: 'people_served', schedule: 'weekly' }, { user: admin });
    const c = await createProjectRule(id, { name: 'Yearly report', entryType: 'visit', schedule: 'yearly' }, { user: admin });
    await db('projects').where({ id }).update({ status: 'active' });
    await db.transaction((trx) => checkins.generateForProject(id, { trx, backfill: true }));
    const pastOfB = await db('checkins').where({ rule_id: b.rule.id }).where('due_date', '<=', today).count({ n: '*' }).first();
    assert.ok(Number(pastOfB.n) > 0, 'the weekly rule has past check-ins');

    const before = await projectSchedule(id);
    assert.equal(before.ruleId, a.rule.id, 'the earliest active rule is the one shown');
    assert.equal(before.otherRules.length, 2);

    const out = await save(id, 'month', start);
    assert.equal(out.removedRules, 2);
    const active = await db('project_checkin_rules').where({ project_id: id, is_active: true }).pluck('id');
    assert.deepEqual(active.map(Number), [a.rule.id]);
    const keptPast = await db('v_checkins').where({ rule_id: b.rule.id }).where('due_date', '<=', today).select('is_tracked');
    assert.equal(keptPast.length, Number(pastOfB.n), 'past check-ins of the removed rule stay');
    assert.ok(keptPast.every((r) => r.is_tracked), 'and still count');
    const upcomingOfB = await db('checkins').where({ rule_id: b.rule.id }).where('due_date', '>', today).count({ n: '*' }).first();
    assert.equal(Number(upcomingOfB.n), 0, 'its upcoming check-ins nobody sent are gone');
    void c;
  });

  test('a schedule none of the five is kept "as now"', async () => {
    const start = daysFrom(today, -3);
    const id = await project(`yearly-${process.pid}`, start);
    await createProjectRule(id, { name: 'Yearly report', entryType: 'visit', schedule: 'yearly' }, { user: admin });
    const read = await projectSchedule(id);
    assert.equal(read.every, 'current');
    assert.equal(read.currentText, 'yearly');
    await save(id, 'current', start);
    const rules = await db('project_checkin_rules').where({ project_id: id, is_active: true }).select('*');
    assert.equal(rules.length, 1);
    assert.equal(rules[0].schedule, 'yearly');
  });

  test('saving the same line again changes nothing', async () => {
    const start = daysFrom(today, -3);
    const id = await project(`same-${process.pid}`, start);
    await save(id, 'week', start);
    const again = await save(id, 'week', start);
    assert.equal(again.changed, false);
  });
});
