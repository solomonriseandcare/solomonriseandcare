// Regression tests from the overnight sweep of area tests-api-1 (2026-12-02).
//
// The Activity chips index check (activity-panel.test.js) switched sequential scans off
// and ran its EXPLAIN as separate pool statements. It passed only because the pool
// (tarn, last in first out) hands back the connection released last; when another query
// released its connection in between, the EXPLAIN ran on a connection without the
// setting and showed a Seq Scan. The check now goes through tests/helpers/plan.js
// (SET LOCAL inside one transaction). These tests run that helper on a pool that hands
// out a different connection for every query, as happens when another query finishes
// in between, and check that no pooled connection keeps the setting afterwards.
//
// Set-up: one database (plain seed); no sessions, only the app's knex pool.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { planWithoutSeqScan } from '../helpers/plan.js';

const { db } = await createTestApp();
const activity = await import('../../src/services/activity.js');

// Another query finishing just before each new one starts: a held connection goes back
// on top of the pool's free list first, so each query gets a different connection from
// the one the query before it used. Put back as it was afterwards.
async function withRotatingPool(fn) {
  const client = db.client;
  const acquire = client.acquireConnection;
  let held = await acquire.call(client);
  client.acquireConnection = async function rotating() {
    await client.releaseConnection(held);
    const connection = await acquire.call(client);
    held = await acquire.call(client);
    return connection;
  };
  try {
    return await fn();
  } finally {
    client.acquireConnection = acquire;
    await client.releaseConnection(held);
  }
}

// The enable_seqscan setting on every idle connection in the pool.
async function idleSettings() {
  const client = db.client;
  const connections = await Promise.all(Array.from({ length: client.pool.numFree() }, () => client.acquireConnection()));
  try {
    const values = [];
    for (const connection of connections) {
      values.push((await db.raw("select current_setting('enable_seqscan') as v").connection(connection)).rows[0].v);
    }
    return values;
  } finally {
    for (const connection of connections) await client.releaseConnection(connection);
  }
}

describe('the index check keeps its setting and its EXPLAIN on one connection', () => {
  test('the chips plan still shows the action index when the pool hands out a different connection each time', async () => {
    const qb = activity.applyActivityFilter(db('audit_log as a'), { group: 'inquiries' }, 'UTC').orderBy('a.at', 'desc').limit(50).select('a.id');
    const plan = await withRotatingPool(() => planWithoutSeqScan(db, qb));
    assert.match(plan, /ix_audit_log_(action|at)/, plan);

    const settings = await idleSettings();
    assert.ok(settings.length > 0, 'the pool has idle connections to look at');
    assert.deepEqual(settings, settings.map(() => 'on'), 'no pooled connection keeps sequential scans off');
  });
});
