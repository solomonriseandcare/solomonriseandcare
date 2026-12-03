// The Entry, Story and Contact us forms' rules (brief §1.4, §1.7), checked on the phone
// before anything is saved, offline included; the server checks the same again. Pure:
// no DOM, no IndexedDB, no strings (problems come back as string keys with their
// variables), so `node --test` imports it (tests/api/field-client.test.js).
//
// Field app 2.2.0 (call 23): the photo-only Photos form is gone. An Entry carries
// numbers, a note and photos, and is valid with any one of them ("a number, a note or
// a photo"), so a photo-only Entry takes the old Photos form's place. Posts, drafts and
// links an older shell left with `form: 'photos'` are read as Entry ones (legacyForm).

// Who calls it: screens-forms.js (validation before Send, drafts, the Fix form),
// screens-menu.js (helpProblems for Contact us), state.js (indicatorsOf), todo.js and
// entries.js (legacyForm, formOfEntryType), app.js (fixFormOf).
// The server repeats every check (services/sync.js, the field help intake). The phone
// checks first so a post the server would refuse for good never waits in the outbox as
// "Couldn't send" with no way to change it.
export const FORMS = Object.freeze(['entry', 'story']);

/**
 * The form a stored value names, for this app: 'photos' (a 2.0.x or 2.1.0 post, draft,
 * link or cached check-in) is an Entry; anything else not a form gives null.
 * @param {unknown} form
 * @returns {'entry'|'story'|null}
 */
export function legacyForm(form) {
  if (form === 'photos') return 'entry';
  return FORMS.includes(form) ? form : null;
}
/** Photos per entry (DECISIONS overnight: raised from 30 to 60). */
export const MAX_PHOTOS = 60;
export const NOTE_MAX = 2000;
export const ABOUT_MAX = 60;
export const HELP_MAX = 2000;
/** The same ceiling the server applies to a number (services/sync.js validateMetrics). */
const NUMBER_MAX = 1e12;

/** 'percent' | 'whole' | 'any': the rule an indicator's definition puts on its value. */
export function numberKind(def) {
  // Unit is free text; the server treats "percent" and "%" as a percentage too.
  if (def && ['percent', '%'].includes(String(def.unit ?? '').trim().toLowerCase())) return 'percent';
  return def?.valueType === 'integer' ? 'whole' : 'any';
}

/**
 * "Removed / lost" (DECISIONS §159): an indicator with allowsRemovals (the server sends it
 * only for one that is added up and not a percentage) takes a minus number. The draft
 * keeps the box's text with a leading "-" while the toggle is on, so the signed number
 * lives in the draft's and the outbox's usual value slot (no IndexedDB change), and a Fix
 * of a minus number opens with the toggle on.
 * @param {unknown} raw a draft value ("-2", "2", "" …)
 */
export function isRemovedText(raw) {
  return /^\s*[-\u2212]/.test(String(raw ?? ''));
}
/** The box's text without its sign ("-2" → "2"). */
export function unsignedText(raw) {
  return String(raw ?? '').trim().replace(/^[-\u2212]\s*/, '');
}
/** The draft value for the box's text and the toggle ("2", true → "-2"). */
export function signedText(text, removed) {
  const plain = unsignedText(text);
  return removed && plain !== '' ? `-${plain}` : plain;
}

/**
 * A typed value as a number: null when empty, NaN when the server would refuse it
 * (not a number, below 0 where removals are not allowed, too big, decimals on a whole
 * number, over 100 %).
 */
export function parseValue(raw, def) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  // A comma is read as a decimal point ("2,5" is 2.5): many phones' keypads only offer a
  // comma in some languages. A typographic minus reads as "-".
  const n = Number(String(raw).trim().replace(',', '.').replace(/^\u2212/, '-'));
  if (!Number.isFinite(n) || (n < 0 && !def?.allowsRemovals) || Math.abs(n) > NUMBER_MAX) return NaN;
  const kind = numberKind(def);
  if (kind === 'whole' && !Number.isInteger(n)) return NaN;
  if (kind === 'percent' && n > 100) return NaN;
  return n;
}

