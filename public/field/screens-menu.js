// The Menu (slides in from the right) and the screens it opens: To do, Your entries,
// Settings and Contact us (brief §1.5-§1.7; field-app-prototype.html #menu, #s-todo,
// #s-mine, #s-settings, #s-contact).

// Who calls it: app.js (openMenu from the Menu button, drawMenu while it is open,
// renderTodo, renderMine, renderSettings and renderContact from drawScreen,
// menuNeedsYou for the dot, and flushContact next to flushDraft). The Menu is a
// <dialog> (index.html #menu) opened as a modal, so the browser keeps focus inside it
// and Escape closes it.
// Writes: IndexedDB meta (mineOpen, wifiOnly, the preferences through prefs.js,
// lastHelpPhone), outbox_reports and outbox_photos (Send again, Delete on a refused
// post), outbox_help (Contact us, Send again, Delete) and drafts (the Contact us draft,
// key '<userId>:help').
import { S, tx, get, meta } from './idb.js';
import { runSync, registerBackgroundSync, canTellWifi } from './sync.js';
import { t, isDraft, LANGUAGES } from './strings.js';
import { h, fill, $, toast, ask, openSheet, blobUrl, releaseBlob, requiredMark, formatLastSent, todayISO } from './ui.js';
import { icon } from './icons.js';
import { state, hooks, projectById, me, load } from './state.js';
import { mineGroups, fixCount as fixCountOf } from './entries.js';
import { needsYou, checkinHref } from './todo.js';
import { prefs, setPref, TEXT_SIZES } from './prefs.js';
import { helpProblems, HELP_MAX } from './form-rules.js';
import { entryCard, projectPicture, FORM_ICON, whatWords, whenWords, kindWords } from './screens-projects.js';
import { setPhotoTarget, photoTiles } from './screens-forms.js';
import { APP_VERSION } from './version.js';

// ---------------------------------------------------------------------------------
// Counts the top bar and the menu show

// The Menu's count on To do: every row (fix, late and due soon).
export const todoCount = () => state.todo.length;
/** The projects on this phone, for Your entries' groups (a sent-back entry of another can't be fixed). */
const onPhone = () => ({ projectIds: state.projects.map((p) => p.id) });
/** The Menu's count on Your entries: the Fix group's entries that need the worker (not "Not used"). */
export const fixCount = () => fixCountOf(state.entries, onPhone());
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

