// Final polish R35 (call 25): "working days" skip the Solomon Islands' public holidays.
// The refresh asks Nager.Date for SB (fetch mocked, never the network), stores SB
// rows, and the business-day maths skips an SB holiday; US rows stored before the
// switch are kept and no longer read. The gate (HOLIDAYS_FETCH off) is in
// holidays-gate.test.js; "auto" outside production is foundation-config.test.js.
//
// How it sets up: createTestApp({ env: { HOLIDAYS_FETCH: 'on' } }) starts this file's app
// with fetching on (it is off in every other file). Every call to the holidays API
// goes to node:test's mock of the global fetch, restored after each test, which answers
// with the canned SB list below. only() replaces the holidays table's rows and clears
// the holiday cache, so each test starts from exactly the rows it names.
// Why it matters: SRCA works in Solomon Islands time and on its public holidays. Reply
// deadlines and overdue flags must skip those days, not US ones.

import { test, describe, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

// Fetching is switched on for this file only; every fetch below is mocked.
const { db } = await createTestApp({ env: { HOLIDAYS_FETCH: 'on' } });
const holidays = await import('../../src/services/holidays.js');
const { runHolidaysRefresh } = await import('../../src/jobs/holidays.js');

afterEach(() => mock.restoreAll());

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
// Shaped like Nager.Date's v4 answer for the Solomon Islands (written for the test).
const answer = (year) => [
  { date: `${year}-01-01`, name: "New Year's Day", countryCode: 'SB', nationalHoliday: true, holidayTypes: ['Public'] },
  { date: `${year}-07-07`, name: 'Independence Day', countryCode: 'SB', nationalHoliday: true, holidayTypes: ['Public'] },
  { date: `${year}-12-26`, name: 'National Day of Thanksgiving', countryCode: 'SB', nationalHoliday: true, holidayTypes: ['Public'] },
  { date: `${year}-06-08`, name: 'Temotu Province Day', countryCode: 'SB', nationalHoliday: false, subdivisionCodes: ['SB-TE'], holidayTypes: ['Public'] },
];

// Make the holidays table hold exactly these rows, and clear the cached calendar.
async function only(rows) {
  await db('holidays').del();
  if (rows.length) await db('holidays').insert(rows);
  holidays.clearHolidayCache();
}

describe('Solomon Islands holidays (R35)', () => {
  test('the country is SB and the job asks Nager.Date for SB, both addresses', async () => {
    assert.equal(holidays.HOLIDAY_COUNTRY, 'SB');
    await only([]);
    const urls = [];
    mock.method(globalThis, 'fetch', async (url) => {
      urls.push(String(url));
      // The current API fails once, so the legacy address is asked for SB too.
      if (urls.length === 1) return new Response('busy', { status: 503 });
      return json(answer(Number(/(\d{4})/.exec(String(url))[1])));
    });
    const out = await runHolidaysRefresh();
    assert.equal(out.ok, true);
    const year = new Date().getUTCFullYear();
    assert.deepEqual(urls, [
      `https://nagerholidays.com/api/v4/Holidays/SB/${year}`,
      `https://date.nager.at/api/v3/PublicHolidays/${year}/SB`,
      `https://nagerholidays.com/api/v4/Holidays/SB/${year + 1}`,
    ]);
  });

  test('the rows are stored as SB, nationwide public holidays only', async () => {
    await only([]);
    mock.method(globalThis, 'fetch', async (url) => json(answer(Number(/(\d{4})/.exec(String(url))[1]))));
    const out = await holidays.refreshHolidays({ years: [2036] });
    assert.equal(out.ok, true);
    const rows = await db('holidays').orderBy('date').select(db.raw('date::text as date'), 'country_code', 'name');
    assert.deepEqual(rows, [
      { date: '2036-01-01', country_code: 'SB', name: "New Year's Day" },
      { date: '2036-07-07', country_code: 'SB', name: 'Independence Day' },
      { date: '2036-12-26', country_code: 'SB', name: 'National Day of Thanksgiving' },
    ]);
    assert.equal(await holidays.holidaysMissing(), false);
  });

  test('working days skip an SB holiday (Independence Day, Tuesday 7 July 2026)', async () => {
    await only([{ date: '2026-07-07', country_code: 'SB', name: 'Independence Day' }]);
    assert.equal(await holidays.isBusinessDay('2026-07-07'), false);
    assert.equal(await holidays.addBusinessDays('2026-07-06', 1), '2026-07-08', 'Monday + 1 skips the holiday');
    assert.equal(await holidays.businessDaysBetween('2026-07-06', '2026-07-08'), 1);
    // Noon on Thursday 2 July in Honiara: five working days are Fri 3, Mon 6, Wed 8, Thu 9, Fri 10.
    const thursday = new Date('2026-07-02T01:00:00Z');
    assert.equal(await holidays.responseDueDate(thursday), '2026-07-10');
    assert.equal(await holidays.isResponseOverdue(thursday, { now: new Date('2026-07-10T01:00:00Z') }), false);
    assert.equal(await holidays.isResponseOverdue(thursday, { now: new Date('2026-07-12T22:00:00Z') }), true);
  });

  test('US rows stored before the switch are kept and no longer read', async () => {
    await only([
      { date: '2026-11-26', country_code: 'US', name: 'Thanksgiving Day' },
      { date: '2026-07-04', country_code: 'US', name: 'Independence Day' },
    ]);
    assert.equal(await holidays.holidaysMissing(), true, 'no SB holiday yet: the boot check would ask for a refresh');
    assert.equal(await holidays.isBusinessDay('2026-11-26'), true, 'US Thanksgiving (a Thursday) is a working day');
    assert.equal(await holidays.addBusinessDays('2026-11-25', 1), '2026-11-26');
    const calendar = await holidays.getBusinessCalendar();
    assert.equal(calendar.basis, 'weekends_only');
    // A refresh adds SB rows beside them; the US rows stay.
    mock.method(globalThis, 'fetch', async (url) => json(answer(Number(/(\d{4})/.exec(String(url))[1]))));
    await holidays.refreshHolidays({ years: [2026] });
    assert.deepEqual(
      (await db('holidays').orderBy(['country_code', 'date']).select('country_code', db.raw('date::text as date'))).map((r) => `${r.country_code} ${r.date}`),
      ['SB 2026-01-01', 'SB 2026-07-07', 'SB 2026-12-26', 'US 2026-07-04', 'US 2026-11-26'],
    );
    assert.equal(await holidays.isBusinessDay('2026-11-26'), true);
    assert.equal(await holidays.isBusinessDay('2026-07-07'), false);
  });
});