/** The problem key for a value parseValue refused. */
function badValueKey(raw, def) {
  const n = Number(String(raw).trim().replace(',', '.').replace(/^\u2212/, '-'));
  if (!Number.isFinite(n) || (n < 0 && !def?.allowsRemovals)) return 'form.badNumber';
  if (Math.abs(n) > NUMBER_MAX) return 'form.tooBig';
  const kind = numberKind(def);
  if (kind === 'whole' && !Number.isInteger(n)) return 'form.wholeNumber';
  if (kind === 'percent' && n > 100) return 'form.percent';
  return 'form.badNumber';
}

/**
 * The − and + buttons (prototype .stepper): empty − → 0, empty + → 1, never below 0;
 * a decimal value keeps its decimals. Returns the new text for the box.
 */
export function stepValue(raw, dir) {
  const text = String(raw ?? '').trim().replace(',', '.');
  const n = text === '' ? null : Number(text);
  if (n === null || !Number.isFinite(n)) return dir < 0 ? '0' : '1';
  const next = Math.max(0, n + (dir < 0 ? -1 : 1));
  const decimals = (text.split('.')[1] ?? '').length;
  return decimals ? next.toFixed(decimals) : String(next);
}

/** The date problem, or null: a date must be given and must not be after today. */
export function dateProblem(visitDate, today) {
  if (!visitDate || !/^\d{4}-\d{2}-\d{2}$/.test(visitDate)) return { key: 'form.dateMissing', field: 'date' };
  if (visitDate > today) return { key: 'form.dateFuture', field: 'date' };
  return null;
}

/**
 * The photos a check-in the post is for asks for (`need`: {count, name}, the check-in's
 * "photos needed"), or null. A Story holds one photo, so it never asks for more.
 */
function photosNeededProblem(photoCount, need, max = MAX_PHOTOS) {
  const count = Math.min(Math.max(0, Number(need?.count) || 0), max);
  if (!count || photoCount >= count) return null;
  return { key: 'form.needPhotosFor', vars: { count, name: need.name ?? '' }, field: 'photos' };
}

/**
 * Entry form problems (brief §1.4): date; every required indicator filled; each filled
 * value valid; something present (a number, a note or a photo); the photos the linked
 * check-in asks for. `photoCount` includes a fixed entry's existing photos.
 * A photos update (photos and no number, the Photos form's replacement: call 23 "at least
 * text or at least an image") is not held to the required indicators, as the Photos form
 * never was, unless a check-in it is linked to asks for numbers (`numbersAsked`); the
 * server does the same (services/sync.js photosUpdateWaives).
 * @param {{visitDate:string, today:string, indicators:Array<{metricId:number,label:string,unit?:string,valueType?:string,required?:boolean}>, values:Record<string,string>, note:string, photoCount:number, photosNeeded?:{count:number,name:string}|null, numbersAsked?:boolean}} input
 * @returns {{metrics: Record<string, number>, problems: Array<{key:string, vars?:object, field:string}>}}
 */
export function entryProblems({ visitDate, today, indicators = [], values = {}, note = '', photoCount = 0, photosNeeded = null, numbersAsked = false }) {
  const problems = [];
  const metrics = {};
  const dp = dateProblem(visitDate, today);
  if (dp) problems.push(dp);
  // How many boxes hold a number. With photos and no number at all this is a "photos
  // update", which skips the required numbers (unless a linked check-in asks for them).
  const given = indicators.filter((ind) => parseValue(values[String(ind.metricId)], ind) !== null).length;
  const photosUpdate = photoCount > 0 && !given && !numbersAsked;
  for (const ind of indicators) {
    const raw = values[String(ind.metricId)];
    const v = parseValue(raw, ind);
    const field = `n-${ind.metricId}`;
    if (v === null) {
      if (ind.required && !photosUpdate) problems.push({ key: 'form.needsValue', vars: { label: ind.label }, field });
    } else if (Number.isNaN(v)) problems.push({ key: badValueKey(raw, ind), vars: { label: ind.label }, field });
    else metrics[String(ind.metricId)] = v;
  }
  const needed = photosNeededProblem(photoCount, photosNeeded);
  if (needed) problems.push(needed);
  if (photoCount > MAX_PHOTOS) problems.push({ key: 'form.tooManyPhotos', field: 'photos' });
  // Nothing at all: no number, no words, no photo.
  if (!problems.length && !Object.keys(metrics).length && !String(note).trim() && !photoCount) problems.push({ key: 'form.empty', field: 'notes' });
  return { metrics, problems };
}

