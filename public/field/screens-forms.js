// Add entry (brief §1.4): the sheet with two choices, and the Entry and Story forms
// (field app 2.2.0: no Photos form; an Entry with only photos takes its place), plus Fix (the Entry form filled in with a sent-back entry, the reason on top;
// sending it replaces that entry, photos included: one taken off with its × leaves the
// entry, final sweep FP-4). Everything is checked on the phone (offline too) and
// saved to the phone first: the draft as it is typed (IndexedDB `drafts`, so a camera
// app that kills the browser loses nothing), then on Send one transaction moves it
// into the outbox, and sync.js sends it when there is signal.

// Who calls it: app.js (renderForm from drawScreen; openAddSheet through hooks;
// flushDraft and closeForm on route changes; migrateOldDrafts, convertPhotosDraftsOnce
// and checkStorage at start; onPhotoFiles from the three hidden file inputs) and
// screens-menu.js (photoTiles and setPhotoTarget for Contact us).
//
// The life of a post:
//   1. Add entry > Entry or Story (or a To do / "Due now" / "Next" row, which links the
//      form to its check-in through the address #p/:id/entry/c/:checkinId).
//   2. renderForm reads the draft (IndexedDB drafts, key "user:project:form", or
//      "user:fix:entryId" for a Fix) or starts a new one, and asks for the GPS position
//      in the background.
//   3. Every keystroke and photo updates the draft object; saveDraft writes it after
//      300 ms (photos at once), and flushDraft writes the rest when the screen changes or
//      the app goes to the background.
//   4. Send: the rules in form-rules.js (date, required numbers, something present, the
//      photos the check-in asks for). Problems are listed at the top, each a button that
//      moves focus to its field (WCAG 3.3.1).
//   5. One IndexedDB transaction writes outbox_reports, outbox_photos and
//      outbox_consents and deletes the draft. The post is now safe on the phone.
//   6. The app goes back, and sync.js sends the post at once when there is signal (the
//      toast says "Sent" or "Saved").
// What the post carries for the server: see sync.js reportBody and
// src/routes/api/field.js. GPS is the worker's own position (staff-only, never public).
import { S, tx, get, del, getAll, meta, update } from './idb.js';
import { runSync, registerBackgroundSync } from './sync.js';
import { preparePhoto, PhotoError, MAX_INPUT_BYTES } from './photo.js';
import { t } from './strings.js';
import { h, fill, $, toast, openSheet, ask, blobUrl, releaseBlob, requiredMark, todayISO } from './ui.js';
import { icon } from './icons.js';
import { state, hooks, projectById, entryById, indicatorsFor, metricDef, load } from './state.js';
import { unitSuffix } from './entries.js';
import { checkinHref, whatOf, linkedCheckin, linkedCheckins, linkFromRoute, photosAsked, postLinks, unlinkedHref, isExtraPost, linkedAsksNumbers } from './todo.js';
import { FORM_ICON, checkinRows, whatWords, whenWords, kindWords, numberParts } from './screens-projects.js';
import {
  MAX_PHOTOS,
  NOTE_MAX,
  ABOUT_MAX,
  entryProblems,
  storyProblems,
  stepValue,
  draftKey,
  fixDraftKey,
  entryTypeFor,
  draftHasContent,
  fromOldDraft,
  convertPhotosDrafts,
  fixFormOf,
  withoutCheckinNumbers,
  narrowToCheckins,
  planShown,
  isRemovedText,
  unsignedText,
  signedText,
  parseValue,
} from './form-rules.js';

// Free space for this site: under 50 MB the banner warns that the phone is nearly full;
// under 15 MB no new photo is added (the banner and the photo buttons say so), so the
// phone keeps room for the posts and photos already waiting.
const MB = 1024 * 1024;
const STORAGE_LOW = 50 * MB;
const STORAGE_FULL = 15 * MB;
const GPS_OPTIONS = { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 };

/** The open form: { draft, project, entry (fix), form, el, indicators, planAsOf (the download it is drawn from) }. */
let open = null;

// ---------------------------------------------------------------------------------
// The Add entry sheet

/**
 * Add entry. The project's late and due check-ins come first, as big rows under "Due
 * now" (or "Coming up" when none is due yet), each opening its form linked to it; the
 * two choices Entry and Story stay below (call 23: the Photos choice is gone). Those two
 * make an extra entry, for no check-in, where nothing is required (field app 2.2.4,
 * DECISIONS §162); a line under them says so. Every later check-in is on the project's
 * screen (screens-projects.js nextCheckins).
 */
export function openAddSheet(projectId) {
  const d = $('#add-sheet');
  const goTo = (hash) => {
    d.close();
    hooks.go(hash);
  };
  const choice = (form, iconName, testid) =>
    h('button', { type: 'button', class: 'choice', data: { testid }, on: { click: () => goTo(`#p/${projectId}/${form}`) } }, icon(iconName), h('span', { text: t(`add.${form}`) }));
  const day = todayISO();
  const due = checkinRows(projectById(projectId));
  const now = due.some((r) => r.kind === 'late' || r.date <= day);
  fill(
    d,
    h('h2', { id: 'add-title', class: 'sr-only', text: t('add.title') }),
    due.length
      ? [
          h('h3', { class: 'sheet__h', id: 'add-due-title', data: { testid: 'add-due-title' }, text: t(now ? 'add.dueNow' : 'add.comingUp') }),
          h(
            'ul',
            { class: 'duelist', role: 'list', 'aria-labelledby': 'add-due-title', data: { testid: 'add-due' } },
            due.map((r) =>
              h(
                'li',
                {},
                h(
                  'button',
                  { type: 'button', class: 'due', data: { testid: 'add-due-row', checkinId: r.checkinId, form: r.form, kind: r.kind }, on: { click: () => goTo(checkinHref(r)) } },
                  icon(FORM_ICON[r.form], 'due__icon'),
                  h('span', { class: 'due__body' }, kindWords(r.form), h('b', { class: 'due__name', text: whatWords(r.what) })),
                  h('span', { class: ['when', `when--${r.kind}`], text: whenWords(r, day) }),
                ),
              ),
            ),
          ),
          h('h3', { class: 'sheet__h', text: t('add.other') }),
        ]
      : null,
    // Entry, Story (field app 2.2.0).
    h('div', { class: 'choices' }, choice('entry', 'entry', 'choose-entry'), choice('story', 'heart', 'choose-story')),
    h('p', { class: 'hint', data: { testid: 'add-extra-hint' }, text: t('add.extraHint') }),
    h('button', { type: 'button', class: 'sheet__close', data: { testid: 'add-close' }, on: { click: () => d.close() } }, t('nav.close')),
  );
  openSheet(d);
}

