// The field app (§10): three screens (Home, Projects, Project) over IndexedDB, so it
// opens and records posts with no signal at all. The server is only ever reached
// through sync.js, in the background; nothing on these screens waits for the network.
//
// Shape of the code:
//   state     everything shown, reloaded from IndexedDB after any change (load())
//   render*   rebuild one screen or strip from state; inputs the person is typing in
//             are updated in place, never rebuilt (a rebuild would drop the keyboard)
//   draft     the post being written, saved to IndexedDB as it changes (idb.js "drafts")
//   triggers  when to run the outbox (§10.7 rule 1)

import { S, tx, get, getAll, meta, update, del } from './idb.js';
import {
  CHANNEL_NAME,
  runSync,
  registerBackgroundSync,
  queueSummary,
  outboxFor,
  retryPost,
  adoptUser,
  clearCachedData,
  canUseField,
  onWifi,
  syncRunning,
} from './sync.js';
import { preparePhoto, PhotoError, MAX_INPUT_BYTES } from './photo.js';
import { drawMiniMap, distanceKm } from './minimap.js';
import { t } from './strings.js';
import { h, fill, $, toast, openSheet, ask, blobUrl, releaseBlob, formatSize, formatTime, formatDay, weekday, todayISO, daysBetween, waitText } from './ui.js';
import { APP_VERSION } from './version.js';
import { TASK_GROUPS, taskGroup, taskTitle, draftKey, taskProgress, recentProjects } from './tasks.js';

const LOGIN_URL = '/login?next=%2Ffield%2F';
const TIMER_MS = 2 * 60 * 1000; // §10.7 rule 1: every 2 minutes while something waits
const NOTE_MAX = 1000; // §10.3 "Write": max 1000 characters
const MB = 1024 * 1024;
const STORAGE_LOW = 50 * MB; // §10.9
const STORAGE_FULL = 15 * MB; // §10.9: below this, no new photos
const RECENT_LIMIT = 20;
const ENTRY_TYPES = ['visit', 'people_served', 'business_metrics', 'story'];
const GPS_OPTIONS = { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }; // §10.5

const state = {
  user: null,
  authState: 'ok',
  boot: { settings: { photoMaxPx: 1600, photoQuality: 0.7, wifiOnlyDefault: false, upcomingDays: 14 }, metricDefinitions: [], entryTypeDefaults: {} },
  projects: [],
  history: [],
  outbox: { reports: [], photos: [] },
  summary: { posts: 0, photos: 0, items: 0, held: 0, heldBytes: 0, errors: 0 },
  wifiOnly: false,
  lastSyncedAt: 0,
  nextRetryAt: 0,
  sync: { running: false, photo: 0, total: 0, doneAt: 0 },
  route: { name: null, projectId: null, checkinId: null },
  draft: null,
  gps: { status: 'idle' },
  installPrompt: null,
  swWaiting: null,
  reloadOnControllerChange: false,
  storage: 'ok',
  persistNotice: false,
  projectsOpen: true,
  search: '',
  preparingPhoto: false,
  problems: [],
  drafts: [],
  projectVisits: {},
  taskGroupsOpen: {},
};

const metricDef = (id) => state.boot.metricDefinitions.find((m) => String(m.id) === String(id));
const projectById = (id) => state.projects.find((p) => String(p.id) === String(id));
const settings = () => state.boot.settings;

// ---------------------------------------------------------------------------------
// Static labels in index.html (every word comes from strings.js, §10.12)

function applyStrings() {
  document.title = t('app.name');
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  for (const el of document.querySelectorAll('[data-t-aria]')) el.setAttribute('aria-label', t(el.dataset.tAria));
  for (const el of document.querySelectorAll('[data-t-alt]')) el.setAttribute('alt', t(el.dataset.tAlt));
}

// ---------------------------------------------------------------------------------
// Loading state from the phone

async function load() {
  const m = await meta.getMany(['user', 'authState', 'bootstrap', 'wifiOnly', 'lastSyncedAt', 'nextRetryAt', 'projectVisits']);
  state.user = m.user ?? null;
  state.authState = m.authState ?? 'ok';
  if (m.bootstrap) state.boot = { ...state.boot, ...m.bootstrap, settings: { ...state.boot.settings, ...m.bootstrap.settings } };
  state.wifiOnly = m.wifiOnly === true;
  state.lastSyncedAt = m.lastSyncedAt ?? 0;
  state.nextRetryAt = m.nextRetryAt ?? 0;
  if (!state.user) {
    Object.assign(state, { projects: [], history: [], drafts: [], projectVisits: {}, outbox: { reports: [], photos: [] } });
    state.summary = await queueSummary(null);
    return;
  }
  const [projects, history, drafts, outbox, summary] = await Promise.all([getAll(S.projects), getAll(S.history), getAll(S.drafts), outboxFor(state.user.id), queueSummary(state.user.id)]);
  state.projectVisits = m.projectVisits?.userId === state.user.id ? m.projectVisits.projects : {};
  state.projects = recentProjects(projects, state.projectVisits);
  state.drafts = drafts.filter((d) => d.userId === state.user.id);
  state.history = history.filter((x) => x.userId === state.user.id);
  state.outbox = outbox;
  state.summary = summary;
}

let reloadTimer = null;
/** Reload from IndexedDB and redraw, coalescing bursts of sync events into one redraw. */
function reload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(async () => {
    const before = state.user?.id;
    await load();
    // The sync engine dropped the cached profile (someone without field access signed
    // in on this phone): nothing of the previous person's may stay on screen.
    if (!state.user) {
      // A gate already showing keeps its own message (offline first sign-in, signed out).
      if (state.route.name && state.route.name !== 'gate') showGate(state.authState === 'forbidden' ? 'forbidden' : 'signedOut');
      return;
    }
    // A new person, or a project that only now arrived (the first bootstrap after
    // sign-in), needs the project screen built rather than refreshed.
    if (state.route.name === 'project' && (before !== state.user?.id || (!$('#project-content') && projectById(state.route.projectId)))) {
      await openProjectDraft();
      renderProject();
    }
    render();
  }, 80);
}

// ---------------------------------------------------------------------------------
// Check-in state as the phone sees it

/** Check-in IDs this person has posted that the server hasn't decided on yet, or has approved. */
function localCoverage() {
  const waiting = new Set();
  const done = new Set();
  for (const r of state.outbox.reports) for (const id of r.payload.checkinIds ?? []) waiting.add(String(id));
  for (const x of state.history) {
    for (const id of x.payload?.checkinIds ?? []) {
      if (x.serverStatus === 'approved') done.add(String(id));
      else if (x.serverStatus === 'pending_review' || x.serverStatus === 'needs_changes') waiting.add(String(id));
    }
  }
  return { waiting, done };
}

/** 'todo' | 'waiting' | 'done' (§10.2 checkbox states: empty, half-filled "Waiting", ticked). */
function checkinMark(c, cov = localCoverage()) {
  if (c.state === 'done' || cov.done.has(String(c.id))) return 'done';
  if (c.state === 'submitted' || cov.waiting.has(String(c.id))) return 'waiting';
  return 'todo';
}

/** "Due Fri", "Overdue 3 days" (red) or "In 9 days" (§10.2). Posted ones drop the red. */
function dueChip(c, mark = 'todo') {
  const d = daysBetween(todayISO(), c.dueDate);
  const tone = (t0) => (mark === 'todo' ? t0 : 'quiet');
  if (c.state === 'overdue') return { text: t('due.overdue', { count: Math.max(1, -d) }), tone: tone('overdue') };
  if (d === 0) return { text: t('due.today'), tone: tone('due') };
  if (d < 0) return { text: t('due.since', { day: d >= -6 ? weekday(c.dueDate) : formatDay(c.dueDate) }), tone: tone('due') };
  if (d === 1) return { text: t('due.tomorrow'), tone: tone('upcoming') };
  if (d < 7) return { text: t('due.day', { day: weekday(c.dueDate) }), tone: tone('upcoming') };
  return { text: t('due.inDays', { count: d }), tone: tone('upcoming') };
}

/**
 * The project's check-ins from the bootstrap, plus the ones this person's own posts
 * cover that the bootstrap no longer lists. Each post keeps a copy of the check-ins it
 * covered, so a check-in stays on screen as "Waiting" (or ticked once approved)
 * whatever the server's window sends (§10.2 checkbox states).
 */
function knownCheckins(project) {
  const server = project.checkins ?? [];
  const seen = new Set(server.map((c) => String(c.id)));
  const extra = new Map();
  const add = (list, st) => {
    for (const c of list ?? []) if (!seen.has(String(c.id)) && !extra.has(String(c.id))) extra.set(String(c.id), { ...c, state: st });
  };
  const pid = String(project.id);
  for (const r of state.outbox.reports) if (String(r.projectId) === pid) add(r.checkins, 'submitted');
  for (const x of state.history) {
    if (String(x.projectId) !== pid) continue;
    if (x.serverStatus === 'approved') add(x.checkins, 'done');
    else if (x.serverStatus === 'pending_review' || x.serverStatus === 'needs_changes') add(x.checkins, 'submitted');
  }
  return [...server, ...extra.values()];
}

/** Overdue, due, or upcoming inside the settings window (§10.2 "Next updates"), overdue first. */
function upcomingCheckins(project) {
  const limit = settings().upcomingDays;
  const today = todayISO();
  const rank = (c) => (c.state === 'overdue' ? 0 : 1);
  return knownCheckins(project)
    .filter((c) => {
      if (c.state === 'skipped') return false;
      if (c.state === 'overdue' || c.state === 'due') return true;
      const d = daysBetween(today, c.dueDate);
      // An approved one stays ticked for a while, then makes room.
      return c.state === 'done' ? d >= -limit && d <= limit : d <= limit;
    })
    .sort((a, b) => rank(a) - rank(b) || (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));
}

function nextOf(project) {
  const cov = localCoverage();
  const c = upcomingCheckins(project).find((x) => checkinMark(x, cov) === 'todo');
  if (c) return t('projects.next', { name: taskTitle(c), due: dueChip(c).text });
  // The bootstrap's nextDue is the earliest open check-in even beyond the window
  // (§11.2), so a monthly or yearly plan still says when it is next due. One this
  // person has already posted isn't "next".
  const n = project.nextDue;
  if (n?.dueDate && checkinMark(n, cov) === 'todo') return t('projects.next', { name: n.name, due: dueChip(n).text });
  return t('projects.nextNone');
}

// ---------------------------------------------------------------------------------
// Shared pieces

const ICONS = {
  pin: 'M12 21s6-5.6 6-11a6 6 0 0 0-12 0c0 5.4 6 11 6 11z M12 12.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z',
  camera: 'M4 8h3l2-3h6l2 3h3v11H4z M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  pencil: 'M4 20h4L19 9l-4-4L4 16z M14 6l4 4',
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `icon icon--${name}`);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

function thumb(blob, key, cls = 'thumb') {
  const url = blobUrl(blob, key);
  return url ? h('img', { class: cls, src: url, alt: '', width: 48, height: 48, decoding: 'async' }) : h('span', { class: `${cls} ${cls}--empty`, 'aria-hidden': 'true' });
}

function areaLine(area) {
  return h('span', { class: 'area' }, icon('pin'), h('span', { class: 'sr-only', text: t('project.area', { area: '' }).trim() + ' ' }), area || '');
}

function pendingTaskCount(p) {
  const cov = localCoverage();
  return upcomingCheckins(p).filter((c) => checkinMark(c, cov) === 'todo').length;
}

function taskCount(p) {
  const count = pendingTaskCount(p);
  return h('span', { class: ['task-count', !count && 'task-count--empty'], data: { testid: 'task-count', count }, text: t(count ? 'task.count' : 'task.none', { count }) });
}

function taskDraft(p, c) {
  const key = draftKey(state.user.id, p.id, c.id);
  return state.draft?.key === key ? state.draft : state.drafts.find((d) => d.key === key);
}

function stepLabel(step) {
  if (step.kind === 'photos') return t('task.photoStep', { count: step.total });
  if (step.kind === 'number') return t('task.numberStep', { label: step.label });
  return t(step.kind === 'note' ? 'task.noteStep' : 'task.visitStep');
}

