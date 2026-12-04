// The To do list, the Add entry sheet's "Due now" rows, the project's "Next:" line and
// the projects' "Due" / "Late" tags (brief §1.2, §1.5), from the admin's check-ins as
// the bootstrap sends them. A project may have several check-ins (Julian, 2026-12-02:
// "different types of check-ins that happen at different intervals or maybe a one-time
// check-in"), each with a name ("Monthly update", "Quarterly photos"), a type (Entry
// or Story; field app 2.2.0 reads an older Photos check-in as an Entry one that asks
// for photos) and how often it comes. To do shows up to two rows per check-in: its
// oldest late date (so a weekly check-in left for months is still one late row), and
// its next date due in the next 7 days, also while an earlier one is late (field app
// 2.2.4, DECISIONS §162, Julian 2026-12-04: "it should show stuff that is overdue and
// also stuff coming up in the next week"). Before 2.2.4 a late date hid the check-in's
// coming one, so a worker behind on a monthly update never saw it come due again, and
// the window was 14 days. A project's screen lists every open date (projectSchedule),
// the later ones too (the bootstrap's laterCheckins). Pure: no DOM, no IndexedDB, no
// strings, so `node --test` imports it.

// Who calls it: state.js derive() (localCoverage, todoItems), screens-projects.js
// (projectTag, projectRows, projectSchedule, checkinHref), screens-forms.js (the linking helpers),
// screens-menu.js (needsYou, checkinHref), app.js (entryHashFor).
//
// Where the check-ins come from: the admin's plan (services/checkins.js) as the
// bootstrap lists them per project: `checkins`, overdue, due, or upcoming within 14
// days, and (servers from 2.2.4 on) `laterCheckins`, the open ones after that, each with
// id, ruleName, form, dueDate, state, photosRequired, metricIds, schedule and every.
// "Late" is the server's state 'overdue' or a due date before the phone's today.
// How a post covers a check-in: linked (the form was opened from that check-in's row),
// or, with no link and no × (noAutoLink), the earliest open one of the same form at or
// before its visit date whose photos and required numbers it gives. The server applies
// the same rule (services/sync.js autoLinkCheckin); localCoverage mirrors it so To do
// clears on the phone at once, offline included, before the server has the post. In
// field app 2.2.4 such a post is an extra entry (nothing required on it), which still
// counts for a due check-in when it happens to give everything that check-in asks for
// (DECISIONS §162, the lead's review of PR #30).
import { MAX_PHOTOS, legacyForm, formOfEntryType } from './form-rules.js';

/** Days ahead an upcoming update shows in To do (brief §1.5; 14 before 2.2.4, §162). */
export const UPCOMING_DAYS = 7;

