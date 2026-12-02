// A project's indicators (brief 2.3.5, 1.4): the numbers its field team gives on every
// entry, in order, each optional or required (table project_indicators). One Entry
// form serves every project, so the field app and the Projects screens read the same
// list from here.
//
// Read-only API shared by the field app (bootstrap, entry checks) and Projects; the
// Projects area adds the writes (MASTER_PLAN §3.15: these signatures stay).
// Retired indicators (metric_definitions.retired_at) are left out: they are kept for
// history but no longer asked for.

import db from '../db.js';

/**
 * Each project's indicators, retired ones left out, in sort_order then metric id.
 * Every requested project id is a key, with an empty list when it has none.
 * @param {Iterable<number|string>} projectIds
 * @param {{ trx?: import('knex').Knex.Transaction }} [opts]
 * @returns {Promise<Map<number, Array<{metricId: number, required: boolean, sortOrder: number}>>>}
 */
export async function listProjectIndicators(projectIds, { trx } = {}) {
  const ids = [...new Set([...projectIds].map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  const out = new Map(ids.map((id) => [id, []]));
  if (ids.length === 0) return out;
  const rows = await (trx ?? db)('project_indicators as pi')
    .join('metric_definitions as md', 'md.id', 'pi.metric_definition_id')
    .whereIn('pi.project_id', ids)
    .whereNull('md.retired_at')
    .orderBy([
      { column: 'pi.project_id' },
      { column: 'pi.sort_order' },
      { column: 'pi.metric_definition_id' },
    ])
    .select('pi.project_id', 'pi.metric_definition_id', 'pi.required', 'pi.sort_order');
  for (const r of rows) {
    out.get(Number(r.project_id)).push({
      metricId: Number(r.metric_definition_id),
      required: r.required,
      sortOrder: r.sort_order,
    });
  }
  return out;
}

/**
 * The indicators an entry for this project must give a value for: required and not
 * retired, in the project's order.
 * @param {number|string} projectId
 * @param {{ trx?: import('knex').Knex.Transaction }} [opts]
 * @returns {Promise<number[]>}
 */
export async function requiredIndicatorIds(projectId, { trx } = {}) {
  const id = Number(projectId);
  if (!Number.isSafeInteger(id) || id <= 0) return [];
  const rows = await (trx ?? db)('project_indicators as pi')
    .join('metric_definitions as md', 'md.id', 'pi.metric_definition_id')
    .where('pi.project_id', id)
    .andWhere('pi.required', true)
    .whereNull('md.retired_at')
    .orderBy([{ column: 'pi.sort_order' }, { column: 'pi.metric_definition_id' }])
    .pluck('pi.metric_definition_id');
  return rows.map(Number);
}