function taskProgressView(c, draft) {
  const { done, total, pct, steps } = taskProgress(c, draft, state.boot.metricDefinitions);
  const label = t('task.progress', { done, total });
  const bar = h('span', { class: 'bar__done' });
  bar.style.width = `${pct}%`;
  return h('div', { class: 'task-progress', data: { testid: 'task-progress', checkinId: c.id } },
    h('div', { class: 'progress' }, h('div', { class: 'bar', role: 'progressbar', 'aria-label': taskTitle(c), 'aria-valuemin': 0, 'aria-valuemax': total, 'aria-valuenow': done, 'aria-valuetext': label }, bar), h('span', { class: 'progress__label', text: label })),
    h('ul', { class: 'task-steps' }, steps.map((s) => h('li', { class: ['task-step', s.done === s.total && 'is-ready'] },
      reqMark(s.done === s.total), h('span', { text: stepLabel(s) }), s.kind === 'photos' ? h('span', { class: 'small', text: `${s.done}/${s.total}` }) : null))),
    done === total ? h('p', { class: 'small task-ready', text: t('task.ready') }) : null);
}

function groupedTasks(items, row, { approved = true } = {}) {
  const cov = localCoverage();
  return TASK_GROUPS.filter((g) => approved || g !== 'done').flatMap((group) => {
    const own = items.filter(({ c }) => taskGroup(c, checkinMark(c, cov)) === group)
      .sort((a, b) => String(a.c.dueDate).localeCompare(String(b.c.dueDate)) || String(a.c.id).localeCompare(String(b.c.id)));
    if (!own.length) return [];
    const late = group.startsWith('late');
    const key = `${state.route.name}:${state.route.projectId ?? ''}:${group}`;
    return [h('details', {
      class: ['task-group', late && 'task-group--late'],
      open: state.taskGroupsOpen[key] ?? !late,
      data: { taskGroup: group },
      on: { toggle: (e) => { state.taskGroupsOpen[key] = e.currentTarget.open; } },
    }, h('summary', { class: 'task-group__summary' },
      h('h3', { class: 'task-group__title', text: t(`task.group.${group}`) }),
      h('span', { class: 'task-group__count', text: t('task.groupCount', { count: own.length }) })),
    h('ul', { class: 'list' }, own.map(row)))];
  });
}

function reqIcons(c) {
  const parts = [];
  if (c.photosRequired > 0) parts.push(t('task.photoStep', { count: c.photosRequired }));
  for (const id of c.metricIds ?? []) parts.push(t('task.numberStep', { label: metricDef(id)?.label ?? '' }));
  if (c.reportRequired) parts.push(t('req.reportIcon'));
  return parts.length ? h('span', { class: 'reqs-inline', text: parts.join(' · ') }) : null;
}

/** The §10.2 box; its state is read out to screen readers, the visible word sits beside the due chip. */
function markBox(mark) {
  return h('span', { class: `mark mark--${mark}`, data: { mark } }, h('span', { class: 'mark__box', 'aria-hidden': 'true' }), h('span', { class: 'sr-only', text: t(`checkin.${mark}`) }));
}

function markLabel(mark) {
  return mark === 'todo' ? null : h('span', { class: 'mark__label', 'aria-hidden': 'true', text: t(`checkin.${mark}`) });
}

// ---------------------------------------------------------------------------------
// Header, banner, update prompt

