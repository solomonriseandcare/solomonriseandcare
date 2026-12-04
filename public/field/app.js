// The field app (brief §1; field-app-prototype.html): the shell around the screens.
// Projects home, a project, its map, one entry, the Entry and Story forms and Fix, To
// do, Your entries, Settings and Contact us, all drawn from IndexedDB so the
// app opens and saves with no signal at all. The server is only ever reached through
// sync.js, in the background; nothing on these screens waits for the network.
//
// This file: start-up and sign-in checks, the hash router, the top bar (logo or Back,
// title, Sync, Menu with its dot), the banner, the update prompt, sync triggers, the
// service worker, and sign-out. The screens live in screens-*.js.

// Loaded by index.html (<script type="module" src="/field/app.js">), served at /field/
// by the server and, after the first visit, from the service worker's shell cache, so it
// starts in airplane mode. No inline script anywhere (CSP): every listener is attached
// here or in the screens.
//
// Start-up, in order (start() at the bottom):
//   1. earlyPrefs: text size, contrast and language from localStorage, before any paint.
//   2. the static words in index.html (applyStrings), the listeners, the service worker.
//   3. load(): the phone's own data (state.js). Nobody on the phone yet: ask the server
//      who is signed in (the first sign-in needs signal, §10.10). Someone cached: ask the
//      server again when there is signal, and drop their data if the session ended.
//   4. one-off draft conversions, the 30-day wipe of exact places, preferences, storage
//      checks, then the first screen and a first sync.
// Routes are hashes so the app stays one page and works offline:
//   #projects (home), #p/:id, #p/:id/map, #p/:id/entry[/c/:checkinId|/unlinked],
//   #p/:id/story[...], #e/:id (one entry), #e/:id/fix, #todo, #mine, #settings, #contact.
// Server routes it calls itself: GET /api/auth/session and POST /logout (sign-out).
// Everything else goes through sync.js.
import { meta } from './idb.js';
import { CHANNEL_NAME, runSync, adoptUser, clearCachedData, forgetEndedSession, canUseField, canTellWifi, onWifi, syncRunning, registerBackgroundSync } from './sync.js';
import { t } from './strings.js';
import { h, fill, $, toast, ask, formatSize, waitText } from './ui.js';
import { APP_VERSION } from './version.js';
import { state, hooks, load, projectById, entryById, wipeStalePlaces } from './state.js';
import { earlyPrefs, loadPrefs, prefs } from './prefs.js';
import { renderProjects, renderProject, renderMap, renderDetail, destroyMaps } from './screens-projects.js';
import { renderForm, openAddSheet, flushDraft, formOpen, closeForm, migrateOldDrafts, convertPhotosDraftsOnce, onPhotoFiles, checkStorage } from './screens-forms.js';
import { fixFormOf } from './form-rules.js';
import { detailTitleKey } from './entries.js';
import { entryHashFor } from './todo.js';
import { drawMenu, openMenu, renderTodo, renderMine, renderSettings, renderContact, menuNeedsYou, flushContact } from './screens-menu.js';

// The site's sign-in page, which sends the person back to /field/ afterwards.
const LOGIN_URL = '/login?next=%2Ffield%2F';
const TIMER_MS = 2 * 60 * 1000; // §10.7 rule 1: every 2 minutes while something waits
// Field app 2.2.0: no Photos screen (call 23); an old #p/:id/photos address opens Entry.
const SCREENS = ['projects', 'project', 'map', 'entry', 'story', 'detail', 'todo', 'mine', 'settings', 'contact', 'gate'];

// Text size, contrast and language before anything is drawn, so nothing flashes.
earlyPrefs();

// ---------------------------------------------------------------------------------
// Words in index.html (data-t attributes)

