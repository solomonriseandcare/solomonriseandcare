// Jobs quarterly_report.send and quarterly_report.sweep (final polish R14;
// src/jobs/quarterly-report.js): registered every 5 minutes (the shortest step
// src/jobs.js accepts), the send job continues reports still Sending and the sweep job
// sweeps AI calls stuck for 10 minutes (its own job since the 2026-12-02 sweep, so a
// long send cannot delay it); running them with nothing to do changes nothing.
//
// Set-up: one disposable database through createTestApp (the app itself is not called;
// only its job registry is). loadJobs() registers every job the way server start-up
// does, and runJobNow() runs one at once instead of waiting for its slot, so the test
// needs no clock tricks. No network: the AI call is never reached because the jobs only
// sweep and continue here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp();
const { loadJobs, listJobs, runJobNow, nextRunAt } = await import('../../src/jobs.js');

await loadJobs();

// The schedule is part of the contract: the send continues in 5-minute steps, so a
// report that is half sent finishes within minutes, and the sweep runs as often.
// nextRunAt is checked against a fixed instant so the test never depends on today's
// clock.
test('quarterly_report.send and quarterly_report.sweep run every 5 minutes', async () => {
  for (const name of ['quarterly_report.send', 'quarterly_report.sweep']) {
    const job = listJobs().find((j) => j.name === name);
    assert.ok(job, `${name} registered`);
    assert.deepEqual(job.schedule, { every: 'minutes', step: 5 });
    const at = await nextRunAt(job.schedule, Date.parse('2026-12-02T10:01:30Z'));
    assert.equal(new Date(at).toISOString(), '2026-12-02T10:05:00.000Z');
  }
});

// A run with nothing to do must be a no-op (both jobs run every 5 minutes for the life
// of the server). Then an AI call left 'queued' for 15 minutes (a crashed worker, say)
// is swept: the call is marked failed and its report goes back from 'drafting' to
// 'draft', so staff can press the button again instead of waiting for ever.
test('with nothing to do they change nothing; a stuck call is swept', async () => {
  const send = await runJobNow('quarterly_report.send');
  assert.equal(send.ran, true);
  assert.deepEqual(send.result, { sends: [] });
  const first = await runJobNow('quarterly_report.sweep');
  assert.equal(first.ran, true);
  assert.deepEqual(first.result, { swept: 0 });

  const [report] = await db('quarterly_reports')
    .insert({ period_start: '2026-10-01', period_end: '2026-12-31', title: 'Q4 2026 (October to December)', status: 'drafting', body: JSON.stringify({ intro: 'Hi', sections: [], closing: '' }) })
    .returning('id');
  await db('ai_requests').insert({ purpose: 'quarterly_report', report_id: report.id, status: 'queued', created_at: db.raw("now() - interval '15 minutes'") });
  const second = await runJobNow('quarterly_report.sweep');
  assert.equal(second.result.swept, 1);
  assert.equal((await db('quarterly_reports').where({ id: report.id }).first('status')).status, 'draft');
  assert.equal((await db('ai_requests').where({ report_id: report.id }).first('status')).status, 'failed');
});
