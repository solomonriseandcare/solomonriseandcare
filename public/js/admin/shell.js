// Admin shell behaviour (§9.1) and the helpers every admin script shares.
//
// Loaded by the admin layout as a module. Page scripts import the helpers:
//   import { adminFetch, toast, confirmAction } from './shell.js';
// A page script's import resolves to /js/admin/shell.js without the layout's ?v=
// hash, which the browser treats as a second copy of this module. Exports are pure
// functions over the shared DOM, and the one-time wiring below is guarded by a flag on
// <html>, so two copies behave exactly like one.
//
// No inline scripts or handlers anywhere (the §15 CSP forbids them): everything is
// attached here through data- attributes.

const PLAIN = {
  unauthenticated: 'You have been signed out. Please sign in again, then try once more.',
  forbidden: 'You do not have permission to do that.',
  mfa_required: 'Please enter your sign-in code again, then try once more.',
  csrf_failed: 'This page was open too long. Please reload the page and try again.',
  not_found: 'We could not find that item. It may have been removed.',
  conflict: 'Someone else changed this while you were working. Reload the page to see their changes.',
  stale_update: 'Someone else changed this while you were working. Reload the page to see their changes.',
  invalid_input: 'Some of the information is not valid. Check the highlighted fields.',
  too_large: 'That file is too large.',
  unsupported_type: 'That type of file cannot be used here.',
  rate_limited: 'Too many tries in a short time. Please wait a few minutes and try again.',
  server_error: 'Something went wrong on our side. Please try again.',
  unavailable: 'The system is busy or being updated. Please try again in a minute.',
  network: 'We could not reach the server. Check your internet connection and try again.',
  other: 'That did not work. Please check what you entered and try again.',
};

// Session problems get our wording even when the server sends its own: "Please sign
// in." is accurate but does not tell someone mid-task that their work was not saved.
const SESSION_CODES = new Set(['unauthenticated', 'csrf_failed', 'mfa_required']);

const BY_STATUS = {
  400: 'invalid_input',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'too_large',
  415: 'unsupported_type',
  422: 'invalid_input',
  429: 'rate_limited',
  503: 'unavailable',
};

/** A failed admin request, with a message that can be shown to staff as is. */
export class AdminFetchError extends Error {
  /**
   * @param {string} message plain-language sentence
   * @param {{status?: number, code?: string, details?: unknown}} [info]
   */
  constructor(message, { status = 0, code = 'network', details } = {}) {
    super(message);
    this.name = 'AdminFetchError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** The CSRF token the layout put in <meta name="csrf-token">. */
export function csrfToken() {
  return document.querySelector('meta[name="csrf-token"]')?.content ?? '';
}

/**
 * Plain words for an error code or HTTP status.
 * @param {string} [code]
 * @param {number} [status]
 */
export function plainMessage(code, status) {
  return PLAIN[code] ?? PLAIN[BY_STATUS[status]] ?? (status >= 500 ? PLAIN.server_error : PLAIN.other);
}

/**
 * fetch() for the admin JSON APIs (§11.3): same-origin cookies, the X-CSRF-Token
 * header, JSON in and out. Resolves with the parsed body (null for an empty one);
 * rejects with an AdminFetchError whose message is ready for toast().
 *
 * For 4xx answers the server's own message wins, because the API contract makes it a
 * plain sentence (docs/CONVENTIONS.md, Errors) and it is usually more specific ("You
 * cannot approve your own entry.") than anything mapped here. The map covers network
 * failures, 5xx (whose text is never shown) and non-JSON answers from the proxy.
 *
 * @param {string} url
 * @param {{method?: string, body?: unknown, headers?: Record<string,string>, signal?: AbortSignal}} [opts]
 *   body: a plain object is sent as JSON; FormData (uploads) is sent as is.
 */
export async function adminFetch(url, { method = 'GET', body, headers = {}, signal } = {}) {
  const init = {
    method,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', ...headers },
    signal,
  };
  if (method !== 'GET' && method !== 'HEAD') init.headers['X-CSRF-Token'] = csrfToken();
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(url, init);
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new AdminFetchError(PLAIN.network);
  }

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const code = data?.error?.code ?? BY_STATUS[res.status] ?? (res.status >= 500 ? 'server_error' : 'other');
    const serverMessage = res.status < 500 && !SESSION_CODES.has(code) ? data?.error?.message : null;
    const message = serverMessage || plainMessage(code, res.status);
    throw new AdminFetchError(message, { status: res.status, code, details: data?.error?.details });
  }
  return data;
}

