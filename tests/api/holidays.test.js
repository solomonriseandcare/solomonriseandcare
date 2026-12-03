// Business days and the external holidays API (§9.4, §9.13, §14, §21.1 #9): the
// response limit counts weekdays in the staff time zone and skips stored Solomon
// Islands public holidays (final polish R35; the US before); the overdue flag starts the day after the n-th business day; the daily
// refresh reads the current API, falls back to the legacy one, and when both fail
// (fetch is mocked, never the real network) keeps what is stored, or counts weekends
// only, without throwing.
//
// How it sets up: createTestApp() builds this file's own database with HOLIDAYS_FETCH=on
// (it is off in other tests) because this file tests the refresh itself. Every call to
// the holidays API goes to a mocked global fetch (node:test's mock), restored after each
// test, so the real network is never used. Calendars for the pure maths are built with
// makeCalendar() in a fixed zone (America/Denver), so results don't depend on where the
// suite runs. The first test runs before any holiday is stored, to prove the last
// resort (weekends only) works.
// Why it matters: "late" on an inquiry and "overdue" in the weekly summary count
// working days. Counting a public holiday as a working day would mark a reply late
// that wasn't, and a failure of the outside API must never break those pages.

import { test, describe, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

// The job is gated by HOLIDAYS_FETCH (off in tests by default, F8); every fetch in this
// file is mocked, so it opts in.
const { db } = await createTestApp({ env: { HOLIDAYS_FETCH: 'on' } });
const holidays = await import('../../src/services/holidays.js');
const settings = await import('../../src/services/settings.js');
const { loadJobs, runJobNow } = await import('../../src/jobs.js');
const { createUser } = await import('../helpers/auth.js');

afterEach(() => mock.restoreAll());

// A calendar in a fixed zone for the pure maths, so results never depend on the
// machine running the suite.
const DENVER = 'America/Denver';
const cal = (extra = {}) => holidays.makeCalendar({ tz: DENVER, ...extra });

// An answer shaped like Nager.Date's v4 answer for the Solomon Islands (2026; written
// for the test, never fetched), with the entries the parser must leave out: a
// province-only day and a bank-only day.
const V4_2026 = [
  { date: '2026-01-01', name: "New Year's Day", countryCode: 'SB', nationalHoliday: true, subdivisionCodes: null, holidayTypes: ['Public', 'Bank'] },
  { date: '2026-02-25', name: 'Choiseul Province Day', countryCode: 'SB', nationalHoliday: false, subdivisionCodes: ['SB-CH'], holidayTypes: ['Public'] },
  { date: '2026-04-03', name: 'Good Friday', countryCode: 'SB', nationalHoliday: true, subdivisionCodes: null, holidayTypes: ['Public'] },
  { date: '2026-07-07', name: 'Independence Day', countryCode: 'SB', nationalHoliday: true, subdivisionCodes: null, holidayTypes: ['Public', 'Bank'] },
  { date: '2026-08-03', name: 'Bank Day', countryCode: 'SB', nationalHoliday: true, subdivisionCodes: null, holidayTypes: ['Bank'] },
  { date: '2026-12-25', name: 'Christmas Day', countryCode: 'SB', nationalHoliday: true, subdivisionCodes: null, holidayTypes: ['Public', 'Bank'] },
];
// The legacy v3 shape: global/types/localName instead of nationalHoliday/holidayTypes/name.
const V3_2026 = [
  { date: '2026-01-01', localName: "New Year's Day", name: "New Year's Day", countryCode: 'SB', fixed: false, global: true, counties: null, types: ['Public'] },
  { date: '2026-02-25', localName: 'Choiseul Province Day', name: 'Choiseul Province Day', countryCode: 'SB', fixed: false, global: false, counties: ['SB-CH'], types: ['Public'] },
  { date: '2026-07-07', localName: 'Independence Day', name: 'Independence Day', countryCode: 'SB', fixed: false, global: true, counties: null, types: ['Public'] },
];

/** The fixture moved to another year (the parser keeps only the requested year). */
const forYear = (list, year) => list.map((h) => ({ ...h, date: `${year}${h.date.slice(4)}` }));
const yearOf = (url) => Number(/\/(\d{4})(?:\/|$)/.exec(url)[1]);
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
// Which API a mocked fetch was asked: the current one (v4) or the legacy one (v3).
const isV4 = (url) => String(url).startsWith(holidays.HOLIDAYS_API);
const isV3 = (url) => String(url).startsWith(holidays.HOLIDAYS_LEGACY_API);

// The holidays stored for one year, as date text and name.
async function storedIn(year) {
  return db('holidays')
    .where({ country_code: holidays.HOLIDAY_COUNTRY })
    .whereBetween('date', [`${year}-01-01`, `${year}-12-31`])
    .orderBy('date')
    .select(db.raw('date::text as date'), 'name');
}

let admin;
// Change a setting as an admin and clear the settings cache, so the next read sees it.
async function setSetting(key, value) {
  admin ??= await createUser({ roles: ['admin'] });
  await settings.setSetting(key, value, admin);
  settings.clearSettingsCache();
}

// ---------------------------------------------------------------------------------
// Runs first, while no holiday is stored (the seed has none): the §14 last resort.

test('with no holidays stored and the API down, business days count weekends only and nothing throws', async () => {
  await db('holidays').del();
  holidays.clearHolidayCache();
  mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('fetch failed');
  });

  assert.equal(await holidays.holidaysMissing(), true, 'the boot check would ask for a refresh');
  const out = await holidays.refreshHolidays({ now: new Date('2026-06-01T12:00:00Z') });
  assert.equal(out.ok, false);
  assert.deepEqual(
    out.years.map((y) => [y.year, y.ok, y.kept]),
    [
      [2026, false, 0],
      [2027, false, 0],
    ],
  );
  assert.match(out.years[0].error, /nagerholidays\.com v4: fetch failed; date\.nager\.at v3: fetch failed/);

  const live = await holidays.getBusinessCalendar();
  assert.equal(live.basis, 'weekends_only');
  assert.equal(live.isBusinessDay('2026-07-07'), true, 'Independence Day is a working day when no holiday is known');
  assert.equal(live.isBusinessDay('2026-11-28'), false, 'Saturdays never are');
  assert.equal(await holidays.addBusinessDays('2026-07-06', 1), '2026-07-07');
});