/** Story form: date and text; "Who is it about?" and the one photo are optional, unless its check-in asks for a photo. */
export function storyProblems({ visitDate, today, text = '', photoCount = 0, photosNeeded = null }) {
  const problems = [];
  const dp = dateProblem(visitDate, today);
  if (dp) problems.push(dp);
  if (!String(text).trim()) problems.push({ key: 'form.needStory', field: 'story' });
  const needed = photosNeededProblem(photoCount, photosNeeded, 1);
  if (needed) problems.push(needed);
  return problems;
}

/** The phone number rule users.phone and POST /api/field/help apply (field-help-intake.js PHONE). */
export const HELP_PHONE = /^[0-9+()./ -]{3,40}$/;

/**
 * Contact us: a message, and a phone number (optional) the server will accept. Checked
 * here because a message the server refuses would wait on the phone as "couldn't send"
 * with no way to change it.
 */
export function helpProblems({ message = '', phone = '' }) {
  const problems = [];
  if (!String(message).trim()) problems.push({ key: 'contact.needMessage', field: 'message' });
  const tel = String(phone ?? '').trim();
  if (tel && !HELP_PHONE.test(tel)) problems.push({ key: 'contact.badPhone', field: 'contact-phone' });
  return problems;
}

/**
 * The kind an entry type is shown as: 'entry', 'story', or 'photos' for an entry the
 * old Photos form made (its card still says "· Photos", with the camera). Display
 * only: a Fix of such an entry opens the Entry form (fixFormOf).
 */
export function formOfEntryType(entryType) {
  if (entryType === 'photos') return 'photos';
  if (entryType === 'story') return 'story';
  return 'entry';
}

/** The form a Fix of an entry opens: its own, or Entry for an old Photos entry. */
export const fixFormOf = (entryType) => (entryType === 'story' ? 'story' : 'entry');

/**
 * The entry type a form sends: a business's Entry stays "Business numbers" (design D2).
 * A Fix of an old Photos entry is sent as an Entry too (the server refuses form `entry`
 * with type `photos`), and becomes a visit with its photos kept.
 */
export function entryTypeFor(project, form) {
  if (form === 'story') return 'story';
  return project?.kind === 'business' ? 'business_metrics' : 'visit';
}

/** Draft keys: one per person, project and form, and one per entry being fixed. */
export const draftKey = (userId, projectId, form) => `${userId}:${projectId}:${form}`;
export const fixDraftKey = (userId, reportId) => `${userId}:fix:${reportId}`;

/**
 * The indicators a project's Entry asks for. The bootstrap's `indicators` (the admin's
 * choice for the project) when the server sends them; an older server's answer falls
 * back to the check-ins' numbers and the entry type's defaults, required when a
 * check-in asks for them.
 */
export function indicatorsOf(project, metricDefinitions = [], entryTypeDefaults = {}) {
  const defs = new Map(metricDefinitions.map((m) => [String(m.id), m]));
  // A retired indicator is never asked for again, even when the project still lists it.
  if (Array.isArray(project?.indicators)) {
    return project.indicators
      .map((i) => {
        const d = defs.get(String(i.metricId)) ?? {};
        return { metricId: i.metricId, label: i.label ?? d.label ?? d.key ?? '', unit: i.unit ?? d.unit ?? null, valueType: i.valueType ?? d.valueType ?? 'number', required: i.required === true, allowsRemovals: (i.allowsRemovals ?? d.allowsRemovals) === true };
      })
      .filter((i) => !defs.get(String(i.metricId))?.retired);
  }
  const required = new Set();
  const ids = [];
  const add = (id) => !ids.includes(String(id)) && ids.push(String(id));
  for (const c of project?.checkins ?? []) for (const id of c.metricIds ?? []) {
    add(id);
    required.add(String(id));
  }
  for (const id of entryTypeDefaults[project?.kind === 'business' ? 'business_metrics' : 'people_served'] ?? []) add(id);
  return ids
    .filter((id) => defs.has(id))
    .map((id) => {
      const d = defs.get(id);
      return { metricId: d.id, label: d.label ?? d.key, unit: d.unit ?? null, valueType: d.valueType ?? 'number', required: required.has(id), allowsRemovals: d.allowsRemovals === true };
    });
}

