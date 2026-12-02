// The Projects home, a project, its full-screen map, one entry in full and the photo
// viewer (brief §1.2, §1.3; field-app-prototype.html #s-home, #s-project, #s-map,
// #s-detail). Built with createElement and textContent only: names, notes and staff
// reasons come from the server and must never become markup.

import { t } from './strings.js';
import { h, fill, $, toast, openSheet, blobUrl, formatDay, formatNumber } from './ui.js';
import { icon, focusIcon, STATUS_ICON, STATUS_CLASS } from './icons.js';
import { state, hooks, projectById, entryById, today, settings } from './state.js';
import { projectEntries, flaggedProjects, unitSuffix } from './entries.js';
import { projectTag, projectRows as openCheckins, checkinHref } from './todo.js';
import { locationBlock, mapScreen } from './location.js';

// ---------------------------------------------------------------------------------
// Check-ins: the words To do, the Add entry sheet, a form and a project share

/** The icon of each type of entry (the Add entry sheet's two choices; 'photos' for an old Photos entry). */
export const FORM_ICON = Object.freeze({ entry: 'entry', photos: 'camera', story: 'heart' });

/** A check-in's name ("Monthly update"), or words from how often it comes. */
export const whatWords = (what) => (what?.key ? t(what.key) : what?.text || t('todo.update'));

/** When a check-in is due: "Late · 28 Nov", "Due today", "Due 5 Dec". */
export function whenWords(row, day = today()) {
  if (row.kind === 'late') return t('todo.late', { date: formatDay(row.date) });
  return row.date === day ? t('todo.dueToday') : t('todo.due', { date: formatDay(row.date) });
}

/** A project's open check-ins (To do's rows for it), less what this phone already covers. */
export const checkinRows = (p) => (p ? openCheckins(p, { today: today(), covered: state.covered }) : []);

/** The type of a check-in, for screen readers ("Photos: "), before its name. */
export const kindWords = (form) => h('span', { class: 'sr-only', text: `${t(`add.${form}`)}: ` });

// ---------------------------------------------------------------------------------
// Shared pieces

/** A project's picture: its cover thumbnail on the phone, else its focus-area icon. */
export function projectPicture(p, cls) {
  const url = p?.coverThumb ? blobUrl(p.coverThumb, `cover:${p.id}:${p.coverThumbUrl}`) : null;
  if (url) return h('img', { class: cls, src: url, alt: '', width: 76, height: 76 });
  return h('span', { class: `${cls} ${cls}--icon`, 'aria-hidden': 'true' }, focusIcon(p?.focus));
}

/** A server photo's thumbnail URL (the service worker keeps these for offline use). */
export const thumbUrl = (id) => `/media/${encodeURIComponent(id)}?size=thumb`;
/** Full size online; the thumbnail on a weak or saving connection, or offline. */
export function photoUrl(id) {
  if (navigator.onLine && !navigator.connection?.saveData) return `/media/${encodeURIComponent(id)}`;
  return thumbUrl(id);
}

/** Thumbnails of an entry: its photos on the server, then those still on this phone. */
function entryThumbs(e) {
  return [...(e.photoIds ?? []).map((id) => ({ key: id, src: thumbUrl(id) })), ...(e.localPhotos ?? []).map((ph) => ({ key: ph.id, src: blobUrl(ph.thumb, `photo:${ph.id}`) }))];
}

/**
 * The person mark of an entry: their initials, or a person icon for an account with no
 * name (example entries; final sweep F16), never a "?".
 */
function whoMark(e, cls) {
  const initials = e.by?.initials && e.by.initials !== '?' ? e.by.initials : '';
  return h('span', { class: cls, 'aria-hidden': 'true' }, initials || icon('person'));
}

/** "12 People served", "31% Progress…", "5 Water used (litres)" (F13). */
function numberParts(n) {
  const suffix = unitSuffix(n.label, n.unit);
  const value = `${formatNumber(n.value)}${suffix === '%' ? '%' : ''}`;
  return { value, label: suffix === '%' ? n.label : `${n.label}${suffix}` };
}

