// The Menu (slides in from the right) and the screens it opens: To do, Your entries,
// Settings and Contact us (brief §1.5-§1.7; field-app-prototype.html #menu, #s-todo,
// #s-mine, #s-settings, #s-contact).

import { S, tx, get, meta } from './idb.js';
import { runSync, registerBackgroundSync, canTellWifi } from './sync.js';
import { t, isDraft, LANGUAGES } from './strings.js';
import { h, fill, $, toast, ask, openSheet, blobUrl, releaseBlob, requiredMark, formatTime, todayISO } from './ui.js';
import { icon } from './icons.js';
import { state, hooks, projectById, me, load } from './state.js';
import { mineEntries, mineCounts, MINE_FILTERS } from './entries.js';
import { needsYou, checkinHref } from './todo.js';
import { prefs, setPref, TEXT_SIZES } from './prefs.js';
import { helpProblems, HELP_MAX } from './form-rules.js';
import { entryCard, projectPicture, FORM_ICON, whatWords, whenWords, kindWords } from './screens-projects.js';
import { setPhotoTarget } from './screens-forms.js';
import { APP_VERSION } from './version.js';

// ---------------------------------------------------------------------------------
// Counts the top bar and the menu show

export const todoCount = () => state.todo.length;
export const fixCount = () => mineCounts(state.entries).fix;
/** The Menu's dot (brief §1.1): something needs the worker. */
export const menuNeedsYou = () => needsYou(state.todo, todayISO()) || state.summary.errors > 0 || state.authState === 'signed_out';

// ---------------------------------------------------------------------------------
// The menu drawer

const ITEMS = [
  ['projects', 'home', 'nav.home', 'menu-home'],
  ['todo', 'todo', 'nav.todo', 'menu-todo'],
  ['mine', 'list', 'nav.mine', 'menu-mine'],
  ['settings', 'settings', 'nav.settings', 'menu-settings'],
  ['contact', 'contact', 'nav.contact', 'menu-contact'],
];

export function drawMenu() {
  const d = $('#menu');
  const who = me();
  const current = state.route.name;
  const counts = { todo: todoCount(), mine: fixCount() };
  fill(
    d,
    h(
      'div',
      { class: 'drawer__head' },
      h('span', { class: 'who who--menu', 'aria-hidden': 'true', text: who.initials }),
      h('span', { class: 'drawer__id' }, h('b', { id: 'menu-name', data: { testid: 'menu-name' }, text: who.name }), h('span', { data: { testid: 'menu-email' }, text: who.email })),
      h('button', { type: 'button', class: 'iconbtn drawer__close', 'aria-label': t('nav.close'), data: { testid: 'menu-close' }, on: { click: () => d.close() } }, icon('close')),
    ),
    h(
      'nav',
      { class: 'drawer__nav', 'aria-label': t('nav.menu') },
      ITEMS.map(([route, ic, key, testid]) => {
        const n = counts[route];
        return h(
          'a',
          { class: 'mi', href: `#${route}`, data: { testid }, 'aria-current': current === route ? 'page' : null },
          icon(ic),
          h('span', { class: 'mi__label', text: t(key) }),
          n ? h('span', { class: ['count', route === 'todo' ? 'count--wait' : 'count--bad'], data: { testid: `${testid}-count` }, text: String(n) }) : null,
        );
      }),
    ),
    h('div', { class: 'drawer__out' }, h('button', { type: 'button', class: 'mi mi--out', data: { testid: 'sign-out' }, on: { click: () => hooks.signOut() } }, icon('signout'), h('span', { class: 'mi__label', text: t('nav.signOut') }))),
  );
}

export function openMenu() {
  drawMenu();
  openSheet($('#menu'));
}

// ---------------------------------------------------------------------------------
// To do

/**
 * To do (brief §1.5): entries sent back to fix, then one row per check-in, late first,
 * then those due in the next 14 days. A check-in's row shows the project, the check-in's
 * name with its type's icon (Entry, Photos, Story) and when; tapping it opens that
 * form for the project, linked to the check-in.
 */
