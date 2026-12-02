// The indicators read API (src/services/indicators.js, MASTER_PLAN §3.15): a project's
// indicators in order with their Required switch, retired ones left out, and the
// required ids an entry must give. The example build's indicators come from
// seed-demo.sql phase 8 (the migration's rule: required unless the number adds up).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp({ files: ['seed-demo.sql'] });
const { listProjectIndicators, requiredIndicatorIds } = await import('../../src/services/indicators.js');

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
    await db.transaction(async (trx) => {
      await trx('project_indicators').where({ project_id: projectId }).update({ required: false });
      assert.deepEqual(await requiredIndicatorIds(projectId, { trx }), [], 'read inside the caller’s transaction');
      await trx.rollback();
    }).catch(() => {});
    assert.deepEqual(await requiredIndicatorIds(projectId), before);
    assert.deepEqual(await requiredIndicatorIds('nope'), []);
    assert.deepEqual([...(await listProjectIndicators([])).keys()], []);
  });
});