// Fill the words index.html marks with data-t (text), data-t-aria (aria-label),
// data-t-alt and data-t-placeholder, in the current language. Called at start and after
// a language change (Settings, or the account's language arriving with a sync).
function applyStrings() {
  document.title = t('app.name');
  for (const el of document.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  for (const el of document.querySelectorAll('[data-t-aria]')) el.setAttribute('aria-label', t(el.dataset.tAria));
  for (const el of document.querySelectorAll('[data-t-alt]')) el.setAttribute('alt', t(el.dataset.tAlt));
  for (const el of document.querySelectorAll('[data-t-placeholder]')) el.setAttribute('placeholder', t(el.dataset.tPlaceholder));
}

// ---------------------------------------------------------------------------------
// Routes (hash): see parseRoute

// Turn the address hash into a route object {name, projectId?, entryId?, fixId?, form?,
// checkinId?, unlinked?}. Anything unknown is the Projects home, so an old or mistyped
// link never shows a blank screen. A Fix route looks its entry up to pick the form.
function parseRoute(hash = location.hash) {
  const s = decodeURIComponent(hash.replace(/^#\/?/, ''));
  let m;
  if ((m = /^p\/([^/]+)$/.exec(s))) return { name: 'project', projectId: m[1] };
  // The map route is #p/:id/map (orchestrator amendment I5); #project/:id/map, which
  // location.js linked to during development, still opens it.
  if ((m = /^(?:p|project)\/([^/]+)\/map$/.exec(s))) return { name: 'map', projectId: m[1] };
  // A form, and the check-in it answers when opened from To do, "Due now" or "Next"
  // (#p/:id/entry/c/:checkinId), or "unlinked" once its × took the check-in off
  // (#p/:id/entry/unlinked, todo.js unlinkedHref). An old Photos address is read as
  // Entry's (route() also puts the Entry address in the bar).
  if ((m = /^p\/([^/]+)\/(entry|photos|story)(?:\/c\/([^/]+)|\/(unlinked))?$/.exec(s))) {
    const form = m[2] === 'story' ? 'story' : 'entry';
    return { name: form, form, projectId: m[1], checkinId: m[3] ?? null, unlinked: Boolean(m[4]) };
  }
  if ((m = /^e\/([^/]+)\/fix$/.exec(s))) {
    const e = entryById(m[1]);
    // A Fix of an old Photos entry opens the Entry form.
    return { name: fixFormOf(e?.entryType), fixId: m[1], projectId: e?.projectId ?? null };
  }
  if ((m = /^e\/([^/]+)$/.exec(s))) return { name: 'detail', entryId: m[1] };
  if (['todo', 'mine', 'settings', 'contact'].includes(s)) return { name: s };
  return { name: 'projects' };
}

/** Where Back goes when the app did not open the current screen itself (a reload, a link). */
function parentOf(r) {
  if (r.name === 'project' || ['todo', 'mine', 'settings', 'contact'].includes(r.name)) return '#projects';
  if (r.fixId) return `#e/${r.fixId}`;
  if (r.name === 'detail') {
    const e = entryById(r.entryId);
    return e ? `#p/${e.projectId}` : '#projects';
  }
  if (r.projectId) return `#p/${r.projectId}`;
  return '#projects';
}

// The words in the top bar for a route. A project's own name for a project screen.
function titleOf(r) {
  if (r.name === 'projects') return t('title.projects');
  if (r.name === 'project') return projectById(r.projectId)?.name ?? t('title.projects');
  if (r.name === 'map') return t('title.map');
  if (r.fixId) return t('title.fix');
  if (r.name === 'entry' || r.name === 'story') return t(`title.${r.name}`);
  // One entry: titled with its kind ("Story", "Photos"), not always "Entry" (R46).
  if (r.name === 'detail') return t(detailTitleKey(entryById(r.entryId)));
  if (r.name === 'gate') return t('app.name');
  return t(`nav.${r.name}`);
}

/** In-app navigation: one history entry per screen, so the phone's own Back agrees. */
function go(hash) {
  if (hash === location.hash || (hash === '#projects' && !location.hash)) return route({ force: true });
  history.pushState({ inApp: true }, '', hash);
  return route();
}

// The top bar's Back. With an in-app history entry it is the phone's own Back; after a
// reload or a link from outside, it replaces the address with the screen's parent so
// Back never leaves the app.
function back() {
  if (history.state?.inApp) history.back();
  else location.replace(parentOf(state.route));
}

// Where each screen was scrolled to, by hash, so Back returns to the same place.
// `routing` chains route changes: a second hashchange waits for the first screen to be
// drawn instead of drawing two screens over each other.
const scrollMemo = new Map();
let routing = Promise.resolve();
function route(opts) {
  routing = routing.then(() => doRoute(opts)).catch((err) => console.error('srca-field route', err));
  return routing;
}

// Draw the screen the address names. Order matters: the open draft is written first
// (flushDraft, and flushContact for Contact us), dialogs close, the open form lets go
// of its photo target, maps stop, and only then is the next screen drawn. Focus moves
// to the title (WCAG 2.4.3) so a screen reader starts at the new screen's heading.
async function doRoute({ focus = true, force = false } = {}) {
  if (!state.user || state.route.name === 'gate') return;
  // The old Photos form's address (a link, or the screen open when 2.2.0 arrived): the
  // Entry form's address takes its place in history, linked to the same check-in.
  const entryHash = entryHashFor(location.hash);
  if (entryHash) history.replaceState(history.state, '', entryHash);
  const prev = state.route;
  // history.back() fires both popstate and hashchange: the second one finds the screen
  // already drawn.
  if (!force && prev.name && prev.hash === (location.hash || '#projects')) return;
  await flushDraft();
  await flushContact();
  if (prev.name) scrollMemo.set(prev.hash, window.scrollY);
  const next = { ...parseRoute(), hash: location.hash || '#projects' };
  for (const id of ['menu', 'add-sheet', 'photo-viewer']) if ($(`#${id}`).open) $(`#${id}`).close();
  closeForm();
  destroyMaps();
  // Forms and Contact us share element ids (form-problems, add-photo…): only the one
  // on screen may hold its fields.
  for (const id of ['entry', 'story', 'contact']) if (id !== next.name) fill($(`#screen-${id}`));
  state.route = next;
  drawn.key = null;
  await drawScreen();
  renderChrome();
  if (focus && prev.name) {
    window.scrollTo(0, scrollMemo.get(next.hash) ?? 0);
    $('#title').focus({ preventScroll: true });
  }
}

// ---------------------------------------------------------------------------------
// Screens

/** A fingerprint of what a list or detail screen shows: sync bursts redraw only on change. */
function screenKey() {
  return JSON.stringify([
    state.route.hash,
    prefs().language,
    // laterCheckins and the covered set: a project's Check-ins list (field app 2.2.4, §162).
    state.projects.map((p) => [p.id, p.name, p.area, p.coverThumbUrl, Boolean(p.coverThumb), p.checkins, p.laterCheckins, p.photoIds, p.exactLat, p.exactLon, p.address]),
    [...state.covered].sort(),
    state.entries.map((e) => [e.id, e.status, e.version, e.photoIds?.length, e.localPhotos?.length, e.reviewComment]),
    state.todo,
    state.placesWiped,
    state.boot.settings.mapTiles,
  ]);
}
const drawn = { key: null };

// Show one <section> of index.html and draw into it. fromSync: a redraw caused by a sync
// or outbox event rather than by the person, which must never wipe what they are typing
// and is skipped when nothing the screen shows has changed (screenKey).
async function drawScreen({ fromSync = false } = {}) {
  const r = state.route;
  for (const id of SCREENS) $(`#screen-${id}`).hidden = id !== (r.name === 'gate' ? 'gate' : r.name);
  $('#opening').hidden = true;
  if (r.name === 'gate') return;
  const el = $(`#screen-${r.name}`);
  if (fromSync) {
    // Never redraw under the person's fingers: forms, Settings and Contact us keep what
    // is typed; a list redraws only when what it shows changed.
    if (['entry', 'story', 'settings', 'contact'].includes(r.name)) return;
    const active = document.activeElement;
    if (active && el.contains(active) && active.matches('input, textarea')) return;
    const key = screenKey();
    if (key === drawn.key) return;
    destroyMaps();
  }
  drawn.key = screenKey();
  if (r.name === 'projects') renderProjects(el);
  else if (r.name === 'project') renderProject(el, r.projectId);
  else if (r.name === 'map') renderMap(el, r.projectId);
  else if (r.name === 'detail') renderDetail(el, r.entryId);
  else if (r.name === 'todo') renderTodo(el);
  else if (r.name === 'mine') renderMine(el);
  else if (r.name === 'settings') renderSettings(el);
  else if (r.name === 'contact') renderContact(el);
  else {
    // A form reads its draft from IndexedDB first: never show the last form's fields
    // (a Fix and a new Entry share the section) while it loads.
    fill(el);
    await renderForm(el, r);
  }
}

// ---------------------------------------------------------------------------------
// Top bar, banner, update prompt

// The Sync button's state (data-state, field.css colours and the spinner):
// sending, error (something refused), offline (waiting with no way to send), waiting,
// sent (nothing left).
function syncState() {
  const s = state.summary;
  if (state.sync.running) return 'sending';
  if (s.errors) return 'error';
  if (s.items && (!navigator.onLine || state.nextRetryAt > Date.now() || state.authState !== 'ok')) return 'offline';
  if (s.items) return 'waiting';
  return 'sent';
}

// The top bar: logo on Projects, Back elsewhere, the screen title, the Sync button with
// its badge (the number of posts and Contact us messages still on the phone) and its
// screen-reader words, and the Menu's dot when something needs the worker.
function renderTopbar() {
  const r = state.route;
  const home = r.name === 'projects';
  $('#topbar').hidden = !state.user || r.name === 'gate';
  $('#logo').hidden = !home;
  $('#back').hidden = home;
  $('#title').textContent = titleOf(r);
  const n = state.summary.items;
  const st = syncState();
  const btn = $('#sync-btn');
  btn.dataset.state = st;
  btn.classList.toggle('is-spinning', st === 'sending');
  const badge = $('#badge');
  badge.textContent = String(n);
  badge.hidden = n === 0;
  badge.dataset.count = String(n);
  const words = {
    sending: t('sync.sending'),
    sent: t('sync.allSent'),
    waiting: t('sync.waiting', { count: n }),
    offline: t('sync.offline'),
    error: t('sync.errors', { count: state.summary.errors }),
  }[st];
  const text = `${t('sync.label')}: ${words}`;
  if ($('#sync-text').textContent !== text) $('#sync-text').textContent = text;
  $('#menu-dot').hidden = !menuNeedsYou();
}

// The one line under the top bar, most important first: signed out, no field access,
// phone storage full, offline, photos held for Wi-Fi, waiting for the next retry,
// refused items, storage low. Null hides the banner.
function bannerState() {
  const s = state.summary;
  if (!state.user) return null;
  if (state.authState === 'signed_out') return { kind: 'signed-out', text: t('banner.signedOut'), link: { href: LOGIN_URL, text: t('banner.signIn') } };
  if (state.authState === 'forbidden') return { kind: 'forbidden', text: t('banner.forbidden') };
  if (state.storage === 'full') return { kind: 'storage-full', text: t('banner.storageFull') };
  if (!navigator.onLine) return { kind: 'offline', text: t('banner.offline') };
  if (state.sync.running) return null;
  if (s.held) return { kind: 'wifi', text: t('banner.wifi', { count: s.held }), action: t('banner.sendNow'), onAction: () => syncNow() };
  if (s.items && state.nextRetryAt > Date.now()) return { kind: 'retrying', text: t('banner.retrying', { wait: waitText(state.nextRetryAt) }), action: t('banner.syncNow'), onAction: () => syncNow() };
  if (s.errors) return { kind: 'error', text: t('banner.errors', { count: s.errors }), link: { href: '#contact', text: t('banner.contact') } };
  if (state.storage === 'low') return { kind: 'storage-low', text: t('banner.storageLow') };
  return null;
}

let bannerAction = null;
// #banner is an aria-live region; its text is only replaced when the words change.
function renderBanner() {
  const b = bannerState();
  const el = $('#banner');
  el.classList.toggle('is-empty', !b);
  el.dataset.state = b?.kind ?? 'none';
  const text = $('#banner-text');
  const want = b ? `${b.text}${b.link ? ` ${b.link.text}` : ''}` : '';
  // Only touch the words when they change: rewriting a live region re-announces it.
  if (text.textContent !== want) fill(text, b ? [b.text, b.link ? [' ', h('a', { href: b.link.href, text: b.link.text })] : null] : null);
  const btn = $('#banner-action');
  btn.hidden = !b?.action;
  btn.textContent = b?.action ?? '';
  bannerAction = b?.onAction ?? null;
}

function renderUpdate() {
  // §10.11: never offer to reload while posts are being sent.
  $('#update').hidden = !state.swWaiting || state.sync.running;
}

function renderChrome() {
  renderTopbar();
  renderBanner();
  renderUpdate();
  if ($('#menu').open) drawMenu();
}

async function render() {
  await drawScreen();
  renderChrome();
}

let reloadTimer = null;
/** Reload from IndexedDB and redraw, coalescing bursts of sync events into one redraw. */
function reload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(async () => {
    const before = state.user?.id;
    await load();
    if (!state.user) {
      if (state.route.name && state.route.name !== 'gate') showGate(state.authState === 'forbidden' ? 'forbidden' : 'signedOut');
      return;
    }
    if (before !== state.user.id) {
      await loadPrefs();
      applyStrings();
      return route({ focus: false, force: true });
    }
    await drawScreen({ fromSync: true });
    renderChrome();
  }, 80);
}

// ---------------------------------------------------------------------------------
// Gate: not signed in on this phone

// The gate screen (no account on this phone, or no field access). kind: 'offline' (the
// first sign-in needs a connection), 'forbidden' (signed in without the field role), or
// 'signedOut'. Called from start(), reload() and signOut().
function showGate(kind) {
  state.route = { name: 'gate', hash: '' };
  // Nobody is signed in on this phone now: take down the screens that showed the
  // account's projects (their maps, exact points and addresses), not only hide them.
  destroyMaps();
  for (const id of ['projects', 'project', 'map', 'detail', 'todo', 'mine']) fill($(`#screen-${id}`));
  drawn.key = null;
  const message = { offline: t('gate.offlineFirst'), forbidden: t('gate.forbidden'), signedOut: t('gate.signedOut') }[kind];
  const action =
    kind === 'forbidden'
      ? h('button', { type: 'button', class: 'btn btn--ghost', on: { click: () => signOut() }, text: t('gate.signOut') })
      : h('a', { class: 'btn', href: LOGIN_URL, data: { testid: 'gate-sign-in' }, text: t('gate.signIn') });
  fill($('#screen-gate'), h('img', { class: 'gate__logo', src: '/field/icons/icon.svg', width: 72, height: 72, alt: '' }), h('h1', { class: 'gate__title', tabindex: '-1', text: t('app.name') }), h('p', { class: 'gate__text', data: { testid: 'gate-message' }, text: message }), action);
  for (const id of SCREENS) $(`#screen-${id}`).hidden = id !== 'gate';
  $('#opening').hidden = true;
  renderChrome();
}

// ---------------------------------------------------------------------------------
// Signing in and out (§10.10)

// Menu > Sign out (§10.10). Asks first when posts are still waiting (they stay on the
// phone and send after the same person signs in again). Ends the server session with
// POST /logout when there is signal; without it, meta pendingLogout makes the next sync
// finish the job. Either way the account's cached projects, exact places, entries and
// the map key leave the phone now (sync.js clearCachedData); outboxes and drafts stay.
async function signOut() {
  const waiting = state.summary.items;
  if ($('#menu').open) $('#menu').close();
  if (waiting) {
    const ok = await ask({ title: t('signout.title'), message: t('signout.waiting', { count: waiting }), yes: t('signout.confirm'), no: t('signout.cancel'), testid: 'signout-confirm', danger: true });
    if (!ok) return;
  }
  await flushDraft();
  await flushContact();
  let ended = false;
  try {
    const res = await fetchSoon('/api/auth/session');
    const body = await res.json();
    if (!body.user) ended = true;
    else {
      // /logout is a normal CSRF-protected form route, not a queued field API.
      const out = await fetchSoon('/logout', { method: 'POST', headers: { 'X-SRCA-Client': 'field', 'X-CSRF-Token': body.csrfToken, 'Content-Type': 'application/json' }, body: '{}' });
      ended = out.ok;
    }
  } catch {
    ended = false;
  }
  // Offline: the next sync ends the server session first; otherwise the still-valid
  // cookie would sign this person straight back in. That run comes as soon as there is
  // signal (autoSync on `online` and on coming back to the app), or from Background Sync
  // while the app is closed (final sweep FP-5), not only the next time the app opens.
  // The flag names who signed out (state.user is still set here), so the run that
  // finishes it never ends the session of someone who signed in since (sync.js
  // finishPendingLogout).
  if (!ended) {
    await meta.set('pendingLogout', { userId: state.user?.id ?? null });
    registerBackgroundSync();
  }
  await clearCachedData();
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

const OPEN_CHECK_MS = 5000;

/**
 * §10.10: another person signing in on this phone never sees someone else's work.
 * Whenever there is any connection, the server is asked who is signed in before
 * anything is drawn; with none (or no answer from SRCA), the app opens on the cached
 * profile. When SRCA answers that the session has ended (deactivated, "Sign out all
 * devices", a reset, the session limits) or that this account can no longer use the
 * field app, the cached projects, exact points, addresses and tile key are dropped
 * before anything is drawn; the outboxes stay (sync.js forgetEndedSession).
 * @returns {Promise<'same'|'switched'|'signed_out'|'forbidden'|'unconfirmed'>}
 */
async function confirmCachedUser() {
  if (!navigator.onLine) return 'unconfirmed';
  const who = await serverSession(OPEN_CHECK_MS);
  if (who === 'offline') return 'unconfirmed';
  if (who === null) {
    await forgetEndedSession('signed_out');
    await load();
    return 'signed_out';
  }
  const same = who.id === state.user.id;
  if (!canUseField(who.roles)) {
    // The same person whose field role was removed, or someone else without it.
    await forgetEndedSession('forbidden');
    await load();
    return 'forbidden';
  }
  await adoptUser(who);
  await load();
  return same ? 'same' : 'switched';
}

/** §10.9: ask for storage the browser won't clear under pressure. */
async function protectQueue() {
  if (!navigator.storage?.persist) return;
  const already = await navigator.storage.persisted?.();
  const granted = already || (await navigator.storage.persist().catch(() => false));
  await meta.set('persistGranted', granted);
}

// ---------------------------------------------------------------------------------
// Sync triggers (§10.7 rule 1)

// The Sync button and the banner's buttons. With photos held for Wi-Fi on mobile data it
// asks "Send N photos using mobile data?" first (only where the phone can tell Wi-Fi
// apart, sync.js canTellWifi). It ignores the backoff wait.
async function syncNow() {
  const s = state.summary;
  let allowMobileData = false;
  if (s.held && state.wifiOnly && canTellWifi() && !onWifi()) {
    allowMobileData = await ask({ title: t('wifi.title'), message: t('wifi.question', { count: s.held, size: formatSize(s.heldBytes) }), yes: t('wifi.yes'), no: t('wifi.no'), testid: 'wifi-confirm' });
  }
  const result = await runSync({ trigger: 'sync-now', allowMobileData, ignoreBackoff: true });
  if (result.status === 'busy') renderChrome();
}

// A sync the app starts by itself (open, online, visible, timers, prefs). Nothing when
// the browser says it is offline. With nobody signed in it only finishes an offline
// sign-out.
function autoSync(trigger, opts = {}) {
  if (!navigator.onLine) return;
  if (!state.user) {
    finishSignOut();
    return;
  }
  runSync({ trigger, ...opts });
}

/**
 * A sign-out made with no signal (pendingLogout) ends the server session at the first
 * chance, signed in or not: the run does only that (sync.js syncOnce), so a handed-over
 * phone's cookie stops working when signal comes back, not when the app next opens.
 */
async function finishSignOut() {
  if (await meta.get('pendingLogout')) runSync({ trigger: 'sign-out', ignoreBackoff: true });
}

// Messages from sync.js runs in this page or in the service worker (BroadcastChannel).
// Without BroadcastChannel (very old browsers) the page still redraws after its own
// actions and timers.
function listenToSync() {
  if (typeof BroadcastChannel !== 'function') return;
  const ch = new BroadcastChannel(CHANNEL_NAME);
  ch.onmessage = (e) => {
    const msg = e.data ?? {};
    if (msg.type === 'sync-start') {
      state.sync = { ...state.sync, running: true };
      renderChrome();
    } else if (msg.type === 'sync-end') {
      state.sync = { ...state.sync, running: false, doneAt: msg.ok ? Date.now() : 0 };
      reload();
    } else if (msg.type === 'help-sent') {
      toast(t(msg.pictureSkipped ? 'contact.sentNoPicture' : 'contact.sent'));
    } else if (['outbox-changed', 'data-changed', 'user-changed'].includes(msg.type)) {
      if (msg.type === 'data-changed') loadPrefs().then(() => applyStrings());
      reload();
    }
  };
}

// §10.7 rule 1: a run every 2 minutes while something waits, and a 5-second check that
// starts the retry once its backoff time has passed and keeps the banner's minutes
// current.
function startTimers() {
  setInterval(() => {
    if (state.summary.items) autoSync('timer');
  }, TIMER_MS);
  setInterval(() => {
    if (state.summary.items && state.nextRetryAt && Date.now() >= state.nextRetryAt && !state.sync.running) autoSync('retry');
    renderBanner();
  }, 5000);
}

// ---------------------------------------------------------------------------------
// Service worker, install and updates (§10.11)

// Registers /field/sw.js as a module worker with scope /field/. updateViaCache 'none'
// makes the browser check sw.js and its imports against the server, not its HTTP cache.
// A new version that finished installing while a page is controlled shows "Update ready"
// (state.swWaiting); the browser checks for one whenever the app comes back to the front.
// data-sw-ready on <html> is for the end-to-end tests.
async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register('/field/sw.js', { scope: '/field/', type: 'module', updateViaCache: 'none' });
    const waiting = (w) => {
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

// "Update ready" tapped: tell the waiting worker to take over; the controllerchange
// listener above then reloads the page. Refused while a sync holds the lock (§10.11).
async function applyUpdate() {
  if (!state.swWaiting || (await syncRunning())) return renderUpdate();
  state.reloadOnControllerChange = true;
  state.swWaiting.postMessage({ type: 'skip-waiting' });
}

// Chrome's install prompt, saved for the Settings screen's Install button.
function listenForInstall() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.installPrompt = e;
    if (state.route.name === 'settings') drawScreen();
  });
  window.addEventListener('appinstalled', () => {
    state.installPrompt = null;
    if (state.route.name === 'settings') drawScreen();
  });
}

async function install() {
  const prompt = state.installPrompt;
  if (!prompt) return;
  prompt.prompt();
  await prompt.userChoice.catch(() => null);
  state.installPrompt = null;
  if (state.route.name === 'settings') drawScreen();
}

/** Keep scroll-padding-top at the sticky top bar's real height (WCAG 2.4.11). */
function trackHeaderHeight() {
  const bar = $('#chrome');
  const set = () => (document.documentElement.style.scrollPaddingTop = `${Math.ceil(bar.getBoundingClientRect().height) + 8}px`);
  if (typeof ResizeObserver === 'function') new ResizeObserver(set).observe(bar);
  set();
}

// ---------------------------------------------------------------------------------
// Start

// The callbacks the screen modules use (state.js hooks), so they never import app.js
// and there is no import cycle.
Object.assign(hooks, {
  go,
  back,
  render,
  reload,
  syncNow,
  signOut,
  install,
  applyStrings,
  openAddSheet,
  syncSoon: () => autoSync('prefs', { ignoreBackoff: true }),
  afterSend: (projectId) => (history.state?.inApp ? history.back() : location.replace(`#p/${projectId}`)),
  afterHelp: () => (history.state?.inApp ? history.back() : location.replace('#projects')),
});

// Listeners on index.html's fixed elements. Called once at start.
function wire() {
  $('#back').addEventListener('click', back);
  $('#sync-btn').addEventListener('click', () => syncNow());
  $('#menu-btn').addEventListener('click', () => openMenu());
  $('#banner-action').addEventListener('click', () => bannerAction?.());
  $('#update-btn').addEventListener('click', applyUpdate);
  // Take photo (the camera) and Choose photos (the library; one for a Story and Contact
  // us) all add to the open form (R44).
  $('#photo-camera').addEventListener('change', onPhotoFiles);
  $('#photo-input').addEventListener('change', onPhotoFiles);
  $('#photo-input-one').addEventListener('change', onPhotoFiles);
  // Backdrop taps close the menu and the sheets (a click on the <dialog> itself, not
  // its content, is a click outside the panel).
  for (const id of ['menu', 'add-sheet', 'photo-viewer']) {
    const d = $(`#${id}`);
    d.addEventListener('click', (e) => e.target === d && d.close());
  }
  // In-app links: one history entry per screen (D13), so Back and the phone's Back agree.
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[href^="#"]') : null;
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (a.getAttribute('href') === '#main') return;
    e.preventDefault();
    go(a.getAttribute('href'));
  });
  window.addEventListener('popstate', () => route());
  window.addEventListener('hashchange', () => route());
  window.addEventListener('online', () => {
    renderChrome();
    autoSync('online', { ignoreBackoff: true });
  });
  window.addEventListener('offline', renderChrome);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') autoSync('visible');
    else {
      flushDraft();
      flushContact();
    }
  });
}