// ---------------------------------------------------------------------------------
// Storage and GPS (as before the redesign: §10.4, §10.5, §10.9)

// navigator.storage.estimate() for this site: quota minus usage. Called at start, before
// each batch of photos, and its result drives the storage banner (app.js).
export async function checkStorage() {
  try {
    const { quota, usage } = await navigator.storage.estimate();
    const free = quota - usage;
    state.storage = free < STORAGE_FULL ? 'full' : free < STORAGE_LOW ? 'low' : 'ok';
  } catch {
    state.storage = 'ok';
  }
  return state.storage;
}

// A position counts for a post for 60 seconds after it was taken.
const freshFix = (g) => g.status === 'captured' && Date.now() - (g.at ?? 0) < GPS_OPTIONS.maximumAge;

/** Ask for the phone's position silently (staff-only, as today); never blocks a post. */
export function locate(onFix) {
  if (!('geolocation' in navigator)) {
    state.gps = { status: 'unavailable' };
    return;
  }
  if (!freshFix(state.gps)) state.gps = { status: 'pending' };
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.gps = { status: 'captured', lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy, at: Date.now() };
      onFix?.(state.gps);
    },
    (err) => {
      if (!freshFix(state.gps)) state.gps = { status: err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable' };
    },
    GPS_OPTIONS,
  );
}

// The `gps` part of a post: the fresh position rounded to 6 decimals and its accuracy in
// metres, or no position with why ('denied', 'unavailable', or 'skipped' while still
// waiting). It goes to the server only (field_reports.gps_*, staff-only) and leaves the
// phone's history once the post is sent (sync.js finishPosts).
function gpsPayload(g = state.gps) {
  if (freshFix(g)) return { lat: Number(g.lat.toFixed(6)), lon: Number(g.lon.toFixed(6)), accuracy: Math.round(g.accuracy * 10) / 10, status: 'captured' };
  const status = g.status === 'denied' || g.status === 'unavailable' ? g.status : 'skipped';
  return { lat: null, lon: null, accuracy: null, status };
}

// ---------------------------------------------------------------------------------
// Drafts

// The debounce: one pending write at a time. pendingWrite is the write still waiting, so
// flushDraft can run it at once.
let saveTimer = null;
let pendingWrite = null;

// Write the open form's draft to IndexedDB, or delete it when it holds nothing (a new
// form with nothing typed is not kept; a Fix draft always is). `now` writes at once (a
// photo added or taken off); otherwise after 300 ms of quiet. A draft marked `gone` (sent
// to the outbox, or deleted) is never written again: a photo still being prepared when it
// went would otherwise put it back in the drafts store, holding photos already queued.
function saveDraft({ now = false, draft = open?.draft } = {}) {
  const d = draft;
  if (!d) return Promise.resolve();
  d.updatedAt = Date.now();
  const write = async () => {
    if (d.gone) return;
    if (draftHasContent(d) || d.mode === 'fix') await tx(S.drafts, 'readwrite', (s) => s[S.drafts].put(d));
    else await del(S.drafts, d.key);
  };
  if (now) {
    clearTimeout(saveTimer);
    pendingWrite = null;
    return write();
  }
  clearTimeout(saveTimer);
  pendingWrite = write;
  saveTimer = setTimeout(() => {
    pendingWrite = null;
    write();
  }, 300);
  return Promise.resolve();
}

/** Write a draft change still waiting (route changes, the page hiding). */
export function flushDraft() {
  clearTimeout(saveTimer);
  const write = pendingWrite;
  pendingWrite = null;
  return write ? write() : Promise.resolve();
}

/**
 * Drafts the old app left (one per project or check-in) become drafts of the new forms,
 * once (meta draftsV2). A converted draft never overwrites one the new app made, and
 * every draft keeps the check-ins it ticked (fromOldDraft).
 */
export async function migrateOldDrafts() {
  if (await meta.get('draftsV2')) return;
  const all = await getAll(S.drafts);
  const today = todayISO();
  const keys = new Set(all.filter((d) => d.form).map((d) => d.key));
  await tx(S.drafts, 'readwrite', (s) => {
    for (const old of all) {
      if (old.form) continue;
      const next = fromOldDraft(old, today);
      if (next && !keys.has(next.key)) {
        s[S.drafts].put(next);
        keys.add(next.key);
      }
      s[S.drafts].delete(old.key);
    }
  });
  await meta.set('draftsV2', true);
}

/**
 * Field app 2.2.0: drafts of the Photos form become Entry drafts, once (meta draftsV3;
 * form-rules.js convertPhotosDrafts says how). No photo is lost.
 */
export async function convertPhotosDraftsOnce() {
  if (await meta.get('draftsV3')) return;
  const { put, remove } = convertPhotosDrafts(await getAll(S.drafts));
  if (put.length || remove.length) {
    await tx(S.drafts, 'readwrite', (s) => {
      for (const key of remove) s[S.drafts].delete(key);
      for (const d of put) s[S.drafts].put(d);
    });
  }
  await meta.set('draftsV3', true);
}

// A new draft. The visit date starts as today on the phone's calendar.
function newDraft(project, form, checkinId) {
  return {
    key: draftKey(state.user.id, project.id, form),
    userId: state.user.id,
    projectId: project.id,
    form,
    mode: 'new',
    reportId: null,
    visitDate: todayISO(),
    metrics: {},
    note: '',
    aboutName: '',
    photos: [],
    checkinIds: checkinId ? [checkinId] : [],
    consents: {},
    updatedAt: Date.now(),
  };
}