export function renderTodo(el) {
  const rows = state.todo;
  const today = todayISO();
  fill(
    el,
    rows.length
      ? h(
          'ul',
          { class: 'todolist', role: 'list', data: { testid: 'todo-list' } },
          rows.map((r) => {
            const p = projectById(r.projectId);
            const fix = r.kind === 'fix';
            const href = fix ? `#e/${r.entryId}/fix` : checkinHref(r);
            const what = fix
              ? h('span', { class: 'todo__what todo__what--clamp', text: r.reason || t('todo.sentBack') })
              : h('span', { class: 'todo__what' }, icon(FORM_ICON[r.form], 'todo__kind'), kindWords(r.form), h('span', { text: whatWords(r.what) }));
            return h(
              'li',
              {},
              h(
                'a',
                { class: 'todo', href, data: { testid: 'todo-row', kind: r.kind, projectId: r.projectId, checkinId: fix ? null : r.checkinId, form: fix ? null : r.form } },
                projectPicture(p, 'todo__img'),
                h('span', { class: 'todo__body' }, h('b', { text: p?.name ?? '' }), what),
                h('span', { class: ['when', `when--${r.kind}`], data: { testid: 'todo-when' }, text: fix ? t('todo.fix') : whenWords(r, today) }),
              ),
            );
          }),
        )
      : h('p', { class: 'empty', data: { testid: 'todo-empty' }, text: t('todo.empty') }),
    rows.length ? h('p', { class: 'hint', text: t('todo.hint') }) : null,
  );
}

// ---------------------------------------------------------------------------------
// Your entries

const FILTER_ICON = { fix: ['bad', 'bad'], waiting: ['wait', 'wait'], approved: ['ok', 'ok'] };

export function renderMine(el) {
  const counts = mineCounts(state.entries);
  const filter = MINE_FILTERS.includes(state.mineFilter) ? state.mineFilter : 'all';
  const list = mineEntries(state.entries, filter);
  fill(
    el,
    h(
      'div',
      { class: 'chips', role: 'group', 'aria-label': t('mine.filters') },
      MINE_FILTERS.map((f) =>
        h(
          'button',
          {
            type: 'button',
            class: ['chip', f === filter ? 'is-on' : null],
            'aria-pressed': f === filter ? 'true' : 'false',
            data: { testid: 'mine-filter', filter: f },
            on: {
              click: () => {
                state.mineFilter = f;
                renderMine(el);
                el.querySelector(`[data-filter="${f}"]`)?.focus();
              },
            },
          },
          FILTER_ICON[f] ? h('span', { class: `st st--small st--${FILTER_ICON[f][1]}`, 'aria-hidden': 'true' }, icon(FILTER_ICON[f][0])) : null,
          h('span', { text: t(`mine.${f}`) }),
          h('span', { class: 'chip__count', data: { testid: 'mine-count' }, text: String(counts[f]) }),
        ),
      ),
    ),
    list.length ? h('ul', { class: 'entries entries--mine', role: 'list', data: { testid: 'mine-list' } }, list.map((e) => entryCard(e, { showProject: true }))) : h('p', { class: 'empty', data: { testid: 'mine-empty' }, text: t('mine.empty') }),
  );
}

// ---------------------------------------------------------------------------------
// Settings

function segment(name, legendKey, options, value, onPick, iconName) {
  return h(
    'fieldset',
    { class: 'row row--seg' },
    h('legend', { class: 'row__legend' }, icon(iconName, 'row__icon'), h('span', { text: t(legendKey) })),
    h(
      'div',
      { class: 'seg' },
      options.map(([v, visible, srWord, testid, cls]) =>
        h(
          'label',
          { class: ['seg__opt', cls] },
          h('input', { type: 'radio', name, value: v, class: 'seg__input', checked: v === value, data: { testid }, on: { change: () => onPick(v) } }),
          h('span', { class: 'seg__text' }, visible, srWord ? h('span', { class: 'sr-only', text: ` ${srWord}` }) : null),
        ),
      ),
    ),
  );
}