function statusMark(status, cls = 'st') {
  return h('span', { class: `${cls} ${cls}--${STATUS_CLASS[status] ?? 'wait'}`, data: { testid: 'entry-status', status } }, icon(STATUS_ICON[status] ?? 'wait'), h('span', { class: 'sr-only', text: t(`entry.status.${status}`) }));
}

function whyBox(reason, testid = 'entry-why') {
  return h(
    'div',
    { class: 'why', data: { testid } },
    h('p', { class: 'why__title' }, icon('speech'), h('span', { text: t('entry.why') })),
    h('p', { class: 'why__text', text: reason ?? '' }),
  );
}

const canFix = (e) => e.mine && e.status === 'sentBack' && projectById(e.projectId);

function fixButton(e, testid = 'fix') {
  return h('a', { class: 'btn btn--fix', href: `#e/${e.id}/fix`, data: { testid, entryId: e.id } }, icon('fix'), h('span', { text: t('entry.fix') }));
}

/** The title line of a card: the person (on a project) or the project (Your entries). */
function cardTitle(e, showProject) {
  if (showProject) return projectById(e.projectId)?.name ?? '';
  // An account that never set its name (an invited one, in demo data) still gets a word.
  return e.by?.name || (e.mine ? t('entry.you') : t('entry.someone'));
}

/** One entry as a card (prototype .entry). The whole card opens it; Fix sits above. */
export function entryCard(e, { showProject = false, extra = null } = {}) {
  const thumbs = entryThumbs(e);
  const shown = thumbs.slice(0, 4);
  const kind = e.form === 'photos' || e.form === 'story' ? t(`entry.kind.${e.form}`) : null;
  return h(
    'li',
    { class: ['entry', `entry--${STATUS_CLASS[e.status] ?? 'wait'}`], data: { testid: 'entry-card', entryId: e.id, status: e.status } },
    h(
      'div',
      { class: 'entry__head' },
      whoMark(e, 'who'),
      h('span', { class: 'entry__who' }, h('b', { text: cardTitle(e, showProject) }), h('span', { class: 'entry__date', text: [formatDay(e.visitDate), kind].filter(Boolean).join(' · ') })),
      statusMark(e.status),
    ),
    e.numbers?.length
      ? h(
          'div',
          { class: 'nums' },
          e.numbers.map((n) => {
            const part = numberParts(n);
            return h('span', { class: 'num', data: { testid: 'entry-number' } }, h('b', { text: part.value }), ' ', part.label);
          }),
        )
      : null,
    e.aboutName && e.mine ? h('p', { class: 'note note--about', text: t('entry.about', { name: e.aboutName }) }) : null,
    e.note ? h('p', { class: 'note note--clamp', text: e.note }) : null,
    shown.length
      ? h(
          'div',
          { class: 'thumbs' },
          shown.map((x) => h('img', { src: x.src, alt: '', loading: 'lazy', width: 56, height: 56 })),
          thumbs.length > shown.length ? h('span', { class: 'thumbs__more', text: t('entry.more', { count: thumbs.length - shown.length }) }) : null,
        )
      : null,
    e.mine && e.status === 'sentBack' ? whyBox(e.reviewComment) : null,
    canFix(e) ? fixButton(e) : null,
    extra,
    h('a', { class: 'entry__open', href: `#e/${e.id}`, data: { testid: 'entry-open' } }, h('span', { class: 'sr-only', text: t('entry.open', { date: formatDay(e.visitDate) }) })),
  );
}