// A Fix starts from the entry as the phone has it: its date, numbers, words and the
// photos it keeps. checkinIds stay empty: the server keeps the entry's own links.
function fixDraft(entry) {
  return {
    key: fixDraftKey(state.user.id, entry.id),
    userId: state.user.id,
    projectId: entry.projectId,
    // An old Photos entry is fixed in the Entry form.
    form: fixFormOf(entry.entryType),
    mode: 'fix',
    reportId: entry.id,
    visitDate: entry.visitDate ?? todayISO(),
    metrics: Object.fromEntries((entry.numbers ?? []).map((n) => [String(n.metricId), String(n.value)])),
    note: entry.note ?? '',
    aboutName: entry.aboutName ?? '',
    photos: [],
    // The photos the entry keeps (FP-4): its photos on the server, less any taken off.
    existing: [...(entry.photoIds ?? [])],
    checkinIds: [],
    consents: {},
    updatedAt: Date.now(),
  };
}

// ---------------------------------------------------------------------------------
// Drawing a form

function label(forId, text, extra) {
  return h('label', { class: 'f', for: forId }, text, extra ?? null);
}

// The visit date: a native date picker that cannot go past today (`max`). form-rules.js
// checks the same again on Send, since a typed date can get around `max`.
function dateField(d) {
  const input = h('input', {
    type: 'date',
    id: 'visit-date',
    class: 't t--date',
    max: todayISO(),
    required: true,
    value: d.visitDate ?? todayISO(),
    data: { testid: 'visit-date' },
    on: {
      input: (e) => {
        d.visitDate = e.currentTarget.value;
        saveDraft();
      },
    },
  });
  return [label('visit-date', t('form.date')), input, h('p', { class: 'field__error', id: 'visit-date-err', hidden: true })];
}

// One number with − and + buttons around a text box (inputmode numeric or decimal, so
// the phone shows a number keypad but a comma or a stray letter can still be typed and
// is then explained by the form, not silently dropped).
// An indicator that allows removals (DECISIONS §160) also gets a "Removed / lost"
// switch, off by default. While it is on, the draft holds the box's text with a leading
// "-" (form-rules.js signedText), so the post sends a minus number, a Fix of a minus
// number opens with the switch on, and a line under the box reads it back:
// "−2 Wash stations (removed)". The box itself always shows the number without a sign.
function indicatorField(d, ind) {
  const id = `n-${ind.metricId}`;
  const key = String(ind.metricId);
  const removable = ind.allowsRemovals === true;
  let removed = removable && isRemovedText(d.metrics[key]);
  let toggle = null;
  let readBack = null;
  const showRemoved = () => {
    if (!readBack) return;
    const v = parseValue(d.metrics[key], ind);
    const text = removed && typeof v === 'number' && !Number.isNaN(v) && v !== 0 ? numberParts({ value: v, label: ind.label, unit: ind.unit }) : null;
    readBack.hidden = !text;
    readBack.textContent = text ? `${text.value} ${text.label}` : '';
    wrap.dataset.removed = removed ? '1' : '0';
  };
  const store = () => {
    d.metrics[key] = removable ? signedText(input.value, removed) : input.value;
    showRemoved();
    saveDraft();
  };
  const input = h('input', {
    id,
    type: 'text',
    class: 'stepper__input',
    inputmode: ind.valueType === 'integer' ? 'numeric' : 'decimal',
    autocomplete: 'off',
    placeholder: '0',
    value: removable ? unsignedText(d.metrics[key]) : (d.metrics[key] ?? ''),
    'aria-required': ind.required ? 'true' : null,
    data: { testid: 'indicator-input', metricId: ind.metricId },
    on: {
      input: (e) => {
        // A minus typed into the box means the same as the switch.
        if (removable && isRemovedText(e.currentTarget.value)) {
          e.currentTarget.value = unsignedText(e.currentTarget.value);
          removed = true;
          toggle.checked = true;
        }
        store();
      },
    },
  });
  const stepBtn = (dir) =>
    h('button', {
      type: 'button',
      class: 'stepper__btn',
      text: dir < 0 ? '−' : '+',
      'aria-label': t(dir < 0 ? 'form.lessLabel' : 'form.moreLabel', { label: ind.label }),
      data: { testid: dir < 0 ? 'indicator-less' : 'indicator-more' },
      on: {
        click: () => {
          input.value = stepValue(input.value, dir);
          store();
        },
      },
    });
  if (removable) {
    const switchId = `${id}-removed`;
    toggle = h('input', {
      type: 'checkbox',
      role: 'switch',
      id: switchId,
      class: 'switch',
      checked: removed,
      'aria-label': t('form.removedLabel', { label: ind.label }),
      'aria-describedby': `${id}-removed-line`,
      data: { testid: 'indicator-removed', metricId: ind.metricId },
      on: {
        change: (e) => {
          removed = e.currentTarget.checked;
          store();
        },
      },
    });
    readBack = h('p', { class: 'removed-line', id: `${id}-removed-line`, 'aria-live': 'polite', hidden: true, data: { testid: 'indicator-removed-line' } });
  }
  const wrap = h(
    'div',
    { class: 'indicator', data: { testid: 'indicator', metricId: ind.metricId, required: ind.required ? '1' : '0', removed: removed ? '1' : '0' } },
    label(id, ind.label, [unitLabel(ind), ind.required ? requiredMark() : null]),
    h('div', { class: 'stepper' }, stepBtn(-1), input, stepBtn(1)),
    removable ? h('label', { class: 'row row--switch removed-row', for: `${id}-removed` }, h('span', { text: t('form.removed') }), toggle) : null,
    readBack,
    h('p', { class: 'field__error', id: `${id}-err`, hidden: true }),
  );
  showRemoved();
  return wrap;
}

/** The unit after an indicator's label on the form: " (litres)", " (%)" or nothing (F13). */
function unitLabel(ind) {
  const suffix = unitSuffix(ind.label, ind.unit);
  if (!suffix) return null;
  return h('span', { class: 'unit', text: suffix === '%' ? ' (%)' : suffix });
}