function switchRow(id, labelKey, hintKey, checked, onChange, iconName, testid) {
  return h(
    'label',
    { class: 'row row--switch', for: id },
    icon(iconName, 'row__icon'),
    h('span', { class: 'row__grow' }, h('span', { class: 'row__label', text: t(labelKey) }), hintKey ? h('span', { class: 'row__hint', text: t(hintKey) }) : null),
    h('input', { type: 'checkbox', role: 'switch', id, class: 'switch', checked, data: { testid }, on: { change: (e) => onChange(e.currentTarget.checked) } }),
  );
}

export function renderSettings(el) {
  const who = me();
  const p = prefs();
  const uid = state.user?.id;
  const keepFocus = (sel) => () => {
    hooks.render();
    $(sel)?.focus();
  };
  fill(
    el,
    h('div', { class: 'row row--profile', data: { testid: 'settings-profile' } }, h('span', { class: 'who who--big', 'aria-hidden': 'true', text: who.initials }), h('span', { class: 'row__grow' }, h('b', { text: who.name }), h('span', { class: 'row__hint', text: who.email }))),
    segment(
      'text-size',
      'settings.textSize',
      TEXT_SIZES.map((s, i) => [s, 'A', t(`settings.${s}`), `text-size-${s}`, `seg__opt--a${i}`]),
      p.textSize,
      async (v) => {
        await setPref('textSize', v, uid);
        keepFocus(`[data-testid="text-size-${v}"]`)();
        hooks.syncSoon();
      },
      'textsize',
    ),
    switchRow(
      'high-contrast',
      'settings.contrast',
      'settings.contrastHint',
      p.highContrast,
      async (on) => {
        await setPref('highContrast', on, uid);
      },
      'contrast',
      'high-contrast',
    ),
    segment(
      'language',
      'settings.language',
      LANGUAGES.map((l) => [l, t(l === 'en' ? 'settings.english' : 'settings.pijin'), null, `lang-${l}`, null]),
      p.language,
      async (v) => {
        await setPref('language', v, uid);
        hooks.applyStrings();
        keepFocus(`[data-testid="lang-${v}"]`)();
        hooks.syncSoon();
      },
      'globe',
    ),
    isDraft('pis') ? h('p', { class: 'note-line', data: { testid: 'pijin-draft-note' }, text: t('settings.draft') }) : null,
    // Only where the phone can tell Wi-Fi from mobile data (Chrome on Android). On an
    // iPhone the switch would hold every photo for good, so it is not offered and a
    // stored "on" is ignored (final sweep FP-3, sync.js canTellWifi).
    canTellWifi()
      ? switchRow(
          'wifi-only',
          'settings.wifi',
          null,
          state.wifiOnly,
          async (on) => {
            state.wifiOnly = on;
            await meta.set('wifiOnly', on);
            if (!on) hooks.syncSoon();
          },
          'wifi',
          'wifi-only',
        )
      : h('p', { class: 'note-line', data: { testid: 'wifi-unknown' }, text: t('settings.wifiUnknown') }),
    state.installPrompt ? h('button', { type: 'button', class: 'btn btn--ghost', data: { testid: 'install' }, on: { click: () => hooks.install() } }, t('settings.install')) : null,
    h('p', { class: 'note-line' }, state.lastSyncedAt ? `${t('settings.lastSync', { time: formatTime(state.lastSyncedAt) })} · ` : '', t('app.version', { v: APP_VERSION })),
  );
}

// ---------------------------------------------------------------------------------
// Contact us

let contact = null;
function contactDraft() {
  if (!contact || contact.userId !== state.user?.id) contact = { userId: state.user?.id, phone: state.boot.user?.phone ?? state.lastHelpPhone ?? '', message: '', photos: [] };
  return contact;
}