// ---------------------------------------------------------------------------------
// The status line (DECISIONS §62; was floating toast cards)

// A routine result clears itself after a while so an old "Saved" never describes a
// later action; an error stays until closed (WCAG 2.2.1).
const STATUS_MS = 15000;

function region(kind) {
  return document.querySelector(`[data-toast-region="${kind}"]`);
}

function addClose(el) {
  if (el.querySelector('[data-toast-close]')) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'toast__close';
  btn.dataset.toastClose = '';
  btn.setAttribute('aria-label', 'Close this message');
  btn.textContent = '✕';
  el.append(btn);
}

/**
 * Say how the last action went, in plain words (§9.1), on the quiet status line at the
 * top of the page. One routine message at a time: a new message replaces the last
 * routine one. Errors stay until closed (DECISIONS §63, as phase 9's toasts did),
 * because a message that vanishes before it is read is worse than none (WCAG 2.2.1),
 * and a later "Saved" for something else doesn't mean the error was dealt with; routine
 * results clear themselves after a while. Use it only when the page itself doesn't
 * already show the outcome.
 * @param {string} message
 * @param {{type?: 'success'|'info'|'error'}} [opts]
 */
export function toast(message, { type = 'success' } = {}) {
  const host = region(type === 'error' ? 'assertive' : 'polite');
  if (!host) return null;
  for (const old of document.querySelectorAll('[data-toast-region="polite"] [data-toast]')) old.remove();
  const el = document.createElement('div');
  el.className = `toast toast--${type}`;
  el.dataset.toast = '';
  const p = document.createElement('p');
  p.className = 'toast__text';
  p.textContent = message;
  el.append(p);
  if (type === 'error') addClose(el);
  host.append(el);
  if (type !== 'error') setTimeout(() => el.remove(), STATUS_MS);
  return el;
}

// ---------------------------------------------------------------------------------
// Confirmation dialog

/**
 * Ask before a destructive action, using the layout's single <dialog>. Resolves true
 * only when the person chooses the confirm button; Escape and Cancel resolve false.
 * @param {{title?: string, message: string, confirmLabel?: string}} opts
 * @returns {Promise<boolean>}
 */
export function confirmAction({ title = 'Are you sure?', message, confirmLabel = 'Yes, continue' }) {
  const dialog = document.getElementById('admin-confirm');
  // No dialog support (very old browser): the built-in prompt is still a confirmation.
  if (!dialog || typeof dialog.showModal !== 'function') return Promise.resolve(window.confirm(message));
  dialog.querySelector('#admin-confirm-title').textContent = title;
  dialog.querySelector('#admin-confirm-message').textContent = message;
  dialog.querySelector('[data-confirm-ok]').textContent = confirmLabel;
  dialog.returnValue = 'cancel';
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
    dialog.showModal();
    dialog.querySelector('[data-confirm-cancel]')?.focus();
  });
}

// ---------------------------------------------------------------------------------
// One-time wiring

const approved = new WeakSet();

function wireConfirmForms() {
  // Capture phase, so the question comes before any page script's own submit handler.
  document.addEventListener(
    'submit',
    (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || form.method === 'dialog') return;
      const source = event.submitter?.dataset.confirm ? event.submitter : form;
      const message = source.dataset.confirm;
      if (!message) return;
      if (approved.has(form)) {
        approved.delete(form);
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      const submitter = event.submitter;
      confirmAction({
        title: source.dataset.confirmTitle,
        message,
        confirmLabel: source.dataset.confirmLabel,
      }).then((ok) => {
        if (!ok) return;
        approved.add(form);
        // requestSubmit keeps the clicked button's name/value and runs validation.
        form.requestSubmit(submitter && submitter.form === form ? submitter : undefined);
      });
    },
    true,
  );
}