/**
 * The photo slots of a form. A Fix shows the entry's photos first (d.existing), each
 * with its × unless staff already approved it (`locked`), then the new ones.
 */
function photoGrid(d, { one = false, locked = new Set() } = {}) {
  const grid = h('div', { class: 'add-photos', id: 'photos', role: 'group', 'aria-labelledby': 'photos-label', data: { testid: 'draft-photos' } });
  const draw = () => {
    const existing = d.existing ?? [];
    const total = existing.length + d.photos.length;
    fill(
      grid,
      existing.map((id, i) =>
        h(
          'span',
          { class: 'add-photos__item', data: { testid: 'existing-photo-item', photoId: id } },
          h('img', { class: 'add-photos__img', src: `/media/${encodeURIComponent(id)}?size=thumb`, alt: t('form.photoN', { n: i + 1 }), data: { testid: 'existing-photo' } }),
          locked.has(id)
            ? null
            : h(
                'button',
                {
                  type: 'button',
                  class: 'add-photos__remove',
                  'aria-label': t('form.removePhoto', { n: i + 1 }),
                  data: { testid: 'remove-existing-photo' },
                  on: {
                    click: () => {
                      d.existing = (d.existing ?? []).filter((x) => x !== id);
                      saveDraft({ now: true, draft: d });
                      draw();
                      $('#add-photo')?.focus();
                    },
                  },
                },
                icon('close'),
              ),
        ),
      ),
      d.photos.map((ph, i) =>
        h(
          'span',
          { class: 'add-photos__item', data: { testid: 'draft-photo' } },
          h('img', { class: 'add-photos__img', src: blobUrl(ph.thumb, `photo:${ph.id}`), alt: t('form.photoN', { n: existing.length + i + 1 }) }),
          h(
            'button',
            {
              type: 'button',
              class: 'add-photos__remove',
              'aria-label': t('form.removePhoto', { n: existing.length + i + 1 }),
              data: { testid: 'remove-photo' },
              on: {
                click: () => {
                  releaseBlob(`photo:${ph.id}`);
                  d.photos = d.photos.filter((x) => x.id !== ph.id);
                  saveDraft({ now: true, draft: d });
                  draw();
                  $('#add-photo')?.focus();
                },
              },
            },
            icon('close'),
          ),
        ),
      ),
      (one && total >= 1) || total >= MAX_PHOTOS ? null : photoTiles({ one }),
      h('p', { class: 'add-photos__busy', id: 'photo-busy', role: 'status', hidden: !preparing, text: preparing ? t('form.preparing') : '' }),
    );
  };
  grid.redraw = draw;
  draw();
  return grid;
}

/**
 * The two ways to add photos (R44, FE §2), as two tiles with their words under the
 * icons: Take photo opens the camera (#photo-camera, capture="environment"), Choose
 * photos the phone's photos (#photo-input, several at once; #photo-input-one where the
 * form holds one). The Choose tile keeps id="add-photo", where a photo problem points.
 * Contact us draws the same tiles (screens-menu.js).
 * @param {{one?: boolean, testids?: [string, string]}} [opts]
 */
export function photoTiles({ one = false, testids = ['add-photo-camera', 'add-photo'] } = {}) {
  const tile = (which, iconName, words, testid, id) =>
    h(
      'button',
      { type: 'button', class: 'add-photos__slot add-photos__slot--tile', id, data: { testid }, on: { click: () => pickPhotos(which) } },
      icon(iconName),
      h('span', { class: 'add-photos__word', text: words }),
    );
  return [
    tile('camera', 'camera', t('form.takePhoto'), testids[0], null),
    tile(one ? 'one' : 'many', 'image', t(one ? 'form.choosePhoto' : 'form.choosePhotos'), testids[1], 'add-photo'),
  ];
}

// True while photos are being shrunk. The photo tiles are disabled meanwhile and a
// status line says "Getting the photo ready…".
let preparing = false;
const PICKERS = { camera: '#photo-camera', one: '#photo-input-one', many: '#photo-input' };
function pickPhotos(which) {
  if (preparing) return;
  if (state.storage === 'full') return toast(t('form.phoneFull'));
  // Kept inside the tap's user activation: waiting for anything first makes mobile
  // browsers refuse to open the picker.
  $(PICKERS[which] ?? PICKERS.many).click();
}

/** Files from either picker, for whichever form (or Contact us) is open. */
// `photoTarget` says where the photos go: the open form's draft or Contact us. Each file
// is checked (storage, the form's photo limit, 25 MB), shrunk by photo.js, given a new
// UUID (the id the server will store it under) and saved with the draft right away.
export async function onPhotoFiles(e) {
  const input = e.currentTarget;
  const files = [...(input.files ?? [])];
  input.value = '';
  const target = photoTarget;
  if (!files.length || !target) return;
  if ((await checkStorage()) === 'full') return toast(t('form.phoneFull'));
  setPreparing(true);
  try {
    for (const file of files) {
      if (target.photos.length + target.existing >= target.max) {
        toast(t('form.tooManyPhotos'));
        break;
      }
      if (file.size > MAX_INPUT_BYTES) {
        toast(t('form.photoTooBig'));
        continue;
      }
      try {
        const out = await preparePhoto(file, target.opts);
        target.photos.push({ id: crypto.randomUUID(), ...out, takenAt: new Date(file.lastModified || Date.now()).toISOString() });
        await target.save();
        target.redraw();
      } catch (err) {
        toast(err instanceof PhotoError && err.code === 'too_big' ? t('form.photoTooBig') : t('form.photoFailed'));
      }
    }
  } finally {
    setPreparing(false);
    target.redraw();
  }
}

/** Where picked photos go: { photos, existing, max, opts, save(), redraw() }. */
let photoTarget = null;
export function setPhotoTarget(target) {
  photoTarget = target;
}

function setPreparing(on) {
  preparing = on;
  const busy = $('#photo-busy');
  if (busy) {
    busy.hidden = !on;
    busy.textContent = on ? t('form.preparing') : '';
  }
  for (const slot of document.querySelectorAll('#main .add-photos__slot')) {
    slot.disabled = on;
    slot.setAttribute('aria-busy', on ? 'true' : 'false');
  }
}