// ---------------------------------------------------------------------------------

// The pure business-day maths on a calendar built for the test: weekends, holidays, the
// working-week setting, the staff day boundary, and the SQL cut-off that must select
// exactly the inquiries the JavaScript rule calls overdue.
describe('business-day maths', () => {
  test('weekends are skipped both ways, and the start day itself never counts', () => {
    const c = cal();
    assert.equal(c.isBusinessDay('2026-12-04'), true, 'Friday');
    assert.equal(c.isBusinessDay('2026-12-05'), false, 'Saturday');
    assert.equal(c.isBusinessDay('2026-12-06'), false, 'Sunday');
    assert.equal(c.addBusinessDays('2026-12-04', 1), '2026-12-07', 'Friday + 1 = Monday');
    assert.equal(c.addBusinessDays('2026-12-05', 1), '2026-12-07', 'Saturday + 1 = Monday');
    assert.equal(c.addBusinessDays('2026-12-04', 5), '2026-12-11');
    assert.equal(c.addBusinessDays('2026-12-05', 0), '2026-12-05', 'adding nothing keeps the day');
    assert.equal(c.addBusinessDays('2026-12-07', -1), '2026-12-04', 'Monday - 1 = Friday');
    assert.equal(c.businessDaysBetween('2026-12-04', '2026-12-04'), 0);
    assert.equal(c.businessDaysBetween('2026-12-04', '2026-12-07'), 1);
    assert.equal(c.businessDaysBetween('2026-12-04', '2026-12-06'), 0, 'a weekend adds nothing');
    assert.equal(c.businessDaysBetween('2026-11-30', '2026-12-14'), 10, 'two full weeks');
    assert.equal(c.businessDaysBetween('2026-12-14', '2026-11-30'), -10);
  });

  test('a holiday is skipped like a weekend', () => {
    const c = cal({ holidays: ['2026-12-25'] });
    assert.equal(c.isBusinessDay('2026-12-25'), false);
    assert.equal(c.addBusinessDays('2026-12-24', 1), '2026-12-28', 'Thursday + 1 skips Christmas Friday and the weekend');
    assert.equal(c.businessDaysBetween('2026-12-24', '2026-12-28'), 1);
    assert.equal(c.businessDaysBetween('2026-12-18', '2026-12-31'), 8);
    assert.equal(cal().businessDaysBetween('2026-12-18', '2026-12-31'), 9);
  });

  test('the business days setting decides which weekdays count', () => {
    const monToThu = cal({ businessDays: [1, 2, 3, 4] });
    assert.equal(monToThu.isBusinessDay('2026-12-04'), false, 'Friday is off');
    assert.equal(monToThu.addBusinessDays('2026-12-03', 1), '2026-12-07');
    const withSaturday = cal({ businessDays: [1, 2, 3, 4, 5, 6] });
    assert.equal(withSaturday.addBusinessDays('2026-12-04', 1), '2026-12-05');
  });

  test('an instant is read as its day on the staff clock', () => {
    // 03:00 UTC on Saturday the 19th is still Friday evening in Denver, and already
    // Saturday afternoon in Honiara (zone Pacific/Guadalcanal).
    const instant = new Date('2026-12-19T03:00:00Z');
    assert.equal(cal().dayOf(instant), '2026-12-18');
    assert.equal(holidays.makeCalendar({ tz: 'Pacific/Guadalcanal' }).dayOf(instant), '2026-12-19');
    assert.equal(cal().isBusinessDay(instant), true);
    assert.equal(cal().businessDaysBetween(new Date('2026-12-04T23:00:00Z'), new Date('2026-12-08T01:00:00Z')), 1, 'Fri 4 pm → Mon 6 pm Denver');
  });

  test('overdue after 5 business days, counting weekends and a public holiday', () => {
    const c = cal({ holidays: ['2026-12-25'] });
    const friday = new Date('2026-12-18T17:00:00Z'); // 10:00 Friday in Denver
    // Mon 21, Tue 22, Wed 23, Thu 24, (Christmas, weekend) Mon 28.
    assert.equal(c.responseDueDate(friday, 5), '2026-12-28');
    assert.equal(c.isResponseOverdue(friday, 5, new Date('2026-12-28T23:00:00Z')), false, 'still on time on the due day');
    assert.equal(c.isResponseOverdue(friday, 5, new Date('2026-12-29T15:00:00Z')), true, 'overdue the next morning');
    // Without the holiday the 5th business day is the Friday, so the weekend after it
    // is already overdue: the flag never waits for Monday.
    assert.equal(cal().responseDueDate(friday, 5), '2026-12-25');
    assert.equal(cal().isResponseOverdue(friday, 5, new Date('2026-12-26T18:00:00Z')), true);
    // An inquiry sent on a Saturday starts counting on Monday.
    assert.equal(cal().responseDueDate('2026-12-05', 5), '2026-12-11');
  });

  test('the SQL cut-off selects exactly the inquiries the rule calls overdue', () => {
    const c = cal({ holidays: ['2026-11-11', '2026-11-26', '2026-12-25', '2027-01-01'] });
    // Mornings, evenings, a weekend, a holiday week, and the day after daylight saving
    // ends in Denver (Nov 1).
    const nows = ['2026-11-02T07:30:00Z', '2026-11-28T20:00:00Z', '2026-12-01T15:00:00Z', '2026-12-29T06:59:00Z', '2027-01-04T16:00:00Z'];
    for (const iso of nows) {
      const now = new Date(iso);
      const { lastOverdueDay, submittedBefore } = c.responseOverdueCutoff(5, now);
      assert.equal(c.dayOf(new Date(submittedBefore.getTime() - 1)), lastOverdueDay, 'the cut-off is the start of the next staff day');
      for (let t = now.getTime() - 45 * 86_400_000; t <= now.getTime(); t += 37 * 60_000) {
        const submitted = new Date(t);
        assert.equal(submitted < submittedBefore, c.isResponseOverdue(submitted, 5, now), `${submitted.toISOString()} at ${iso}`);
      }
    }
  });

  test('bad input is a programming error, not a wrong answer', () => {
    assert.throws(() => cal().isBusinessDay('2026-02-30'), TypeError);
    assert.throws(() => cal().addBusinessDays('next friday', 1), TypeError);
    assert.throws(() => cal().addBusinessDays('2026-12-04', 1.5), TypeError);
    assert.throws(() => holidays.makeCalendar({ businessDays: [] }), RangeError);
    assert.throws(() => holidays.makeCalendar({ tz: 'Mars/Olympus_Mons' }), RangeError);
  });
});