/** True when the person asked for less motion (Settings → Display, or the system). */
export function prefersReducedMotion() {
  return (
    document.documentElement.classList.contains('reduce-motion') ||
    (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
  );
}

// The sidebar as a drawer on tablets and phones (admin.css below 64rem; brief §2
// "sidebar becomes a menu button"). Menu opens it: focus moves to Close, the page
// behind is inert (so Tab stays in the drawer), Escape, Close or a tap on the scrim
// shuts it and focus returns to Menu. Without JavaScript, Menu is a link to
// #admin-sidebar and CSS :target shows it.
const WIDE = '(min-width: 64rem)';

function wireSidebar() {
  const open = document.querySelector('[data-sidebar-open]');
  const side = document.querySelector('[data-admin-sidebar]');
  const close = document.querySelector('[data-sidebar-close]');
  const scrim = document.querySelector('[data-sidebar-scrim]');
  const shell = document.querySelector('[data-admin-shell]');
  const main = document.getElementById('main');
  const bar = document.querySelector('.admin-bar');
  const skip = document.querySelector('.skip-link');
  if (!open || !side || !close) return;
  const isOpen = () => side.hasAttribute('data-open');
  // Everything focusable outside the drawer: the page, the bar and the skip link
  // before them (Shift+Tab from Close must not leave the dialog).
  const setInert = (on) => {
    for (const el of [main, bar, skip]) if (el) el.inert = on;
  };
  const show = () => {
    side.setAttribute('data-open', '');
    shell?.setAttribute('data-sidebar-state', 'open');
    open.setAttribute('aria-expanded', 'true');
    if (scrim) scrim.hidden = false;
    side.setAttribute('role', 'dialog');
    side.setAttribute('aria-modal', 'true');
    side.setAttribute('aria-label', 'Admin menu');
    setInert(true);
    close.focus();
    // Some browsers apply the drawer's visibility a frame later.
    requestAnimationFrame(() => {
      if (isOpen() && document.activeElement !== close) close.focus();
    });
  };
  const hide = ({ returnFocus = true } = {}) => {
    if (!isOpen()) return;
    side.removeAttribute('data-open');
    shell?.removeAttribute('data-sidebar-state');
    open.setAttribute('aria-expanded', 'false');
    if (scrim) scrim.hidden = true;
    side.removeAttribute('role');
    side.removeAttribute('aria-modal');
    side.removeAttribute('aria-label');
    setInert(false);
    if (location.hash === '#admin-sidebar') history.replaceState(null, '', location.pathname + location.search);
    if (returnFocus) open.focus();
  };
  open.addEventListener('click', (event) => {
    event.preventDefault();
    if (isOpen()) hide();
    else show();
  });
  // A link with role="button" must also answer Space, as a real button does.
  open.addEventListener('keydown', (event) => {
    if (event.key === ' ') {
      event.preventDefault();
      open.click();
    }
  });
  close.addEventListener('click', (event) => {
    event.preventDefault();
    hide();
  });
  scrim?.addEventListener('click', () => hide());
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) {
      event.preventDefault();
      hide();
    }
  });
  if (typeof matchMedia === 'function') {
    const mq = matchMedia(WIDE);
    mq.addEventListener?.('change', (e) => {
      if (e.matches) hide({ returnFocus: false });
    });
    // Opened by the no-JavaScript habit (#admin-sidebar in the address): open it properly.
    if (location.hash === '#admin-sidebar' && !mq.matches) show();
    else if (location.hash === '#admin-sidebar') history.replaceState(null, '', location.pathname + location.search);
  }
}

// A control with data-autosubmit (a switch, a select) submits its form when changed;
// the form keeps a .js-hidden Save button for people without JavaScript.
function wireAutosubmit() {
  document.addEventListener('change', (event) => {
    const el = event.target instanceof Element ? event.target.closest('[data-autosubmit]') : null;
    if (el?.form) el.form.requestSubmit();
  });
}