// ---------------------------------------------------------------------------------
// Projects (home)

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function projectRows() {
  const q = fold(state.search.trim());
  const list = q ? state.projects.filter((p) => fold(p.name).includes(q) || fold(p.area).includes(q)) : state.projects;
  const flagged = flaggedProjects(state.entries);
  const day = today();
  return list.map((p) => {
    const tag = projectTag(p, { today: day, covered: state.covered });
    const pill = tag
      ? h('span', {
          class: ['pill', tag.kind === 'late' ? 'pill--late' : 'pill--due'],
          data: { testid: 'project-tag', kind: tag.kind },
          text: tag.kind === 'late' ? t('home.late') : tag.today ? t('home.dueToday') : t('home.due', { date: formatDay(tag.date) }),
        })
      : null;
    return h(
      'li',
      {},
      h(
        'a',
        { class: 'proj', href: `#p/${p.id}`, data: { testid: 'project-row', projectId: p.id } },
        flagged.has(String(p.id)) ? h('span', { class: 'flag', data: { testid: 'project-flag' } }, h('span', { 'aria-hidden': 'true', text: '!' }), h('span', { class: 'sr-only', text: t('home.fixFlag') })) : null,
        projectPicture(p, 'proj__img'),
        h('span', { class: 'proj__body' }, h('b', { class: 'proj__name', text: p.name }), pill, p.area ? h('span', { class: 'proj__place' }, icon('pin'), h('span', { text: p.area })) : null),
        icon('chevron', 'proj__chev'),
      ),
    );
  });
}

function drawProjectList(el) {
  const rows = projectRows();
  fill($('#project-list', el), rows);
  const none = $('#projects-none', el);
  none.hidden = rows.length > 0;
  none.textContent = state.projects.length ? t('home.none') : t('home.empty');
  // WCAG 4.1.3: a screen reader hears how many projects the search left (the live
  // region stays in the page; only its words change, and only while searching).
  const found = $('#projects-found', el);
  const words = state.search.trim() ? (rows.length ? t('home.found', { count: rows.length }) : t('home.none')) : '';
  if (found && found.textContent !== words) found.textContent = words;
}

export function renderProjects(el) {
  if (!$('#project-search', el)) {
    const input = h('input', {
      type: 'search',
      id: 'project-search',
      class: 'search__input',
      placeholder: t('home.search'),
      'aria-label': t('home.searchLabel'),
      autocomplete: 'off',
      value: state.search,
      data: { testid: 'project-search' },
      on: {
        input: (e) => {
          state.search = e.currentTarget.value;
          drawProjectList(el);
        },
      },
    });
    fill(el, h('p', { class: 'places-note', id: 'places-note', data: { testid: 'places-note' }, hidden: !state.placesWiped, text: t('home.placesWiped') }), h('div', { class: 'search', role: 'search' }, icon('search', 'search__icon'), input), h('ul', { id: 'project-list', class: 'projlist', role: 'list' }), h('p', { id: 'projects-none', class: 'empty', data: { testid: 'projects-none' }, hidden: true }), h('p', { id: 'projects-found', class: 'sr-only', role: 'status', data: { testid: 'projects-found' } }));
  } else {
    $('#places-note', el).hidden = !state.placesWiped;
    $('#places-note', el).textContent = t('home.placesWiped');
    const input = $('#project-search', el);
    input.placeholder = t('home.search');
    input.setAttribute('aria-label', t('home.searchLabel'));
  }
  drawProjectList(el);
}

// ---------------------------------------------------------------------------------
// A project

let maps = [];
/** Stop every map on screen (route changes call this). */
export function destroyMaps() {
  for (const m of maps) m.destroy?.();
  maps = [];
}

/** The Location block (satellite map, address, Copy, Directions) from location.js. */
function locationSection(p, { full = false } = {}) {
  const ctx = { tiles: settings().mapTiles ?? null, t, toast, me: state.gps.status === 'captured' ? state.gps : null };
  const block = full ? mapScreen(p, ctx) : locationBlock(p, ctx);
  maps.push(block);
  return block.el;
}

