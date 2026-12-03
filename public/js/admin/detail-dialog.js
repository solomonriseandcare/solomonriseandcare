// One item of a list in a pop-up (FINAL_POLISH_PROMPT D3; DS 7.3): Team → Field app
// help (full screen) and Team → People (a centred card). Markup:
// src/views/partials/admin/detail-dialog.ejs. Enhancement only: each row's link is a
// real address (?message=<id>#message) that draws the item in the panel beside the list
// on the server, and that panel is what people without JavaScript use.
//
// With this file:
//   - a row link with data-dialog-link="<dialog id>" and data-dialog-src="<panel
//     address>" fetches the item's panel HTML (a server-escaped EJS partial from this
//     origin, the same /panel addresses split-panel.js uses), puts it in the dialog and
//     opens it with showModal(); the address gains ?<param>=<id> (pushState), so Back
//     closes it and Forward opens it again;
//   - Close (a 44 px button), Escape and a click on the backdrop (the dialog element
//     itself, not its content; closedby is not relied on) close it; focus goes to the
//     item's heading on open and back to the row's link on close;
//   - the server-drawn panel is hidden; when it already holds an item (after a form's
//     redirect, ?message=<id>, or a form re-drawn with its errors) that item opens in the
//     dialog at once, with the page's status message repeated inside (the status line
//     behind a modal is inert, so it would not be heard);
//   - 'admin:dialog-loaded' is dispatched on the dialog after new content goes in, for
//     the screen's own script (reply drafts, Mark as unread, Pin).
// An item panel has a visible <h2>; the empty panel's h2 is visually hidden (that is
// how a drawn item is told from "Choose a message"). Board and Activity keep
// split-panel.js. No inline handlers (CSP).
//
// Runs on: Team → Field app help and Team → People (their views include
// detail-dialog.ejs and load this file as a module).
// Server side: the panel addresses (GET /admin/team/help/:id/panel, /admin/team/:id/panel
// in src/routes/admin/team.js) answer just the item's HTML (no layout), private and
// never cached; opening a help message there also marks it as opened. Forms inside
// the dialog post normally (full page loads) and come back with the item open.
// Without JavaScript, or in a browser without <dialog>.showModal, nothing here runs and
// the panel beside the list is the whole experience.
/** `href` with ?param=value (other parameters kept, the fragment dropped). */
export function withParam(href, param, value, base = 'http://admin.invalid') {
  const url = new URL(href, base);
  url.searchParams.set(param, value);
  return `${url.pathname}?${url.searchParams}`;
}

/** `href` without ?param (and without the fragment that pointed at the panel). */
export function withoutParam(href, param, base = 'http://admin.invalid') {
  const url = new URL(href, base);
  url.searchParams.delete(param);
  const q = url.searchParams.toString();
  return `${url.pathname}${q ? `?${q}` : ''}`;
}

/** The panel address for an id from the dialog's template ("/admin/team/help/{id}/panel"). */
export function srcFor(template, id) {
  return String(template ?? '').replaceAll('{id}', encodeURIComponent(id));
}

/** Is this panel holding an item (a visible heading), not the empty "Choose …" words? */
export function holdsItem(panel) {
  return Boolean(panel?.querySelector('h2:not(.visually-hidden)'));
}