// Boot (see the top of the file). data-field-ready on <html> tells the end-to-end tests
// the first screen is drawn.
async function start() {
  applyStrings();
  wire();
  trackHeaderHeight();
  listenToSync();
  listenForInstall();
  registerServiceWorker();
  await meta.set('appVersion', APP_VERSION);

  await load();
  if (!state.user) {
    // Nobody on this phone yet (or they signed out): the first sign-in needs a
    // connection (§10.10). A sign-out that couldn't reach the server finishes first.
    if (await meta.get('pendingLogout')) await runSync({ trigger: 'open', ignoreBackoff: true });
    const user = await serverSession();
    if (user === 'offline') return showGate((await meta.get('pendingLogout')) ? 'signedOut' : 'offline');
    if (!user) return location.replace(LOGIN_URL);
    if (!canUseField(user.roles)) return showGate('forbidden');
    await adoptUser(user);
    await load();
  } else {
    const checked = await confirmCachedUser();
    if (checked === 'forbidden') return showGate('forbidden');
    if (checked === 'signed_out') return showGate('signedOut');
  }
  await migrateOldDrafts();
  await convertPhotosDraftsOnce();
  // Not synced for 30 days: the exact places and the map key leave the phone (R46).
  if (await wipeStalePlaces()) await load();
  await loadPrefs();
  applyStrings();
  await protectQueue();
  await checkStorage();
  await route({ focus: false, force: true });
  document.documentElement.dataset.fieldReady = '1';
  startTimers();
  // The app opened: a chance to sync (§10.7 rule 1). It also pulls the first bootstrap.
  autoSync('open', { ignoreBackoff: true });
}

start();
