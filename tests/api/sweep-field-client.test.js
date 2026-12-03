// Field app fixes from the overnight sweep (area "field-client") that Node can check
// without a browser: the pure modules under public/field. The fixes a browser has to
// show (photos still being prepared, the Menu's focus, the pending sign-out, the photo
// worker, the Contact us draft) are in tests/e2e/sweep-field-client.spec.js.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { localCoverage, todoItems } from '../../public/field/todo.js';

const TODAY = '2026-12-01';

describe('todo.js localCoverage: a sent post is compared with the last download on one clock', () => {
  // A weekly Entry check-in. The post below went unlinked; the server linked it to last
  // week's date, and the download after it lists only today's date as still open.
  const projects = [{ id: 1, name: 'A', checkins: [{ id: 22, dueDate: TODAY, state: 'due', schedule: 'weekly', every: 1, form: 'entry' }] }];
  const post = (sentAt) => ({ id: 'h1', projectId: 1, createdAt: sentAt, sentAt, payload: { form: 'entry', checkinIds: [], visitDate: TODAY } });

  test('a phone 3 hours fast: a post the last download already counted does not hide today’s check-in', () => {
    // Phone clock: sent at 13:00:05, the run ended (lastSyncedAt) at 13:00:20.
    // Server clock: that run's download was answered at 10:00:10 (lastSyncAt).
    const input = {
      projects,
      today: TODAY,
      history: [post('2026-12-01T13:00:05.000Z')],
      lastSyncAt: '2026-12-01T10:00:10.000Z',
      lastSyncedAt: Date.parse('2026-12-01T13:00:20.000Z'),
    };
    const covered = localCoverage(input);
    assert.deepEqual([...covered], [], 'the post is known to the server already');
    const rows = todoItems({ projects, entries: [], today: TODAY, covered });
    assert.deepEqual(
      rows.map((r) => r.checkinId),
      [22],
      'today’s update is still owed and shows in To do',
    );
  });

  test('a phone 3 hours slow: a post sent after the last good run still counts as pending', () => {
    // The last good run ended at 06:59 phone time (09:59 server). The post went at 07:00
    // phone time in a run whose download then failed, so the server's answer the phone
    // holds does not reflect it.
    const covered = localCoverage({
      projects,
      today: TODAY,
      history: [post('2026-12-01T07:00:00.000Z')],
      lastSyncAt: '2026-12-01T09:59:00.000Z',
      lastSyncedAt: Date.parse('2026-12-01T06:59:00.000Z'),
    });
    assert.deepEqual([...covered], ['22']);
  });

  test('a phone with no lastSyncedAt yet falls back to lastSyncAt, as before', () => {
    const at = (lastSyncAt) => [...localCoverage({ projects, today: TODAY, history: [post('2026-12-01T10:00:05.000Z')], lastSyncAt })];
    assert.deepEqual(at('2026-12-01T10:00:10.000Z'), []);
    assert.deepEqual(at('2026-12-01T09:00:00.000Z'), ['22']);
    assert.deepEqual(at(null), ['22'], 'never downloaded: every sent post is pending');
  });
});