/**
 * Draw a form. route: { form: 'entry'|'story', projectId, checkinId, unlinked } for a
 * new one, or { fixId } for a Fix (an old Photos entry is fixed in the Entry form).
 */
// Draws into the screen-entry or screen-story section. Answers "not found" when the
// project is not on the phone (a draft or deleted project, or one the worker no longer
// works on) or the entry to fix is not this person's.
export async function renderForm(el, route) {
  let entry = null;
  let project;
  let form;
  let key;
  if (route.fixId) {
    entry = entryById(route.fixId);
    if (!entry || !entry.mine) return fill(el, h('p', { class: 'empty', data: { testid: 'not-found' }, text: t('entry.notFound') }));
    project = projectById(entry.projectId);
    if (!project) return fill(el, h('p', { class: 'empty', data: { testid: 'not-found' }, text: t('entry.notAssigned') }));
    form = fixFormOf(entry.entryType);
    key = fixDraftKey(state.user.id, entry.id);
  } else {
    project = projectById(route.projectId);
    if (!project) return fill(el, h('p', { class: 'empty', data: { testid: 'not-found' }, text: t('project.notFound') }));
    form = route.form;
    key = draftKey(state.user.id, project.id, form);
  }
  let draft = (await get(S.drafts, key)) ?? (entry ? fixDraft(entry) : newDraft(project, form, null));
  // A Fix draft of a Photos entry saved by 2.1.x (draftsV3 converts it too).
  if (draft.form === 'photos') draft.form = 'entry';
  draft.photos ??= [];
  draft.metrics ??= {};
  // A Fix keeps the entry's photos it still has on the server (staff may have rejected
  // one since the draft was saved; a draft from before FP-4 has no list yet), and
  // always the ones staff approved, which the server never takes off.
  const locked = new Set(entry?.approvedPhotoIds ?? []);
  if (entry) {
    const onServer = entry.photoIds ?? [];
    draft.existing = [...new Set([...(draft.existing ?? onServer).filter((id) => onServer.includes(id)), ...locked])];
  }
  // A To do row, a "Due now" row or a project's "Next" passes its check-in: the post
  // covers it (DECISIONS overnight), when it is one this form answers. Linking it again
  // undoes an earlier × and the old app's ticks; the address a × leaves keeps the post
  // unlinked (todo.js linkFromRoute).
  if (!entry) linkFromRoute(draft, project, form, route);
  // The project's indicators (the admin's choice, brief §1.4), plus on the Entry form
  // any number the check-in this entry is for asks for that is not one of them (a plan
  // made before the project had indicators), so the worker can always give what To do
  // asked for; for a draft the 1.0 app left, those of each check-in it ticked. Those
  // (`forCheckin`) go again with the check-in's × (withoutCheckinNumbers).
  // An extra entry (field app 2.2.4, DECISIONS §162): a new post for no check-in, or a
  // Fix of one this phone sent for none. Nothing on it is required (every box optional;
  // it still needs a number, a note or a photo); the server agrees (services/sync.js
  // assertIndicatorsMet). A Fix of any other entry keeps the project's required marks:
  // the phone does not know which check-ins it covers, and the server holds it to theirs.
  const extra = entry ? extraFix(entry) : isExtraPost(project, draft, form);
  const indicators = indicatorsFor(project).map((i) => (extra ? { ...i, required: false } : i));
  const checkin = entry ? null : linkedCheckin(project, draft, form);
  const photosNeeded = photosNeededFor(checkin, form);
  for (const c of form === 'entry' && !entry ? linkedCheckins(project, draft, form) : []) {
    for (const id of c.metricIds ?? []) {
      if (indicators.some((i) => String(i.metricId) === String(id))) continue;
      const def = metricDef(id);
      if (def && !def.retired) indicators.push({ metricId: def.id, label: def.label ?? def.key, unit: def.unit ?? null, valueType: def.valueType ?? 'number', required: false, forCheckin: true, allowsRemovals: def.allowsRemovals === true });
    }
  }
  // A Fix replaces every number of the entry (the server rewrites them all), so a number
  // the entry holds that is not one of the project's indicators any more (removed or
  // retired since, or asked for by a check-in) stays on the form instead of being lost.
  for (const n of entry?.numbers ?? []) {
    if (indicators.some((i) => String(i.metricId) === String(n.metricId))) continue;
    const def = metricDef(n.metricId);
    indicators.push({ metricId: n.metricId, label: n.label || def?.label || def?.key || '', unit: n.unit ?? def?.unit ?? null, valueType: def?.valueType ?? n.valueType ?? 'number', required: false, allowsRemovals: def?.allowsRemovals === true });
  }
  // A check-in that picked its own indicators shows only those (form-rules.js
  // narrowToCheckins); the others are drawn hidden, and the × shows them again.
  const { shown, hidden } = form === 'entry' && !entry ? narrowToCheckins(indicators, linkedCheckins(project, draft, form)) : { shown: indicators, hidden: [] };
  const hiddenIds = new Set(hidden.map((i) => String(i.metricId)));
  // planAsOf: the download this form is drawn from (form-rules.js planShown).
  open = { draft, project, entry, form, el, indicators: shown, allIndicators: indicators, planAsOf: state.lastSyncAt ?? null };
  const grid = photoGrid(draft, { one: form === 'story', locked });
  setPhotoTarget({
    photos: draft.photos,
    // A getter: taking off one of a Fix's photos frees its place (a Story has one).
    get existing() {
      return (draft.existing ?? []).length;
    },
    max: form === 'story' ? 1 : MAX_PHOTOS,
    opts: { maxPx: state.boot.settings.photoMaxPx || 1600, quality: state.boot.settings.photoQuality || 0.7 },
    save: () => saveDraft({ now: true, draft }),
    redraw: () => grid.redraw(),
  });

  const parts = [];
  if (entry) {
    parts.push(
      h('div', { class: 'why why--top', data: { testid: 'form-why' } }, h('p', { class: 'why__title' }, icon('speech'), h('span', { text: t('entry.why') })), h('p', { class: 'why__text', text: entry.reviewComment ?? '' })),
    );
  }
  parts.push(h('p', { class: 'form__for', data: { testid: 'form-for' }, text: t('form.for', { project: project.name }) }));
  if (checkin) parts.push(checkinLine(checkin, draft, project, form, photosNeeded));
  // A Story has no number boxes and needs its text, so the line is the Entry form's.
  else if (!entry && form === 'entry') parts.push(extraLine());
  parts.push(h('div', { id: 'form-problems', class: 'problems', role: 'alert', tabindex: '-1', data: { testid: 'form-problems' } }));
  parts.push(dateField(draft));
  if (form === 'entry') {
    for (const ind of indicators) {
      const field = indicatorField(draft, ind);
      if (hiddenIds.has(String(ind.metricId))) field.hidden = true;
      parts.push(field);
    }
    parts.push(
      label('notes', t('form.notes')),
      h('textarea', {
        id: 'notes',
        class: 't',
        maxlength: NOTE_MAX,
        placeholder: t('form.notesHint'),
        data: { testid: 'notes' },
        value: draft.note,
        on: {
          input: (e) => {
            draft.note = e.currentTarget.value;
            saveDraft();
          },
        },
      }),
      photosLabel(t('form.photos'), photosNeeded),
      grid,
      photoError(),
    );
  } else {
    parts.push(
      label('story-who', t('form.storyWho')),
      h('input', {
        id: 'story-who',
        class: 't',
        type: 'text',
        maxlength: ABOUT_MAX,
        autocomplete: 'off',
        placeholder: t('form.storyWhoHint'),
        value: draft.aboutName ?? '',
        data: { testid: 'story-who' },
        on: {
          input: (e) => {
            draft.aboutName = e.currentTarget.value;
            saveDraft();
          },
        },
      }),
      label('story', t('form.storyText'), requiredMark()),
      h('textarea', {
        id: 'story',
        class: 't t--story',
        maxlength: NOTE_MAX,
        required: true,
        rows: 8,
        placeholder: t('form.storyHint'),
        value: draft.note,
        data: { testid: 'story-text' },
        on: {
          input: (e) => {
            draft.note = e.currentTarget.value;
            saveDraft();
          },
        },
      }),
      h('p', { class: 'field__error', id: 'story-err', hidden: true }),
      photosLabel(t('form.photo'), photosNeeded),
      grid,
      photoError(),
    );
  }
  parts.push(h('button', { type: 'button', class: 'btn btn--send', data: { testid: 'send' }, on: { click: () => send() } }, icon('send'), h('span', { text: t('form.send') })));
  if (!entry && draftHasContent(draft)) {
    parts.push(h('button', { type: 'button', class: 'linkbtn linkbtn--danger', data: { testid: 'delete-draft' }, on: { click: () => deleteDraft() } }, t('form.delete')));
  }
  fill(el, parts);
  if (!entry) locate();
}