// The drawer: the person's initials, name and email, the five places (the current one
// marked aria-current="page"), counts on To do and Your entries, and Sign out at the
// foot. Links are plain hash links, so app.js's click handler routes them.
// app.js redraws it on every renderChrome (each sync start and end, online/offline)
// while it may be open: the item that had focus gets it back on its new copy, found by
// its testid (every focusable item in the drawer has one), so keyboard and screen-reader
// focus stays in the open dialog instead of falling to <body> (WCAG 2.4.3).
export function drawMenu() {
  const d = $('#menu');
  const who = me();
  const current = state.route.name;
  const counts = { todo: todoCount(), mine: fixCount() };
  const active = document.activeElement;
  const keep = active && active !== d && d.contains(active) ? active.dataset?.testid : null;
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
  if (keep) d.querySelector(`[data-testid="${keep}"]`)?.focus();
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

// The three groups' colour, icon and words (call 23, FE §3.2, DS 7.8).
const GROUP_LOOK = { fix: ['bad', 'bad'], waiting: ['wait', 'wait'], approved: ['ok', 'ok'] };

/** Remember which groups are open (IndexedDB meta mineOpen), for this phone. */
function saveOpen() {
  meta.set('mineOpen', { ...state.mineOpen }).catch(() => {});
}

/**
 * Your entries: exactly three collapsible groups, Fix (red), Waiting (brown) and
 * Approved (green), each a solid bar in its colour with white words, its icon and its
 * count. The bar is a button (aria-expanded, aria-controls) that opens and closes its
 * box in place: nothing is redrawn and the focus stays on it. An empty group is only
 * its bar, with no button ("None" for screen readers). Which groups are open is kept
 * on the phone; all three are open the first time. Rejected and withdrawn entries sit
 * at the foot of Fix under "Not used", read-only and outside its count. A sync redraw
 * keeps the open groups and the focus (data-group).
 */
export function renderMine(el) {
  const focused = document.activeElement?.closest?.('[data-testid="mine-group-toggle"]')?.dataset.group ?? null;
  const groups = mineGroups(state.entries, onPhone());
  fill(
    el,
    groups.map((g) => {
      const [ic, cls] = GROUP_LOOK[g.key];
      const listId = `mine-list-${g.key}`;
      const empty = !g.entries.length && !g.notUsed.length;
      const open = state.mineOpen[g.key] !== false;
      const words = [
        h('span', { class: 'mgroup__icon', 'aria-hidden': 'true' }, icon(ic)),
        h('span', { class: 'mgroup__word', text: t(`mine.${g.key}`) }),
        h('span', { class: 'mgroup__count', 'aria-hidden': empty ? 'true' : null, data: { testid: 'mine-count' }, text: String(g.count) }),
        empty ? h('span', { class: 'sr-only', text: t('mine.none') }) : null,
      ];
      const box = empty
        ? null
        : h(
            'div',
            { id: listId, class: 'mgroup__box', data: { testid: 'mine-group-list' }, hidden: !open },
            g.entries.length ? h('ul', { class: 'entries entries--mine', role: 'list' }, g.entries.map((e) => entryCard(e, { showProject: true, extra: e.status === 'error' ? failedActions(e) : null }))) : null,
            g.notUsed.length
              ? [
                  h('h3', { class: 'mgroup__sub', id: 'mine-not-used', data: { testid: 'mine-not-used' }, text: t('mine.notUsed') }),
                  h(
                    'ul',
                    { class: 'entries entries--mine entries--notused', role: 'list', 'aria-labelledby': 'mine-not-used' },
                    g.notUsed.map((e) => entryCard(e, { showProject: true, extra: e.gone ? h('p', { class: 'why__text', data: { testid: 'entry-gone' }, text: t('mine.notAssigned') }) : null })),
                  ),
                ]
              : null,
          );
      const bar = empty
        ? h('span', { class: 'mgroup__bar' }, words)
        : h(
            'button',
            {
              type: 'button',
              class: 'mgroup__bar mgroup__toggle',
              'aria-expanded': open ? 'true' : 'false',
              'aria-controls': listId,
              data: { testid: 'mine-group-toggle', group: g.key },
              on: {
                click: (e) => {
                  const btn = e.currentTarget;
                  const now = btn.getAttribute('aria-expanded') !== 'true';
                  btn.setAttribute('aria-expanded', now ? 'true' : 'false');
                  document.getElementById(listId).hidden = !now;
                  state.mineOpen = { ...state.mineOpen, [g.key]: now };
                  saveOpen();
                },
              },
            },
            words,
            h('span', { class: 'mgroup__chev', 'aria-hidden': 'true' }, icon('chevron')),
          );
      return h(
        'section',
        { class: ['mgroup', `mgroup--${cls}`, empty ? 'mgroup--empty' : null, open ? 'is-open' : null], data: { testid: 'mine-group', group: g.key, count: g.count } },
        h('h2', { class: 'mgroup__h' }, bar),
        box,
      );
    }),
  );
  if (focused) el.querySelector(`[data-testid="mine-group-toggle"][data-group="${focused}"]`)?.focus();
}

/**
 * Send again and Delete on an entry SRCA refused ("Couldn't send"; LE C.1 #2), as
 * Contact us offers for a message: Send again puts a fresh copy in the outbox with a
 * new id (so a clash on the id cannot repeat), Delete asks first.
 */
function failedActions(e) {
  // D8: a project made a draft or deleted (or the worker taken off it) refuses the post
  // with not_assigned; say so, so Delete is an informed choice.
  const why = h('p', { class: 'why__text', data: { testid: 'entry-refused' }, text: t(e.lastError === 'not_assigned' ? 'mine.notAssigned' : 'mine.refused') });
  return h(
    'div',
    { class: 'failed-help__actions' },
    why,
    h('button', { type: 'button', class: 'linkbtn', data: { testid: 'entry-retry' }, on: { click: () => retryPost(e.outboxId) } }, t('contact.sendAgain')),
    h('button', { type: 'button', class: 'linkbtn linkbtn--danger', data: { testid: 'entry-delete' }, on: { click: () => deletePost(e.outboxId) } }, t('form.delete')),
  );
}

// Send again on a refused post: the same post under a new outbox id (a Fix gets a new
// revisionId and keeps the entry it fixes), its photos moved to it and refused ones set
// back to 'waiting'. The old row goes in the same transaction, so the post is never
// listed twice. Then a sync starts.
async function retryPost(outboxId) {
  const r = state.outbox.reports.find((x) => x.id === outboxId);
  if (!r) return;
  const id = crypto.randomUUID();
  const payload = r.payload.revisionOf ? { ...r.payload, revisionId: id } : r.payload;
  const copy = { ...r, id, payload, state: 'saved', attempts: 0, lastError: null, sentAt: null };
  const photos = state.outbox.photos.filter((p) => p.reportId === r.id);
  try {
    await tx([S.reports, S.photos], 'readwrite', (s) => {
      s[S.reports].delete(r.id);
      s[S.reports].put(copy);
      for (const p of photos) s[S.photos].put({ ...p, reportId: id, state: p.state === 'error' ? 'waiting' : p.state });
    });
  } catch {
    toast(t('form.failed'));
    return;
  }
  await load();
  await hooks.render();
  $(`[data-testid="mine-group-toggle"][data-group="waiting"]`)?.focus();
  registerBackgroundSync();
  runSync({ trigger: 'post', ignoreBackoff: true }).catch(() => {});
}

// Delete on a refused post: asks first, then removes the post and its photos from the
// phone for good. It never reached SRCA, so nothing on the server changes.
async function deletePost(outboxId) {
  const ok = await ask({ title: t('mine.deleteTitle'), message: t('mine.deleteText'), yes: t('form.deleteYes'), no: t('form.deleteNo'), testid: 'entry-delete-confirm', danger: true });
  if (!ok) return;
  const photos = state.outbox.photos.filter((p) => p.reportId === outboxId).map((p) => p.id);
  await tx([S.reports, S.photos], 'readwrite', (s) => {
    s[S.reports].delete(outboxId);
    for (const id of photos) s[S.photos].delete(id);
  });
  await load();
  await hooks.render();
  $('[data-testid="mine-group-toggle"][data-group="fix"]')?.focus();
}

// ---------------------------------------------------------------------------------
// Settings

// A row of radio buttons drawn as a segmented control (text size, language): a fieldset
// and legend for screen readers. The radios are see-through but still there, so they
// stay focusable and work with the arrow keys; the chosen option's label is filled and
// the focused one outlined (field.css .seg).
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

// An on/off setting: a real checkbox with role="switch" inside its label.
function switchRow(id, labelKey, hintKey, checked, onChange, iconName, testid) {
  return h(
    'label',
    { class: 'row row--switch', for: id },
    icon(iconName, 'row__icon'),
    h('span', { class: 'row__grow' }, h('span', { class: 'row__label', text: t(labelKey) }), hintKey ? h('span', { class: 'row__hint', text: t(hintKey) }) : null),
    h('input', { type: 'checkbox', role: 'switch', id, class: 'switch', checked, data: { testid }, on: { change: (e) => onChange(e.currentTarget.checked) } }),
  );
}

// Settings: text size and language (saved on the phone and queued for the account,
// prefs.js), high contrast (this phone only), "Wi-Fi only" (only where the phone can
// tell Wi-Fi apart), Install (when Chrome offers it), last sync time and the app
// version. A change redraws the screen and puts focus back on the chosen option.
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
    h('p', { class: 'note-line' }, state.lastSyncedAt ? `${t('settings.lastSync', { time: formatLastSent(state.lastSyncedAt) })} · ` : '', t('app.version', { v: APP_VERSION })),
  );
}

