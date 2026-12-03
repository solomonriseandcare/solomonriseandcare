// Regression tests for the final sweep's dates-and-time-zones fixes (hunt "time",
// 2026-12-03). Each test pins one bug so it cannot come back:
//   1. Field app To do: a post already sent (its photos still queued) that the last
//      download reflected no longer hides a different, still-owed check-in
//      (public/field/todo.js localCoverage).
//
// Pure field modules are imported straight into Node, as tests/api/field-client.test.js
// does; they touch no DOM.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { localCoverage, todoItems } from '../../public/field/todo.js';

describe('field To do: a sent post whose photos are still queued is compared with the last download', () => {
  const TODAY = '2026-12-01';
  // Monthly update owed for 1 Oct (id 11) and 1 Nov (id 12). The worker sent one Entry
  // from Add entry (no check-in ticked); the server linked it to 1 Oct on POST, and the
  // download after the send lists only 1 Nov, now late.
  const projects = [{ id: 1, name: 'A', checkins: [{ id: 12, dueDate: '2026-11-01', state: 'overdue', schedule: 'monthly', every: 1, form: 'entry' }] }];
  // The report stays in the outbox in state 'sent' while its photo waits (Wi-Fi only).
  const sentReport = (sentAt) => ({
    id: 'r1',
    projectId: 1,
    createdAt: '2026-12-01T08:59:00.000Z',
    state: 'sent',
    sentAt,
    payload: { form: 'entry', checkinIds: [], visitDate: TODAY, photoIds: ['p1'] },
  });

  test('sent before the last good run ended (phone clock): the download already counted it', () => {
    const covered = localCoverage({
      projects,
      today: TODAY,
      reports: [sentReport('2026-12-01T09:00:00.000Z')],
      lastSyncAt: '2026-12-01T06:00:05.000Z', // the server's clock, hours behind this phone
      lastSyncedAt: Date.parse('2026-12-01T09:00:10.000Z'),
    });
    assert.deepEqual([...covered], [], 'the post took 1 Oct on the server, not 1 Nov');
    const rows = todoItems({ projects, entries: [], today: TODAY, covered });
    assert.deepEqual(
      rows.map((r) => `${r.kind} ${r.checkinId}`),
      ['late 12'],
      '1 Nov is still owed and stays in To do',
    );
  });

  test('sent after the last good run (its download failed): it still covers one on the phone', () => {
    const covered = localCoverage({
      projects,
      today: TODAY,
      reports: [sentReport('2026-12-01T09:00:00.000Z')],
      lastSyncAt: '2026-12-01T08:00:00.000Z',
      lastSyncedAt: Date.parse('2026-12-01T08:59:30.000Z'),
    });
    assert.deepEqual([...covered], ['12']);
  });

  test('a phone with no finished run yet keeps counting a sent report as pending', () => {
    const covered = localCoverage({ projects, today: TODAY, reports: [sentReport('2026-12-01T09:00:00.000Z')], lastSyncAt: '2026-12-01T23:00:00.000Z', lastSyncedAt: 0 });
    assert.deepEqual([...covered], ['12'], 'never compared with the server clock');
  });
});
