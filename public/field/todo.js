// The To do list and the projects' "Due" / "Late" tags (brief §1.2, §1.5), from the
// admin's check-in plans as the bootstrap sends them; workers never see the plans
// themselves. One short list: entries sent back to fix, then at most one row per
// project, its oldest late update, else its next one due in the next 14 days (design
// D7). Pure: no DOM, no IndexedDB, no strings, so `node --test` imports it.

/** Days ahead an upcoming update shows (brief §1.5). */
export const UPCOMING_DAYS = 14;

const fromISO = (s) => {
  const [y, m, d] = String(s).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const addDays = (iso, n) => new Date(fromISO(iso) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Check-ins this phone already covers but the server does not know yet: those a post
 * still in the outbox (or sent since the last download) ticks, and the one a new
 * Entry without a tick will take on the server (the earliest due or late check-in at
 * or before its date, DECISIONS overnight "auto-link").
 * @param {{projects: object[], reports: object[], history?: object[], lastSyncAt?: string|null, today: string}} input
 * @returns {Set<string>} check-in ids
 */
export function localCoverage({ projects = [], reports = [], history = [], lastSyncAt = null, today }) {
  const covered = new Set();
  const pending = [
    ...reports.map((r) => ({ projectId: r.projectId, payload: r.payload ?? {}, at: r.createdAt })),
    ...history.filter((h) => !lastSyncAt || (h.sentAt ?? h.createdAt) > lastSyncAt).map((h) => ({ projectId: h.projectId, payload: h.payload ?? {}, at: h.createdAt })),
  ];
  for (const x of pending) for (const id of x.payload.checkinIds ?? []) covered.add(String(id));
  const autos = pending.filter((x) => (x.payload.form === 'entry' || (!x.payload.form && x.payload.entryType !== 'story')) && !(x.payload.checkinIds ?? []).length && !x.payload.revisionOf);
  autos.sort((a, b) => (a.at < b.at ? -1 : 1));
  for (const x of autos) {
    const p = projects.find((q) => String(q.id) === String(x.projectId));
    const until = (x.payload.visitDate ?? today) < today ? x.payload.visitDate : today;
    const next = [...(p?.checkins ?? [])]
      .filter((c) => !covered.has(String(c.id)) && c.dueDate <= until)
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id - b.id)[0];
    if (next) covered.add(String(next.id));
  }
  return covered;
}

/** What a check-in asks for, in two or three words: a strings key, or the plan's own name. */
export function whatOf(c) {
  const every = Number(c.every ?? 1);
  if (c.schedule === 'weekly') return { key: every === 2 ? 'todo.twoWeekly' : 'todo.weekly' };
  if (c.schedule === 'monthly') return { key: every === 3 ? 'todo.quarterly' : every === 12 ? 'todo.yearly' : 'todo.monthly' };
  if (c.schedule === 'quarterly') return { key: 'todo.quarterly' };
  if (c.schedule === 'yearly') return { key: 'todo.yearly' };
  if (c.name) return { text: c.name };
  return { key: c.schedule === 'once' ? 'todo.once' : 'todo.update' };
}

/**
 * The one check-in a project's tag and To do row are about: its oldest late one, else
 * its next one due within the window; null when nothing is due.
 */
export function projectDue(project, { today, covered = new Set(), upcomingDays = UPCOMING_DAYS }) {
  const open = (project?.checkins ?? []).filter((c) => !covered.has(String(c.id)) && c.dueDate);
  const byDate = (a, b) => a.dueDate.localeCompare(b.dueDate) || a.id - b.id;
  const late = open.filter((c) => c.state === 'overdue' || c.dueDate < today).sort(byDate)[0];
  if (late) return { kind: 'late', checkin: late };
  const until = addDays(today, upcomingDays);
  const soon = open.filter((c) => c.dueDate >= today && c.dueDate <= until).sort(byDate)[0];
  return soon ? { kind: 'soon', checkin: soon } : null;
}

/** The tag on a project row: {kind:'late'} | {kind:'due', date, today:boolean} | null. */
export function projectTag(project, opts) {
  const due = projectDue(project, opts);
  if (!due) return null;
  if (due.kind === 'late') return { kind: 'late', date: due.checkin.dueDate };
  return { kind: 'due', date: due.checkin.dueDate, today: due.checkin.dueDate === opts.today };
}

/**
 * The To do list (brief §1.5), in its order: fix, late, upcoming.
 * @param {{projects: object[], entries: object[], today: string, covered?: Set<string>, upcomingDays?: number}} input
 *   entries: merged display entries (entries.js); only own sent-back ones become rows
 * @returns {Array<{kind:'fix'|'late'|'soon', projectId, entryId?, checkinId?, date?, reason?, what?}>}
 */
export function todoItems({ projects = [], entries = [], today, covered = new Set(), upcomingDays = UPCOMING_DAYS }) {
  const assigned = new Set(projects.map((p) => String(p.id)));
  const fix = entries
    .filter((e) => e.mine && e.status === 'sentBack' && assigned.has(String(e.projectId)))
    .sort((a, b) => (a.visitDate < b.visitDate ? 1 : a.visitDate > b.visitDate ? -1 : 0))
    .map((e) => ({ kind: 'fix', projectId: e.projectId, entryId: e.id, date: e.visitDate, reason: e.reviewComment ?? null }));
  const late = [];
  const soon = [];
  for (const p of projects) {
    const due = projectDue(p, { today, covered, upcomingDays });
    if (!due) continue;
    const row = { kind: due.kind, projectId: p.id, checkinId: due.checkin.id, date: due.checkin.dueDate, what: whatOf(due.checkin) };
    (due.kind === 'late' ? late : soon).push(row);
  }
  const byDate = (a, b) => a.date.localeCompare(b.date);
  return [...fix, ...late.sort(byDate), ...soon.sort(byDate)];
}

/** The Menu's dot (brief §1.1): a fix, a late update, or one due today. */
export function needsYou(rows, today) {
  return rows.some((r) => r.kind === 'fix' || r.kind === 'late' || (r.kind === 'soon' && r.date === today));
}
