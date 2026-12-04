// What the field app shows, read from the phone (IndexedDB) and nothing else: every
// screen draws from `state`, and `load()` refreshes it after any change (a save, a sync
// event). The screens never wait for the network (brief §1: offline-first).
//
// `hooks` is filled by app.js (navigation, redraw, sync), so the screen modules can
// call back into the shell without importing it.

// Who calls it: app.js (load after start-up and every sync event, wipeStalePlaces at
// start), every screen module (state, hooks, projectById, entryById, settings, me...),
// screens-forms.js (indicatorsFor, metricDef, load after a Send).
// What it reads: IndexedDB meta (user, authState, bootstrap, wifiOnly, lastSyncAt,
// lastSyncedAt, nextRetryAt, lastHelpPhone, mineOpen, placesWiped), projects, entries,
// history, drafts and the signed-in person's outboxes. Only wipeStalePlaces writes.
// Derived lists (derive()): `entries`, the server's list merged with what is still on
// the phone (entries.js), `covered`, the check-ins this phone already answered but the
// server does not know yet, and `todo`, the To do rows (todo.js). Both are recomputed
// on every load, so a post saved offline clears its To do row at once.
import { S, tx, getAll, meta } from './idb.js';
// Page only: the worker's graph stays sw.js → sync.js → idb.js, version.js, as 2.1 had
// it. (An update whose sw.js was unchanged byte for byte and only version.js differed
// failed to start the new worker while sync.js imported places.js; a real 2.1.0 phone,
// whose sw.js differs, updated fine either way. sw.js now names the version, field
// decision 10.)
import { placesExpired, hasPlace, withoutPlace, withoutMapKey, hasGps, withoutGps } from './places.js';
import { outboxFor, queueSummary } from './sync.js';
import { mergeEntries, initialsOf } from './entries.js';
import { localCoverage, todoItems, UPCOMING_DAYS } from './todo.js';
import { indicatorsOf } from './form-rules.js';
import { todayISO } from './ui.js';

export const DEFAULT_SETTINGS = Object.freeze({ photoMaxPx: 1600, photoQuality: 0.7, wifiOnlyDefault: false, upcomingDays: 14, mapTiles: null });

/** What the screens read before the first download (and after a sign-out clears it). */
const emptyBoot = () => ({ settings: { ...DEFAULT_SETTINGS }, metricDefinitions: [], entryTypeDefaults: {}, user: {}, hasEntries: false });

// The one in-memory copy every screen draws from. `route`, `search`, `swWaiting`,
// `installPrompt`, `gps` and `sync` live only here; the rest is reloaded from IndexedDB.
export const state = {
  user: null,
  authState: 'ok',
  boot: emptyBoot(),
  projects: [],
  serverEntries: [],
  history: [],
  drafts: [],
  /** The signed-in person's Contact us draft (drafts store, form 'help'), or null. */
  helpDraft: null,
  outbox: { reports: [], photos: [], help: [] },
  summary: { posts: 0, photos: 0, help: 0, items: 0, held: 0, heldBytes: 0, errors: 0 },
  entries: [],
  todo: [],
  covered: new Set(),
  wifiOnly: false,
  lastSyncAt: null,
  lastSyncedAt: 0,
  nextRetryAt: 0,
  lastHelpPhone: null,
  sync: { running: false, photo: 0, total: 0, doneAt: 0 },
  route: { name: null },
  swWaiting: null,
  reloadOnControllerChange: false,
  installPrompt: null,
  storage: 'ok',
  gps: { status: 'idle' },
  search: '',
  /** Your entries: which of the three groups are open (meta mineOpen; all on first use). */
  mineOpen: { fix: true, waiting: true, approved: true },
  /** When a 30-day wipe took the exact places off this phone (wipeStalePlaces, below). */
  placesWiped: null,
};

/** Callbacks app.js provides: go(hash), back(), render(), reload(), syncNow(), signOut(). */
export const hooks = {};

// Ids are compared as strings: route ids come from the address bar, record ids are
// numbers (projects, server entries) or UUID strings (posts made on the phone).
export const projectById = (id) => state.projects.find((p) => String(p.id) === String(id)) ?? null;
export const entryById = (id) => state.entries.find((e) => String(e.id) === String(id)) ?? null;
export const metricDef = (id) => state.boot.metricDefinitions.find((m) => String(m.id) === String(id)) ?? null;
export const settings = () => state.boot.settings;
/** The day the screens count from: the phone's calendar (visit dates are local days). */
export const today = () => todayISO();

/** The signed-in person as the screens show them: name, email, initials. */
// The name falls back from the cached user to the bootstrap's account to the first name,
// so the Menu never shows an empty name.
export function me() {
  const u = state.user ?? {};
  const name = u.displayName || state.boot.user?.displayName || u.firstName || '';
  return { id: u.id, name, email: u.email ?? state.boot.user?.email ?? '', phone: state.boot.user?.phone ?? null, initials: state.boot.user?.initials || initialsOf(name) };
}

/** A project's Entry questions (the admin's indicators for it). */
export const indicatorsFor = (p) => indicatorsOf(p, state.boot.metricDefinitions, state.boot.entryTypeDefaults);

function labelOf(id) {
  const d = metricDef(id);
  return { label: d?.label ?? d?.key ?? '', unit: d?.unit ?? null };
}