function renderHeader() {
  const name = state.route.name;
  for (const tab of document.querySelectorAll('[data-tab]')) {
    const current = tab.dataset.tab === name || (tab.dataset.tab === 'projects' && name === 'project');
    if (current) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  const n = state.summary.items;
  const badge = $('#badge');
  badge.textContent = String(n);
  badge.hidden = n === 0;
  badge.dataset.count = String(n);
  // The button is named by its own words, "Sync" and the badge's number, then "posts
  // waiting" for screen readers only: an aria-label of other words ("Sync now") would
  // not contain the visible "Sync 3" (WCAG 2.5.3, axe label-content-name-mismatch).
  $('#sync-waiting').textContent = n ? ` ${t('sync.waiting', { count: n })}` : '';
  $('#sync-btn').classList.toggle('is-spinning', state.sync.running);
  $('#topline').hidden = name !== 'home' || !state.user;
  $('#chrome').hidden = !state.user;
}

function savedText() {
  const { posts, photos } = state.summary;
  const parts = [];
  if (posts) parts.push(t('count.posts', { count: posts }));
  if (photos) parts.push(t('count.photos', { count: photos }));
  return parts.length === 2 ? t('count.and', { a: parts[0], b: parts[1] }) : parts[0] ?? '';
}

function bannerState() {
  const s = state.summary;
  if (!state.user) return null;
  if (state.authState === 'signed_out') return { kind: 'signed-out', text: t('banner.signedOut'), link: LOGIN_URL };
  if (state.authState === 'forbidden') return { kind: 'forbidden', text: t('banner.forbidden') };
  if (!navigator.onLine) return { kind: 'offline', text: s.posts || s.photos ? t('banner.offline', { saved: savedText() }) : t('banner.offlineEmpty') };
  if (state.sync.running) {
    const { photo, total } = state.sync;
    return { kind: 'sending', text: total ? t('banner.sendingPhoto', { n: photo, total }) : t('banner.sending'), progress: total ? (photo - 0.5) / total : null };
  }
  if (s.held) return { kind: 'wifi', text: t('banner.wifi', { count: s.held }), action: t('banner.sendNow'), onAction: () => syncNow() };
  if (s.items && state.nextRetryAt > Date.now()) return { kind: 'retrying', text: t('banner.retrying', { wait: waitText(state.nextRetryAt) }), action: t('banner.syncNow'), onAction: () => syncNow() };
  if (s.errors) return { kind: 'error', text: t('banner.errors', { count: s.errors }) };
  if (s.items) return { kind: 'waiting', text: t('banner.waiting', { saved: savedText() || t('count.posts', { count: s.items }) }), action: t('banner.syncNow'), onAction: () => syncNow() };
  if (state.sync.doneAt && Date.now() - state.sync.doneAt < 4000) return { kind: 'done', text: t('banner.done', { time: formatTime(state.lastSyncedAt || Date.now()) }) };
  return null;
}

let bannerAction = null;
function renderBanner() {
  const b = bannerState();
  // Collapsed rather than hidden when idle, so the live region is always in the page
  // and a new line is announced.
  const el = $('#banner');
  el.classList.toggle('is-empty', !b);
  el.dataset.state = b?.kind ?? 'none';
  if (!b) {
    fill($('#banner-text'));
    $('#banner-action').hidden = true;
    $('#banner-progress').parentElement.hidden = true;
    bannerAction = null;
    return;
  }
  // Only touch the text when it changes: rewriting a live region re-announces it.
  const text = $('#banner-text');
  const shown = text.firstElementChild ? `link:${text.textContent}` : text.textContent;
  if (shown !== (b.link ? `link:${b.text}` : b.text)) fill(text, b.link ? h('a', { href: b.link, text: b.text }) : b.text);
  const btn = $('#banner-action');
  btn.hidden = !b.action;
  btn.textContent = b.action ?? '';
  bannerAction = b.onAction ?? null;
  const bar = $('#banner-progress');
  bar.parentElement.hidden = b.progress == null;
  bar.style.width = `${Math.round((b.progress ?? 0) * 100)}%`;
}

function renderUpdate() {
  // §10.11: never offer to reload while posts are being sent.
  $('#update').hidden = !state.swWaiting || state.sync.running;
}

function render() {
  renderHeader();
  renderBanner();
  renderUpdate();
  const name = state.route.name;
  for (const id of ['home', 'projects', 'project', 'gate']) $(`#screen-${id}`).hidden = id !== name;
  $('#opening').hidden = true;
  if (name === 'home') renderHome();
  else if (name === 'projects') renderProjects();
  else if (name === 'project') refreshProject();
}

// ---------------------------------------------------------------------------------
// Gate: not signed in on this phone

function showGate(kind) {
  state.route = { name: 'gate' };
  const message = { offline: t('gate.offlineFirst'), forbidden: t('gate.forbidden'), signedOut: t('gate.signedOut') }[kind];
  const actions =
    kind === 'forbidden'
      ? h('button', { type: 'button', class: 'btn', on: { click: () => signOut() }, text: t('gate.signOut') })
      : h('a', { class: 'btn btn--primary', href: LOGIN_URL, data: { testid: 'gate-sign-in' }, text: t('gate.signIn') });
  fill($('#screen-gate'), h('h1', { class: 'screen-title', tabindex: '-1', text: t('app.name') }), h('p', { class: 'gate__text', data: { testid: 'gate-message' }, text: message }), actions);
  render();
}

// ---------------------------------------------------------------------------------
// Screen 1: Home

/**
 * A fingerprint of what a list screen shows. Sync events arrive in bursts (one per
 * report and photo); rebuilding Home or Projects for each would take keyboard focus
 * away mid-tab and make rows jump under a finger, so they redraw only when this changes.
 */
function screenKey(extra) {
  const cov = localCoverage();
  return JSON.stringify([
    state.user?.firstName,
    state.projects.map((p) => [p.id, p.name, p.area, p.coverThumbUrl, Boolean(p.coverThumb), p.nextDue, p.checkins]),
    state.boot.metricDefinitions,
    state.projectVisits,
    [...cov.waiting],
    [...cov.done],
    state.outbox.reports.map((r) => r.id),
    state.history.map((x) => [x.id, x.serverStatus]),
    todayISO(),
    extra,
  ]);
}
const drawn = { home: null, projects: null };

function renderHome() {
  const root = $('#screen-home');
  const key = screenKey([state.storage, state.persistNotice, Boolean(state.installPrompt), state.wifiOnly, state.lastSyncedAt && formatTime(state.lastSyncedAt), settings().upcomingDays]);
  if (drawn.home === key && root.firstChild) return;
  drawn.home = key;
  const name = state.user?.firstName;
  const cov = localCoverage();

  const projectRows = state.projects.map((p) =>
    h(
      'li',
      {},
      h('a', { class: 'row row--project', href: `#project/${encodeURIComponent(p.id)}`, data: { testid: 'home-project', projectId: p.id } }, h('span', { class: 'row__main' }, h('span', { class: 'row__title', text: p.name }), areaLine(p.area), taskCount(p)), thumb(p.coverThumb, `cover:${p.id}:${p.coverThumbUrl}`)),
    ),
  );
  const projects = h(
    'details',
    { class: 'card', open: state.projectsOpen, data: { testid: 'your-projects' }, on: { toggle: (e) => (state.projectsOpen = e.currentTarget.open) } },
    h('summary', { class: 'card__summary' }, h('h2', { class: 'card__title', text: t('home.yourProjects') })),
    h('p', { class: 'muted small', text: t('home.projectOrder') }),
    // Before the first sync "no projects" would be wrong: they simply haven't arrived.
    state.projects.length ? h('ul', { class: 'list' }, projectRows) : h('p', { class: 'muted', text: t(state.lastSyncedAt ? 'home.noProjects' : 'app.opening') }),
  );

  const due = state.projects
    .flatMap((p) => upcomingCheckins(p).map((c) => ({ c, p })))
    .sort((a, b) => (a.c.state === 'overdue' ? 0 : 1) - (b.c.state === 'overdue' ? 0 : 1) || (a.c.dueDate < b.c.dueDate ? -1 : a.c.dueDate > b.c.dueDate ? 1 : 0));
  const dueRow = ({ c, p }) => {
    const mark = checkinMark(c, cov);
    const chip = dueChip(c, mark);
    return h(
      'li',
      {},
      h(
        'a',
        { class: 'row row--checkin', href: `#project/${encodeURIComponent(p.id)}/checkin/${encodeURIComponent(c.id)}`, data: { testid: 'next-update', checkinId: c.id, mark } },
        markBox(mark),
        h('span', { class: 'row__main' }, h('span', { class: 'row__title', text: taskTitle(c) }), h('span', { text: p.name }), h('span', { class: 'muted small', text: t('task.planName', { name: c.name }) }), reqIcons(c)),
        h('span', { class: 'row__side' }, h('span', { class: `due due--${chip.tone}`, text: chip.text }), markLabel(mark)),
      ),
    );
  };

  const notices = [];
  if (state.storage !== 'ok') notices.push(h('p', { class: `notice notice--${state.storage}`, role: 'alert', data: { testid: 'storage-notice' }, text: t(state.storage === 'full' ? 'storage.full' : 'storage.low') }));
  if (state.persistNotice)
    notices.push(
      h(
        'div',
        { class: 'notice', data: { testid: 'persist-notice' } },
        h('p', { text: t('home.persist') }),
        h('div', { class: 'btn-row' }, state.installPrompt ? h('button', { type: 'button', class: 'btn btn--primary', on: { click: install }, text: t('home.install') }) : null, h('button', { type: 'button', class: 'btn', on: { click: () => ((state.persistNotice = false), renderHome()) }, text: t('home.dismiss') })),
      ),
    );

  fill(
    root,
    h('h1', { class: 'screen-title', tabindex: '-1', data: { testid: 'welcome' }, text: name ? t('home.title', { name }) : t('home.titleNoName') }),
    notices,
    projects,
    h('section', { class: 'card', 'aria-labelledby': 'next-updates-title' }, h('h2', { id: 'next-updates-title', class: 'card__title', text: t('home.nextUpdates') }), due.some(({ c }) => checkinMark(c, cov) === 'todo') ? null : h('p', { class: 'muted', text: t('home.nothingDue', { days: settings().upcomingDays }) }),
      h('div', { data: { testid: 'next-updates' } }, groupedTasks(due, dueRow)),
      h('button', { type: 'button', class: 'row row--more', data: { testid: 'something-else' }, on: { click: openPicker } }, t('home.somethingElse'))),
    h(
      'div',
      { class: 'card card--settings' },
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', role: 'switch', checked: state.wifiOnly, data: { testid: 'wifi-only' }, on: { change: (e) => setWifiOnly(e.currentTarget.checked) } }), h('span', { class: 'switch__label', text: t('home.wifiOnly') })),
      state.installPrompt && !state.persistNotice ? h('button', { type: 'button', class: 'btn', data: { testid: 'install' }, on: { click: install }, text: t('home.install') }) : null,
      h('p', { class: 'muted small', text: state.lastSyncedAt ? t('home.lastSynced', { time: formatTime(state.lastSyncedAt) }) : t('home.neverSynced') }),
    ),
  );
}

async function setWifiOnly(on) {
  state.wifiOnly = on;
  await meta.set('wifiOnly', on);
  if (!on) {
    // Photos parked for Wi-Fi go back in the queue straight away.
    await tx(S.photos, 'readwrite', (s) => {
      for (const p of state.outbox.photos) if (p.state === 'held_wifi') s[S.photos].put({ ...p, state: 'waiting' });
    });
    runSync({ trigger: 'wifi-setting' });
  }
  reload();
}

function openPicker() {
  const dialog = $('#picker-sheet');
  fill(
    dialog,
    h('h2', { class: 'sheet__title', id: 'picker-title', text: t('picker.title') }),
    h(
      'ul',
      { class: 'list' },
      state.projects.map((p) =>
        h('li', {}, h('a', { class: 'row', href: `#project/${encodeURIComponent(p.id)}`, data: { testid: 'picker-project' }, on: { click: () => dialog.close() } }, h('span', { class: 'row__main' }, h('span', { class: 'row__title', text: p.name }), areaLine(p.area)))),
      ),
    ),
    h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn', on: { click: () => dialog.close() }, text: t('picker.cancel') })),
  );
  openSheet(dialog);
}

// ---------------------------------------------------------------------------------
// Screen 2: Projects

function projectList() {
  const q = state.search.trim().toLowerCase();
  const list = state.projects.filter((p) => !q || `${p.name} ${p.area ?? ''}`.toLowerCase().includes(q));
  if (!list.length) return h('p', { class: 'muted', text: t('projects.noMatch', { q: state.search.trim() }) });
  return h(
    'ul',
    { class: 'list list--projects' },
    list.map((p) =>
      h(
        'li',
        {},
        h(
          'a',
          { class: 'row row--project row--tall', href: `#project/${encodeURIComponent(p.id)}`, data: { testid: 'project-row', projectId: p.id } },
          h('span', { class: 'row__main' }, h('span', { class: 'row__title', text: p.name }), areaLine(p.area), taskCount(p), h('span', { class: 'row__next', text: nextOf(p) })),
          thumb(p.coverThumb, `cover:${p.id}:${p.coverThumbUrl}`),
        ),
      ),
    ),
  );
}

function renderProjects() {
  const root = $('#screen-projects');
  if (!root.firstChild) {
    fill(
      root,
      h('h1', { class: 'screen-title sr-only', tabindex: '-1', text: t('projects.title') }),
      h('div', { class: 'search' }, h('input', { type: 'search', id: 'project-search', class: 'search__input', placeholder: t('projects.search'), 'aria-label': t('projects.search'), autocomplete: 'off', data: { testid: 'project-search' }, on: { input: (e) => ((state.search = e.currentTarget.value), renderProjects()) } })),
      h('div', { id: 'project-list' }),
    );
  }
  const key = screenKey(state.search);
  if (drawn.projects === key) return;
  drawn.projects = key;
  fill($('#project-list'), projectList());
}

// ---------------------------------------------------------------------------------
// Drafts (the post being written)

function emptyDraft(projectId, checkinId = state.route.checkinId) {
  const p = projectById(projectId);
  return {
    key: draftKey(state.user.id, projectId, checkinId),
    userId: state.user.id,
    projectId: p ? p.id : projectId,
    entryType: 'visit',
    typeChosen: false,
    note: '',
    metrics: {},
    checkinIds: [],
    visitDate: null,
    photos: [],
    consents: {},
    storyConsentIds: null,
    revision: null,
  };
}

const draftHasContent = (d) => d && (d.photos.length || d.note.trim() || Object.values(d.metrics).some((v) => v !== '') || d.checkinIds.length || d.revision);

/**
 * A story with text whose subject's consent hasn't been answered (§10.3 "Write", §2.5).
 * The text can come before the type (written as a Visit, then switched to Story, or a
 * story check-in ticked afterwards), so this is checked at every one of those steps and
 * again on Post, not only when the Write sheet closes. A fixed post that was already a
 * story carries its original consents (revision.consentIds), so it isn't asked again.
 */
function storyConsentPending(d = state.draft) {
  if (!d || d.entryType !== 'story' || !d.note.trim() || d.storyConsentIds !== null) return false;
  return d.revision?.entryType !== 'story';
}

/** Ask for the story subject's consent once the sheet that led here has closed. */
function askStoryConsentIfNeeded() {
  if (storyConsentPending()) setTimeout(() => storyConsentPending() && !$('#consent-sheet').open && openConsent({ story: true }), 0);
}

let saveTimer = null;
let pendingWrite = null;
/**
 * Save a draft (the open one unless given: a photo may finish after the person moved
 * on). Typing is batched for 300 ms; anything that leaves the screen flushes first.
 */
function saveDraft({ now = false, draft = state.draft } = {}) {
  const d = draft;
  if (!d) return Promise.resolve();
  const write = async () => {
    await (draftHasContent(d) ? tx(S.drafts, 'readwrite', (s) => s[S.drafts].put(d)) : del(S.drafts, d.key));
    state.drafts = state.drafts.filter((x) => x.key !== d.key);
    if (draftHasContent(d)) state.drafts.push(d);
  };
  if (now) return write();
  clearTimeout(saveTimer);
  pendingWrite = write;
  saveTimer = setTimeout(() => {
    pendingWrite = null;
    write();
  }, 300);
  return Promise.resolve();
}

function flushDraft() {
  clearTimeout(saveTimer);
  const write = pendingWrite;
  pendingWrite = null;
  return write ? write() : Promise.resolve();
}

async function openProjectDraft() {
  if (!state.user || state.route.name !== 'project') return;
  if (!state.route.checkinId && !state.route.update) {
    state.draft = null;
    return;
  }
  const key = draftKey(state.user.id, state.route.projectId, state.route.checkinId);
  if (state.draft?.key !== key) state.draft = (await get(S.drafts, key)) ?? emptyDraft(state.route.projectId);
  const p = projectById(state.route.projectId);
  const cid = state.route.checkinId;
  if (p && cid) {
    const c = knownCheckins(p).find((x) => String(x.id) === String(cid));
    if (c && checkinMark(c) === 'todo' && !state.draft.checkinIds.some((x) => String(x) === String(c.id))) {
      state.draft.checkinIds.push(c.id);
      if (!state.draft.typeChosen && ENTRY_TYPES.includes(c.entryType)) state.draft.entryType = c.entryType;
      saveDraft();
    }
  }
}

/** Metric IDs the draft asks for: the entry type's defaults plus every ticked check-in's (§5.2). */
function draftMetricIds(d = state.draft) {
  const p = projectById(d.projectId);
  const ids = [...(state.boot.entryTypeDefaults?.[d.entryType] ?? [])].map(String);
  for (const c of tickedCheckins(p, d)) for (const id of c.metricIds ?? []) if (!ids.includes(String(id))) ids.push(String(id));
  return ids;
}

function tickedCheckins(p, d = state.draft) {
  if (!p) return [];
  const ticked = new Set(d.checkinIds.map(String));
  return knownCheckins(p).filter((c) => ticked.has(String(c.id)));
}

function metricValue(id) {
  const raw = state.draft.metrics[String(id)];
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const n = Number(String(raw).replace(',', '.'));
  // The same limits the server applies (services/sync.js validateMetrics): a value it
  // would refuse with 422 invalid_number must be caught here, because a refused post
  // is parked on the phone as "Couldn't send" instead of being fixable before Post.
  if (!Number.isFinite(n) || n < 0 || n > 1e12) return NaN;
  const kind = numberKind(metricDef(id));
  if (kind === 'whole' && !Number.isInteger(n)) return NaN;
  if (kind === 'percent' && n > 100) return NaN;
  return n;
}

/** 'percent' | 'whole' | 'any': the rule a number's definition puts on its value. */
function numberKind(def) {
  // Unit is free text; the server treats "percent" and "%" as a percentage too.
  if (def && ['percent', '%'].includes(String(def.unit ?? '').trim().toLowerCase())) return 'percent';
  return def?.valueType === 'integer' ? 'whole' : 'any';
}

/** The "Before you post" line for a number the server would refuse. */
function badNumberText(id) {
  const def = metricDef(id);
  const key = { percent: 'post.badPercent', whole: 'post.badWhole', any: 'post.badNumber' }[numberKind(def)];
  return t(key, { metric: def?.label ?? '' });
}

/** Unmet requirements of one ticked check-in (§10.3 "Post" step 1). */
function missingFor(c) {
  const d = state.draft;
  const out = [];
  const photos = d.photos.length + (d.revision?.photoIds?.length ?? 0);
  if (c.photosRequired > photos) out.push(t('post.needsPhotos', { name: c.name, count: c.photosRequired - photos }));
  for (const id of c.metricIds ?? []) {
    const v = metricValue(id);
    if (v === null || Number.isNaN(v)) out.push(t('post.needsNumber', { name: c.name, metric: metricDef(id)?.label ?? '' }));
  }
  if (c.reportRequired && !d.note.trim()) out.push(t('post.needsReport', { name: c.name }));
  return out;
}

// ---------------------------------------------------------------------------------
// Screen 3: Project

function renderProject() {
  const root = $('#screen-project');
  const p = projectById(state.route.projectId);
  if (p && !state.route.checkinId && !state.route.update && !state.draft?.revision) return renderProjectTasks(p);
  if (!p || !state.draft) {
    fill(root, h('h1', { class: 'screen-title', tabindex: '-1', text: t('project.missing') }), h('a', { class: 'btn', href: '#home', text: t('project.toHome') }));
    return;
  }
  const task = knownCheckins(p).find((c) => String(c.id) === String(state.route.checkinId));
  if (state.route.checkinId && (!task || (checkinMark(task) !== 'todo' && !state.draft.revision))) {
    fill(root, h('div', { id: 'project-content' },
      h('a', { class: 'btn', href: `#project/${encodeURIComponent(p.id)}`, text: t('task.back') }),
      h('h1', { class: 'screen-title', tabindex: '-1', data: { testid: 'project-title' }, text: p.name }),
      h('p', { class: 'notice', text: t(task ? 'task.sent' : 'task.missing') }),
      task ? h('ul', { class: 'list' }, taskCard(p, task)) : null,
      h('div', { id: 'p-problems', data: { testid: 'post-problems' } }),
      h('section', { class: 'card' }, h('h2', { id: 'recent-title', class: 'card__title', text: t('recent.title') }), h('ul', { id: 'p-posts', class: 'list', data: { testid: 'recent-posts' } }))));
    renderPosts();
    return;
  }
  const photoBtn = h('button', { type: 'button', class: 'btn btn--action', id: 'add-photo', data: { testid: 'add-photo', photoAction: true }, on: { click: addPhoto } }, icon('camera'), h('span', { id: 'add-photo-label', data: { photoActionLabel: true }, text: t('project.addPhoto') }));
  const writeBtn = h('button', { type: 'button', class: 'btn btn--action', data: { testid: 'write' }, on: { click: () => openWrite() } }, icon('pencil'), h('span', { text: t('project.write') }));

  fill(
    root,
    h('span', { id: 'project-content', hidden: true }),
    h('a', { class: 'btn btn--small task-back', href: `#project/${encodeURIComponent(p.id)}`, text: t('task.back') }),
    h('div', { class: 'p-head' }, h('h1', { class: 'screen-title', tabindex: '-1', data: { testid: 'project-title' }, text: p.name }), h('div', { class: 'p-head__actions' }, photoBtn, writeBtn)),
    h('section', { class: 'card', 'aria-labelledby': 'nextup-title' }, h('h2', { id: 'nextup-title', class: 'card__title', text: t(task ? 'task.projectHeading' : 'project.nextUp') }), h('ul', { id: 'p-checkins', class: 'list list--checkins', data: { testid: 'next-up' } })),
    h('fieldset', { class: 'types', data: { testid: 'entry-types' } }, h('legend', { class: 'types__legend', text: t('project.entryType') }), h('div', { class: 'types__chips', id: 'p-types' }), h('p', { class: 'muted small', text: t('project.pillar', { name: pillarName(p) }) })),
    h('div', { id: 'p-numbers' }),
    h('section', { class: 'card draft', 'aria-labelledby': 'draft-title', data: { testid: 'draft' } }, h('h2', { id: 'draft-title', class: 'card__title', text: t('draft.title') }), h('div', { id: 'p-draft' })),
    h('div', { id: 'p-problems', class: 'problems', role: 'alert', data: { testid: 'post-problems' } }),
    h('div', { class: 'postbar' }, h('div', { class: 'postbar__inner' }, h('button', { type: 'button', class: 'btn btn--post', data: { testid: 'post' }, on: { click: post } }, t('post.button')))),
    h('section', { class: 'card', 'aria-labelledby': 'recent-title' }, h('h2', { id: 'recent-title', class: 'card__title', text: t('recent.title') }), h('ul', { id: 'p-posts', class: 'list list--posts', data: { testid: 'recent-posts' } })),
  );
  drawnParts.checkins = null;
  drawnParts.posts = null;
  renderTypes();
  renderNumbers();
  renderDraft();
  renderProblems();
  refreshProject();
}

function taskCard(p, c) {
  const mark = checkinMark(c);
  const chip = dueChip(c, mark);
  const draft = taskDraft(p, c);
  return h('li', { class: 'task-card', data: { testid: 'checkin', checkinId: c.id, mark } },
    h('div', { class: 'task-card__heading' }, h('h3', { text: taskTitle(c) }), h('span', { class: `due due--${chip.tone}`, text: chip.text })),
    h('p', { class: 'muted small', text: t('task.planName', { name: c.name }) }),
    mark === 'todo' ? taskProgressView(c, draft) : h('p', { class: 'mark__label', text: t(`checkin.${mark}`) }),
    mark === 'todo' ? h('a', { class: 'btn btn--primary', href: `#project/${encodeURIComponent(p.id)}/checkin/${encodeURIComponent(c.id)}`, data: { testid: 'open-task', checkinId: c.id }, text: t(draftHasContent(draft) ? 'task.continue' : 'task.open') }) : null);
}

function renderProjectTasks(p) {
  const root = $('#screen-project');
  fill(root,
    h('div', { id: 'project-content' },
      h('h1', { class: 'screen-title', tabindex: '-1', data: { testid: 'project-title' }, text: p.name }), areaLine(p.area),
      h('p', { text: t('task.choose') }),
      h('h2', { class: 'card__title', text: t('task.projectHeading') }),
      h('div', { id: 'project-tasks', data: { testid: 'project-tasks' } }),
      h('a', { class: 'btn task-other', href: `#project/${encodeURIComponent(p.id)}/update`, data: { testid: 'new-update' }, text: t('task.other') }),
      h('figure', { class: 'minimap' }, h('canvas', { id: 'minimap', class: 'minimap__canvas', role: 'img', 'aria-label': t('map.label') }), h('figcaption', { id: 'distance', class: 'minimap__caption', data: { testid: 'distance' } })),
      h('section', { class: 'card' }, h('h2', { id: 'recent-title', class: 'card__title', text: t('recent.title') }), h('ul', { id: 'p-posts', class: 'list', data: { testid: 'recent-posts' } }))));
  renderTaskCards(p);
  renderPosts();
  drawMap();
}

function renderTaskCards(p) {
  const box = $('#project-tasks');
  if (!box) return;
  const items = upcomingCheckins(p).map((c) => ({ p, c }));
  fill(box, items.length ? groupedTasks(items, ({ c }) => taskCard(p, c)) : h('p', { class: 'muted', text: t('project.nothingDue') }));
}

/** Redraw what sync can change without touching anything the person is typing in. */
const drawnParts = { checkins: null, posts: null };
function refreshProject() {
  const p = projectById(state.route.projectId);
  if (!$('#project-content')) return;
  if ($('#project-tasks')) {
    if (!p) return renderProject();
    const key = screenKey(state.drafts.map((d) => [d.key, d.note, d.metrics, d.photos.map((ph) => [ph.id, ph.peopleInPhoto])]));
    if (drawnParts.checkins !== key) {
      drawnParts.checkins = key;
      renderTaskCards(p);
      renderPosts();
    }
    return;
  }
  if (!$('#p-checkins')) {
    renderPosts();
    return;
  }
  // Unassigned while open: say so instead of showing a project that can't take posts.
  if (!p || !state.draft) return renderProject();
  // Like the list screens, these redraw only when what they show changed, so a burst
  // of sync events doesn't steal focus from a checkbox or a "Fix and resend" button.
  const key = screenKey([p.id, state.draft.checkinIds]);
  const checkins = $('#p-checkins');
  if (drawnParts.checkins !== key && (!checkins.contains(document.activeElement) || document.activeElement?.type === 'checkbox')) {
    drawnParts.checkins = key;
    renderCheckins();
  }
  const postsKey = JSON.stringify([p.id, state.outbox.reports.map((r) => [r.id, r.state, r.serverStatus]), state.outbox.photos.map((x) => [x.id, x.state]), state.history.map((x) => [x.id, x.serverStatus, x.reviewComment, x.version])]);
  if (drawnParts.posts !== postsKey) {
    drawnParts.posts = postsKey;
    renderPosts();
  }
  renderLocation();
  drawMap();
}

/** The pillar is shown, never asked (§10.2); it comes from the project. */
function pillarName(p) {
  const key = `pillar.${p.pillar}`;
  const s = t(key);
  return s !== key ? s : String(p.pillarName ?? p.pillar ?? '');
}

function metricInput(id) {
  const def = metricDef(id) ?? { label: '', unit: '', valueType: 'decimal' };
  const inputId = `metric-${id}`;
  const v = state.draft.metrics[String(id)] ?? '';
  return h(
    'span',
    { class: 'metric' },
    h('label', { class: 'metric__label', for: inputId, text: def.label }),
    h('input', {
      id: inputId,
      class: 'metric__input',
      type: 'text',
      inputmode: def.valueType === 'integer' ? 'numeric' : 'decimal',
      autocomplete: 'off',
      value: v,
      'aria-describedby': `${inputId}-unit`,
      data: { metric: id, testid: `metric-${id}` },
      on: { input: onMetricInput },
    }),
    h('span', { class: 'metric__unit', id: `${inputId}-unit`, text: def.unit ?? '' }),
  );
}

function onMetricInput(e) {
  const id = e.currentTarget.dataset.metric;
  state.draft.metrics[id] = e.currentTarget.value.slice(0, 20);
  saveDraft();
  const bad = Number.isNaN(metricValue(id));
  e.currentTarget.setAttribute('aria-invalid', bad ? 'true' : 'false');
  updateMarks();
}

function reqMark(met) {
  return h('span', { class: `req__mark ${met ? 'is-met' : 'is-missing'}` }, h('span', { 'aria-hidden': 'true', text: met ? '✓' : '✗' }), h('span', { class: 'sr-only', text: t(met ? 'req.met' : 'req.missing') }));
}

function renderCheckins() {
  const p = projectById(state.route.projectId);
  const ul = $('#p-checkins');
  if (!p || !ul) return;
  const d = state.draft;
  const cov = localCoverage();
  const ticked = new Set(d.checkinIds.map(String));
  const shownMetrics = new Set();
  const items = state.route.checkinId
    ? knownCheckins(p).filter((c) => String(c.id) === String(state.route.checkinId))
    : [];
  // Existing project drafts may cover more than one task. Keep their evidence and
  // requirements visible when resumed through "Add another update".
  const listed = new Set(items.map((c) => String(c.id)));
  for (const c of tickedCheckins(p)) if (!listed.has(String(c.id))) items.push(c);

  const rows = items.map((c) => {
    const mark = checkinMark(c, cov);
    const chip = dueChip(c, mark);
    const on = ticked.has(String(c.id));
    const id = `ck-${c.id}`;
    const reqs = [];
    if (on) {
      if (c.photosRequired > 0) reqs.push(h('li', { class: 'req', data: { req: 'photos', checkin: c.id } }));
      for (const mid of c.metricIds ?? []) {
        if (shownMetrics.has(String(mid))) {
          reqs.push(h('li', { class: 'req', data: { req: 'metric-ref', metric: mid } }));
        } else {
          shownMetrics.add(String(mid));
          reqs.push(h('li', { class: 'req req--metric', data: { req: 'metric', metric: mid } }, metricInput(mid)));
        }
      }
      if (c.reportRequired) reqs.push(h('li', { class: 'req', data: { req: 'report' } }));
    }
    return h(
      'li',
      { class: ['checkin', on && 'is-ticked'], data: { testid: 'checkin', checkinId: c.id, mark } },
      h(
        'div',
        { class: 'checkin__row' },
        h('input', { type: 'checkbox', id, class: 'checkin__box', checked: on, disabled: Boolean(state.route.checkinId) || mark !== 'todo', data: { testid: `tick-${c.id}` }, on: { change: (e) => toggleCheckin(c, e.currentTarget.checked) } }),
        h('label', { for: id, class: 'checkin__label' }, h('span', { class: 'row__title', text: taskTitle(c) }), h('span', { class: 'muted small', text: t('task.planName', { name: c.name }) }), h('span', { class: 'checkin__meta' }, h('span', { class: `due due--${chip.tone}`, text: chip.text }), mark !== 'todo' ? [markBox(mark), markLabel(mark)] : null)),
      ),
      on ? h('div', { data: { taskProgressFor: c.id } }) : null,
      reqs.length ? h('ul', { class: 'reqs' }, reqs) : null,
    );
  });
  if (!items.length) rows.push(h('li', { class: 'muted', text: t('project.nothingDue') }));
  rows.push(h('li', {}, h('button', { type: 'button', class: 'row row--more', data: { testid: 'project-something-else' }, on: { click: somethingElse } }, t('project.somethingElse'))));
  // Rebuilding the list would otherwise drop keyboard focus from the box just ticked.
  const focused = ul.contains(document.activeElement) ? document.activeElement.id : null;
  fill(ul, rows);
  if (focused) document.getElementById(focused)?.focus();
  updateMarks();
}

function toggleCheckin(c, on) {
  const d = state.draft;
  d.checkinIds = d.checkinIds.filter((x) => String(x) !== String(c.id));
  if (on) {
    d.checkinIds.push(c.id);
    // §10.2: the default type is the ticked check-in's type, unless the person chose one.
    if (!d.typeChosen && ENTRY_TYPES.includes(c.entryType)) d.entryType = c.entryType;
  }
  saveDraft();
  state.problems = [];
  renderCheckins();
  renderTypes();
  renderNumbers();
  renderDraft();
  renderProblems();
  askStoryConsentIfNeeded();
}

function somethingElse() {
  if (state.route.checkinId) {
    location.hash = `project/${encodeURIComponent(state.route.projectId)}/update`;
    return;
  }
  const d = state.draft;
  d.checkinIds = [];
  if (!d.typeChosen) d.entryType = 'visit';
  saveDraft();
  renderCheckins();
  renderTypes();
  renderNumbers();
  $('#p-types input:checked')?.focus();
}

/** Live ✓/✗ next to each requirement of the ticked check-ins (§10.2). */
function updateMarks() {
  const d = state.draft;
  if (!d) return;
  const photos = d.photos.length + (d.revision?.photoIds?.length ?? 0);
  const p = projectById(d.projectId);
  for (const box of document.querySelectorAll('[data-task-progress-for]')) {
    const c = p && knownCheckins(p).find((x) => String(x.id) === box.dataset.taskProgressFor);
    if (c) fill(box, taskProgressView(c, d));
  }
  for (const li of document.querySelectorAll('#p-checkins [data-req]')) {
    const kind = li.dataset.req;
    if (kind === 'photos') {
      const c = p ? knownCheckins(p).find((x) => String(x.id) === li.dataset.checkin) : null;
      const met = photos >= (c?.photosRequired ?? 0);
      fill(li, reqMark(met), h('span', { text: t('req.photos', { count: c?.photosRequired ?? 0, added: photos }) }));
    } else if (kind === 'report') {
      const met = Boolean(d.note.trim());
      fill(li, reqMark(met), h('span', { text: t('req.report', { state: t(met ? 'req.reportAdded' : 'req.reportNeeded') }) }));
    } else if (kind === 'metric') {
      const v = metricValue(li.dataset.metric);
      const met = v !== null && !Number.isNaN(v);
      const old = li.querySelector('.req__mark');
      const mark = reqMark(met);
      if (old) old.replaceWith(mark);
      else li.prepend(mark);
    } else if (kind === 'metric-ref') {
      const v = metricValue(li.dataset.metric);
      fill(li, reqMark(v !== null && !Number.isNaN(v)), h('span', { text: t('req.sharedNumber', { label: metricDef(li.dataset.metric)?.label ?? '' }) }));
    }
  }
}

function renderTypes() {
  const box = $('#p-types');
  if (!box) return;
  const d = state.draft;
  fill(
    box,
    ENTRY_TYPES.map((type) =>
      h(
        'label',
        { class: ['chip', d.entryType === type && 'is-on'] },
        h('input', { type: 'radio', name: 'entry-type', value: type, class: 'chip__input', checked: d.entryType === type, data: { testid: `type-${type}` }, on: { change: () => setEntryType(type) } }),
        h('span', { text: t(`type.${type}`) }),
      ),
    ),
  );
}

function setEntryType(type) {
  state.draft.entryType = type;
  state.draft.typeChosen = true;
  saveDraft();
  for (const label of document.querySelectorAll('#p-types .chip')) label.classList.toggle('is-on', label.querySelector('input').value === type);
  renderNumbers();
  renderDraft();
  askStoryConsentIfNeeded();
}

/** The entry type's own numbers that aren't already asked for under a ticked check-in. */
function renderNumbers() {
  const box = $('#p-numbers');
  if (!box) return;
  const p = projectById(state.route.projectId);
  const underCheckins = new Set(tickedCheckins(p).flatMap((c) => (c.metricIds ?? []).map(String)));
  const ids = draftMetricIds().filter((id) => !underCheckins.has(id));
  if (!ids.length) return fill(box);
  fill(box, h('section', { class: 'card', 'aria-labelledby': 'numbers-title', data: { testid: 'numbers' } }, h('h2', { id: 'numbers-title', class: 'card__title', text: t('project.numbers') }), h('ul', { class: 'list list--plain' }, ids.map((id) => h('li', { class: 'req req--metric' }, metricInput(id))))));
}

function consentChip(photo) {
  if (photo.peopleInPhoto === 'none') return t('chip.noPeople');
  if (photo.keepInternal) return t('chip.internal');
  if (photo.peopleInPhoto === 'yes') return t('chip.people', { count: photo.consentIds.length });
  return t('chip.ask');
}

function renderDraft() {
  const box = $('#p-draft');
  if (!box) return;
  const d = state.draft;
  const story = d.entryType === 'story';
  const parts = [];
  const content = [];

  if (d.revision) {
    parts.push(
      h(
        'div',
        { class: 'notice', data: { testid: 'revision-notice' } },
        h('p', { text: t('revision.banner', { date: formatDay(d.revision.createdAt) }) }),
        h('button', { type: 'button', class: 'btn', on: { click: stopFixing }, text: t('revision.stop') }),
      ),
    );
  }

  const thumbs = [...(d.revision?.thumbs ?? []).map((b) => ({ old: true, thumb: b })), ...d.photos.map((p) => ({ old: false, p }))];
  if (thumbs.length) {
    content.push(
      h(
        'ul',
        { class: 'photos', 'aria-label': t('draft.photos'), data: { testid: 'draft-photos' } },
        thumbs.map((x, i) => {
          if (x.old) return h('li', { class: 'photo photo--old' }, h('img', { class: 'photo__img', src: blobUrl(x.thumb, `hist:${d.revision.reportId}:${i}`), alt: t('draft.photo', { n: i + 1, size: '' }).replace(/,\s*$/, ''), width: 96, height: 96 }));
          const p = x.p;
          return h(
            'li',
            { class: 'photo', data: { testid: 'draft-photo', photoId: p.id } },
            h('img', { class: 'photo__img', src: blobUrl(p.thumb, `photo:${p.id}`), alt: t('draft.photo', { n: i + 1, size: formatSize(p.bytes) }), width: 96, height: 96 }),
            h('button', { type: 'button', class: 'photo__remove', 'aria-label': t('draft.removePhoto', { n: i + 1 }), data: { testid: 'remove-photo' }, on: { click: () => removePhoto(p.id) } }, '✕'),
            h('button', { type: 'button', class: ['photo__chip', !p.peopleInPhoto && 'is-ask'], 'aria-label': t('draft.consentFor', { n: i + 1, chip: consentChip(p) }), data: { testid: 'consent-chip' }, on: { click: () => openConsent({ photoId: p.id }) } }, consentChip(p)),
            h('span', { class: 'photo__size', 'aria-hidden': 'true', text: formatSize(p.bytes) }),
          );
        }),
      ),
    );
  }

  content.push(
    h(
      'div',
      { class: 'note', data: { testid: 'draft-note' } },
      h('h3', { class: 'note__title', text: t(story ? 'draft.story' : 'draft.note') }),
      d.note.trim() ? h('p', { class: 'note__text', text: d.note }) : h('p', { class: 'muted', text: t('draft.noNote') }),
      story && d.storyConsentIds !== null
        ? h('button', { type: 'button', class: 'photo__chip', data: { testid: 'story-consent-chip' }, on: { click: () => openConsent({ story: true }) } }, d.storyConsentIds.length ? t('draft.storyConsent', { count: d.storyConsentIds.length }) : t('draft.storyInternal'))
        : null,
    ),
  );

  parts.push(h('article', { class: 'update-card', 'aria-label': t('draft.cardLabel'), data: { testid: 'update-card' } },
    content,
    h('div', { class: 'update-card__actions' },
      h('button', { type: 'button', class: 'btn btn--small', data: { testid: 'card-write' },
        on: { click: () => openWrite() } }, icon('pencil'), t(d.note.trim() ? 'draft.editText' : 'project.write')),
      h('button', { type: 'button', class: 'btn btn--small', disabled: state.preparingPhoto,
        data: { testid: 'card-add-photo', photoAction: true }, on: { click: addPhoto } },
        icon('camera'), h('span', { data: { photoActionLabel: true }, text: t(state.preparingPhoto ? 'photo.preparing' : 'project.addPhoto') }))),
    h('p', { class: 'small muted update-card__hint', text: t('draft.cardHint') })));

  parts.push(h('p', { id: 'p-location', class: 'location', data: { testid: 'location' } }));

  const dateId = 'visit-date';
  parts.push(
    h(
      'div',
      { class: 'date' },
      h('label', { for: dateId, class: 'date__label', text: t('date.label') }),
      h('input', {
        type: 'date',
        id: dateId,
        class: 'date__input',
        value: d.visitDate ?? todayISO(),
        max: todayISO(),
        data: { testid: 'visit-date' },
        on: {
          change: (e) => {
            const v = e.currentTarget.value;
            d.visitDate = v && v !== todayISO() ? v : null;
            saveDraft();
          },
        },
      }),
      d.visitDate ? null : h('span', { class: 'muted', text: t('date.today') }),
    ),
  );
  fill(box, parts);
  renderLocation();
}

function renderLocation() {
  const el = $('#p-location');
  if (!el) return;
  const g = state.gps;
  el.textContent = g.status === 'captured' ? t('location.saved', { m: Math.max(1, Math.round(g.accuracy)) }) : g.status === 'pending' || g.status === 'idle' ? t('location.finding') : t('location.none');
  el.dataset.status = g.status;
}

function showUpdateCard() {
  requestAnimationFrame(() => {
    const card = $('[data-testid="update-card"]');
    card?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    card?.querySelector('[data-testid="card-write"]')?.focus({ preventScroll: true });
  });
}

function renderProblems() {
  const box = $('#p-problems');
  if (!box) return;
  if (!state.problems.length) return fill(box);
  fill(
    box,
    h('p', { class: 'problems__title', text: t('post.problems') }),
    h(
      'ul',
      { class: 'list list--plain' },
      state.problems.map((pr) =>
        h(
          'li',
          { class: 'problem' },
          h('span', { text: pr.text }),
          pr.checkin ? h('button', { type: 'button', class: 'btn btn--small', data: { testid: 'untick' }, on: { click: () => toggleCheckin(pr.checkin, false) } }, t('post.untick')) : null,
          pr.action ? h('button', { type: 'button', class: 'btn btn--small', data: { testid: pr.action.testid }, on: { click: pr.action.run } }, pr.action.label) : null,
        ),
      ),
    ),
  );
}

function drawMap() {
  const canvas = $('#minimap');
  const p = projectById(state.route.projectId);
  if (!canvas || !p) return;
  const area = p.publicLat != null && p.publicLon != null ? { lat: Number(p.publicLat), lon: Number(p.publicLon) } : null;
  const me = state.gps.status === 'captured' ? { lat: state.gps.lat, lon: state.gps.lon, accuracy: state.gps.accuracy } : null;
  drawMiniMap(canvas, { area, me });
  canvas.setAttribute('aria-label', t(me ? 'map.labelWithMe' : 'map.label'));
  let caption = '';
  if (!area) caption = t('map.noArea');
  else if (me) {
    const km = distanceKm(area, me);
    caption = km < 1 ? t('map.distanceNear') : t('map.distance', { km: km < 10 ? km.toFixed(0) : Math.round(km) });
  }
  $('#distance').textContent = caption;
}

// --- Recent posts (§10.2, §10.8)

function postStatus(r) {
  if (r.kind === 'outbox') {
    if (r.state === 'saved') return 'saved';
    if (r.state === 'sending') return 'sending';
    if (r.state === 'error') return 'error';
    return r.conflict ? 'conflict' : r.serverStatus ?? 'pending_review';
  }
  return r.conflict ? 'conflict' : r.serverStatus ?? 'pending_review';
}

function summaryLine(x) {
  const pay = x.payload ?? {};
  return t('recent.summary', { type: t(`type.${pay.entryType ?? 'visit'}`), date: formatDay(pay.visitDate ?? x.createdAt) });
}

function renderPosts() {
  const ul = $('#p-posts');
  if (!ul) return;
  const pid = String(state.route.projectId);
  const outbox = state.outbox.reports.filter((r) => String(r.projectId) === pid).map((r) => ({ ...r, kind: 'outbox' }));
  // A post being fixed shows once: as its revision in the outbox until that arrives.
  const fixing = new Set(outbox.map((r) => r.payload.revisionOf).filter(Boolean));
  const hist = state.history.filter((x) => String(x.projectId) === pid && !fixing.has(x.id)).map((x) => ({ ...x, kind: 'history' }));
  const all = [...outbox, ...hist].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, RECENT_LIMIT);
  if (!all.length) return fill(ul, h('li', { class: 'muted', text: t('recent.none') }));
  const p = projectById(pid);
  fill(
    ul,
    all.map((x) => {
      const status = postStatus(x);
      const photos = x.kind === 'outbox' ? state.outbox.photos.filter((ph) => ph.reportId === x.id).sort((a, b) => (a.takenAt < b.takenAt ? -1 : 1)) : [];
      const thumbs = x.kind === 'outbox' ? photos.map((ph) => [ph.thumb, `photo:${ph.id}`]) : (x.thumbs ?? []).map((b, i) => [b, `hist:${x.id}:${i}`]);
      const names = (x.checkins ?? []).map((c) => c.name).filter(Boolean);
      return h(
        'li',
        { class: 'post', data: { testid: 'post-item', postId: x.payload?.revisionOf ?? x.id, status } },
        h('div', { class: 'post__head' }, h('span', { class: 'post__title', text: summaryLine(x) }), h('span', { class: `status status--${status}`, data: { testid: 'post-status' }, text: t(`status.${status}`) })),
        names.length ? h('p', { class: 'small', text: t('recent.checkins', { names: names.join(', ') }) }) : null,
        x.payload?.note ? h('p', { class: 'post__note', text: x.payload.note }) : null,
        thumbs.length
          ? h(
              'ul',
              { class: 'post__thumbs' },
              thumbs.map(([b, key], i) =>
                h(
                  'li',
                  { class: 'post__thumb' },
                  h('img', { src: blobUrl(b, key), alt: '', width: 56, height: 56 }),
                  photos[i] ? h('span', { class: `photo-state photo-state--${photos[i].state}`, data: { testid: 'photo-state', state: photos[i].state }, text: t(`photo.${photos[i].state}`) }) : null,
                ),
              ),
            )
          : null,
        status === 'needs_changes' && x.reviewComment ? h('p', { class: 'post__comment', data: { testid: 'review-comment' }, text: t('recent.needsChanges', { comment: x.reviewComment }) }) : null,
        status === 'needs_changes' ? h('button', { type: 'button', class: 'btn', data: { testid: 'fix-resend' }, on: { click: () => fixAndResend(x) }, text: t('recent.fix') }) : null,
        status === 'error' ? h('button', { type: 'button', class: 'btn', data: { testid: 'retry' }, on: { click: () => retry(x.id) }, text: t('recent.retry') }) : null,
      );
    }),
  );
}