export function renderContact(el) {
  const who = me();
  const c = contactDraft();
  const grid = h('div', { class: 'add-photos', id: 'photos' });
  const drawGrid = () =>
    fill(
      grid,
      c.photos.map((ph) =>
        h(
          'span',
          { class: 'add-photos__item', data: { testid: 'contact-picture' } },
          h('img', { class: 'add-photos__img', src: blobUrl(ph.thumb, `help:${ph.id}`), alt: t('contact.picture') }),
          h(
            'button',
            {
              type: 'button',
              class: 'add-photos__remove',
              'aria-label': t('contact.removePicture'),
              data: { testid: 'contact-remove-picture' },
              on: {
                click: () => {
                  releaseBlob(`help:${ph.id}`);
                  c.photos.length = 0;
                  drawGrid();
                  $('#add-photo')?.focus();
                },
              },
            },
            icon('close'),
          ),
        ),
      ),
      c.photos.length
        ? null
        : h('button', { type: 'button', class: 'add-photos__slot', id: 'add-photo', 'aria-label': t('contact.addPicture'), data: { testid: 'contact-add-picture' }, on: { click: () => (state.storage === 'full' ? toast(t('form.phoneFull')) : $('#photo-input-one').click()) } }, icon('camera')),
      h('p', { class: 'add-photos__busy', id: 'photo-busy', role: 'status', hidden: true }),
    );
  drawGrid();
  setPhotoTarget({ photos: c.photos, existing: 0, max: 1, opts: { maxPx: 1280, quality: 0.7 }, save: async () => {}, redraw: drawGrid });
  const field = (id, key, input, extra) => [h('label', { class: 'f', for: id }, t(key), extra ?? null), input];
  fill(
    el,
    failedHelpBox(),
    h('div', { id: 'form-problems', class: 'problems', role: 'alert', tabindex: '-1', data: { testid: 'form-problems' } }),
    field('contact-name', 'contact.name', h('input', { id: 'contact-name', class: 't', type: 'text', readonly: true, value: who.name, data: { testid: 'contact-name' } })),
    field('contact-email', 'contact.email', h('input', { id: 'contact-email', class: 't', type: 'email', readonly: true, value: who.email, data: { testid: 'contact-email' } })),
    field(
      'contact-phone',
      'contact.phone',
      h('input', { id: 'contact-phone', class: 't', type: 'tel', autocomplete: 'tel', maxlength: 40, value: c.phone ?? '', data: { testid: 'contact-phone' }, on: { input: (e) => (c.phone = e.currentTarget.value) } }),
      h('span', { class: 'f__optional', text: ` ${t('contact.optional')}` }),
    ),
    h('p', { class: 'field__error', id: 'contact-phone-err', hidden: true }),
    field(
      'message',
      'contact.message',
      h('textarea', { id: 'message', class: 't', required: true, maxlength: HELP_MAX, placeholder: t('contact.messageHint'), value: c.message, data: { testid: 'contact-message' }, on: { input: (e) => (c.message = e.currentTarget.value) } }),
      requiredMark(),
    ),
    h('p', { class: 'field__error', id: 'message-err', hidden: true }),
    h('p', { class: 'f', text: t('contact.picture') }),
    grid,
    h('button', { type: 'button', class: 'btn btn--send', data: { testid: 'contact-send' }, on: { click: () => saveHelp() } }, icon('send'), h('span', { text: t('form.send') })),
  );
}

/**
 * Messages the server refused (state 'error': a 4xx other than sign-in, e.g. a picture
 * it would not take or an id it already holds from someone else). They never retry by
 * themselves, and the error banner sends the worker here, so each one is listed with
 * "Send again" (a fresh copy with a new id, so an id clash cannot repeat) and Delete.
 */
function failedHelpBox() {
  const failed = (state.outbox.help ?? []).filter((x) => x.state === 'error');
  if (!failed.length) return null;
  return h(
    'div',
    { class: 'why why--top', data: { testid: 'contact-failed' } },
    h('p', { class: 'why__title' }, icon('speech'), h('span', { text: t('contact.notSent', { count: failed.length }) })),
    failed.map((x) =>
      h(
        'div',
        { class: 'failed-help', data: { testid: 'contact-failed-item', helpId: x.id } },
        h('p', { class: 'why__text', text: x.payload?.message ?? '' }),
        h(
          'div',
          { class: 'failed-help__actions' },
          h('button', { type: 'button', class: 'linkbtn', data: { testid: 'contact-retry' }, on: { click: () => retryHelp(x) } }, t('contact.sendAgain')),
          h('button', { type: 'button', class: 'linkbtn linkbtn--danger', data: { testid: 'contact-delete' }, on: { click: () => deleteHelp(x) } }, t('form.delete')),
        ),
      ),
    ),
  );
}

