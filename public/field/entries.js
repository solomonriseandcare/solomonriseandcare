// The entries the project screen, the entry screen and Your entries show (brief §1.3,
// §1.5): the server's list (bootstrap `entries`: approved entries of the person's
// projects and every entry of their own) merged with what is still on this phone (the
// outbox and the sent history the next bootstrap has not caught up with). Pure: no
// DOM, no IndexedDB, no strings, so `node --test` imports it.

// Who calls it: state.js derive() (mergeEntries), screens-projects.js (projectEntries,
// flaggedProjects, unitSuffix), screens-menu.js (mineGroups, fixCount), app.js
// (detailTitleKey), screens-forms.js (unitSuffix). Tested in
// tests/api/field-client.test.js.
// The display statuses: approved, waiting (at the office), sentBack (needs a fix),
// notUsed (rejected or withdrawn), onPhone (not sent yet) and error (refused on the way,
// "Couldn't send").
// Privacy: the server only sends other people's entries once approved, and without GPS,
// "Who is it about?" or review comments (src/routes/api/field.js). The cards still only
// show aboutName for the person's own entries.
import { formOfEntryType } from './form-rules.js';

/** Status words on screen (entry.status.*), from the server's review status. */
const FROM_SERVER = { approved: 'approved', pending_review: 'waiting', needs_changes: 'sentBack', rejected: 'notUsed', withdrawn: 'notUsed' };
export const statusOf = (serverStatus) => FROM_SERVER[serverStatus] ?? 'waiting';

/** "MT" for "Mary Tega", "J" for "John". */
export function initialsOf(name) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const first = words[0][0] ?? '';
  const last = words.length > 1 ? words[words.length - 1][0] ?? '' : '';
  return `${first}${last}`.toUpperCase();
}

/**
 * How an indicator's unit is shown next to its label or number (final sweep F13), the
 * way the website and the admin show it: '%' right after the number for a percentage
 * ("31%"), nothing when the label already names the unit ("People served", unit
 * "people"), otherwise " (unit)" after the label ("Water used (litres)").
 * @param {string} label
 * @param {string|null|undefined} unit
 * @returns {'' | '%' | string}
 */
export function unitSuffix(label, unit) {
  const u = String(unit ?? '').trim();
  if (!u) return '';
  if (['percent', '%'].includes(u.toLowerCase())) return '%';
  const words = String(label ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u);
  const unitWords = u.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // "Hours worked" names "hours"; "Trainees" names "trainee" (a word that starts with it).
  if (unitWords.length && unitWords.every((uw) => words.some((w) => w.startsWith(uw)))) return '';
  return ` (${u})`;
}

// An outbox payload's {metricId: value} as the display list, empty boxes left out.
function numbersFrom(metrics, labelOf) {
  return Object.entries(metrics ?? {})
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([id, value]) => ({ metricId: Number(id), value: Number(value), ...labelOf(id) }));
}

/**
 * Merge the server's entries with this phone's outbox and history.
 * @param {object} input
 * @param {object[]} input.server bootstrap entries (IndexedDB `entries`)
 * @param {object[]} input.reports this person's outbox reports
 * @param {object[]} input.photos this person's outbox photos (thumb blobs)
 * @param {object[]} input.history this person's sent posts
 * @param {{id:number, displayName?:string, firstName?:string}} input.user
 * @param {(id:string|number) => {label:string, unit:string|null}} input.labelOf
 * @returns {object[]} display entries (unsorted)
 */