function gallery(p) {
  const ids = p.photoIds ?? [];
  if (!ids.length) {
    const cover = p.coverThumb ? blobUrl(p.coverThumb, `cover:${p.id}:${p.coverThumbUrl}`) : null;
    if (cover) return h('div', { class: 'gallery', data: { testid: 'gallery' } }, h('ul', { class: 'gallery__list', role: 'list' }, h('li', {}, h('img', { class: 'gallery__img', src: cover, alt: t('project.photoAlt', { n: 1, total: 1 }), data: { testid: 'gallery-photo' } }))));
    return h('div', { class: 'gallery-empty', data: { testid: 'gallery-empty' } }, icon('camera'), h('span', { text: t('project.noPhotos') }));
  }
  return h(
    'div',
    { class: 'gallery', role: 'region', tabindex: '0', 'aria-label': t('project.photos'), data: { testid: 'gallery' } },
    h(
      'ul',
      { class: 'gallery__list', role: 'list' },
      ids.map((id, i) =>
        h(
          'li',
          {},
          h(
            'button',
            { type: 'button', class: 'gallery__btn', on: { click: () => openViewer(ids, i) } },
            h('img', {
              class: 'gallery__img',
              src: photoUrl(id),
              alt: t('project.photoAlt', { n: i + 1, total: ids.length }),
              loading: i < 2 ? 'eager' : 'lazy',
              data: { testid: 'gallery-photo' },
              on: { error: (e) => (e.currentTarget.src.includes('size=thumb') ? null : (e.currentTarget.src = thumbUrl(id))) },
            }),
          ),
        ),
      ),
    ),
  );
}

function notFound(el, key) {
  fill(el, h('p', { class: 'empty', data: { testid: 'not-found' }, text: t(key) }));
}

/**
 * The project's next check-ins, small, under its Entries heading: "Next: Monthly update
 * · Due 5 Dec". Each opens its form, linked to it (the same rows as To do).
 */
function nextCheckins(p) {
  const rows = checkinRows(p);
  if (!rows.length) return null;
  const day = today();
  return h(
    'div',
    { class: 'next', data: { testid: 'project-next' } },
    h('p', { class: 'next__label', id: 'next-label', text: t('project.next') }),
    h(
      'ul',
      { class: 'nextlist', role: 'list', 'aria-labelledby': 'next-label' },
      rows.map((r) =>
        h(
          'li',
          {},
          h(
            'a',
            { class: 'next__row', href: checkinHref(r), data: { testid: 'project-next-row', checkinId: r.checkinId, form: r.form, kind: r.kind } },
            icon(FORM_ICON[r.form], 'next__icon'),
            h('span', { class: 'next__what' }, kindWords(r.form), whatWords(r.what)),
            h('span', { class: ['when', 'when--small', `when--${r.kind}`], text: whenWords(r, day) }),
          ),
        ),
      ),
    ),
  );
}

export function renderProject(el, id) {
  const p = projectById(id);
  if (!p) return notFound(el, 'project.notFound');
  const list = projectEntries(state.entries, p.id);
  fill(
    el,
    gallery(p),
    h('h2', { class: 'section-h' }, icon('pin'), h('span', { text: t('project.location') })),
    locationSection(p),
    h('h2', { class: 'section-h' }, icon('list'), h('span', { text: t('project.entries') })),
    nextCheckins(p),
    list.length ? h('ul', { class: 'entries', role: 'list', data: { testid: 'project-entries' } }, list.map((e) => entryCard(e))) : h('p', { class: 'empty', data: { testid: 'no-entries' }, text: t('project.noEntries') }),
    h('button', { type: 'button', class: 'fab', data: { testid: 'add-entry' }, 'aria-haspopup': 'dialog', on: { click: () => hooks.openAddSheet(p.id) } }, icon('plus'), h('span', { text: t('project.addEntry') })),
  );
}

export function renderMap(el, id) {
  const p = projectById(id);
  if (!p) return notFound(el, 'project.notFound');
  fill(el, locationSection(p, { full: true }));
}

// ---------------------------------------------------------------------------------
// One entry in full