// ---------------------------------------------------------------------------------
// Contact us

// The Contact us form's state: its phone, message and one picture. It is kept in memory
// while the person moves around the app, and in the drafts store as
// { key: '<userId>:help', form: 'help', userId, phone, message, photos }, as the forms'
// drafts are (idb.js drafts): Android often kills the browser while the camera is open,
// and a message held only in page memory would be lost with it. state.js load() reads
// the signed-in person's copy into state.helpDraft (each person only ever sees their
// own); it goes once the message is in outbox_help. The phone number starts as the
// account's phone or the last one used on this phone.
let contact = null;
const helpDraftKey = (userId) => `${userId}:help`;
function contactDraft() {
  if (!contact || contact.userId !== state.user?.id) {
    const kept = state.helpDraft;
    contact =
      kept && kept.userId === state.user?.id
        ? { userId: kept.userId, phone: kept.phone ?? '', message: kept.message ?? '', photos: Array.isArray(kept.photos) ? kept.photos : [] }
        : { userId: state.user?.id, phone: state.boot.user?.phone ?? state.lastHelpPhone ?? '', message: '', photos: [] };
  }
  return contact;
}

// Write the Contact us draft (or delete it once it holds no message and no picture):
// at once after a picture is added or taken off, otherwise after 300 ms of quiet;
// flushContact (app.js, on route changes and when the page hides) writes a pending one
// at once. A draft marked `gone` (its message is in the outbox) is never written again.
let contactTimer = null;
let contactWrite = null;
function saveContact({ now = false } = {}) {
  const c = contact;
  if (!c || c.userId == null) return Promise.resolve();
  const write = async () => {
    if (c.gone) return;
    const key = helpDraftKey(c.userId);
    if (String(c.message ?? '').trim() || c.photos.length) {
      await tx(S.drafts, 'readwrite', (s) => s[S.drafts].put({ key, form: 'help', userId: c.userId, phone: c.phone ?? '', message: c.message ?? '', photos: c.photos, updatedAt: Date.now() }));
    } else await tx(S.drafts, 'readwrite', (s) => s[S.drafts].delete(key));
  };
  clearTimeout(contactTimer);
  if (now) {
    contactWrite = null;
    return write();
  }
  contactWrite = write;
  contactTimer = setTimeout(() => {
    contactWrite = null;
    write();
  }, 300);
  return Promise.resolve();
}