export function mergeEntries({ server = [], reports = [], photos = [], history = [], user, labelOf = () => ({ label: '', unit: null }) }) {
  const me = { name: user?.displayName ?? user?.firstName ?? '', initials: initialsOf(user?.displayName ?? user?.firstName) };
  const byId = new Map();
  // 1. The server's list is the base.
  for (const e of server) {
    byId.set(String(e.id), {
      id: e.id,
      projectId: e.projectId,
      entryType: e.entryType,
      form: formOfEntryType(e.entryType),
      visitDate: e.visitDate,
      status: statusOf(e.status),
      serverStatus: e.status,
      mine: e.mine === true || (user && e.submittedBy === user.id),
      by: e.by ?? { name: '', initials: '?' },
      note: e.note ?? '',
      aboutName: e.aboutName ?? null,
      reviewComment: e.status === 'needs_changes' ? (e.reviewComment ?? null) : null,
      numbers: (e.numbers ?? []).map((n) => ({ metricId: n.metricId, value: n.value, label: n.label ?? labelOf(n.metricId).label, unit: n.unit ?? labelOf(n.metricId).unit })),
      photoIds: e.photoIds ?? [],
      // Own entries: the photos staff already approved (the server sends them since the
      // final sweep, FP-4). A Fix shows them without their × and counts them, since the
      // server never takes an approved photo off (services/sync.js dropPhotosLeftOut).
      // Until 2026-12-04 this list was dropped here, so a Fix let the worker "remove" one
      // that stayed on the entry, and a Story could end up with two photos.
      approvedPhotoIds: Array.isArray(e.approvedPhotoIds) ? [...e.approvedPhotoIds] : [],
      // Own entries from a 2.2.4 server: the check-ins it covers (null when the server
      // does not say), which tells a Fix whether it is an extra entry (todo.js isExtraFix).
      checkinIds: Array.isArray(e.checkinIds) ? e.checkinIds.map(Number) : null,
      localPhotos: [],
      version: e.version ?? 1,
      receivedAt: e.receivedAt ?? null,
      fixing: false,
      local: false,
    });
  }

  // Sent and confirmed, but the bootstrap that shows it may not have arrived yet.
  // 2. Sent posts this phone still remembers: added when the server's list does not
  //    have them yet, and over the server's copy only when newer (a higher version),
  //    which happens between a Fix being sent and the next download.
  for (const h of history) {
    const key = String(h.id);
    const known = byId.get(key);
    const p = h.payload ?? {};
    if (known && !((h.version ?? 0) > (known.version ?? 0))) continue;
    byId.set(key, {
      ...(known ?? {}),
      id: h.id,
      projectId: h.projectId,
      entryType: p.entryType,
      form: p.form ?? formOfEntryType(p.entryType),
      visitDate: p.visitDate,
      status: statusOf(h.serverStatus),
      serverStatus: h.serverStatus,
      mine: true,
      by: me,
      note: p.note ?? '',
      aboutName: p.aboutName ?? null,
      reviewComment: h.serverStatus === 'needs_changes' ? (h.reviewComment ?? null) : null,
      numbers: numbersFrom(p.metrics, labelOf),
      photoIds: known?.photoIds ?? p.photoIds ?? [],
      localPhotos: [],
      version: h.version ?? 1,
      receivedAt: h.sentAt ?? h.createdAt,
      fixing: false,
      local: true,
    });
  }

  const photosOf = (reportId) => photos.filter((ph) => ph.reportId === reportId && ph.thumb).map((ph) => ({ id: ph.id, thumb: ph.thumb }));
  const outboxStatus = (r) => (r.state === 'error' ? 'error' : r.state === 'sent' ? 'waiting' : 'onPhone');
  // 3. Outbox reports (not sent yet, or sent with photos still on the way). A Fix in the
  //    outbox replaces its entry on screen ("fixing"); a sent new report only adds its
  //    local thumbnails to the server's copy.
  const ordered = [...reports].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  for (const r of ordered) {
    const p = r.payload ?? {};
    const key = String(p.revisionOf ?? r.id);
    const known = byId.get(key);
    if (known && !p.revisionOf && r.state === 'sent') {
      // The server has the report; only its photos are still on the way.
      known.localPhotos = [...known.localPhotos, ...photosOf(r.id)];
      continue;
    }
    byId.set(key, {
      ...(known ?? {}),
      id: p.revisionOf ?? r.id,
      projectId: r.projectId,
      entryType: p.entryType,
      form: p.form ?? formOfEntryType(p.entryType),
      visitDate: p.visitDate,
      status: outboxStatus(r),
      serverStatus: known?.serverStatus ?? null,
      mine: true,
      by: me,
      note: p.note ?? '',
      aboutName: p.aboutName ?? null,
      reviewComment: null,
      numbers: numbersFrom(p.metrics, labelOf),
      photoIds: known ? (known.photoIds ?? []) : [],
      localPhotos: [...(known?.localPhotos ?? []), ...photosOf(r.id)],
      version: known?.version ?? 1,
      receivedAt: r.createdAt,
      fixing: Boolean(p.revisionOf),
      local: true,
      outboxId: r.id,
      lastError: r.lastError ?? null,
    });
  }
  return [...byId.values()];
}