/**
 * Per-check-in indicators (2026-12-03): an Entry check-in may ask for only some of
 * its project's indicators (its own list, `metricIds`). The form for a check-in shows
 * just those; a project indicator it did not pick is hidden, and comes back if the
 * worker takes the check-in off with the ×. A check-in with no list asks for all
 * of the project's indicators, as before; so does a form linked to several check-ins
 * when any one of them has no list. The server applies the same rule to the required
 * numbers (services/sync.js assertIndicatorsMet).
 * @param {Array<{metricId:number|string, forCheckin?:boolean}>} indicators the form's boxes
 * @param {Array<{indicatorIds?: Array<number|string>, metricIds?: Array<number|string>}>} checkins the check-ins the form is linked to
 * @returns {{shown: object[], hidden: object[]}}
 */
export function narrowToCheckins(indicators = [], checkins = []) {
  // indicatorIds: the check-in's own list (missing from an older server: all).
  if (!checkins.length || checkins.some((c) => !(c.indicatorIds ?? []).length)) return { shown: indicators, hidden: [] };
  // metricIds: its own list plus an older plan's entry-type numbers.
  const want = new Set(checkins.flatMap((c) => [...(c.indicatorIds ?? []), ...(c.metricIds ?? [])]).map(String));
  const keep = (i) => i.forCheckin || want.has(String(i.metricId));
  return { shown: indicators.filter(keep), hidden: indicators.filter((i) => !keep(i)) };
}

/** True when a draft holds anything worth keeping. */
// A Fix draft is kept even when empty (screens-forms.js saveDraft): it holds the photos
// the entry keeps.
export function draftHasContent(d) {
  if (!d) return false;
  return Boolean(d.photos?.length || String(d.note ?? '').trim() || String(d.aboutName ?? '').trim() || Object.values(d.metrics ?? {}).some((v) => String(v ?? '').trim() !== ''));
}

/**
 * A post's `planAsOf`: the plan its form showed, which the server judges it by (a
 * check-in or indicator that changed after it is forgiven, services/sync.js). That is
 * the download the form was drawn from (`drawnAt`, the phone's lastSyncAt then), not
 * the latest one: a sync while the form stays open (on any app switch, such as back
 * from the camera) changes neither the form nor what it holds, as forms are never
 * redrawn from a sync (app.js drawScreen). The earlier of the two, or the one there is.
 * @param {string|null|undefined} drawnAt
 * @param {string|null|undefined} lastSyncAt
 * @returns {string|null}
 */
export function planShown(drawnAt, lastSyncAt) {
  const times = [drawnAt, lastSyncAt].filter((x) => typeof x === 'string' && Number.isFinite(Date.parse(x)));
  if (!times.length) return null;
  return times.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));
}

/**
 * The Entry form once its check-in is taken off with the × (field app 2.1.1): the number
 * boxes it showed only for that check-in (`forCheckin`: ones the check-in asks for that
 * are not the project's indicators, screens-forms.js renderForm) go, with what was typed
 * in them, so the post carries no number its project does not count (the server refuses
 * one for good, 422 indicator_not_on_project).
 * @param {Array<{metricId:number|string, forCheckin?:boolean}>} indicators the form's boxes
 * @param {Record<string,string>} metrics the draft's typed values
 * @returns {{indicators: object[], metrics: Record<string,string>, removed: object[]}}
 */
export function withoutCheckinNumbers(indicators = [], metrics = {}) {
  const removed = indicators.filter((i) => i.forCheckin);
  const gone = new Set(removed.map((i) => String(i.metricId)));
  return {
    indicators: indicators.filter((i) => !i.forCheckin),
    metrics: Object.fromEntries(Object.entries(metrics ?? {}).filter(([k]) => !gone.has(String(k)))),
    removed,
  };
}