// Tables wider than the screen scroll sideways inside their box (admin.css
// .table-wrap); tables marked --cards reflow into cards on phones instead. A box that
// does scroll is made a named, focusable region, so keyboard users can scroll it with
// the arrow keys (WCAG 2.1.1, axe scrollable-region-focusable), and it says so on screen.
function wireScrollableTables() {
  const wraps = [...document.querySelectorAll('.table-wrap')];
  if (!wraps.length || typeof ResizeObserver !== 'function') return;
  const update = (wrap) => {
    const scrolls = wrap.scrollWidth > wrap.clientWidth + 1;
    wrap.classList.toggle('is-scrollable', scrolls);
    if (scrolls) {
      const caption = wrap.querySelector('caption')?.textContent?.trim();
      wrap.tabIndex = 0;
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', `${caption || 'Table'} (scrolls sideways)`);
    } else if (wrap.getAttribute('role') === 'region') {
      wrap.removeAttribute('tabindex');
      wrap.removeAttribute('role');
      wrap.removeAttribute('aria-label');
    }
  };
  const observer = new ResizeObserver((entries) => {
    for (const e of entries) update(e.target);
  });
  for (const wrap of wraps) {
    update(wrap);
    observer.observe(wrap);
  }
}

// List toolbars on phones (DECISIONS §60): search stays in view and the other filters
// fold behind a "Filters" button, so the list itself is on the first screen. The fold
// opens by itself while a filter other than the search is on. CSS applies the fold only
// at phone widths; without JavaScript every filter is always shown.
function wireToolbars() {
  document.querySelectorAll('form.toolbar').forEach((bar, i) => {
    const search = bar.querySelector('.toolbar__field--grow');
    if (!search || bar.querySelector('.toolbar__fold')) return;
    bar.id ||= `toolbar-${i + 1}`;
    const on = bar.querySelectorAll('[data-filter-chip]:not([data-filter-chip="q"])').length;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'button toolbar__fold';
    btn.setAttribute('aria-controls', bar.id);
    btn.textContent = on ? `Filters (${on} on)` : 'Filters';
    search.after(btn);
    const set = (open) => {
      bar.classList.toggle('is-folded', !open);
      btn.setAttribute('aria-expanded', String(open));
    };
    set(on > 0);
    btn.addEventListener('click', () => set(bar.classList.contains('is-folded')));
  });
}

function wireToasts() {
  document.addEventListener('click', (event) => {
    const close = event.target instanceof Element ? event.target.closest('[data-toast-close]') : null;
    if (!close) return;
    // Closing the message removes the button that had focus; put focus at the start of
    // the page content (main is tabindex="-1"), where the status line was, rather than
    // letting it fall back to the top of the document (WCAG 2.4.3).
    const hadFocus = close === document.activeElement;
    close.closest('[data-toast]')?.remove();
    if (hadFocus) document.getElementById('main')?.focus({ preventScroll: true });
  });
  // Re-insert the server-rendered flash so screen readers announce it (a live region
  // only announces changes), with the same close and timing as other status messages.
  for (const flash of document.querySelectorAll('[data-flash]')) {
    const host = flash.parentElement;
    const isError = flash.classList.contains('toast--error');
    flash.remove();
    if (isError) addClose(flash);
    requestAnimationFrame(() => {
      host.append(flash);
      if (!isError) setTimeout(() => flash.remove(), STATUS_MS);
    });
  }
}

function init() {
  const root = document.documentElement;
  if (root.dataset.adminShell === 'ready') return;
  root.dataset.adminShell = 'ready';
  root.classList.add('js');
  // The old contextual menu's remembered "collapsed" choice (removed with that menu).
  try {
    localStorage.removeItem('srca-admin-context-collapsed');
  } catch {
    // Storage refused: nothing to clean up.
  }
  wireConfirmForms();
  wireSidebar();
  wireAutosubmit();
  wireScrollableTables();
  wireToolbars();
  wireToasts();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
