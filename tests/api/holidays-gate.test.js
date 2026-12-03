// Final polish R35 (LE C.1 #13, house rule 13): with HOLIDAYS_FETCH=off the daily job
// and the boot refresh never call the holidays API, even with no holiday stored, and
// working days count weekends only. (HOLIDAYS_FETCH=auto outside production is
// foundation-config.test.js; the SB refresh itself is holidays-sb.test.js.)
//
// How it sets up: createTestApp({ env: { HOLIDAYS_FETCH: 'off' } }) starts this file's
// app with the gate explicitly off. The test empties the holidays table and replaces the
// global fetch with one that counts calls and throws; after() puts the real fetch back.
// It then runs every way a refresh can start (the boot check, the refresh itself, the
// scheduled job through the job runner) and expects no call at all.
// Why it matters: house rule 13 keeps local servers and tests off the internet. With
// the gate off and nothing stored, working days must still work (weekends only) rather
// than fail.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp({ env: { HOLIDAYS_FETCH: 'off' } });
const config = (await import('../../src/config.js')).default;
const holidays = await import('../../src/services/holidays.js');
const { runHolidaysRefresh, holidaysDueAtBoot } = await import('../../src/jobs/holidays.js');
const { loadJobs, runJobNow } = await import('../../src/jobs.js');

// The real fetch, put back after the test replaces it with a counting stand-in.
const realFetch = globalThis.fetch;
after(() => {
  globalThis.fetch = realFetch;
});

test('HOLIDAYS_FETCH=off: no fetch from the job, the boot check or a job run', async () => {
  assert.deepEqual(config.holidaysFetch, { enabled: false, setting: 'off' });
  await db('holidays').del();
  holidays.clearHolidayCache();
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error('fetch must not be called');
  };
  assert.equal(await holidays.holidaysMissing(), true);
  assert.equal(await holidaysDueAtBoot(), false, 'nothing stored, still no boot refresh');
  assert.deepEqual(await runHolidaysRefresh(), { skipped: true, reason: 'HOLIDAYS_FETCH=off' });
  await loadJobs();
  const out = await runJobNow('holidays.refresh');
  assert.equal(out.result.skipped, true);
  assert.equal(calls, 0);
  const calendar = await holidays.getBusinessCalendar();
  assert.equal(calendar.basis, 'weekends_only');
  assert.equal(calendar.isBusinessDay('2026-07-07'), true);
});