/** A Fix of a post this phone sent for no check-in (no link, noAutoLink): an extra entry (§162). */
function extraFix(entry) {
  const sent = state.history.find((x) => String(x.id) === String(entry.id));
  return sent?.payload?.noAutoLink === true && !(sent.payload.checkinIds ?? []).length;
}

/**
 * The quiet line on a form for no check-in (§162): every box is optional, and it says
 * the entry still counts for a due check-in when it gives all that one asks for.
 */
const extraLine = () => h('p', { class: 'form__extra', data: { testid: 'form-extra' }, text: t('form.extra') });

/**
 * The form after its check-in's ×: an extra entry now, so no box is required any more
 * (§162). Takes the required marks off the number boxes, and adds the extra line.
 */
function becomeExtra(line) {
  if (open) {
    open.indicators = (open.indicators ?? []).map((i) => ({ ...i, required: false }));
    open.allIndicators = (open.allIndicators ?? []).map((i) => ({ ...i, required: false }));
  }
  for (const box of document.querySelectorAll('#main [data-testid="indicator"][data-required="1"]')) {
    box.dataset.required = '0';
    box.querySelector('[data-testid="indicator-input"]')?.removeAttribute('aria-required');
    const mark = box.querySelector('label .req');
    mark?.nextElementSibling?.classList.contains('sr-only') && mark.nextElementSibling.remove();
    mark?.remove();
  }
  if (open?.form === 'entry') line.replaceWith(extraLine());
  else line.remove();
}

/** What the linked check-in asks for in photos ({count, name}), or null (a Story holds one). */
function photosNeededFor(checkin, form) {
  const count = checkin ? photosAsked(checkin, form) : 0;
  return count ? { count, name: whatWords(whatOf(checkin)) } : null;
}

/**
 * The quiet line under "For {project}": the check-in this post is for ("Monthly update
 * · Due 5 Dec"), what it asks for in photos, and a small × ("Not for Monthly update")
 * that posts it without the link. The post then counts for no check-in: it says
 * noAutoLink, so neither the server nor To do on this phone links it to the earliest
 * due one of its type, which is usually this very check-in (field app 2.1.1). The
 * number boxes shown only for this check-in go with it (withoutCheckinNumbers).
 */