async function retry(id) {
  await retryPost(id);
  await load();
  render();
  runSync({ trigger: 'retry-post', ignoreBackoff: true });
}

async function fixAndResend(x) {
  if (draftHasContent(state.draft) && !state.draft.revision) {
    const ok = await ask({ title: t('recent.fix'), message: t('revision.banner', { date: formatDay(x.createdAt) }), yes: t('recent.fix'), no: t('write.cancel'), testid: 'fix-confirm' });
    if (!ok) return;
  }
  clearDraftPhotos();
  const pay = x.payload ?? {};
  state.draft = {
    ...emptyDraft(x.projectId),
    entryType: pay.entryType ?? 'visit',
    typeChosen: true,
    note: pay.note ?? '',
    metrics: Object.fromEntries(Object.entries(pay.metrics ?? {}).map(([k, v]) => [k, String(v)])),
    checkinIds: [...(pay.checkinIds ?? [])],
    visitDate: pay.visitDate && pay.visitDate !== todayISO() ? pay.visitDate : null,
    storyConsentIds: null,
    revision: { reportId: x.id, baseVersion: x.version ?? 1, createdAt: x.createdAt, entryType: pay.entryType ?? 'visit', photoIds: pay.photoIds ?? [], consentIds: pay.consentIds ?? [], thumbs: x.thumbs ?? [], gps: pay.gps ?? null },
  };
  await saveDraft({ now: true });
  renderProject();
  $('#draft-title')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

async function stopFixing() {
  clearDraftPhotos();
  state.draft = emptyDraft(state.route.projectId);
  await saveDraft({ now: true });
  renderProject();
}

function clearDraftPhotos() {
  for (const p of state.draft?.photos ?? []) releaseBlob(`photo:${p.id}`);
}

// --- Location (§10.5): automatic, never blocks a post

/**
 * A fix only describes this visit while it is younger than the §10.5 maximumAge: the
 * same limit the browser itself uses for a cached position. An older one was taken
 * somewhere else (the last project, the road), and attaching it would show the
 * reviewer a wrong visit location.
 */
const freshFix = (g) => g.status === 'captured' && Date.now() - (g.at ?? 0) < GPS_OPTIONS.maximumAge;

let gpsWatchers = [];
function locate(onFix) {
  if (onFix) gpsWatchers.push(onFix);
  if (!('geolocation' in navigator)) {
    state.gps = { status: 'unavailable' };
    renderLocation();
    return;
  }
  if (!freshFix(state.gps)) {
    state.gps = { status: 'pending' };
    drawMap();
  }
  renderLocation();
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.gps = { status: 'captured', lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy, at: Date.now() };
      const fns = gpsWatchers;
      gpsWatchers = [];
      for (const fn of fns) fn(state.gps);
      renderLocation();
      drawMap();
    },
    (err) => {
      // A timeout on a second request keeps a fix that is still fresh; an old one is
      // never kept, for the reason given at freshFix.
      if (!freshFix(state.gps)) state.gps = { status: err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable' };
      gpsWatchers = [];
      renderLocation();
      drawMap();
    },
    GPS_OPTIONS,
  );
}