/** Write a Contact us draft change still waiting (route changes, the page hiding). */
export function flushContact() {
  clearTimeout(contactTimer);
  const write = contactWrite;
  contactWrite = null;
  return write ? write() : Promise.resolve();
}

// Contact us (brief §1.7): name and email (read-only, from the account), phone
// (optional), the message and one picture. The picture goes through the same photo
// pipeline as the forms, at 1280 px. On Send the message joins outbox_help and sync.js
// posts it to /api/field/help, even with "Wi-Fi only" on (design D9). Staff find it
// under Team > Field app help, and the team inbox gets an email without the message
// text (src/routes/api/field.js).
export function renderContact(el) {
  const who = me();
  const c = contactDraft();
  const grid = h('div', { class: 'add-photos', id: 'photos', role: 'group', 'aria-labelledby': 'contact-picture-label' });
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
                  saveContact({ now: true });
                  drawGrid();
                  $('#add-photo')?.focus();
                },
              },
            },
            icon('close'),
          ),
        ),
      ),
      // Take photo and Choose photo (R44), as on the forms.
      c.photos.length ? null : photoTiles({ one: true, testids: ['contact-take-picture', 'contact-add-picture'] }),
      h('p', { class: 'add-photos__busy', id: 'photo-busy', role: 'status', hidden: true }),
    );
  drawGrid();
  setPhotoTarget({ photos: c.photos, existing: 0, max: 1, opts: { maxPx: 1280, quality: 0.7 }, save: () => saveContact({ now: true }), redraw: drawGrid });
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
      h('input', { id: 'contact-phone', class: 't', type: 'tel', autocomplete: 'tel', maxlength: 40, value: c.phone ?? '', data: { testid: 'contact-phone' }, on: { input: (e) => ((c.phone = e.currentTarget.value), saveContact()) } }),
      h('span', { class: 'f__optional', text: ` ${t('contact.optional')}` }),
    ),
    h('p', { class: 'field__error', id: 'contact-phone-err', hidden: true }),
    field(
      'message',
      'contact.message',
      h('textarea', { id: 'message', class: 't', required: true, maxlength: HELP_MAX, placeholder: t('contact.messageHint'), value: c.message, data: { testid: 'contact-message' }, on: { input: (e) => ((c.message = e.currentTarget.value), saveContact()) } }),
      requiredMark(),
    ),
    h('p', { class: 'field__error', id: 'message-err', hidden: true }),
    h('p', { class: 'f', id: 'contact-picture-label', text: t('contact.picture') }),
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

// Send again on a refused message: a fresh copy with a new id, the old one removed in
// the same transaction.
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
// Send on Contact us: check the message and phone (form-rules.js helpProblems), check
// the phone still belongs to this person, then save the message, with its picture, to
// outbox_help in one transaction, which also deletes its draft, and go back.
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
    clearTimeout(contactTimer);
    contactWrite = null;
    try {
      await tx([S.help, S.meta, S.drafts], 'readwrite', (s) => {
        s[S.help].put(row);
        if (phone) s[S.meta].put(phone, 'lastHelpPhone');
        s[S.drafts].delete(helpDraftKey(c.userId));
      });
    } catch {
      toast(t('form.failed'));
      return;
    }
    // In the outbox now: a picture still being prepared must not write it back.
    c.gone = true;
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