function checkinLine(checkin, draft, project, form, photosNeeded) {
  const day = todayISO();
  const row = { kind: checkin.state === 'overdue' || checkin.dueDate < day ? 'late' : 'soon', date: checkin.dueDate };
  const name = whatWords(whatOf(checkin));
  const line = h(
    'div',
    { class: 'form__checkin', data: { testid: 'form-checkin', checkinId: checkin.id } },
    icon(FORM_ICON[form], 'form__checkin-icon'),
    h(
      'p',
      { class: 'form__checkin-text' },
      h('span', { data: { testid: 'form-checkin-text' }, text: t('form.checkin', { name, when: whenWords(row, day) }) }),
      photosNeeded ? h('span', { class: 'form__checkin-need', data: { testid: 'form-checkin-photos' }, text: t('form.photosNeeded', { count: photosNeeded.count }) }) : null,
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'form__unlink',
        'aria-label': t('form.unlink', { name }),
        data: { testid: 'form-unlink' },
        on: {
          click: () => {
            draft.checkinIds = [];
            draft.noAutoLink = true;
            delete draft.oldTicks;
            // Its own number boxes go too: the post must not carry a number only this
            // check-in asked for (the server refuses it for good).
            const left = open?.draft === draft ? withoutCheckinNumbers(open.allIndicators ?? open.indicators, draft.metrics) : null;
            if (left) {
              // Every project indicator again, the ones this check-in left out included.
              open.indicators = left.indicators;
              open.allIndicators = left.indicators;
              for (const el of document.querySelectorAll('#main [data-testid="indicator"][hidden]')) el.hidden = false;
              draft.metrics = left.metrics;
              for (const ind of left.removed) document.querySelector(`#main [data-testid="indicator"][data-metric-id="${CSS.escape(String(ind.metricId))}"]`)?.remove();
            }
            saveDraft({ now: true, draft });
            // The address stops naming the check-in and says the × was tapped, so Back
            // to this form, a reload, or the browser closing while the camera is open
            // keeps the post unlinked, even before it holds anything for the draft to
            // keep (todo.js unlinkedHref); tapping the row again links it again.
            const hash = unlinkedHref(project.id, form);
            history.replaceState(history.state, '', hash);
            state.route = { ...state.route, checkinId: null, unlinked: true, hash };
            becomeExtra(line);
            for (const mark of document.querySelectorAll('#main .photos-mark')) mark.remove();
            toast(t(left?.removed.length ? 'form.unlinkedNumbers' : 'form.unlinked', { name }));
            $('#title').focus();
          },
        },
      },
      icon('close'),
    ),
  );
  return line;
}

/** "Required" on the photos' label while the linked check-in asks for photos. */
const photosMark = () => h('span', { class: 'photos-mark' }, requiredMark());

/**
 * The photos' heading. The two tiles under it are buttons with their own words, so the
 * heading names their group (role="group" on the grid) instead of being a <label>.
 */
const photosLabel = (words, photosNeeded) => h('p', { class: 'f', id: 'photos-label' }, words, photosNeeded ? photosMark() : null);

/** The photo slots' error line (F17), outside the grid so a redraw keeps it. */
const photoError = () => h('p', { class: 'field__error', id: 'add-photo-err', hidden: true });

// "Delete draft" on a new form (asks first). The draft's photo blobs go with it.
async function deleteDraft() {
  if (!open) return;
  const ok = await ask({ title: t('form.deleteTitle'), message: '', yes: t('form.deleteYes'), no: t('form.deleteNo'), testid: 'delete-confirm', danger: true });
  if (!ok || !open) return;
  clearTimeout(saveTimer);
  pendingWrite = null;
  for (const ph of open.draft.photos) releaseBlob(`photo:${ph.id}`);
  // A photo still being prepared must not write the deleted draft back (saveDraft).
  open.draft.gone = true;
  await del(S.drafts, open.draft.key);
  hooks.render();
}

// ---------------------------------------------------------------------------------
// Send

// The problem list (#form-problems, role alert) and each field's own error line, linked
// with aria-describedby and aria-invalid; then focus moves to the list so a screen
// reader reads it.
function showProblems(problems) {
  const box = $('#form-problems');
  for (const el of document.querySelectorAll('#main [aria-invalid]')) el.removeAttribute('aria-invalid');
  for (const el of document.querySelectorAll('#main .field__error')) {
    el.hidden = true;
    el.textContent = '';
  }
  for (const el of document.querySelectorAll('#main .add-photos__slot.is-invalid')) el.classList.remove('is-invalid');
  if (!problems.length) {
    fill(box);
    return;
  }
  const fieldId = (f) => (f === 'date' ? 'visit-date' : f === 'notes' ? 'notes' : f === 'photos' ? 'add-photo' : f);
  fill(
    box,
    h('p', { class: 'problems__title', text: t('form.problems') }),
    h(
      'ul',
      {},
      problems.map((p) =>
        h(
          'li',
          {},
          h('button', { type: 'button', class: 'problems__link', on: { click: () => document.getElementById(fieldId(p.field))?.focus() } }, t(p.key, p.vars)),
        ),
      ),
    ),
  );
  for (const p of problems) {
    const input = document.getElementById(fieldId(p.field));
    const err = document.getElementById(`${fieldId(p.field)}-err`);
    if (input && input.tagName !== 'BUTTON') input.setAttribute('aria-invalid', 'true');
    // The photo slot is a button: its error shows as a red dashed edge instead (F17).
    if (input?.classList.contains('add-photos__slot')) input.classList.add('is-invalid');
    if (err) {
      err.hidden = false;
      err.textContent = t(p.key, p.vars);
      input?.setAttribute('aria-describedby', err.id);
    }
  }
  box.focus();
}

// A double tap on Send must not save the post twice. Nor does Send go while photos are
// still being prepared: the post would leave without them, and the photos still coming
// would land in a draft already moved to the outbox.
let sending = false;
async function send() {
  if (sending || !open) return;
  if (preparing) {
    toast(t('form.preparing'));
    return;
  }
  sending = true;
  try {
    await savePost();
  } finally {
    sending = false;
  }
}