// Wires one dialog: its panel, its rows' links, Back and Forward, and closing.
// State kept per dialog: `opener` (the row link to return focus to), `pushed` (whether
// this dialog added the history entry it is showing) and `downOnBackdrop`.
function wire(dialog) {
  const param = dialog.dataset.param;
  const body = dialog.querySelector('[data-dialog-body]');
  const status = dialog.querySelector('[data-dialog-status]');
  const panel = document.querySelector(`[data-dialog-panel="${CSS.escape(dialog.id)}"]`);
  const listHref = dialog.dataset.listHref || location.pathname;
  let opener = null;
  let pushed = false;
  let downOnBackdrop = false;

  // The row link that opens item `value` (for focus on close after Back/Forward or a
  // reload), found by the ?param in its href.
  const linkFor = (value) =>
    [...document.querySelectorAll(`a[data-dialog-link="${CSS.escape(dialog.id)}"]`)].find((a) => {
      try {
        return new URL(a.href).searchParams.get(param) === String(value);
      } catch {
        return false;
      }
    }) ?? null;

  // Marks the open item's row (aria-current on its link, a tint on its row) and clears
  // the mark from every other row.
  function markCurrent(link) {
    for (const el of document.querySelectorAll(`a[data-dialog-link="${CSS.escape(dialog.id)}"][aria-current]`)) el.removeAttribute('aria-current');
    for (const row of document.querySelectorAll('.is-selected')) row.classList.remove('is-selected');
    if (!link) return;
    link.setAttribute('aria-current', 'true');
    link.closest('tr, li')?.classList.add('is-selected');
  }

  // Repeat the page's status message from the last form (if any) inside the dialog.
  // shell.js takes it out and puts it back a frame later (so its live region announces
  // it), so it may be away just now: look again after two frames.
  function repeatFlash() {
    const read = () => document.querySelector('[data-flash] .toast__text')?.textContent?.trim() ?? '';
    const put = (text) => {
      if (text && status && dialog.open) status.textContent = text;
    };
    const now = read();
    if (now) requestAnimationFrame(() => put(now));
    else requestAnimationFrame(() => requestAnimationFrame(() => put(read())));
  }

  // Opens the dialog on what is in its body: names it, focuses the heading, and tells
  // the screen's own script that new content is in.
  function show() {
    // Name the dialog by the item's heading, and start there.
    const heading = body.querySelector('h2') ?? body.querySelector('h1, h3');
    if (heading) {
      if (!heading.id) heading.id = `${dialog.id}-heading`;
      dialog.setAttribute('aria-labelledby', heading.id);
      heading.tabIndex = -1;
    }
    if (status) status.textContent = '';
    if (!dialog.open) dialog.showModal();
    dialog.dispatchEvent(new CustomEvent('admin:dialog-loaded', { bubbles: true }));
    (heading ?? dialog).focus();
  }

  // Fetches one item's panel HTML into the dialog body. true on success; false on any
  // failure (network, an error status, an answer that is not HTML), and the caller then
  // falls back to a full page load of the row's own address.
  // innerHTML is safe here because the HTML is the server's own EJS output from this
  // origin, with every stored value escaped there. Note: fetch follows redirects, so if
  // the session has ended, the guard's 303 to /login is followed and the sign-in page
  // arrives as a 200 HTML answer and is shown inside the dialog (res.redirected is not
  // checked here).
  async function load(src) {
    try {
      const res = await fetch(src, { credentials: 'same-origin', headers: { Accept: 'text/html' } });
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/html')) return false;
      body.innerHTML = await res.text();
      return true;
    } catch {
      return false;
    }
  }

  // A row link was clicked: load its item, mark it, add ?param=id to the address (a
  // new history entry, so Back closes the dialog) and open.
  async function openFrom(link) {
    if (!(await load(link.dataset.dialogSrc))) return false;
    opener = link;
    markCurrent(link);
    const value = new URL(link.href).searchParams.get(param);
    if (value != null) {
      history.pushState({ detailDialog: dialog.id, value }, '', withParam(location.pathname + location.search, param, value));
      pushed = true;
    }
    show();
    return true;
  }

  // However the dialog closes (Close, Escape, backdrop, Back): undo the mark, put the
  // address back to the list, and return focus to the row that opened it.
  dialog.addEventListener('close', () => {
    markCurrent(null);
    if (pushed && history.state?.detailDialog === dialog.id) {
      // This dialog added the current history entry: step back off it, so Back after
      // closing does not reopen the item.
      pushed = false;
      history.back();
    } else {
      // Opened at page load (?param in the address, or a form drawn again at its POST
      // address): rewrite the address to the list without adding history.
      pushed = false;
      const here = location.pathname === listHref || !dialog.dataset.listHref ? location.pathname + location.search : listHref;
      history.replaceState(null, '', withoutParam(here, param));
    }
    const back = opener && opener.isConnected ? opener : null;
    opener = null;
    back?.focus();
  });

  // The backdrop: a press and release on the dialog element itself, not on its content
  // (a drag that starts inside the text and ends outside must not close it).
  dialog.addEventListener('pointerdown', (event) => {
    downOnBackdrop = event.target === dialog;
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog && downOnBackdrop) dialog.close();
    downOnBackdrop = false;
  });
  dialog.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('[data-dialog-close]')) dialog.close();
  });

  // Row links (delegated, so it works for every row). A modified click (new tab or
  // window) is left to the browser, which opens the real address.
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest(`a[data-dialog-link="${CSS.escape(dialog.id)}"]`) : null;
    if (!link || !link.dataset.dialogSrc) return;
    event.preventDefault();
    openFrom(link).then((ok) => {
      if (!ok) location.assign(link.href);
    });
  });

  // Back closes; Forward opens the item again.
  window.addEventListener('popstate', async () => {
    const value = new URLSearchParams(location.search).get(param);
    if (!value) {
      if (dialog.open) {
        pushed = false;
        dialog.close();
      }
      return;
    }
    if (dialog.open) return;
    const src = srcFor(dialog.dataset.srcTemplate, value);
    // No template, or the load failed: a reload draws the item from the address on the
    // server instead.
    if (!dialog.dataset.srcTemplate || !(await load(src))) {
      location.reload();
      return;
    }
    opener = linkFor(value);
    markCurrent(opener);
    pushed = history.state?.detailDialog === dialog.id;
    show();
  });

  // The server-drawn panel gives way to the dialog. If it holds an item (after a
  // redirect, or a form drawn again with its errors), that item opens now.
  if (panel) {
    const item = holdsItem(panel);
    if (item) {
      body.replaceChildren(...panel.childNodes);
      panel.replaceChildren();
    }
    panel.hidden = true;
    if (item) {
      const value = new URLSearchParams(location.search).get(param);
      opener = value ? linkFor(value) : null;
      markCurrent(opener);
      show();
      repeatFlash();
    }
  }
}

// The guard lets the Node tests import the helpers above without a DOM.
if (typeof document !== 'undefined') {
  const init = () => {
    // A browser without showModal keeps the server-drawn panel (nothing is hidden).
    for (const dialog of document.querySelectorAll('dialog[data-detail-dialog]')) {
      if (dialog.dataset.dialogWired || typeof dialog.showModal !== 'function') continue;
      dialog.dataset.dialogWired = 'ready';
      wire(dialog);
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
}