/** Recompute what is derived from the stored data (entries, To do). */
// To do looks 7 days ahead (todo.js UPCOMING_DAYS, field app 2.2.4, DECISIONS §162;
// 14 before). The bootstrap's settings.upcomingDays (14) is the window of its
// `checkins` list, which still covers it, so it is not read here.
export function derive() {
  const mine = state.user?.id;
  state.entries = mergeEntries({
    server: state.boot.hasEntries ? state.serverEntries : [],
    reports: state.outbox.reports,
    photos: state.outbox.photos,
    history: state.history,
    user: { id: mine, displayName: me().name },
    labelOf,
  });
  const day = today();
  state.covered = localCoverage({ projects: state.projects, reports: state.outbox.reports, history: state.history, lastSyncAt: state.lastSyncAt, lastSyncedAt: state.lastSyncedAt, today: day });
  state.todo = todoItems({ projects: state.projects, entries: state.entries, today: day, covered: state.covered, upcomingDays: UPCOMING_DAYS });
}

// Read everything the screens need from IndexedDB into `state`. With nobody signed in
// it empties the lists, so no earlier person's projects remain in memory (§10.10).
// Drafts and history are filtered to the current person: the stores keep other people's
// records, which only they will ever see or send.
export async function load() {
  const m = await meta.getMany(['user', 'authState', 'bootstrap', 'wifiOnly', 'lastSyncAt', 'lastSyncedAt', 'nextRetryAt', 'lastHelpPhone', 'mineOpen', 'placesWiped']);
  state.user = m.user ?? null;
  state.authState = m.authState ?? 'ok';
  // No stored bootstrap (signed out, a session the server ended): forget the one in
  // memory too, with its map tile address and key.
  if (m.bootstrap) state.boot = { ...state.boot, ...m.bootstrap, settings: { ...DEFAULT_SETTINGS, ...m.bootstrap.settings }, user: m.bootstrap.user ?? {} };
  else state.boot = emptyBoot();
  state.wifiOnly = m.wifiOnly === true;
  state.lastSyncAt = m.lastSyncAt ?? null;
  state.lastSyncedAt = m.lastSyncedAt ?? 0;
  state.nextRetryAt = m.nextRetryAt ?? 0;
  state.lastHelpPhone = m.lastHelpPhone ?? null;
  state.placesWiped = m.placesWiped ?? null;
  if (m.mineOpen && typeof m.mineOpen === 'object') state.mineOpen = { ...state.mineOpen, ...m.mineOpen };
  if (!state.user) {
    Object.assign(state, { projects: [], serverEntries: [], history: [], drafts: [], helpDraft: null, outbox: { reports: [], photos: [], help: [] }, entries: [], todo: [] });
    state.summary = await queueSummary(null);
    return;
  }
  const [projects, serverEntries, history, drafts, outbox, summary] = await Promise.all([
    getAll(S.projects),
    getAll(S.entries),
    getAll(S.history),
    getAll(S.drafts),
    outboxFor(state.user.id),
    queueSummary(state.user.id),
  ]);
  // Server order: alphabetical (services/sync.js getBootstrap).
  state.projects = projects.sort((a, b) => String(a.name).localeCompare(String(b.name)) || a.id - b.id);
  state.serverEntries = serverEntries;
  state.history = history.filter((x) => x.userId === state.user.id);
  // The Contact us draft (screens-menu.js) shares the store but is not a post's draft.
  const own = drafts.filter((d) => d.userId === state.user.id);
  state.drafts = own.filter((d) => d.form !== 'help');
  state.helpDraft = own.find((d) => d.form === 'help') ?? null;
  state.outbox = outbox;
  state.summary = summary;
  derive();
}

/**
 * A phone that has not synced for 30 days (places.js): the projects' exact points and
 * addresses and the satellite map key leave IndexedDB on the next open; the outboxes,
 * drafts and everything else stay, and meta placesWiped makes the Projects home say so
 * in one line until the next download brings them back (applyBootstrap).
 * @param {number} [now] ms
 * @returns {Promise<boolean>} true when something was wiped
 */
export async function wipeStalePlaces(now = Date.now()) {
  const m = await meta.getMany(['lastSyncedAt', 'lastSyncAt', 'bootstrap']);
  if (!placesExpired(m, now)) return false;
  let wiped = false;
  await tx([S.projects, S.meta, S.history], 'readwrite', (s) => {
    const all = s[S.projects].getAll();
    all.onsuccess = () => {
      for (const p of all.result) {
        if (!hasPlace(p)) continue;
        s[S.projects].put(withoutPlace(p));
        wiped = true;
      }
    };
    if (m.bootstrap?.settings?.mapTiles) {
      s[S.meta].put(withoutMapKey(m.bootstrap), 'bootstrap');
      wiped = true;
    }
    // Sent posts keep no exact position either (the outboxes are left as they are: what
    // waits must be sent unchanged).
    const sent = s[S.history].getAll();
    sent.onsuccess = () => {
      for (const h of sent.result) if (hasGps(h)) s[S.history].put(withoutGps(h));
    };
    // The next download is a full one (no "nothing changed" on a stale ETag), so the
    // places come back with it.
    s[S.meta].delete('bootstrapEtag');
  });
  if (wiped) await meta.set('placesWiped', now);
  return wiped;
}