/**
 * The post's GPS (§10.5). "skipped" means the post was saved without a fresh fix; if
 * one arrives while the post is still on the phone it is filled in (savePost()).
 */
function gpsPayload(g = state.gps) {
  if (freshFix(g)) return { lat: Number(g.lat.toFixed(6)), lon: Number(g.lon.toFixed(6)), accuracy: Math.round(g.accuracy * 10) / 10, status: 'captured' };
  const status = g.status === 'denied' || g.status === 'unavailable' ? g.status : 'skipped';
  return { lat: null, lon: null, accuracy: null, status };
}

// --- Photos (§10.3, §10.4)

async function checkStorage() {
  try {
    const { quota, usage } = await navigator.storage.estimate();
    const free = quota - usage;
    state.storage = free < STORAGE_FULL ? 'full' : free < STORAGE_LOW ? 'low' : 'ok';
  } catch {
    state.storage = 'ok';
  }
  return state.storage;
}

let cameraDraft = null;
function addPhoto() {
  if (state.preparingPhoto) return;
  if (state.storage === 'full') {
    toast(t('storage.full'));
    if (state.route.name === 'home') renderHome();
    return;
  }
  // Keep the picker in the original tap's user activation. Waiting for
  // storage.estimate() here makes mobile browsers silently refuse the picker.
  cameraDraft = state.draft;
  $('#camera').click();
}

