// One rule for "late" (R22, F9): src/services/due-state.js. Late = before today on the
// staff clock; due = today; upcoming = later. The time-zone edge: an instant is read as
// its day in the staff time zone, so 12:59 UTC on 2 December is still 2 December in
// Honiara (UTC+11) until 13:00 UTC, and Denver's day changes at 07:00 UTC in winter.

// Why one rule: the admin's check-in lists and what the field app is sent
// (src/services/checkins.js, sync.js, routes/api/field.js all use this module) must
// agree on which check-ins are late, even near midnight. A day is always the day in
// the staff_time_zone setting (Pacific/Guadalcanal, Honiara, in the seed), never the
// server's clock or the phone's.
//
// Set-up: none (pure functions). NODE_ENV is set to test before the import so the
// module loads as it does under the test runner.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
const { dueState, isLate, todayIn, toStaffDay, DUE_STATES } = await import('../../src/services/due-state.js');

const HONIARA = 'Pacific/Guadalcanal';
const DENVER = 'America/Denver';

describe('dueState with calendar days', () => {
  test('before today is late, today is due, after is upcoming', () => {
    assert.equal(dueState('2026-12-01', '2026-12-02'), 'late');
    assert.equal(dueState('2026-12-02', '2026-12-02'), 'due');
    assert.equal(dueState('2026-12-03', '2026-12-02'), 'upcoming');
    assert.equal(dueState('2025-12-31', '2026-01-01'), 'late');
    assert.deepEqual(DUE_STATES, ['late', 'due', 'upcoming']);
    assert.equal(isLate('2026-11-30', '2026-12-02'), true);
    assert.equal(isLate('2026-12-02', '2026-12-02'), false);
  });

  test('a bad day is refused', () => {
    assert.throws(() => dueState('02/12/2026', '2026-12-02'), TypeError);
    assert.throws(() => dueState(new Date('nope'), '2026-12-02'), TypeError);
  });
});

// Instants one minute either side of midnight in each zone, and the March daylight-
// saving change in Denver, where a day is 23 hours long.
describe('the time-zone edge', () => {
  test('Honiara (UTC+11): the staff day turns at 13:00 UTC', () => {
    const before = new Date('2026-12-02T12:59:00Z'); // 23:59 on 2 Dec in Honiara
    const after = new Date('2026-12-02T13:00:00Z'); // 00:00 on 3 Dec in Honiara
    assert.equal(todayIn(HONIARA, before), '2026-12-02');
    assert.equal(todayIn(HONIARA, after), '2026-12-03');
    assert.equal(dueState('2026-12-02', todayIn(HONIARA, before)), 'due');
    assert.equal(dueState('2026-12-02', todayIn(HONIARA, after)), 'late');
    // The same instants on a UTC clock would both be 2 December.
    assert.equal(todayIn('UTC', after), '2026-12-02');
  });

  test('a due instant is read as its day in the staff time zone', () => {
    const due = new Date('2026-12-02T14:30:00Z'); // 01:30 on 3 Dec in Honiara, 07:30 on 2 Dec in Denver
    assert.equal(toStaffDay(due, HONIARA), '2026-12-03');
    assert.equal(toStaffDay(due, DENVER), '2026-12-02');
    assert.equal(dueState(due, '2026-12-03', { tz: HONIARA }), 'due');
    assert.equal(dueState(due, '2026-12-03', { tz: DENVER }), 'late');
    // Today given as an instant too.
    assert.equal(dueState('2026-12-02', new Date('2026-12-02T13:30:00Z'), { tz: HONIARA }), 'late');
    assert.equal(dueState('2026-12-02', new Date('2026-12-02T13:30:00Z'), { tz: DENVER }), 'due');
  });

  test('Denver across the March daylight-saving change', () => {
    // 8 March 2026: clocks go forward at 02:00 local (09:00 UTC); the day still ends at 06:00 UTC on the 9th.
    assert.equal(todayIn(DENVER, new Date('2026-03-09T05:59:00Z')), '2026-03-08');
    assert.equal(todayIn(DENVER, new Date('2026-03-09T06:00:00Z')), '2026-03-09');
    assert.equal(dueState('2026-03-08', todayIn(DENVER, new Date('2026-03-09T06:00:00Z'))), 'late');
  });

  test('without today, the current staff day is used', () => {
    const today = todayIn(HONIARA);
    assert.equal(dueState(today, undefined, { tz: HONIARA }), 'due');
  });
});
