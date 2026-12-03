// The indicators read API (src/services/indicators.js, MASTER_PLAN §3.15): a project's
// indicators in order with their Required switch, retired ones left out, and the
// required ids an entry must give. The example build's indicators come from
// seed-demo.sql phase 8 (the migration's rule: required unless the number adds up).
//
// How it sets up: createTestApp({ files: ['seed-demo.sql'] }) builds this file's own
// database with the example build, whose projects already have indicators (phase 8).
// The service is called directly. The one test that changes data puts it back in a
// finally block, and the transaction check rolls its change back.
// Why it matters: the field app asks for exactly these indicators on the Entry form and
// the server refuses an entry missing a required one, so both must read the same list,
// in the same order, with retired indicators left out.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp({ files: ['seed-demo.sql'] });
const { listProjectIndicators, requiredIndicatorIds } = await import('../../src/services/indicators.js');

// The read API on the example build's own rows: order, the Required switch, retired
// indicators, and reading inside a caller's transaction (the project page's Save reads
// its own uncommitted changes).
describe('indicators read API', () => {
  test('each project’s indicators in order, every asked-for project a key', async () => {
    const projects = await db('projects').orderBy('id').pluck('id');
    const map = await listProjectIndicators([...projects, 999999]);
    assert.deepEqual([...map.keys()].sort((a, b) => a - b), [...projects, 999999].sort((a, b) => a - b));
    assert.deepEqual(map.get(999999), []);
    const rows = await db('project_indicators').orderBy(['project_id', 'sort_order', 'metric_definition_id']);
    assert.ok(rows.length > 0, 'the example build has indicators');
    for (const p of projects) {
      const want = rows.filter((r) => Number(r.project_id) === Number(p)).map((r) => ({ metricId: Number(r.metric_definition_id), required: r.required, sortOrder: r.sort_order }));
      assert.deepEqual(map.get(Number(p)), want, `project ${p}`);
    }
    for (const list of map.values()) {
      for (let i = 1; i < list.length; i += 1) assert.ok(list[i - 1].sortOrder <= list[i].sortOrder);
    }
  });

  test('a sum is optional, other numbers required (the backfill rule)', async () => {
    const rows = await db('project_indicators as pi').join('metric_definitions as md', 'md.id', 'pi.metric_definition_id').where('pi.sort_order', '<', 990).select('pi.required', 'md.aggregation');
    for (const r of rows) assert.equal(r.required, r.aggregation !== 'sum');
  });

  test('retired indicators are left out of both lists; required ids follow the Required switch', async () => {
    const [row] = await db('project_indicators').where({ required: true }).orderBy(['project_id', 'sort_order']).limit(1);
    assert.ok(row, 'an example project has a required indicator');
    const projectId = Number(row.project_id);
    const before = await requiredIndicatorIds(projectId);
    assert.ok(before.includes(Number(row.metric_definition_id)));
    await db('metric_definitions').where({ id: row.metric_definition_id }).update({ retired_at: new Date() });
    try {
      assert.ok(!(await requiredIndicatorIds(projectId)).includes(Number(row.metric_definition_id)));
      const list = (await listProjectIndicators([projectId])).get(projectId);
      assert.ok(!list.some((i) => i.metricId === Number(row.metric_definition_id)));
    } finally {
      await db('metric_definitions').where({ id: row.metric_definition_id }).update({ retired_at: null });
    }
    // Read inside the caller's transaction, which is then rolled back. The reading is
    // checked outside, so a failed assertion is never swallowed with the rollback.
    const trx = await db.transaction();
    let inside;
    let outsideMeanwhile;
    try {
      await trx('project_indicators').where({ project_id: projectId }).update({ required: false });
      inside = await requiredIndicatorIds(projectId, { trx });
      inside = { required: inside, list: (await listProjectIndicators([projectId], { trx })).get(projectId).map((i) => i.required) };
      outsideMeanwhile = await requiredIndicatorIds(projectId);
    } finally {
      await trx.rollback();
    }
    assert.deepEqual(inside.required, [], 'read inside the caller’s transaction');
    assert.ok(inside.list.length > 0 && inside.list.every((r) => r === false), 'the list reads the transaction too');
    assert.deepEqual(outsideMeanwhile, before, 'other connections do not see the uncommitted change');
    assert.deepEqual(await requiredIndicatorIds(projectId), before);
    assert.deepEqual(await requiredIndicatorIds('nope'), []);
    assert.deepEqual([...(await listProjectIndicators([])).keys()], []);
  });
});
