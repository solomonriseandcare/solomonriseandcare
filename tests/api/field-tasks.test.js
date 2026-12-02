import test from 'node:test';
import assert from 'node:assert/strict';
import { TASK_GROUPS, taskGroup, draftKey, taskProgress, recentProjects } from '../../public/field/tasks.js';

test('task groups cover every overdue boundary without mixing waiting work into the backlog', () => {
  assert(TASK_GROUPS.indexOf('upcoming') < TASK_GROUPS.indexOf('lateWeek'));
  const today = '2026-12-01';
  for (const [dueDate, group] of [
    ['2026-12-02', 'upcoming'], ['2026-12-01', 'now'], ['2026-11-30', 'lateDays'],
    ['2026-11-25', 'lateDays'], ['2026-11-24', 'lateWeek'], ['2026-11-02', 'lateWeek'],
    ['2026-11-01', 'lateMonth'], ['2026-09-01', 'lateMonth'],
  ]) assert.equal(taskGroup({ dueDate }, 'todo', today), group, dueDate);
  assert.equal(taskGroup({ dueDate: '2026-09-01' }, 'waiting', today), 'waiting');
  assert.equal(taskGroup({ dueDate: '2026-09-01' }, 'done', today), 'done');
});

test('each user, project and task has a separate draft, with old project drafts still addressable', () => {
  assert.equal(draftKey(1, 2), '1:2');
  const keys = [draftKey(1, 2), draftKey(1, 2, 3), draftKey(1, 2, 4), draftKey(2, 2, 3), draftKey(1, 3, 3)];
  assert.equal(new Set(keys).size, keys.length);
});

test('progress requires real task evidence, supports zero and rejects invalid numbers', () => {
  const c = { id: 4, photosRequired: 2, metricIds: [1, 2], reportRequired: true };
  const definitions = [{ id: 1, valueType: 'integer' }, { id: 2, unit: '%' }];
  const draft = { photos: [{ peopleInPhoto: 'none' }], metrics: { 1: '0', 2: '101' }, note: '   ' };
  let p = taskProgress(c, draft, definitions);
  assert.deepEqual([p.done, p.total, p.pct], [2, 5, 40]);
  draft.photos.push({ peopleInPhoto: 'yes' }); draft.metrics[2] = '50'; draft.note = 'Checked the tank';
  p = taskProgress(c, draft, definitions);
  assert.deepEqual([p.done, p.total, p.pct], [5, 5, 100]);
  draft.metrics[1] = '1.5';
  assert.equal(taskProgress(c, draft, definitions).done, 4);
  draft.photos[0].peopleInPhoto = null;
  assert.equal(taskProgress(c, draft, definitions).done, 3);
});

test('recently opened projects come first; untouched projects stay in name order', () => {
  const projects = [{ id: 1, name: 'Bakery' }, { id: 2, name: 'Water' }, { id: 3, name: 'School' }];
  assert.deepEqual(recentProjects(projects, { 2: 10, 1: 5 }).map((p) => p.id), [2, 1, 3]);
  assert.deepEqual(recentProjects(projects).map((p) => p.id), [1, 3, 2]);
  assert.deepEqual(projects.map((p) => p.id), [1, 2, 3]);
});