async function retryHelp(x) {
  const copy = { ...x, id: crypto.randomUUID(), state: 'saved', attempts: 0, lastError: null };
  try {
    await tx(S.help, 'readwrite', (s) => {
      s[S.help].delete(x.id);
      s[S.help].put(copy);
    });
  } catch {
    toast(t('form.failed'));
    return;
  }
  await load();
  await hooks.render();
  registerBackgroundSync();
  sendHelpAndSay(copy.id);
}

/**
 * After Send on Contact us (final sweep R-6): with no signal, "Saved. It sends when
 * there is signal." at once; with signal the message goes now, and app.js says "Sent"
 * when it arrives (help-sent). Only one that is still on the phone afterwards gets
 * "Saved…".
 */
function sendHelpAndSay(id) {
  if (!navigator.onLine) {
    toast(t('contact.saved'));
    return;
  }
  runSync({ trigger: 'post', ignoreBackoff: true, wait: true })
    .then(async () => {
      if (await get(S.help, id)) toast(t('contact.saved'));
    })
    .catch(() => toast(t('contact.saved')));
}

async function deleteHelp(x) {
  const ok = await ask({ title: t('contact.deleteTitle'), message: '', yes: t('form.deleteYes'), no: t('form.deleteNo'), testid: 'contact-delete-confirm', danger: true });
  if (!ok) return;
  await tx(S.help, 'readwrite', (s) => s[S.help].delete(x.id));
  await load();
  await hooks.render();
  $('#message')?.focus();
}

let savingHelp = false;
async function saveHelp() {
  if (savingHelp) return;
  savingHelp = true;
  try {
    const c = contactDraft();
    const problems = helpProblems({ message: c.message, phone: c.phone });
    const box = $('#form-problems');
    for (const id of ['message', 'contact-phone']) {
      $(`#${id}`)?.removeAttribute('aria-invalid');
      $(`#${id}`)?.removeAttribute('aria-describedby');
      const err = $(`#${id}-err`);
      if (err) {
        err.hidden = true;
        err.textContent = '';
      }
    }
    if (problems.length) {
      fill(
        box,
        h('p', { class: 'problems__title', text: t('form.problems') }),
        h('ul', {}, problems.map((p) => h('li', {}, h('button', { type: 'button', class: 'problems__link', on: { click: () => $(`#${p.field}`)?.focus() } }, t(p.key))))),
      );
      for (const p of problems) {
        const err = $(`#${p.field}-err`);
        err.hidden = false;
        err.textContent = t(p.key);
        $(`#${p.field}`).setAttribute('aria-invalid', 'true');
        $(`#${p.field}`).setAttribute('aria-describedby', err.id);
      }
      box.focus();
      return;
    }
    fill(box);
    const owner = await meta.get('user');
    if (!owner || owner.id !== state.user?.id) {
      toast(t('form.otherUser'));
      return;
    }
    const pic = c.photos[0] ?? null;
    const phone = String(c.phone ?? '').trim();
    const row = {
      id: crypto.randomUUID(),
      userId: state.user.id,
      createdAt: new Date().toISOString(),
      payload: { message: c.message.trim(), phone: phone || null },
      picture: pic?.blob ?? null,
      thumb: pic?.thumb ?? null,
      sha256: pic?.sha256 ?? null,
      width: pic?.width ?? null,
      height: pic?.height ?? null,
      state: 'saved',
      attempts: 0,
      lastError: null,
    };
    try {
      await tx([S.help, S.meta], 'readwrite', (s) => {
        s[S.help].put(row);
        if (phone) s[S.meta].put(phone, 'lastHelpPhone');
      });
    } catch {
      toast(t('form.failed'));
      return;
    }
    if (pic) releaseBlob(`help:${pic.id}`);
    contact = null;
    setPhotoTarget(null);
    await load();
    hooks.afterHelp();
    registerBackgroundSync();
    sendHelpAndSay(row.id);
  } finally {
    savingHelp = false;
  }
}