const desc = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
/** Newest first: visit date, then when it arrived. */
export const newestFirst = (a, b) => desc(a.visitDate ?? '', b.visitDate ?? '') || desc(String(a.receivedAt ?? ''), String(b.receivedAt ?? ''));
/** Own sent-back entries first, then newest first (brief §1.3). */
export const fixFirst = (a, b) => (b.mine && b.status === 'sentBack') - (a.mine && a.status === 'sentBack') || newestFirst(a, b);

// Own entries a project screen lists besides the approved ones: everything except
// "Not used" (rejected or withdrawn).
const OWN_SHOWN = new Set(['waiting', 'sentBack', 'onPhone', 'error', 'approved']);
/**
 * A project's entries (brief §1.3): every approved entry, plus this person's own
 * waiting and sent-back ones (and those still on the phone); sent-back first.
 */
export function projectEntries(list, projectId) {
  return list.filter((e) => String(e.projectId) === String(projectId) && (e.status === 'approved' || (e.mine && OWN_SHOWN.has(e.status)))).sort(fixFirst);
}

/** The three groups of Your entries, in order. */
export const MINE_GROUPS = Object.freeze(['fix', 'waiting', 'approved']);
const GROUP_OF = { sentBack: 'fix', error: 'fix', waiting: 'waiting', onPhone: 'waiting', approved: 'approved' };
const STATUS_ORDER = { sentBack: 0, error: 1, waiting: 0, onPhone: 1, approved: 0 };

/**
 * Your entries (call 23, FE §3.2, DS 7.8): exactly three groups, as the team asked ("3
 * separate boxes"), in this order:
 *   fix       red: sent back to fix, then Couldn't send (refused on the way); their
 *             count is what needs the worker, and the Menu's badge;
 *   waiting   brown: waiting for the office, then still on this phone;
 *   approved  green.
 * Rejected and withdrawn entries ("Not used") are not a fourth group: they sit at the
 * foot of Fix as read-only cards (`notUsed`), outside its count and the badge, so no
 * entry disappears from the list. So does a sent-back entry whose project is no longer
 * on the phone (a draft or deleted project, D8, or the worker taken off its team): it
 * cannot be fixed here, so it never counts as needing the worker (`gone: true`, its
 * card says why). A Couldn't send entry still counts: Delete is for the worker to tap.
 * @param {object[]} list merged display entries (mergeEntries)
 * @param {{projectIds?: Iterable<string|number>}} [opts] the projects on this phone
 *   (state.projects); without it every project counts as there
 * @returns {Array<{key:'fix'|'waiting'|'approved', entries:object[], notUsed:object[], count:number}>}
 */
export function mineGroups(list = [], { projectIds } = {}) {
  const listed = projectIds ? new Set([...projectIds].map(String)) : null;
  const gone = (e) => e.status === 'sentBack' && listed !== null && !listed.has(String(e.projectId));
  const mine = list.filter((e) => e.mine).map((e) => (gone(e) ? { ...e, gone: true } : e));
  const inGroup = (key) =>
    mine.filter((e) => !e.gone && GROUP_OF[e.status] === key).sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || newestFirst(a, b));
  return MINE_GROUPS.map((key) => {
    const entries = inGroup(key);
    const notUsed = key === 'fix' ? mine.filter((e) => e.status === 'notUsed' || e.gone).sort(newestFirst) : [];
    return { key, entries, notUsed, count: entries.length };
  });
}

/** What needs the worker in Your entries (the Menu's badge): the Fix group's count. */
export const fixCount = (list, opts) => mineGroups(list, opts)[0].count;

/**
 * The words a screen about one entry is titled with: its kind (R46, LE C.1 #15), so a
 * Story reads "Story" and an old Photos entry "Photos", not "Entry".
 * @returns {string} a strings key
 */
export function detailTitleKey(entry) {
  if (entry?.form === 'story') return 'title.story';
  if (entry?.form === 'photos') return 'entry.kind.photos';
  return 'title.detail';
}

/** Projects with an own sent-back entry not being fixed on this phone (the red "!"). */
export function flaggedProjects(list) {
  return new Set(list.filter((e) => e.mine && e.status === 'sentBack').map((e) => String(e.projectId)));
}
