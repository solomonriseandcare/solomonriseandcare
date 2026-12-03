// The Entry, Photos, Story and Contact us forms' rules (brief §1.4, §1.7), checked on
// the phone before anything is saved, offline included; the server checks the same
// again. Pure: no DOM, no IndexedDB, no strings (problems come back as string keys
// with their variables), so `node --test` imports it (tests/api/field-client.test.js).

export const FORMS = Object.freeze(['entry', 'photos', 'story']);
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
 * A typed value as a number: null when empty, NaN when the server would refuse it
 * (not a number, below 0, too big, decimals on a whole number, over 100 %).
 */
export function parseValue(raw, def) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const n = Number(String(raw).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > NUMBER_MAX) return NaN;
  const kind = numberKind(def);
  if (kind === 'whole' && !Number.isInteger(n)) return NaN;
  if (kind === 'percent' && n > 100) return NaN;
  return n;
}

/** The problem key for a value parseValue refused. */
function badValueKey(raw, def) {
  const n = Number(String(raw).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) return 'form.badNumber';
  if (n > NUMBER_MAX) return 'form.tooBig';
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
 * @param {{visitDate:string, today:string, indicators:Array<{metricId:number,label:string,unit?:string,valueType?:string,required?:boolean}>, values:Record<string,string>, note:string, photoCount:number, photosNeeded?:{count:number,name:string}|null}} input
 * @returns {{metrics: Record<string, number>, problems: Array<{key:string, vars?:object, field:string}>}}
 */
export function entryProblems({ visitDate, today, indicators = [], values = {}, note = '', photoCount = 0, photosNeeded = null }) {
  const problems = [];
  const metrics = {};
  const dp = dateProblem(visitDate, today);
  if (dp) problems.push(dp);
  for (const ind of indicators) {
    const raw = values[String(ind.metricId)];
    const v = parseValue(raw, ind);
    const field = `n-${ind.metricId}`;
    if (v === null) {
      if (ind.required) problems.push({ key: 'form.needsValue', vars: { label: ind.label }, field });
    } else if (Number.isNaN(v)) problems.push({ key: badValueKey(raw, ind), vars: { label: ind.label }, field });
    else metrics[String(ind.metricId)] = v;
  }
  const needed = photosNeededProblem(photoCount, photosNeeded);
  if (needed) problems.push(needed);
  if (photoCount > MAX_PHOTOS) problems.push({ key: 'form.tooManyPhotos', field: 'photos' });
  if (!problems.length && !Object.keys(metrics).length && !String(note).trim() && !photoCount) problems.push({ key: 'form.empty', field: 'notes' });
  return { metrics, problems };
}

/** Photos form: a date and at least one photo (or as many as its check-in asks for), nothing else (brief §1.4). */
export function photosProblems({ visitDate, today, photoCount = 0, photosNeeded = null }) {
  const problems = [];
  const dp = dateProblem(visitDate, today);
  if (dp) problems.push(dp);
  const needed = photosNeededProblem(photoCount, photosNeeded);
  if (!photoCount && !needed) problems.push({ key: 'form.needPhotos', field: 'photos' });
  if (needed) problems.push(needed);
  if (photoCount > MAX_PHOTOS) problems.push({ key: 'form.tooManyPhotos', field: 'photos' });
  return problems;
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

/** The form an entry type belongs to (a Fix opens the same form). */
export function formOfEntryType(entryType) {
  if (entryType === 'photos') return 'photos';
  if (entryType === 'story') return 'story';
  return 'entry';
}

/** The entry type a new form sends: a business's Entry stays "Business numbers" (design D2). */
export function entryTypeFor(project, form) {
  if (form === 'photos') return 'photos';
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
  if (Array.isArray(project?.indicators)) {
    return project.indicators
      .map((i) => {
        const d = defs.get(String(i.metricId)) ?? {};
        return { metricId: i.metricId, label: i.label ?? d.label ?? d.key ?? '', unit: i.unit ?? d.unit ?? null, valueType: i.valueType ?? d.valueType ?? 'number', required: i.required === true };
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
      return { metricId: d.id, label: d.label ?? d.key, unit: d.unit ?? null, valueType: d.valueType ?? 'number', required: required.has(id) };
    });
}

/** True when a draft holds anything worth keeping. */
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
 * The form a check-in saved on the phone asks for, as the server types it
 * (services/checkins.js checkinFormOf): the bootstrap's `form`, else, for one the 1.0
 * app saved before servers sent it, a Story for a story, Photos for a visit asking for
 * at least one photo and nothing else, otherwise an Entry.
 */
export function savedCheckinForm(c) {
  if (FORMS.includes(c?.form)) return c.form;
  if (c?.entryType === 'story') return 'story';
  const photosOnly = c?.entryType === 'visit' && Number(c.photosRequired) >= 1 && !c.reportRequired && !(c.metricIds ?? []).length;
  return photosOnly ? 'photos' : 'entry';
}

/**
 * A version-1 draft (the old app's "u:p" / "u:p:checkin:c" records) as a version-2
 * draft, or null when it holds nothing. Its people's consents travel with it, so a
 * post started on the old app keeps them when it is sent from the new one.
 *
 * The old app let a worker tick several check-ins of any kind on one post. `checkins`
 * are the post's project's check-ins as this phone last saved them (the projects store:
 * what the old app showed). A draft that holds only photos and whose ticks are all
 * Photos check-ins becomes a Photos draft, so their To do row opens it. Any draft that
 * ticked check-ins keeps them all (`oldTicks`, todo.js postLinks): it is sent linked to
 * those it meets (as a linked form asks: its type and its photos), and never to a
 * check-in the worker did not tick, even when the ticked ones are gone from the phone
 * or the server.
 * @param {object} old the version-1 draft
 * @param {string} today
 * @param {object[]} [checkins] its project's saved check-ins
 */
export function fromOldDraft(old, today, checkins = []) {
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
    return { ...base, key: fixDraftKey(old.userId, old.revision.reportId), form: formOfEntryType(old.revision.entryType ?? old.entryType), mode: 'fix', reportId: old.revision.reportId };
  }
  const saved = new Map((Array.isArray(checkins) ? checkins : []).map((c) => [String(c?.id), c]));
  const photosOnly =
    old.entryType !== 'story' &&
    photos.length > 0 &&
    !note.trim() &&
    !hasNumbers &&
    checkinIds.length > 0 &&
    checkinIds.every((id) => saved.has(String(id)) && savedCheckinForm(saved.get(String(id))) === 'photos');
  const form = old.entryType === 'story' ? 'story' : photosOnly ? 'photos' : 'entry';
  return {
    ...base,
    ...(photosOnly ? { metrics: {}, note: '' } : {}),
    ...(checkinIds.length ? { oldTicks: true } : {}),
    key: draftKey(old.userId, old.projectId, form),
    form,
    mode: 'new',
    reportId: null,
  };
}