export function renderDetail(el, id) {
  const e = entryById(id);
  if (!e) return notFound(el, 'entry.notFound');
  const p = projectById(e.projectId);
  const photos = entryThumbs(e);
  const serverIds = e.photoIds ?? [];
  fill(
    el,
    h(
      'div',
      { class: 'det-head' },
      whoMark(e, 'who who--big'),
      h('span', {}, h('b', { data: { testid: 'detail-project' }, text: p?.name ?? '' }), h('span', { class: 'det-head__line', text: [formatDay(e.visitDate), e.by?.name ? t('entry.sentBy', { name: e.by.name }) : null].filter(Boolean).join(' · ') })),
    ),
    h('p', { class: ['status-line', `status-line--${STATUS_CLASS[e.status] ?? 'wait'}`], data: { testid: 'detail-status', status: e.status } }, statusMark(e.status), h('span', { text: t(`entry.status.${e.status}`) })),
    e.mine && e.status === 'sentBack' ? whyBox(e.reviewComment, 'detail-why') : null,
    e.numbers?.length
      ? h(
          'div',
          { class: 'big-nums' },
          e.numbers.map((n) => {
            const part = numberParts(n);
            return h('div', { class: 'big-num', data: { testid: 'detail-number', metricId: n.metricId } }, h('b', { text: part.value }), h('span', { text: part.label }));
          }),
        )
      : null,
    e.aboutName && e.mine ? h('p', { class: 'note note--big', text: t('entry.about', { name: e.aboutName }) }) : null,
    // A Story's words are its story, not notes (final sweep F14).
    e.note ? [h('h2', { class: 'section-h', text: e.form === 'story' ? t('form.storyText') : t('entry.notes') }), h('p', { class: 'note note--big', data: { testid: 'detail-note' }, text: e.note })] : null,
    photos.length
      ? [
          h('h2', { class: 'section-h', text: t('entry.photos') }),
          h(
            'ul',
            { class: 'det-photos', role: 'list' },
            photos.map((x, i) =>
              h(
                'li',
                {},
                h(
                  'button',
                  { type: 'button', class: 'det-photos__btn', on: { click: () => (i < serverIds.length ? openViewer(serverIds, i) : null) } },
                  h('img', { src: x.src, alt: t('project.photoAlt', { n: i + 1, total: photos.length }), loading: 'lazy', data: { testid: 'detail-photo' } }),
                ),
              ),
            ),
          ),
        ]
      : null,
    canFix(e) ? fixButton(e, 'detail-fix') : null,
  );
}

// ---------------------------------------------------------------------------------
// Photo viewer

let viewer = { ids: [], i: 0 };
function drawViewer() {
  const d = $('#photo-viewer');
  const { ids, i } = viewer;
  fill(
    d,
    h('h2', { id: 'viewer-title', class: 'sr-only', text: t('viewer.label', { n: i + 1, total: ids.length }) }),
    h('img', { class: 'viewer__img', src: photoUrl(ids[i]), alt: t('project.photoAlt', { n: i + 1, total: ids.length }), on: { error: (e) => (e.currentTarget.src.includes('size=thumb') ? null : (e.currentTarget.src = thumbUrl(ids[i]))) } }),
    h(
      'div',
      { class: 'viewer__bar' },
      h('button', { type: 'button', class: 'iconbtn iconbtn--light', 'aria-label': t('viewer.prev'), disabled: i === 0, on: { click: () => step(-1) } }, icon('back')),
      h('span', { class: 'viewer__count', 'aria-hidden': 'true', text: `${i + 1} / ${ids.length}` }),
      h('button', { type: 'button', class: 'iconbtn iconbtn--light viewer__next', 'aria-label': t('viewer.next'), disabled: i >= ids.length - 1, on: { click: () => step(1) } }, icon('back')),
      h('button', { type: 'button', class: 'iconbtn iconbtn--light', 'aria-label': t('nav.close'), data: { testid: 'viewer-close' }, on: { click: () => d.close() } }, icon('close')),
    ),
  );
}
function step(dir) {
  viewer.i = Math.max(0, Math.min(viewer.ids.length - 1, viewer.i + dir));
  drawViewer();
  $('#photo-viewer .viewer__bar button:not([disabled])')?.focus();
}
export function openViewer(ids, i) {
  viewer = { ids, i };
  drawViewer();
  openSheet($('#photo-viewer'));
}