async function onCameraChange(e) {
  const input = e.currentTarget;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > MAX_INPUT_BYTES) return toast(t('photo.tooBig'));
  const d = cameraDraft ?? state.draft;
  cameraDraft = null;
  if (!d) return;
  if ((await checkStorage()) === 'full') return toast(t('storage.full'));
  setPreparing(true);
  try {
    const out = await preparePhoto(file, { maxPx: settings().photoMaxPx, quality: settings().photoQuality });
    const photo = {
      id: crypto.randomUUID(),
      ...out,
      takenAt: new Date(file.lastModified || Date.now()).toISOString(),
      peopleInPhoto: null,
      keepInternal: false,
      consentIds: [],
    };
    d.photos.push(photo);
    await saveDraft({ now: true, draft: d });
    if (state.draft === d) {
      renderDraft();
      updateMarks();
      openConsent({ photoId: photo.id });
    }
  } catch (err) {
    toast(err instanceof PhotoError && err.code === 'too_big' ? t('photo.tooBig') : t('photo.failed'));
  } finally {
    setPreparing(false);
  }
}

function setPreparing(on) {
  state.preparingPhoto = on;
  for (const btn of document.querySelectorAll('[data-photo-action]')) {
    btn.setAttribute('aria-busy', on ? 'true' : 'false');
    btn.disabled = on;
    const label = btn.querySelector('[data-photo-action-label]');
    if (label) label.textContent = t(on ? 'photo.preparing' : 'project.addPhoto');
  }
}

function removePhoto(id) {
  const d = state.draft;
  const photo = d.photos.find((p) => p.id === id);
  if (!photo) return;
  for (const cid of photo.consentIds) delete d.consents[cid];
  releaseBlob(`photo:${id}`);
  d.photos = d.photos.filter((p) => p.id !== id);
  saveDraft({ now: true });
  renderDraft();
  updateMarks();
  $('#add-photo')?.focus();
}

// --- Consent sheet (§10.3 steps 3-5; also the story subject's consent)

function personFromPayload(c) {
  return {
    id: c.id,
    kind: c.subjectKind,
    name: c.consenterName,
    childName: c.subjectName ?? '',
    allowsPhoto: c.allowsPhoto,
    allowsStory: c.allowsStory,
    allowsName: c.allowsName,
    method: c.method,
  };
}

/**
 * @param {{photoId?: string, story?: boolean}} target
 */