// Dates here are calendar days (YYYY-MM-DD). They are compared as strings and counted in
// UTC milliseconds, so daylight saving and the phone's time zone never shift a day.
const fromISO = (s) => {
  const [y, m, d] = String(s).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const addDays = (iso, n) => new Date(fromISO(iso) + n * 86_400_000).toISOString().slice(0, 10);
const byDue = (a, b) => a.dueDate.localeCompare(b.dueDate) || a.id - b.id;

/**
 * The form a check-in asks for: 'entry' | 'story'. The bootstrap's `form` when the
 * server sends it, else from its entry type (an older rule's "people served" or
 * "business numbers" is an Entry). A Photos check-in (a bootstrap from before 2.2.0
 * still cached, or a server that sends it) is an Entry check-in asking for photos.
 */
export function formOf(c) {
  return legacyForm(c?.form) ?? legacyForm(formOfEntryType(c?.entryType)) ?? 'entry';
}

/**
 * The form a post on this phone was made with (an old app's post has only its type). A
 * Photos post queued by 2.0.x or 2.1.0 counts as an Entry, as the server links it.
 */
export const formOfPost = (payload) => legacyForm(payload?.form) ?? legacyForm(formOfEntryType(payload?.entryType)) ?? 'entry';

/** The photos a post declares (its photoIds; a Fix lists those it keeps too). */
const photosOfPost = (payload) => new Set(payload?.photoIds ?? []).size;

/**
 * A photos update: a post (not a Story) with photos and no number, a photo-only Entry or
 * an older phone's Photos post. Without a link it covers only a check-in that asks for
 * no number, as the server links it (services/sync.js isPhotosUpdate, autoLinkCheckin).
 */
const isPhotosUpdate = (payload) =>
  formOfPost(payload) === 'entry' && photosOfPost(payload) > 0 && !Object.values(payload?.metrics ?? {}).some((v) => v !== null && v !== undefined && v !== '');

/**
 * Every open check-in the phone has for a project: the window's (`checkins`) and,
 * from servers that send them (2.2.4), the later ones (`laterCheckins`), once each.
 */
export function checkinsOf(project) {
  const seen = new Set();
  return [...(project?.checkins ?? []), ...(project?.laterCheckins ?? [])].filter((c) => {
    const id = String(c?.id);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** The check-in's name as the admin wrote it (`ruleName`; `name` from servers before 2026-12-02). */
export const nameOf = (c) => String(c?.ruleName ?? c?.name ?? '').trim();

/** The hash that opens a check-in's form, linked to it. */
export const checkinHref = (row) => `#p/${row.projectId}/${row.form}/c/${row.checkinId}`;

/**
 * An address of the old Photos form (#p/:id/photos, #p/:id/photos/c/:checkinId,
 * #p/:id/photos/unlinked: a link, a bookmark, a screen open when the app updated) as
 * the Entry form's, linked to the same check-in or unlinked by its ×; null for any
 * other address. app.js replaces the address with it.
 * @param {string} hash
 * @returns {string|null}
 */
export function entryHashFor(hash) {
  const m = /^#\/?p\/([^/]+)\/photos(\/c\/[^/]+|\/unlinked)?$/.exec(String(hash ?? ''));
  return m ? `#p/${m[1]}/entry${m[2] ?? ''}` : null;
}

/**
 * The hash of a form whose check-in the worker took off with its × (field app 2.1.1).
 * A draft with nothing in it is not kept (screens-forms.js saveDraft), so after a
 * reload, Back, or the browser closing while the camera is open, this address is what
 * remembers the × (linkFromRoute).
 */
export const unlinkedHref = (projectId, form) => `#p/${projectId}/${form}/unlinked`;

/**
 * A new post's draft as its form's address says (screens-forms.js renderForm), changed
 * in place:
 *   - a check-in passed by To do, "Due now" or a project's "Next" (checkinHref) links
 *     it, when the phone still lists it and this form answers it (DECISIONS overnight);
 *     linking it again undoes an earlier × (noAutoLink) and the 1.0 app's ticks;
 *   - the address of a form after its × (unlinkedHref) keeps the post unlinked when
 *     the draft has no link (one linked again since keeps that link).
 * @param {object} draft
 * @param {{checkins?: object[]}} project
 * @param {'entry'|'story'} form
 * @param {{checkinId?: string|number|null, unlinked?: boolean}} route
 */
export function linkFromRoute(draft, project, form, route) {
  draft.checkinIds ??= [];
  if (route?.checkinId) {
    const c = checkinsOf(project).find((x) => String(x.id) === String(route.checkinId));
    if (c && formOf(c) === form && !draft.checkinIds.some((x) => String(x) === String(c.id))) {
      draft.checkinIds = [c.id];
      delete draft.noAutoLink;
      delete draft.oldTicks;
    }
  } else if (route?.unlinked && !draft.checkinIds.length) {
    draft.noAutoLink = true;
  }
  return draft;
}

/**
 * Whether a post of this form can count for check-in c: one of its own type (a Photos
 * check-in is an Entry one, formOf). A Story never counts for another type, nor another
 * type for a Story.
 */
const answers = (c, form) => formOf(c) === form;

/** The photos check-in c asks of a post of this form (a Story holds one). */
export function photosAsked(c, form) {
  return Math.min(Math.max(0, Number(c?.photosRequired) || 0), form === 'story' ? 1 : MAX_PHOTOS);
}

/**
 * The check-ins a new post's draft ticks that the phone still lists as open and that
 * this form answers, in the phone's order (late first, then by date). One at most,
 * except for a draft the 1.0 app left, which may tick several.
 */
export function linkedCheckins(project, draft, form) {
  const ticked = new Set((draft?.checkinIds ?? []).map(String));
  return checkinsOf(project).filter((c) => ticked.has(String(c.id)) && answers(c, form));
}

/**
 * The check-in a new post's form is for, the one its line names (with its × and the
 * photos it needs): the first of linkedCheckins. A link to a check-in of another type
 * is ignored. null when none.
 */
export function linkedCheckin(project, draft, form) {
  return linkedCheckins(project, draft, form)[0] ?? null;
}

/**
 * What a new post says about its check-ins: {checkinIds, noAutoLink}.
 *   - linked (linkedCheckin): that one check-in;
 *   - after the form's × (`draft.noAutoLink`): none, and noAutoLink, so neither the
 *     server nor localCoverage links it to another (field app 2.1.1: the × says "Not
 *     for Monthly update", and the earliest due one is usually that very check-in);
 *   - otherwise (the Add entry sheet's Entry or Story, or a link to a check-in the phone
 *     no longer lists): none, and no noAutoLink. It is an extra entry (field app 2.2.4,
 *     DECISIONS §162): nothing on it is required, and the server links it to the
 *     earliest due check-in of its form only when it gives everything that one asks for
 *     (firstMetCheckin; localCoverage does the same);
 *   - a draft the 1.0 app left that ticked check-ins (`draft.oldTicks`): every one of
 *     linkedCheckins the post meets, as a linked form asks (its type, and the photos it
 *     needs: `photoCount`), and noAutoLink, so it never counts for one the worker did
 *     not tick. The form checks only the one its line names (linkedCheckin); another
 *     tick the post does not meet, or that the phone no longer lists as open, is left
 *     out and stays on To do, never counted as sent without what it asks for.
 * @param {{photoCount?: number}} [opts]
 * @returns {{checkinIds: Array<number|string>, noAutoLink: boolean}}
 */
export function postLinks(project, draft, form, { photoCount = 0 } = {}) {
  if (draft?.oldTicks && draft.checkinIds?.length) {
    const met = linkedCheckins(project, draft, form).filter((c) => photoCount >= photosAsked(c, form));
    return { checkinIds: met.map((c) => c.id), noAutoLink: true };
  }
  const c = linkedCheckin(project, draft, form);
  if (c) return { checkinIds: [c.id], noAutoLink: false };
  return { checkinIds: [], noAutoLink: draft?.noAutoLink === true };
}

/**
 * Whether a check-in a post goes linked to asks for numbers (its metricIds), looked up
 * in every check-in the phone has, the later ones included (checkinsOf). A photos update
 * linked to such a check-in is held to the required numbers (form-rules.js entryProblems
 * numbersAsked), as the server holds it (services/sync.js photosUpdateWaives).
 */
export function linkedAsksNumbers(project, checkinIds = []) {
  const ids = new Set(checkinIds.map(String));
  return checkinsOf(project).some((c) => ids.has(String(c.id)) && (c.metricIds ?? []).length > 0);
}

/**
 * A Fix of an extra entry, one that covers no check-in, where nothing is required, as
 * the server judges a Fix (services/sync.js createRevision: the check-ins it ticks and
 * the ones the entry covers). The entry's own `checkinIds` from the download decide
 * when the server sent them (the links it made itself included); else the post this
 * phone sent, when it said so itself (the ×, noAutoLink, and no link). Before this, only
 * the second was read, so a 2.2.4 Add entry post (no noAutoLink since the review of PR
 * #30) was fixed with the project's required marks it never had, and a Fix without
 * them was refused on the phone and never sent (a11y-staff.desktop "two versions").
 * @param {{id: string, checkinIds?: number[]|null}} entry the merged entry (entries.js)
 * @param {Array<{id: string, payload?: object}>} history the phone's sent posts
 */
export function isExtraFix(entry, history = []) {
  if (Array.isArray(entry?.checkinIds)) return entry.checkinIds.length === 0;
  const sent = history.find((x) => String(x.id) === String(entry?.id));
  return sent?.payload?.noAutoLink === true && !(sent.payload.checkinIds ?? []).length;
}

/** An extra entry: a new post's form for no check-in (postLinks), where nothing is required (§162). */
export function isExtraPost(project, draft, form) {
  if (draft?.oldTicks && draft.checkinIds?.length) return false;
  return !linkedCheckin(project, draft, form);
}

/**
 * Check-ins this phone already covers but the server does not know yet: those a post
 * the last download does not reflect yet (one still in the outbox, or sent since) is linked to, and the one a new
 * post without a link will take on the server: the earliest due or late check-in of
 * the same type (Entry or Story) at or before its date (DECISIONS overnight
 * "auto-link", extended to every type on 2026-12-02). A post the server refused (state
 * 'error', "Couldn't send") covers nothing: it never reached SRCA. One sent with
 * `noAutoLink` (the form's ×) covers only what it is linked to. A post without a link
 * covers only a check-in whose photos it gives (photosRequired at most the photos it
 * declares), as the server links it (field app 2.2.0, FE §1.3 point 9): a numbers-only
 * Entry never quietly takes "Quarterly photos" ahead of the monthly update; and a photos
 * update (isPhotosUpdate) covers only a check-in that asks for no number, so it never
 * clears "Monthly business numbers" without one.
 * @param {{projects: object[], reports: object[], history?: object[], lastSyncAt?: string|null, lastSyncedAt?: number|null, today: string}} input
 * @returns {Set<string>} check-in ids
 */
export function localCoverage({ projects = [], reports = [], history = [], lastSyncAt = null, lastSyncedAt = null, today }) {
  const covered = new Set();
  // Posts the server may not know about yet: every outbox report that was not refused
  // and not already reflected in a download, and sent posts newer than the last
  // download. A sent post's sentAt is stamped by the phone's clock, so it is compared
  // with lastSyncedAt (meta, also the phone's clock, stamped at the end of a good run,
  // after its download): a phone whose clock is hours off still counts a post the last
  // download already reflected as known. lastSyncAt (the server's clock) is the
  // fallback only for a history item on a phone that has no lastSyncedAt yet.
  const known = (h) => {
    const at = h.sentAt ?? h.createdAt;
    if (Number(lastSyncedAt) > 0) return Date.parse(at) <= Number(lastSyncedAt);
    return Boolean(lastSyncAt) && at <= lastSyncAt;
  };
  // A report stays in the outbox in state 'sent' while its photos still go (Wi-Fi only,
  // a failed upload). The server linked it on arrival, so once a good run has ended
  // after its sentAt (both on the phone's clock), the download already shows that.
  const downloaded = (r) => r.state === 'sent' && Boolean(r.sentAt) && Number(lastSyncedAt) > 0 && Date.parse(r.sentAt) <= Number(lastSyncedAt);
  const pending = [
    ...reports.filter((r) => r.state !== 'error' && !downloaded(r)).map((r) => ({ projectId: r.projectId, payload: r.payload ?? {}, at: r.createdAt })),
    ...history.filter((h) => !known(h)).map((h) => ({ projectId: h.projectId, payload: h.payload ?? {}, at: h.createdAt })),
  ];
  for (const x of pending) for (const id of x.payload.checkinIds ?? []) covered.add(String(id));
  // Posts with no link, no × and not a Fix take the earliest open check-in, oldest post
  // first, exactly as the server does when they arrive in that order.
  const autos = pending.filter((x) => !(x.payload.checkinIds ?? []).length && !x.payload.revisionOf && x.payload.noAutoLink !== true);
  autos.sort((a, b) => (a.at < b.at ? -1 : 1));
  for (const x of autos) {
    const p = projects.find((q) => String(q.id) === String(x.projectId));
    const form = formOfPost(x.payload);
    // A post covers check-ins due on or before its visit date (never one due later).
    const until = (x.payload.visitDate ?? today) < today ? x.payload.visitDate : today;
    const photos = photosOfPost(x.payload);
    const photosOnly = isPhotosUpdate(x.payload);
    const next = (p?.checkins ?? [])
      .filter((c) => !covered.has(String(c.id)) && c.dueDate && c.dueDate <= until && formOf(c) === form && (Number(c.photosRequired) || 0) <= photos)
      .filter((c) => !photosOnly || !(c.metricIds ?? []).length)
      .filter((c) => form === 'story' || photosOnly || givesRequired(p, c, x.payload))
      .sort(byDue)[0];
    if (next) covered.add(String(next.id));
  }
  return covered;
}

/**
 * Whether a post gives every required number check-in c asks for: the project's
 * required indicators within c's own list (indicatorIds, with its metricIds), or all of
 * them when c has no list. The server links an unlinked post only then (services/sync.js
 * firstMetCheckin, §162), as an extra entry is held to no number.
 */
function givesRequired(project, c, payload) {
  const given = new Set(Object.entries(payload?.metrics ?? {}).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k]) => String(k)));
  const own = (c.indicatorIds ?? []).length ? new Set([...c.indicatorIds, ...(c.metricIds ?? [])].map(String)) : null;
  return (project?.indicators ?? []).filter((i) => i.required === true).every((i) => (own && !own.has(String(i.metricId))) || given.has(String(i.metricId)));
}

/** What a check-in asks for, in two or three words: its name, else a strings key from how often it comes. */
export function whatOf(c) {
  const name = nameOf(c);
  if (name) return { text: name };
  const every = Number(c.every ?? 1);
  if (c.schedule === 'weekly') return { key: every === 2 ? 'todo.twoWeekly' : 'todo.weekly' };
  if (c.schedule === 'monthly') return { key: every === 3 ? 'todo.quarterly' : every === 12 ? 'todo.yearly' : 'todo.monthly' };
  if (c.schedule === 'quarterly') return { key: 'todo.quarterly' };
  if (c.schedule === 'yearly') return { key: 'todo.yearly' };
  return { key: c.schedule === 'once' ? 'todo.once' : 'todo.update' };
}

/** Several dates of one check-in (a weekly one, an edited one) share its name and type. */
// A weekly check-in left for months has many open dates: this key groups them so To do
// shows one row per check-in, not one per date.
const sameCheckin = (c) => `${formOf(c)}|${nameOf(c) || `${c.schedule ?? ''}:${c.every ?? ''}`}`;

const isLate = (c, today) => c.state === 'overdue' || c.dueDate < today;

/** One check-in date as a row: late, soon (due within the window, today included) or later. */
function rowOf(project, c, today, until) {
  return {
    kind: isLate(c, today) ? 'late' : c.dueDate <= until ? 'soon' : 'later',
    projectId: project.id,
    checkinId: c.id,
    date: c.dueDate,
    form: formOf(c),
    what: whatOf(c),
    photosRequired: Math.max(0, Number(c.photosRequired) || 0),
  };
}

const RANK = { late: 0, soon: 1, later: 2 };
const byKindThenDate = (a, b) => RANK[a.kind] - RANK[b.kind] || a.date.localeCompare(b.date) || a.checkinId - b.checkinId;

/**
 * A project's open check-ins as To do shows them, up to two rows per check-in: its
 * oldest late date, and its next date due within the window (today included), each
 * when there is one (§162: a late date no longer hides the coming one). Late first,
 * then by date.
 * @returns {Array<{kind:'late'|'soon', projectId, checkinId, date:string, form:string, what:object, photosRequired:number}>}
 */
export function projectRows(project, { today, covered = new Set(), upcomingDays = UPCOMING_DAYS }) {
  const until = addDays(today, upcomingDays);
  const late = new Map();
  const soon = new Map();
  const open = checkinsOf(project).filter((c) => c.dueDate && !covered.has(String(c.id))).sort(byDue);
  // Sorted by date first, so the first late date seen for each check-in is its oldest
  // one, and the first date in the window its next one.
  for (const c of open) {
    const key = sameCheckin(c);
    if (isLate(c, today)) {
      if (!late.has(key)) late.set(key, c);
    } else if (c.dueDate <= until && !soon.has(key)) soon.set(key, c);
  }
  return [...late.values(), ...soon.values()].map((c) => rowOf(project, c, today, until)).sort(byKindThenDate);
}

/**
 * A project's whole schedule as its screen lists it (§162, Julian 2026-12-04: "see all
 * the scheduled check ins coming up when they click into a project"): each check-in's
 * oldest late date, with `moreLate` counting its other late dates (as To do, so a weekly
 * check-in missed for months is one row, not thirteen), then every date to come, those
 * due within the window and later ones, less what this phone already covers. Each opens
 * its form linked to it.
 * @returns {Array<{kind:'late'|'soon'|'later', projectId, checkinId, date:string, form:string, what:object, photosRequired:number, moreLate?:number}>}
 */
export function projectSchedule(project, { today, covered = new Set(), upcomingDays = UPCOMING_DAYS }) {
  const until = addDays(today, upcomingDays);
  const late = new Map();
  const rows = [];
  for (const c of checkinsOf(project).filter((x) => x.dueDate && !covered.has(String(x.id))).sort(byDue)) {
    if (!isLate(c, today)) {
      rows.push(rowOf(project, c, today, until));
      continue;
    }
    const key = sameCheckin(c);
    if (late.has(key)) late.get(key).moreLate += 1;
    else late.set(key, { ...rowOf(project, c, today, until), moreLate: 0 });
  }
  return [...late.values(), ...rows].sort(byKindThenDate);
}

/**
 * The one check-in a project's tag is about: its oldest late one, else its next one due
 * within the window; null when nothing is due.
 */
export function projectDue(project, { today, covered = new Set(), upcomingDays = UPCOMING_DAYS }) {
  const row = projectRows(project, { today, covered, upcomingDays })[0];
  if (!row) return null;
  return { kind: row.kind, checkin: checkinsOf(project).find((c) => c.id === row.checkinId) };
}

/** The tag on a project row: {kind:'late'} | {kind:'due', date, today:boolean} | null. */
export function projectTag(project, opts) {
  const due = projectDue(project, opts);
  if (!due) return null;
  if (due.kind === 'late') return { kind: 'late', date: due.checkin.dueDate };
  return { kind: 'due', date: due.checkin.dueDate, today: due.checkin.dueDate === opts.today };
}

/**
 * The To do list (brief §1.5), in its order: fix, late, then due in the next 7 days.
 * @param {{projects: object[], entries: object[], today: string, covered?: Set<string>, upcomingDays?: number}} input
 *   entries: merged display entries (entries.js); only own sent-back ones become rows
 * @returns {Array<{kind:'fix'|'late'|'soon', projectId, entryId?, checkinId?, date?, reason?, what?, form?, photosRequired?}>}
 */
export function todoItems({ projects = [], entries = [], today, covered = new Set(), upcomingDays = UPCOMING_DAYS }) {
  const assigned = new Set(projects.map((p) => String(p.id)));
  // Fix rows only for projects still on the phone: one that left cannot be fixed here.
  const fix = entries
    .filter((e) => e.mine && e.status === 'sentBack' && assigned.has(String(e.projectId)))
    .sort((a, b) => (a.visitDate < b.visitDate ? 1 : a.visitDate > b.visitDate ? -1 : 0))
    .map((e) => ({ kind: 'fix', projectId: e.projectId, entryId: e.id, date: e.visitDate, reason: e.reviewComment ?? null }));
  const rows = projects.flatMap((p) => projectRows(p, { today, covered, upcomingDays }));
  const byDate = (a, b) => a.date.localeCompare(b.date) || Number(a.projectId) - Number(b.projectId) || a.checkinId - b.checkinId;
  return [...fix, ...rows.filter((r) => r.kind === 'late').sort(byDate), ...rows.filter((r) => r.kind === 'soon').sort(byDate)];
}

/** The Menu's dot (brief §1.1): a fix, a late update, or one due today. */
export function needsYou(rows, today) {
  return rows.some((r) => r.kind === 'fix' || r.kind === 'late' || (r.kind === 'soon' && r.date === today));
}