// The live calendar reads stored holidays and settings from the database.
describe('the live calendar', () => {
  test('a stored holiday and the settings apply to the async helpers', async (t) => {
    // The instants below are written for a Denver office (the seed's zone is the Solomon
    // Islands since the admin and field app redesign).
    await setSetting('staff_time_zone', 'America/Denver');
    t.after(() => setSetting('staff_time_zone', 'Pacific/Guadalcanal'));
    await db('holidays').insert({ date: '2026-12-25', country_code: holidays.HOLIDAY_COUNTRY, name: 'Christmas Day' }).onConflict(['date', 'country_code']).ignore();
    holidays.clearHolidayCache();

    assert.equal(await holidays.isBusinessDay('2026-12-25'), false);
    assert.equal(await holidays.addBusinessDays('2026-12-24', 1), '2026-12-28');
    assert.equal(await holidays.businessDaysBetween('2026-12-24', '2026-12-28'), 1);
    const friday = new Date('2026-12-18T17:00:00Z');
    assert.equal(await holidays.responseDueDate(friday), '2026-12-28', 'the 5-day limit comes from Settings');
    assert.equal(await holidays.isResponseOverdue(friday, { now: new Date('2026-12-28T20:00:00Z') }), false);
    assert.equal(await holidays.isResponseOverdue(friday, { now: new Date('2026-12-29T20:00:00Z') }), true);
    const cut = await holidays.responseOverdueCutoff({ now: new Date('2026-12-29T20:00:00Z') });
    assert.equal(cut.days, 5);
    assert.equal(cut.lastOverdueDay, '2026-12-20');

    await setSetting('inquiry_response_business_days', 2);
    await setSetting('business_days', [1, 2, 3, 4]);
    try {
      // Mon 21, Tue 22 with Fridays off.
      assert.equal(await holidays.responseDueDate(friday), '2026-12-22');
      assert.equal(await holidays.isBusinessDay('2026-12-18'), false);
    } finally {
      await setSetting('inquiry_response_business_days', 5);
      await setSetting('business_days', [1, 2, 3, 4, 5]);
    }
  });
});