function openConsent(target) {
  const d = state.draft;
  const dialog = $('#consent-sheet');
  const photo = target.photoId ? d.photos.find((p) => p.id === target.photoId) : null;
  if (target.photoId && !photo) return;
  const existing = photo ? photo.consentIds : d.storyConsentIds ?? [];
  // Every permission starts unticked, like "How did they agree?": a public use is only
  // recorded when staff tick what the person said yes to (§2.5). A pre-ticked box would
  // let a hurried Save publish a photo nobody agreed to show, a child's included.
  const blank = () => ({ id: crypto.randomUUID(), kind: 'adult', name: '', childName: '', allowsPhoto: false, allowsStory: false, allowsName: false, method: null });
  const permissions = photo ? ['allowsPhoto', 'allowsStory', 'allowsName'] : ['allowsStory', 'allowsName'];
  const people = existing.map((id) => d.consents[id]).filter(Boolean).map(personFromPayload);
  let step = photo && photo.peopleInPhoto !== 'yes' ? 'ask' : 'people';
  if (!people.length) people.push(blank());
  let answered = false;
  let errors = new Map();

  const finish = (apply) => {
    answered = true;
    apply();
    saveDraft({ now: true });
    dialog.close();
    renderDraft();
    updateMarks();
    if (photo) showUpdateCard();
  };

  const noPeople = () =>
    finish(() => {
      for (const cid of photo.consentIds) delete d.consents[cid];
      Object.assign(photo, { peopleInPhoto: 'none', keepInternal: false, consentIds: [] });
    });

  const keepInternal = () =>
    finish(() => {
      for (const cid of existing) delete d.consents[cid];
      if (photo) Object.assign(photo, { peopleInPhoto: 'yes', keepInternal: true, consentIds: [] });
      else d.storyConsentIds = [];
    });

  const save = () => {
    errors = new Map();
    people.forEach((p, i) => {
      const e = {};
      if (!p.name.trim()) e.name = t('consent.nameMissing');
      // Nothing ticked is a "no", and a "no" is what "Keep … internal" is for (§10.3
      // step 5): saving it as a consent would look like a yes in the records.
      if (!permissions.some((k) => p[k])) e.agreed = t(photo ? 'consent.agreedMissing' : 'consent.agreedMissingStory');
      if (!p.method) e.method = t('consent.howMissing');
      if (e.name || e.agreed || e.method) errors.set(i, e);
    });
    if (errors.size) {
      draw();
      dialog.querySelector('[aria-invalid="true"]')?.focus();
      return;
    }
    const now = new Date().toISOString();
    finish(() => {
      for (const cid of existing) delete d.consents[cid];
      const ids = [];
      for (const p of people) {
        d.consents[p.id] = {
          id: p.id,
          consenterName: p.name.trim().slice(0, 120),
          // §5.2: a child's consent always comes from a parent or guardian.
          relationship: p.kind === 'child' ? 'parent_or_guardian' : 'self',
          subjectKind: p.kind,
          subjectName: p.kind === 'child' && p.childName.trim() ? p.childName.trim().slice(0, 120) : null,
          allowsPhoto: photo ? p.allowsPhoto : false,
          allowsStory: p.allowsStory,
          allowsName: p.allowsName,
          method: p.method,
          obtainedAt: now,
        };
        ids.push(p.id);
      }
      if (photo) {
        // Anyone who didn't agree to the photo being shown keeps the whole photo
        // internal (§10.3 step 5): it still counts for the records.
        Object.assign(photo, { peopleInPhoto: 'yes', consentIds: ids, keepInternal: people.some((p) => !p.allowsPhoto) });
      } else d.storyConsentIds = ids;
    });
  };

  function personFields(p, i) {
    const pre = `person-${i}`;
    const err = errors.get(i) ?? {};
    const radio = (group, value, label, checked, onPick, extra = {}) =>
      h('label', { class: 'choice' }, h('input', { type: 'radio', id: `${pre}-${group}-${value}`, name: `${pre}-${group}`, value, checked, ...extra, on: { change: onPick } }), h('span', { text: label }));
    const howError = err.method ? { 'aria-invalid': 'true', 'aria-describedby': `${pre}-how-err` } : {};
    const agreedError = err.agreed ? { 'aria-invalid': 'true', 'aria-describedby': `${pre}-agreed-err` } : {};
    const check = (key, label) => h('label', { class: 'choice' }, h('input', { type: 'checkbox', id: `${pre}-${key}`, checked: p[key], ...agreedError, data: { testid: `consent-${key}` }, on: { change: (e) => (p[key] = e.currentTarget.checked) } }), h('span', { text: label }));
    return h(
      'fieldset',
      { class: 'person', data: { testid: 'consent-person' } },
      h('legend', { class: 'person__legend', text: t('consent.person', { n: i + 1 }) }),
      h('fieldset', { class: 'choices' }, h('legend', { text: t('consent.kind') }), radio('kind', 'adult', t('consent.adult'), p.kind === 'adult', () => ((p.kind = 'adult'), draw()), { data: { testid: 'consent-adult' } }), radio('kind', 'child', t('consent.child'), p.kind === 'child', () => ((p.kind = 'child'), draw()), { data: { testid: 'consent-child' } })),
      h('label', { class: 'field__label', for: `${pre}-name`, text: t(p.kind === 'child' ? 'consent.guardianName' : 'consent.name') }),
      h('input', {
        id: `${pre}-name`,
        class: 'field__input',
        type: 'text',
        autocomplete: 'off',
        maxlength: 120,
        value: p.name,
        required: true,
        'aria-invalid': err.name ? 'true' : 'false',
        'aria-describedby': err.name ? `${pre}-name-err` : null,
        data: { testid: 'consent-name' },
        on: { input: (e) => (p.name = e.currentTarget.value) },
      }),
      err.name ? h('p', { id: `${pre}-name-err`, class: 'field__error', text: err.name }) : null,
      p.kind === 'child'
        ? [h('label', { class: 'field__label', for: `${pre}-child`, text: t('consent.childName') }), h('input', { id: `${pre}-child`, class: 'field__input', type: 'text', autocomplete: 'off', maxlength: 120, value: p.childName, on: { input: (e) => (p.childName = e.currentTarget.value) } })]
        : null,
      h(
        'fieldset',
        { class: 'choices' },
        h('legend', { text: t('consent.agreed') }),
        photo ? check('allowsPhoto', t('consent.allowsPhoto')) : null,
        check('allowsStory', t('consent.allowsStory')),
        check('allowsName', t('consent.allowsName')),
        err.agreed ? h('p', { id: `${pre}-agreed-err`, class: 'field__error', text: err.agreed }) : null,
      ),
      h(
        'fieldset',
        { class: 'choices' },
        h('legend', { text: t('consent.how') }),
        radio('method', 'verbal_recorded_by_staff', t('consent.told'), p.method === 'verbal_recorded_by_staff', () => (p.method = 'verbal_recorded_by_staff'), { ...howError, data: { testid: 'consent-told' } }),
        radio('method', 'signed_paper', t('consent.paper'), p.method === 'signed_paper', () => (p.method = 'signed_paper'), { ...howError, data: { testid: 'consent-paper' } }),
        err.method ? h('p', { id: `${pre}-how-err`, class: 'field__error', text: err.method }) : null,
      ),
      people.length > 1 ? h('button', { type: 'button', class: 'btn btn--small', on: { click: () => (people.splice(i, 1), errors.clear(), draw()) }, text: t('consent.removePerson', { n: i + 1 }) }) : null,
    );
  }

  function draw() {
    // Redrawing (adult → child shows other fields) must not lose the person's place.
    const focused = dialog.contains(document.activeElement) ? document.activeElement.id : null;
    paint();
    if (focused) document.getElementById(focused)?.focus();
  }

  function paint() {
    if (step === 'ask') {
      fill(
        dialog,
        photo?.thumb ? h('img', { class: 'sheet__photo', src: blobUrl(photo.thumb, `photo:${photo.id}`), alt: '', width: 120, height: 120 }) : null,
        h('h2', { class: 'sheet__title', id: 'consent-title', text: t('consent.question') }),
        h(
          'div',
          { class: 'btn-row btn-row--big' },
          h('button', { type: 'button', class: 'btn btn--big', data: { testid: 'consent-no-people' }, on: { click: noPeople }, text: t('consent.noPeople') }),
          h('button', { type: 'button', class: 'btn btn--big btn--primary', data: { testid: 'consent-yes' }, on: { click: () => ((step = 'people'), draw(), dialog.querySelector('input[type="text"]')?.focus()) }, text: t('consent.yes') }),
        ),
        h('button', { type: 'button', class: 'linkbtn', data: { testid: 'consent-remove-photo' }, on: { click: () => ((answered = true), dialog.close(), removePhoto(photo.id)) }, text: t('consent.removePhoto') }),
      );
      return;
    }
    fill(
      dialog,
      h('h2', { class: 'sheet__title', id: 'consent-title', text: t(photo ? 'consent.peopleTitle' : 'consent.storyTitle') }),
      h('form', { class: 'people', novalidate: true, on: { submit: (e) => (e.preventDefault(), save()) } }, people.map(personFields), h('button', { type: 'button', class: 'btn', data: { testid: 'consent-add-person' }, on: { click: () => (people.push(blank()), draw(), dialog.querySelectorAll('[data-testid="consent-name"]')[people.length - 1]?.focus()) }, text: t('consent.addPerson') }), h('div', { class: 'btn-row' }, h('button', { type: 'submit', class: 'btn btn--primary', data: { testid: 'consent-save' }, text: t('consent.save') }))),
      h('p', { class: 'muted small', text: t('consent.internalHelp') }),
      h('button', { type: 'button', class: 'btn', data: { testid: 'consent-keep-internal' }, on: { click: keepInternal }, text: t(photo ? 'consent.keepInternal' : 'consent.keepStoryInternal') }),
    );
  }

  dialog.setAttribute('aria-labelledby', 'consent-title');
  draw();
  dialog.addEventListener(
    'close',
    () => {
      // Dismissed without an answer: "not sure" means internal (§10.3 step 5).
      if (!answered && photo && !photo.peopleInPhoto) {
        Object.assign(photo, { peopleInPhoto: 'unknown', keepInternal: true, consentIds: [] });
        saveDraft({ now: true });
        renderDraft();
      } else if (!answered && !photo && d.storyConsentIds === null) {
        d.storyConsentIds = [];
        saveDraft({ now: true });
        renderDraft();
      }
      // The story's consent is answered either way now, so Post's line about it goes.
      if (!photo && state.problems.some((pr) => pr.kind === 'story-consent')) {
        state.problems = state.problems.filter((pr) => pr.kind !== 'story-consent');
        renderProblems();
      }
    },
    { once: true },
  );
  openSheet(dialog);
}

// --- Write sheet (§10.3 "Write")

function openWrite() {
  const d = state.draft;
  const dialog = $('#write-sheet');
  const story = d.entryType === 'story';
  const area = h('textarea', { id: 'write-text', class: 'field__input write__text', maxlength: NOTE_MAX, rows: 8, 'aria-describedby': 'write-count', data: { testid: 'write-text' } });
  area.value = d.note;
  const count = h('p', { id: 'write-count', class: 'muted small', 'aria-live': 'polite' });
  const updateCount = () => (count.textContent = t('write.counter', { count: area.value.length, max: NOTE_MAX }));
  area.addEventListener('input', updateCount);
  updateCount();
  let saved = false;
  fill(
    dialog,
    h('h2', { class: 'sheet__title', id: 'write-title', text: t(d.note.trim() ? 'draft.editCard' : 'draft.writeCard') }),
    h('p', { class: 'muted small', text: t('draft.cardHint') }),
    h('label', { for: 'write-text', class: 'field__label', text: t(story ? 'write.storyLabel' : 'write.noteLabel') }),
    area,
    count,
    h(
      'div',
      { class: 'btn-row' },
      h('button', { type: 'button', class: 'btn', on: { click: () => dialog.close() }, text: t('write.cancel') }),
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn--primary',
          data: { testid: 'write-save' },
          on: {
            click: () => {
              d.note = area.value.slice(0, NOTE_MAX);
              saved = true;
              saveDraft({ now: true });
              dialog.close();
            },
          },
        },
        t('write.save'),
      ),
    ),
  );
  dialog.setAttribute('aria-labelledby', 'write-title');
  dialog.addEventListener(
    'close',
    () => {
      if (!saved) return;
      renderDraft();
      updateMarks();
      showUpdateCard();
      // A story asks for its subject's consent next, with the same per-person form (§10.3).
      askStoryConsentIfNeeded();
    },
    { once: true },
  );
  openSheet(dialog);
  area.focus();
}

// --- Post (§10.3 "Post")

let posting = false;
async function post() {
  // A double tap on a slow phone must not save the same post twice.
  if (posting) return;
  posting = true;
  try {
    await savePost();
  } finally {
    posting = false;
  }
}

async function savePost() {
  const d = state.draft;
  const p = projectById(d.projectId);
  if (!p) return;
  const problems = [];
  for (const c of tickedCheckins(p)) for (const text of missingFor(c)) problems.push({ text, checkin: c });
  const metricIds = draftMetricIds();
  const metrics = {};
  for (const id of metricIds) {
    const v = metricValue(id);
    if (Number.isNaN(v)) problems.push({ text: badNumberText(id) });
    else if (v !== null) metrics[id] = v;
  }
  const hasSomething = d.checkinIds.length || d.photos.length || Object.keys(metrics).length || d.note.trim() || d.revision;
  if (!hasSomething) problems.push({ text: t('post.empty') });
  const storyPending = storyConsentPending();
  if (storyPending) problems.push({ kind: 'story-consent', text: t('post.needsStoryConsent'), action: { label: t('post.storyConsent'), testid: 'ask-story-consent', run: () => openConsent({ story: true }) } });
  state.problems = problems;
  renderProblems();
  if (problems.length) {
    $('#p-problems').scrollIntoView({ block: 'center' });
    // Consent first (§2.5): the question itself is the quickest way past this line.
    if (storyPending) openConsent({ story: true });
    return;
  }

  // The sync engine (here or in the service worker) may have adopted someone who
  // signed in since this screen was drawn. A post saved under the previous person's ID
  // would later be sent from their account (§10.10), so it stays a draft of theirs.
  const owner = await meta.get('user');
  if (!owner || owner.id !== state.user.id || d.userId !== state.user.id) {
    toast(t('post.otherUser'));
    reload();
    return;
  }

  const createdAt = new Date().toISOString();
  // When the plan on screen was downloaded (server time). If an admin changes a
  // check-in's requirements after that, the server accepts what the phone asked for
  // instead of refusing the post for good (services/sync.js assertRequirementsMet).
  const planAsOf = (await meta.get('lastSyncAt')) ?? null;
  const id = crypto.randomUUID();
  const photoIds = d.photos.map((x) => x.id);
  const usedConsents = new Set([...d.photos.flatMap((x) => x.consentIds), ...(d.entryType === 'story' ? d.storyConsentIds ?? [] : [])]);
  const consents = [...usedConsents].map((cid) => d.consents[cid]).filter(Boolean);
  const rev = d.revision;
  const payload = {
    entryType: d.entryType,
    visitDate: d.visitDate ?? todayISO(),
    note: d.note.trim(),
    checkinIds: d.checkinIds,
    metrics,
    // A fix keeps the visit's location, so a post fixed days later at the office keeps
    // where the visit was rather than where the phone is now.
    gps: rev?.gps?.status === 'captured' ? rev.gps : gpsPayload(),
    consentIds: [...(rev?.consentIds ?? []), ...consents.map((c) => c.id)],
    photoIds: [...(rev?.photoIds ?? []), ...photoIds],
    planAsOf,
  };
  if (rev) Object.assign(payload, { revisionOf: rev.reportId, revisionId: id, baseVersion: rev.baseVersion });
  // Kept with the post (never sent): what each covered check-in was, for the list.
  const checkinCopies = tickedCheckins(p).map(({ id: cid, name, dueDate, entryType, photosRequired, reportRequired, metricIds }) => ({ id: cid, name, dueDate, entryType, photosRequired, reportRequired, metricIds }));

  // A batched draft save still waiting to run would put this draft back after the
  // transaction below deletes it, and the post could then be sent twice.
  clearTimeout(saveTimer);
  pendingWrite = null;
  try {
    // One transaction: the post, its photos and consents land together or not at all,
    // and the draft only disappears once they are safely in the outbox (§10.6).
    await tx([S.reports, S.photos, S.consents, S.drafts], 'readwrite', (s) => {
      for (const c of consents) s[S.consents].put({ id: c.id, userId: state.user.id, payload: c, state: 'saved' });
      s[S.reports].put({ id, userId: state.user.id, projectId: p.id, createdAt, payload, checkins: checkinCopies, state: 'saved', attempts: 0, lastError: null, sentAt: null });
      for (const ph of d.photos) {
        s[S.photos].put({
          id: ph.id,
          reportId: id,
          userId: state.user.id,
          blob: ph.blob,
          thumb: ph.thumb,
          bytes: ph.bytes,
          width: ph.width,
          height: ph.height,
          sha256: ph.sha256,
          peopleInPhoto: ph.peopleInPhoto ?? 'unknown',
          keepInternal: ph.keepInternal || !ph.peopleInPhoto,
          consentIds: ph.consentIds,
          takenAt: ph.takenAt,
          state: 'waiting',
          attempts: 0,
        });
      }
      s[S.drafts].delete(d.key);
    });
  } catch {
    toast(t('post.failed'));
    return;
  }

  // §10.5: ask again on Post, every time. The post is already saved (capture never
  // blocks it); a fix that arrives while it is still on the phone fills in a location
  // it went without. One it already has is fresh by construction (gpsPayload), or is a
  // fixed post's original visit location, so it is left alone.
  locate((fix) => update(S.reports, id, (r) => (r && r.state === 'saved' && r.payload.gps.status !== 'captured' ? { ...r, payload: { ...r.payload, gps: gpsPayload(fix) } } : r)));

  state.draft = emptyDraft(p.id);
  state.problems = [];
  toast(t('post.saved'));
  await load();
  renderProject();
  renderHeader();
  renderBanner();
  $('#recent-title')?.scrollIntoView({ block: 'start' });
  registerBackgroundSync();
  if (navigator.onLine) runSync({ trigger: 'post', ignoreBackoff: true });
}

