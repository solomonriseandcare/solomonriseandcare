// Small DOM and formatting helpers for the field app. Everything is built with
// createElement and textContent: project names and review comments come from the
// server, and innerHTML would turn them into markup. The CSP (§15) also rules out
// inline handlers and style attributes, so listeners are attached here and dynamic
// sizes use element.style.

// Who calls it: every screen module and app.js. It holds no state of its own besides the
// toast timer and the object URL map.
import { t, intlLocale } from './strings.js';

/**
 * Create an element.
 *   h('button', { class: 'btn', type: 'button', on: { click: fn }, data: { testid: 'post' } }, 'Post')
 * `text` sets textContent; `data` sets data-* attributes; booleans add or omit the attribute.
 * @returns {HTMLElement}
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = Array.isArray(v) ? v.filter(Boolean).join(' ') : v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else if (k === 'data') for (const [dk, dv] of Object.entries(v)) dv !== undefined && dv !== null && (el.dataset[dk] = String(dv));
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'open') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}

// Children may be nested arrays, strings, numbers or nodes; null, undefined and false are
// skipped, so screens can write `cond ? h(...) : null` inline. Strings become text nodes,
// never markup.
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** Replace an element's children. */
export function fill(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);

// ---------------------------------------------------------------------------------
// Feedback

let toastTimer = null;
/** A short message in the polite live region; it fades after 4 s. */
export function toast(message) {
  // The live region stays in the page and only its text changes: a region that appears
  // together with its text is often not announced by screen readers.
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('is-shown');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('is-shown');
    el.textContent = '';
  }, 4000);
}

/**
 * Open a <dialog> as a modal sheet. The browser traps focus and Escape closes it;
 * focus returns to the control that opened it, so a one-handed user keeps their place.
 * Not when something else already took focus by the time the 'close' event runs (it
 * comes a task later): a Menu choice draws the new screen and focuses its title first,
 * and pulling focus back to the Menu button would hide that title from a screen reader
 * (final sweep F2).
 */
export function openSheet(dialog) {
  const opener = document.activeElement;
  dialog.addEventListener(
    'close',
    () => {
      const now = document.activeElement;
      const free = !now || now === document.body || dialog.contains(now);
      if (free && opener instanceof HTMLElement && opener.isConnected) opener.focus();
    },
    { once: true },
  );
  if (!dialog.open) dialog.showModal();
  const first = dialog.querySelector('[autofocus], input, textarea, button');
  first?.focus();
}

/**
 * Ask a yes/no question in the shared #confirm dialog. `danger` draws the yes button
 * red (.btn--danger) for Delete and for Sign out with unsent items; every call sets it,
 * so a question after a dangerous one is the primary colour again.
 * @returns {Promise<boolean>}
 */
export function ask({ title, message, yes, no, testid = 'confirm', danger = false }) {
  const dialog = $('#confirm');
  dialog.dataset.testid = testid;
  fill($('#confirm-title'), title);
  fill($('#confirm-message'), message);
  const yesBtn = $('#confirm-yes');
  const noBtn = $('#confirm-no');
  yesBtn.classList.toggle('btn--danger', danger);
  yesBtn.textContent = yes;
  noBtn.textContent = no;
  return new Promise((resolve) => {
    let answer = false;
    const onYes = () => {
      answer = true;
      dialog.close();
    };
    const onNo = () => dialog.close();
    yesBtn.addEventListener('click', onYes);
    noBtn.addEventListener('click', onNo);
    dialog.addEventListener(
      'close',
      () => {
        yesBtn.removeEventListener('click', onYes);
        noBtn.removeEventListener('click', onNo);
        resolve(answer);
      },
      { once: true },
    );
    openSheet(dialog);
    noBtn.focus();
  });
}

/** A required field's mark: a red * for the eye and "(Required)" for a screen reader. */
export function requiredMark() {
  return [h('span', { class: 'req', 'aria-hidden': 'true', text: ' *' }), h('span', { class: 'sr-only', text: ` (${t('form.required')})` })];
}

// ---------------------------------------------------------------------------------
// Images

// Object URLs are keyed by what the image IS (a photo ID, a project's cover URL), not
// by the Blob object: every reload from IndexedDB hands back new Blob objects for the
// same bytes, and a URL per object would pile up for as long as the app stays open.
const urls = new Map();
/** An object URL for a stored image, made once per key. */
export function blobUrl(blob, key) {
  if (!blob) return null;
  let u = urls.get(key);
  if (!u) {
    u = URL.createObjectURL(blob);
    urls.set(key, u);
  }
  return u;
}
/** Free the URL for a key (a removed photo). */
export function releaseBlob(key) {
  const u = urls.get(key);
  if (u) {
    URL.revokeObjectURL(u);
    urls.delete(key);
  }
}

// ---------------------------------------------------------------------------------
// Formatting

/** "280 KB", "1.4 MB" (§10.4 step 7). */
export function formatSize(bytes) {
  if (bytes < 1024 * 1024) return t('size.kb', { n: Math.max(1, Math.round(bytes / 1024)) });
  return t('size.mb', { n: (bytes / (1024 * 1024)).toFixed(1) });
}

/** "4:12 PM" in the phone's own time and language. */
export const formatTime = (ms) => new Intl.DateTimeFormat(intlLocale(), { hour: 'numeric', minute: '2-digit' }).format(new Date(ms));

/** "30 Nov" for a YYYY-MM-DD or ISO string. */
// A bare YYYY-MM-DD is read as a local calendar day (fromISODate), never as UTC midnight,
// which would show the day before on a phone west of Greenwich.
export function formatDay(value) {
  const d = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? fromISODate(value) : new Date(value);
  return new Intl.DateTimeFormat(intlLocale(), { day: 'numeric', month: 'short' }).format(d);
}

/**
 * When the last good run ended, for Settings' "Last sent {time}": "4:12 PM" when that
 * was today on the phone's calendar, else "30 Nov, 4:12 PM", so a phone that last
 * synced days ago never reads as if it had sent today.
 */
export function formatLastSent(ms, now = new Date()) {
  return todayISO(new Date(ms)) === todayISO(now) ? formatTime(ms) : `${formatDay(ms)}, ${formatTime(ms)}`;
}

/** "Fri" */
export const weekday = (isoDate) => new Intl.DateTimeFormat(intlLocale(), { weekday: 'short' }).format(fromISODate(isoDate));

/** "1,240" in the phone's number style. */
export const formatNumber = (n) => (typeof n === 'number' && Number.isFinite(n) ? new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 2 }).format(n) : String(n ?? ''));

const pad = (n) => String(n).padStart(2, '0');

/**
 * Today as YYYY-MM-DD on the phone's calendar. Visit dates are calendar days where the
 * work happened, so they use local time, never UTC: Honiara is UTC+11, so before 11 am
 * there the UTC date is still yesterday.
 */
export function todayISO(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function fromISODate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Whole days from `a` to `b` (YYYY-MM-DD), ignoring daylight-saving hours. */
export function daysBetween(a, b) {
  return Math.round((fromISODate(b) - fromISODate(a)) / 86_400_000);
}

/**
 * "2 min" until a time, rounded up to whole minutes. The banner is a live region, so a
 * seconds countdown would be read out every few seconds; minutes change rarely.
 */
export function waitText(untilMs) {
  return t('wait.minutes', { count: Math.max(1, Math.ceil((untilMs - Date.now()) / 60_000)) });
}
