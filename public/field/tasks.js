// Calendar-based task groups and draft progress are shared by the lists and editor.
// They use the phone's date, so midnight and daylight-saving changes do not move a
// task into the wrong group. These labels describe work, never approval or impact.
import { daysBetween, todayISO } from './ui.js';
import { t } from './strings.js';

export const TASK_GROUPS = ['now', 'upcoming', 'lateDays', 'lateWeek', 'lateMonth', 'waiting', 'done'];

export function taskGroup(c, mark = 'todo', today = todayISO()) {
  if (mark === 'done' || mark === 'waiting') return mark;
  const late = daysBetween(c.dueDate, today);
  if (late >= 30) return 'lateMonth';
  if (late >= 7) return 'lateWeek';
  if (late > 0) return 'lateDays';
  return late === 0 ? 'now' : 'upcoming';
}

export function taskTitle(c) {
  const photos = Number(c.photosRequired) > 0;
  const numbers = Boolean(c.metricIds?.length);
  const note = Boolean(c.reportRequired);
  if (photos && numbers) return t('task.titlePhotosNumbers');
  if (photos && note) return t('task.titlePhotosNote');
  if (numbers && note) return t('task.titleNumbersNote');
  if (photos) return t('task.titlePhotos');
  if (numbers) return t('task.titleNumbers');
  if (note) return t(c.entryType === 'story' ? 'task.titleStory' : 'task.titleNote');
  return t('task.titleVisit');
}

export function draftKey(userId, projectId, checkinId = null) {
  const projectKey = `${userId}:${projectId}`;
  // Keep existing project drafts intact; a task's work must never become evidence
  // for a different check-in just because someone opened another card.
  return checkinId == null ? projectKey : `${projectKey}:checkin:${checkinId}`;
}

export function taskSteps(c, draft, definitions = []) {
  const photos = (draft?.photos ?? []).filter((p) => p.peopleInPhoto && p.peopleInPhoto !== 'unknown').length + (draft?.revision?.photoIds?.length ?? 0);
  const steps = [];
  if (c.photosRequired > 0) steps.push({ kind: 'photos', done: Math.min(photos, c.photosRequired), total: c.photosRequired });
  for (const id of new Set((c.metricIds ?? []).map(String))) {
    const def = definitions.find((m) => String(m.id) === id);
    const raw = String(draft?.metrics?.[id] ?? '').trim();
    const value = Number(raw.replace(',', '.'));
    const percent = ['percent', '%'].includes(String(def?.unit ?? '').trim().toLowerCase());
    const valid = raw !== '' && Number.isFinite(value) && value >= 0 && value <= 1e12 && (!percent || value <= 100) && (def?.valueType !== 'integer' || Number.isInteger(value));
    steps.push({ kind: 'number', id, label: def?.label ?? t('project.numbers'), done: valid ? 1 : 0, total: 1 });
  }
  if (c.reportRequired) steps.push({ kind: 'note', done: draft?.note?.trim() ? 1 : 0, total: 1 });
  // Even a check-in without attachments requires a deliberate visit confirmation.
  if (!steps.length) steps.push({ kind: 'visit', done: draft?.checkinIds?.some((id) => String(id) === String(c.id)) ? 1 : 0, total: 1 });
  return steps;
}

export function taskProgress(c, draft, definitions) {
  const steps = taskSteps(c, draft, definitions);
  const done = steps.reduce((n, s) => n + s.done, 0);
  const total = steps.reduce((n, s) => n + s.total, 0);
  return { steps, done, total, pct: Math.round(100 * done / total) };
}

export function recentProjects(projects, visits = {}) {
  return [...projects].sort((a, b) => (visits[b.id] ?? 0) - (visits[a.id] ?? 0) || String(a.name).localeCompare(String(b.name)));
}