// ---------------------------------------------------------------------------------

// The daily refresh: current API first, the legacy one as a fallback, and when both
// fail (or are slow) the stored holidays stay in use and nothing throws.
describe('refreshHolidays (fetch mocked)', () => {
  test('stores this year and next from the current API: nationwide public holidays only, once', async () => {
    const calls = [];
    mock.method(globalThis, 'fetch', async (url, init) => {
      calls.push({ url: String(url), init });
      return json(forYear(V4_2026, yearOf(url)));
    });

    const out = await holidays.refreshHolidays({ now: new Date('2031-03-01T03:00:00Z') });
    assert.equal(out.ok, true);
    assert.deepEqual(
      calls.map((c) => c.url),
      ['https://nagerholidays.com/api/v4/Holidays/SB/2031', 'https://nagerholidays.com/api/v4/Holidays/SB/2032'],
    );
    for (const c of calls) assert.ok(c.init.signal instanceof AbortSignal, 'every call can time out');
    assert.equal(holidays.FETCH_TIMEOUT_MS, 5000);

    assert.deepEqual(await storedIn(2031), [
      { date: '2031-01-01', name: "New Year's Day" },
      { date: '2031-04-03', name: 'Good Friday' },
      { date: '2031-07-07', name: 'Independence Day' },
      { date: '2031-12-25', name: 'Christmas Day' },
    ]);
    assert.equal((await storedIn(2032)).length, 4);
    assert.deepEqual(
      out.years.map(({ year, source, count, inserted, renamed }) => ({ year, source, count, inserted, renamed })),
      [
        { year: 2031, source: 'nagerholidays.com v4', count: 4, inserted: 4, renamed: 0 },
        { year: 2032, source: 'nagerholidays.com v4', count: 4, inserted: 4, renamed: 0 },
      ],
    );

    const again = await holidays.refreshHolidays({ now: new Date('2031-03-02T03:00:00Z') });
    assert.deepEqual(
      again.years.map((y) => [y.inserted, y.renamed]),
      [
        [0, 0],
        [0, 0],
      ],
      'the same answer writes nothing',
    );
    assert.equal(await holidays.isBusinessDay('2031-12-25'), false, 'the refresh clears the cached calendar');
  });

  test('falls back to the legacy API, reading its global/types/localName shape', async () => {
    mock.method(globalThis, 'fetch', async (url) => {
      if (isV4(url)) return json({ title: 'Server error' }, 503);
      return json(forYear(V3_2026, yearOf(url)));
    });
    const out = await holidays.refreshHolidays({ years: [2033] });
    assert.equal(out.ok, true);
    assert.equal(out.years[0].source, 'date.nager.at v3');
    assert.deepEqual(await storedIn(2033), [
      { date: '2033-01-01', name: "New Year's Day" },
      { date: '2033-07-07', name: 'Independence Day' },
    ]);
  });

  test('when both APIs fail, the stored holidays stay and are still used', async () => {
    await db('holidays').insert({ date: '2034-07-07', country_code: holidays.HOLIDAY_COUNTRY, name: 'Independence Day' });
    mock.method(globalThis, 'fetch', async (url) => (isV4(url) ? json([], 200) : new Response('<html>oops</html>', { status: 200 })));
    const out = await holidays.refreshHolidays({ years: [2034] });
    assert.equal(out.ok, false);
    assert.equal(out.years[0].kept, 1);
    assert.match(out.years[0].error, /listed no public holidays/);
    assert.match(out.years[0].error, /date\.nager\.at v3: .*JSON/);
    assert.deepEqual(await storedIn(2034), [{ date: '2034-07-07', name: 'Independence Day' }]);
    const live = await holidays.getBusinessCalendar();
    assert.equal(live.basis, 'holidays');
    assert.equal(live.isBusinessDay('2034-07-07'), false);
  });

  test('a slow API is abandoned after the timeout, not waited on', async () => {
    mock.method(
      globalThis,
      'fetch',
      (url, init) =>
        new Promise((resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason));
        }),
    );
    const started = Date.now();
    const out = await holidays.refreshHolidays({ years: [2035], timeoutMs: 50 });
    assert.ok(Date.now() - started < 2000, 'both calls gave up quickly');
    assert.equal(out.ok, false);
    assert.match(out.years[0].error, /no answer within 0\.05 s.*no answer within 0\.05 s/);
  });

  test('answers are read defensively', () => {
    assert.throws(() => holidays.parseHolidays({ holidays: [] }, 2026), /not a list/);
    const parsed = holidays.parseHolidays(
      [
        null,
        'Christmas',
        { date: '2026-02-30', name: 'Not a day' },
        { date: '2025-12-25', name: 'Wrong year' },
        { date: 20260101, name: 'A number' },
        { date: '2026-01-01T00:00:00', localName: "  New Year's\u0000 Day \n" },
        { date: '2026-05-25' },
        { date: '2026-07-04', name: 'Independence Day', nationalHoliday: true, holidayTypes: ['Public'] },
        { date: '2026-07-04', name: 'Duplicate', nationalHoliday: true, holidayTypes: ['Public'] },
        { date: '2026-09-07', name: 'x'.repeat(500) },
      ],
      2026,
    );
    assert.deepEqual(parsed.slice(0, 3), [
      { date: '2026-01-01', name: "New Year's Day" },
      { date: '2026-05-25', name: 'Public holiday' },
      { date: '2026-07-04', name: 'Independence Day' },
    ]);
    assert.equal(parsed[3].name.length, 200);
    assert.equal(parsed.length, 4);
  });

  test('the holidays.refresh job runs the refresh under its lock', async () => {
    await loadJobs();
    mock.method(globalThis, 'fetch', async (url) => json(forYear(V4_2026, yearOf(url))));
    const run = await runJobNow('holidays.refresh');
    assert.equal(run.ran, true);
    assert.equal(run.result.ok, true);
    const thisYear = new Date().getUTCFullYear();
    assert.deepEqual(
      run.result.years.map((y) => y.year),
      [thisYear, thisYear + 1],
    );
    assert.equal(await holidays.holidaysMissing(), false, 'no second refresh at the next start-up');
  });
});