// ---------------------------------------------------------------------------------
// Routing

function parseRoute() {
  const hash = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
  const m = /^project\/([^/]+)(?:\/checkin\/([^/]+)|\/(update))?$/.exec(hash);
  if (m) return { name: 'project', projectId: m[1], checkinId: m[2] ?? null, update: Boolean(m[3]) };
  if (hash === 'projects') return { name: 'projects' };
  return { name: 'home' };
}

async function route({ focus = true } = {}) {
  if (!state.user) return;
  await flushDraft();
  const prev = state.route;
  state.route = parseRoute();
  state.problems = [];
  if (state.route.name === 'project') {
    if (prev.name !== 'project' || prev.projectId !== state.route.projectId) {
      state.projectVisits[state.route.projectId] = Date.now();
      await meta.set('projectVisits', { userId: state.user.id, projects: state.projectVisits });
      state.projects = recentProjects(state.projects, state.projectVisits);
    }
    await openProjectDraft();
    renderProject();
    if (prev.name !== 'project' || prev.projectId !== state.route.projectId) locate();
  }
  render();
  if (focus && prev.name) {
    window.scrollTo(0, 0);
    $(`#screen-${state.route.name} .screen-title`)?.focus({ preventScroll: true });
  }
}

// ---------------------------------------------------------------------------------
// Signing in and out (§10.10)

async function signOut() {
  const waiting = state.summary.items;
  if (waiting) {
    const ok = await ask({ title: t('signout.title'), message: t('signout.waiting', { count: waiting }), yes: t('signout.confirm'), no: t('signout.cancel'), testid: 'signout-confirm' });
    if (!ok) return;
  }
  await flushDraft();
  let ended = false;
  try {
    const res = await fetchSoon('/api/auth/session');
    const body = await res.json();
    if (!body.user) ended = true;
    else {
      // /logout is a normal CSRF-protected form route, not a queued field API, so it
      // takes the session's token like an admin fetch does.
      const out = await fetchSoon('/logout', { method: 'POST', headers: { 'X-SRCA-Client': 'field', 'X-CSRF-Token': body.csrfToken, 'Content-Type': 'application/json' }, body: '{}' });
      ended = out.ok;
    }
  } catch {
    ended = false;
  }
  // Offline: the server session can't be ended now, so the next sync does it first;
  // otherwise the still-valid cookie would sign this person straight back in.
  if (!ended) await meta.set('pendingLogout', true);
  await clearCachedData();
  state.draft = null;
  await load();
  if (ended) location.replace(LOGIN_URL);
  else showGate('signedOut');
}

/** fetch that gives up after 8 s: a weak signal must not leave a button hanging. */
async function fetchSoon(url, init = {}, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Ask the server who is signed in. 'offline' when it can't be reached. */
async function serverSession(timeoutMs) {
  try {
    const res = await fetchSoon('/api/auth/session', {}, timeoutMs);
    if (!res.ok) return 'offline';
    return (await res.json()).user ?? null;
  } catch {
    return 'offline';
  }
}

// The §10.7 rule 3 ping's patience: long enough for a real answer on a weak signal,
// short enough that "Opening…" never feels stuck when the link is only nominally up.
const OPEN_CHECK_MS = 5000;

/**
 * §10.10: another person signing in on this phone never sees someone else's queue.
 * The cached profile alone can't tell who is holding the phone: when the server ended
 * the last person's session (30 days, or an admin's "Sign out all devices") and a
 * colleague then signed in, drawing from the cache would show them the previous
 * person's projects, drafts and consent names, and file their posts under that
 * person's ID. So whenever there is any connection, the server is asked before
 * anything is drawn. With none, the app opens on the cached profile as §10.10
 * requires; signing in needed the server moments earlier, so a newcomer who got
 * through it is almost always confirmed here, and the sync engine adopts them on its
 * first run otherwise (sync.js sessionUser).
 * @returns {Promise<'same'|'switched'|'forbidden'|'unconfirmed'>}
 */
async function confirmCachedUser() {
  if (!navigator.onLine) return 'unconfirmed';
  const who = await serverSession(OPEN_CHECK_MS);
  if (who === 'offline') return 'unconfirmed';
  if (who === null) {
    // Nobody is signed in: the cached person's session ended. Their work carries on
    // and the banner asks them to sign in (§10.10 "Expired session").
    state.authState = 'signed_out';
    await meta.set('authState', 'signed_out');
    return 'unconfirmed';
  }
  const same = who.id === state.user.id;
  if (!canUseField(who.roles)) {
    if (same) {
      state.authState = 'forbidden';
      await meta.set('authState', 'forbidden');
      return 'same';
    }
    // Someone without field access signed in over another person's profile: that
    // person's cached projects and history leave the phone; their outbox stays.
    await clearCachedData();
    await meta.set('authState', 'forbidden');
    await load();
    return 'forbidden';
  }
  await adoptUser(who);
  await load();
  return same ? 'same' : 'switched';
}

/**
 * §10.9: after sign-in, ask for storage the browser won't clear under pressure. Asked
 * again at each open until granted (Chrome grants it later to installed or often-used
 * apps); the "Install the app" notice shows only once.
 */
async function protectQueue({ firstSignIn }) {
  if (!navigator.storage?.persist) return;
  const already = await navigator.storage.persisted?.();
  const granted = already || (await navigator.storage.persist().catch(() => false));
  await meta.set('persistGranted', granted);
  if (!granted && firstSignIn && !(await meta.get('persistNoticeShown'))) {
    state.persistNotice = true;
    await meta.set('persistNoticeShown', true);
  }
}

// ---------------------------------------------------------------------------------
// Sync triggers (§10.7 rule 1)

async function syncNow() {
  const s = state.summary;
  let allowMobileData = false;
  if (s.held && state.wifiOnly && !onWifi()) {
    allowMobileData = await ask({ title: t('wifi.title'), message: t('wifi.question', { count: s.held, size: formatSize(s.heldBytes) }), yes: t('wifi.yes'), no: t('wifi.no'), testid: 'wifi-confirm' });
  }
  const result = await runSync({ trigger: 'sync-now', allowMobileData, ignoreBackoff: true });
  if (result.status === 'busy') renderBanner();
}

function autoSync(trigger, opts = {}) {
  if (!state.user || !navigator.onLine) return;
  runSync({ trigger, ...opts });
}

function listenToSync() {
  if (typeof BroadcastChannel !== 'function') return;
  const ch = new BroadcastChannel(CHANNEL_NAME);
  ch.onmessage = (e) => {
    const msg = e.data ?? {};
    if (msg.type === 'sync-start') {
      state.sync = { ...state.sync, running: true, photo: 0, total: 0 };
      renderBanner();
      renderHeader();
      renderUpdate();
    } else if (msg.type === 'sync-progress') {
      state.sync = { ...state.sync, photo: msg.photo, total: msg.total };
      renderBanner();
    } else if (msg.type === 'sync-end') {
      state.sync = { ...state.sync, running: false, photo: 0, total: 0, doneAt: msg.ok && !msg.summary?.items ? Date.now() : 0 };
      reload();
    } else if (msg.type === 'outbox-changed' || msg.type === 'data-changed' || msg.type === 'user-changed') {
      reload();
    }
  };
}

function startTimers() {
  setInterval(() => {
    if (state.summary.items) autoSync('timer');
  }, TIMER_MS);
  // Retry when the backoff wait is over, and keep "Trying again in…" and the fading
  // "All sent" line current.
  setInterval(() => {
    if (state.summary.items && state.nextRetryAt && Date.now() >= state.nextRetryAt && !state.sync.running) autoSync('retry');
    renderBanner();
  }, 5000);
}

// ---------------------------------------------------------------------------------
// Service worker, install and updates (§10.11)

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register('/field/sw.js', { scope: '/field/', type: 'module', updateViaCache: 'none' });
    const waiting = (w) => {
      // A first install has no controller and nothing to update from.
      if (!navigator.serviceWorker.controller) return;
      state.swWaiting = w;
      renderUpdate();
    };
    if (reg.waiting) waiting(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => w.state === 'installed' && waiting(w));
    });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (state.reloadOnControllerChange) location.reload();
    });
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && reg.update().catch(() => {}));
    await navigator.serviceWorker.ready;
    document.documentElement.dataset.swReady = '1';
  } catch (err) {
    console.error('srca-field service worker', err);
  }
}

async function applyUpdate() {
  if (!state.swWaiting || (await syncRunning())) return renderUpdate();
  state.reloadOnControllerChange = true;
  state.swWaiting.postMessage({ type: 'skip-waiting' });
}

function listenForInstall() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installPrompt = e;
    if (state.route.name === 'home') renderHome();
  });
  window.addEventListener('appinstalled', () => {
    state.installPrompt = null;
    state.persistNotice = false;
    if (state.route.name === 'home') renderHome();
  });
}

async function install() {
  const prompt = state.installPrompt;
  if (!prompt) return;
  prompt.prompt();
  await prompt.userChoice.catch(() => null);
  state.installPrompt = null;
  if (state.route.name === 'home') renderHome();
}

/**
 * Keep html's scroll-padding-top at the sticky header's real height (§16 Focus, WCAG
 * 2.4.11). The Home top line, a banner and the update bar each make it taller, and with
 * a fixed value keyboard focus moving up landed underneath it.
 */
function trackHeaderHeight() {
  const chrome = $('#chrome');
  const set = () => (document.documentElement.style.scrollPaddingTop = `${Math.ceil(chrome.getBoundingClientRect().height) + 8}px`);
  if (typeof ResizeObserver === 'function') new ResizeObserver(set).observe(chrome);
  set();
}

// ---------------------------------------------------------------------------------
// Start

async function start() {
  applyStrings();
  trackHeaderHeight();
  $('#sync-btn').addEventListener('click', () => syncNow());
  $('#banner-action').addEventListener('click', () => bannerAction?.());
  $('#update-btn').addEventListener('click', applyUpdate);
  $('#signout').addEventListener('click', () => signOut());
  $('#camera').addEventListener('change', onCameraChange);
  window.addEventListener('hashchange', () => route());
  window.addEventListener('online', () => {
    renderBanner();
    autoSync('online', { ignoreBackoff: true });
  });
  window.addEventListener('offline', renderBanner);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') autoSync('visible');
    // The camera app, a call or the home button can end the page without warning.
    else flushDraft();
  });
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(drawMap, 150);
  });
  listenToSync();
  listenForInstall();
  registerServiceWorker();
  await meta.set('appVersion', APP_VERSION);

  await load();
  let firstSignIn = false;
  if (!state.user) {
    // Nobody on this phone yet (or they signed out): the first sign-in needs a
    // connection (§10.10). A sign-out that couldn't reach the server finishes first.
    if (await meta.get('pendingLogout')) await runSync({ trigger: 'open', ignoreBackoff: true });
    const user = await serverSession();
    if (user === 'offline') return showGate((await meta.get('pendingLogout')) ? 'signedOut' : 'offline');
    if (!user) return location.replace(LOGIN_URL);
    if (!canUseField(user.roles)) return showGate('forbidden');
    await adoptUser(user);
    firstSignIn = true;
    await load();
  } else {
    const checked = await confirmCachedUser();
    if (checked === 'forbidden') return showGate('forbidden');
    firstSignIn = checked === 'switched';
  }
  await protectQueue({ firstSignIn });
  await checkStorage();
  await route({ focus: false });
  document.documentElement.dataset.fieldReady = '1';
  startTimers();
  // The app opened: a chance to sync (§10.7 rule 1). It also pulls the first bootstrap.
  autoSync('open', { ignoreBackoff: true });
}

start();
