// The query plan Postgres would use for a knex query, with sequential scans switched
// off, so a test can see which index the query is able to use. On the small tables of a
// test database the planner would otherwise read the whole table (a Seq Scan) and the
// index would never show.
//
//   import { planWithoutSeqScan } from '../helpers/plan.js';
//   const plan = await planWithoutSeqScan(db, db('audit_log as a').where(...).select('a.id'));
//   assert.match(plan, /ix_audit_log_action/);
//
// SET LOCAL inside one transaction: the setting and the EXPLAIN share one connection
// whatever the pool hands out, and the setting ends with the transaction, so it never
// reaches a later query or test through the pool. (Two separate pool statements, SET
// then EXPLAIN, only share a connection while nothing else is using the pool.)

/**
 * @param {import('knex').Knex} db
 * @param {import('knex').Knex.QueryBuilder} query
 * @returns {Promise<string>} the text plan, one plan line per line
 */
export async function planWithoutSeqScan(db, query) {
  return db.transaction(async (trx) => {
    await trx.raw('set local enable_seqscan = off');
    const { rows } = await trx.raw(`explain ${query.toString()}`);
    return rows.map((r) => r['QUERY PLAN']).join('\n');
  });
}