// Send. Validate, check the phone still belongs to the person who drew the form, then
// move the draft into the outbox in one transaction. Ids are UUIDs made here: the
// server is idempotent on them, so a retry can never create a second entry.
async function savePost() {
  const { draft: d, project: p, entry, form, indicators, planAsOf: drawnAt } = open;
  const today = todayISO();
  const kept = entry ? (d.existing ?? entry.photoIds ?? []) : [];
  const existing = kept.length;
  // The check-in this post is for, while the phone still lists it as open: one that
  // left the list (another entry covered it) is dropped, and the post goes as an extra
  // entry: the server links it to a due one only if it gives all that one asks for
  // (postLinks, §162).
  const checkin = entry ? null : linkedCheckin(p, d, form);
  const photosNeeded = photosNeededFor(checkin, form);
  const photoCount = d.photos.length + existing;
  // A Fix of a post sent after the × keeps it from being linked as well (the server
  // links a Fix with no check-in otherwise), while this phone's history still has that
  // post: not after 60 days, a sign-out or the session ending (sync.js clearCachedData),
  // nor on another phone.
  const links = entry
    ? { checkinIds: [], noAutoLink: state.history.some((x) => String(x.id) === String(entry.id) && x.payload?.noAutoLink === true) }
    : postLinks(p, d, form, { photoCount });
  let problems;
  let metrics = {};
  // A photos update is spared the required numbers unless a check-in it goes linked to
  // asks for numbers (form-rules.js entryProblems). A Fix sends no link; the server
  // checks the ones the entry keeps.
  // Every check-in the phone has, the later ones included (a form opened from the
  // project's Check-ins may be for one past the 14 days, §162).
  const numbersAsked = linkedAsksNumbers(p, links.checkinIds);
  if (form === 'entry') ({ metrics, problems } = entryProblems({ visitDate: d.visitDate, today, indicators, values: d.metrics, note: d.note, photoCount, photosNeeded, numbersAsked }));
  else problems = storyProblems({ visitDate: d.visitDate, today, text: d.note, photoCount, photosNeeded });
  showProblems(problems);
  if (problems.length) return;

  // Someone else may have signed in on this phone since the screen was drawn: a post
  // saved under the previous person's id would be sent from their account (§10.10).
  const owner = await meta.get('user');
  if (!owner || owner.id !== state.user.id || d.userId !== state.user.id) {
    toast(t('form.otherUser'));
    hooks.reload();
    return;
  }

  const createdAt = new Date().toISOString();
  // The plan the form showed, not a newer one a sync fetched while it stayed open.
  const planAsOf = planShown(drawnAt, await meta.get('lastSyncAt'));
  const id = crypto.randomUUID();
  const newPhotoIds = d.photos.map((x) => x.id);
  const consents = Object.values(d.consents ?? {});
  const payload = {
    form,
    // A Fix keeps its entry's type, except an old Photos entry, which is sent as an
    // Entry (its photos kept; the server refuses form entry with type photos).
    entryType: entry && entry.entryType !== 'photos' ? entry.entryType : entryTypeFor(p, form),
    visitDate: d.visitDate,
    note: String(d.note ?? '').trim(),
    aboutName: form === 'story' ? String(d.aboutName ?? '').trim() || null : null,
    checkinIds: links.checkinIds,
    metrics: form === 'entry' ? metrics : {},
    gps: entry ? null : gpsPayload(),
    consentIds: consents.map((c) => c.id),
    // A Fix lists every photo the entry keeps: one left out is taken off (FP-4).
    photoIds: [...kept, ...newPhotoIds],
    planAsOf,
  };
  if (links.noAutoLink) payload.noAutoLink = true;
  if (entry) Object.assign(payload, { revisionOf: entry.id, revisionId: id, baseVersion: entry.version ?? 1 });

  clearTimeout(saveTimer);
  pendingWrite = null;
  try {
    // One transaction: the post and its photos land together or not at all, and the
    // draft only goes once they are safely in the outbox (§10.6).
    await tx([S.reports, S.photos, S.consents, S.drafts], 'readwrite', (s) => {
      for (const c of consents) s[S.consents].put({ id: c.id, userId: state.user.id, payload: c, state: 'saved' });
      s[S.reports].put({ id, userId: state.user.id, projectId: p.id, createdAt, payload, checkins: [], state: 'saved', attempts: 0, lastError: null, sentAt: null });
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
          // No questions about the photos (brief §1.4): staff decide at review, and
          // nothing reaches the website until they mark it OK.
          peopleInPhoto: ph.peopleInPhoto ?? 'unknown',
          keepInternal: ph.keepInternal ?? false,
          consentIds: ph.consentIds ?? [],
          takenAt: ph.takenAt,
          state: 'waiting',
          attempts: 0,
        });
      }
      s[S.drafts].delete(d.key);
    });
  } catch {
    toast(t('form.failed'));
    return;
  }
  // The draft is in the outbox now: nothing may write it back (saveDraft).
  d.gone = true;
  // A position that arrives while the post is still on the phone fills in one it went
  // without (§10.5); a Fix keeps the original visit's.
  if (!entry) locate((fix) => update(S.reports, id, (r) => (r && r.state === 'saved' && r.payload.gps && r.payload.gps.status !== 'captured' ? { ...r, payload: { ...r.payload, gps: gpsPayload(fix) } } : r)));
  open = null;
  await load();
  hooks.afterSend(p.id);
  registerBackgroundSync();
  sendAndSay(id, entry ? entry.id : id).catch(() => toast(t('form.saved')));
}

/**
 * After Send (final sweep R-6, the prototype's "Sent"): with no signal, "Saved. It
 * sends when there is signal." at once; with signal, the entry goes now and the toast
 * says "Sent" once SRCA has it (its photos follow), or "Saved…" when it could not go.
 */
async function sendAndSay(reportId, historyId) {
  if (!navigator.onLine) {
    toast(t('form.saved'));
    return;
  }
  const run = runSync({ trigger: 'post', ignoreBackoff: true, wait: true });
  toast(t((await reached(reportId, historyId, run)) ? 'form.sent' : 'form.saved'));
}

/**
 * True once the server has the post: its outbox row is 'sent' (the report goes before
 * any photo, sync.js), or the row moved to history. False when the run ends without it.
 */
// Polls IndexedDB every 250 ms for up to 30 s while the follow-up run works.
async function reached(reportId, historyId, run) {
  let done = false;
  run.then(
    () => (done = true),
    () => (done = true),
  );
  const giveUpAt = Date.now() + 30_000;
  for (;;) {
    const finished = done;
    const r = await get(S.reports, reportId);
    if (!r) return Boolean(await get(S.history, historyId));
    if (r.state === 'sent') return true;
    if (r.state === 'error' || finished || Date.now() > giveUpAt) return false;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** True while a form is on screen (sync events must not redraw it). */
export const formOpen = () => open !== null;
export function closeForm() {
  open = null;
  setPhotoTarget(null);
}