/**
 * A version-1 draft (the old app's "u:p" / "u:p:checkin:c" records) as a version-2
 * draft, or null when it holds nothing. Its people's consents travel with it, so a
 * post started on the old app keeps them when it is sent from the new one.
 *
 * The old app let a worker tick several check-ins of any kind on one post. Any draft
 * that ticked check-ins keeps them all (`oldTicks`, todo.js postLinks): it is sent
 * linked to those it meets (as a linked form asks: its type, a Photos tick read as an
 * Entry one, and its photos), and never to a check-in the worker did not tick, even
 * when the ticked ones are gone from the phone or the server.
 * A draft of photos alone for a Photos check-in (2.1.1 made it a Photos draft) is an
 * Entry draft now: the Entry form shows that check-in with "Needs a photo" (2.2.0).
 * @param {object} old the version-1 draft
 * @param {string} today
 */
export function fromOldDraft(old, today) {
  if (!old || typeof old !== 'object' || old.form || !old.userId) return null;
  const photos = Array.isArray(old.photos) ? old.photos : [];
  const note = String(old.note ?? '');
  const metrics = Object.fromEntries(Object.entries(old.metrics ?? {}).map(([k, v]) => [String(k), v == null ? '' : String(v)]));
  const hasNumbers = Object.values(metrics).some((v) => v.trim() !== '');
  if (!photos.length && !note.trim() && !hasNumbers && !old.revision) return null;
  const checkinIds = Array.isArray(old.checkinIds) ? old.checkinIds : [];
  const base = {
    userId: old.userId,
    projectId: old.projectId,
    visitDate: old.visitDate ?? today,
    metrics,
    note,
    aboutName: '',
    photos,
    checkinIds,
    consents: old.consents ?? {},
    storyConsentIds: old.storyConsentIds ?? null,
    updatedAt: Date.now(),
  };
  if (old.revision?.reportId) {
    return { ...base, key: fixDraftKey(old.userId, old.revision.reportId), form: fixFormOf(old.revision.entryType ?? old.entryType), mode: 'fix', reportId: old.revision.reportId };
  }
  const form = old.entryType === 'story' ? 'story' : 'entry';
  return {
    ...base,
    ...(checkinIds.length ? { oldTicks: true } : {}),
    key: draftKey(old.userId, old.projectId, form),
    form,
    mode: 'new',
    reportId: null,
  };
}

/**
 * Field app 2.2.0: drafts of the Photos form, converted once (meta draftsV3, beside
 * migrateOldDrafts). A new Photos draft becomes its project's Entry draft; when there
 * already is one, the photos are added to it (all of them: no photo is lost; past
 * MAX_PHOTOS the Entry form says "Too many photos" and the worker takes some off), its
 * people's consents with them, and its check-in link is kept when the Entry draft has
 * none. A Fix draft of a Photos entry only changes form (its key stays). Pure.
 * @param {object[]} drafts every draft on the phone
 * @returns {{put: object[], remove: string[]}} drafts to write, and keys to delete
 */
export function convertPhotosDrafts(drafts = []) {
  const byKey = new Map(drafts.map((d) => [d.key, d]));
  const put = new Map();
  const remove = [];
  for (const d of drafts) {
    if (d?.form !== 'photos') continue;
    if (d.mode === 'fix') {
      put.set(d.key, { ...d, form: 'entry' });
      continue;
    }
    const key = draftKey(d.userId, d.projectId, 'entry');
    const entry = put.get(key) ?? byKey.get(key);
    remove.push(d.key);
    if (!entry) {
      put.set(key, { ...d, key, form: 'entry', metrics: d.metrics ?? {}, note: d.note ?? '' });
      continue;
    }
    const ticks = entry.checkinIds?.length ? {} : { checkinIds: d.checkinIds ?? [], ...(d.oldTicks ? { oldTicks: true } : {}), ...(d.noAutoLink ? { noAutoLink: true } : {}) };
    put.set(key, {
      ...entry,
      ...ticks,
      photos: [...(entry.photos ?? []), ...(d.photos ?? [])],
      consents: { ...(d.consents ?? {}), ...(entry.consents ?? {}) },
      updatedAt: Math.max(entry.updatedAt ?? 0, d.updatedAt ?? 0),
    });
  }
  return { put: [...put.values()], remove };
}
