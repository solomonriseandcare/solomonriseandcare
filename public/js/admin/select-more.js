// "Select more" on an admin list (FINAL_POLISH_PROMPT D1; markup
// src/views/partials/admin/select-bar.ejs, server src/admin/bulk.js). Enhancement only:
// without this file the toggle is a link to ?select=1 that draws the boxes, the bar's
// buttons post, and the server checks everything.
//
// With it:
//   - the toggle becomes a <button aria-pressed>: "Select more" shows the boxes, the
//     "Select all on this page" box and the sticky bar without a reload (the address
//     gains ?select=1, so a reload keeps it); "Done" (or Done in the bar) hides them,
//     unticks everything and puts focus back on the toggle;
//   - the bar's "N selected" (a polite live region) follows the ticks, a ticked row is
//     tinted, "Select all on this page" ticks or unticks every box (mixed when some);
//   - until something is ticked the actions are aria-disabled, described by "Choose at
//     least one … first", and pressing one says so instead of sending;
//   - a destructive action's confirm question (shell.js's dialog, data-confirm) gets the
//     count: "Archive 3 messages? …".
// No inline handlers (CSP). One bar per page is the usual case; each bar is wired on its
// own through its form id.

/** "1 message selected" → the count's words: "None selected", "3 selected". */
export function countText(n) {
  return n ? `${n} selected` : 'None selected';
}

/** "3 messages", "1 message". */
export function countWords(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

/** A confirm template with {count} filled in. */
export function fillConfirm(template, n, one, many) {
  return String(template ?? '').replaceAll('{count}', countWords(n, one, many));
}

/** The same address with ?select=1 added (on) or removed (off), keeping the rest. */
export function withSelect(href, on, base = 'http://admin.invalid') {
  const url = new URL(href, base);
  if (on) url.searchParams.set('select', '1');
  else url.searchParams.delete('select');
  const q = url.searchParams.toString();
  return `${url.pathname}${q ? `?${q}` : ''}${url.hash}`;
}

function wire(bar) {
  const id = bar.id;
  const one = bar.dataset.nounOne || 'item';
  const many = bar.dataset.nounMany || 'items';
  const count = bar.querySelector('[data-bulk-count]');
  const reason = bar.querySelector('[data-bulk-reason]');
  const actions = [...bar.querySelectorAll('[data-bulk-action]')];
  const done = bar.querySelector('[data-select-done]');
  const cells = () => [...document.querySelectorAll(`[data-select-cell="${CSS.escape(id)}"]`)];
  const boxes = () => [...document.querySelectorAll(`input[data-select-item][form="${CSS.escape(id)}"]`)];
  const alls = () => [...document.querySelectorAll(`[data-select-all="${CSS.escape(id)}"]`)];

  // The toggle: a real button from here on (a link without this file).
  let toggle = document.querySelector(`[data-select-toggle="${CSS.escape(id)}"]`);
  if (toggle && toggle.tagName === 'A') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = toggle.className;
    for (const [k, v] of Object.entries(toggle.dataset)) button.dataset[k] = v;
    button.append(...toggle.childNodes);
    toggle.replaceWith(button);
    toggle = button;
  }
  const toggleText = toggle?.querySelector('[data-select-toggle-text]');

  // "Select all" boxes are shown only when this file runs; the column's spoken name
  // ("Choose") steps aside for them.
  for (const all of alls()) {
    all.closest('[data-select-all-label]')?.removeAttribute('hidden');
    all.closest('th')?.querySelector('[data-select-head-words]')?.setAttribute('hidden', '');
  }

  const ticked = () => boxes().filter((b) => b.checked);

  function update({ announce = true } = {}) {
    const all = boxes();
    const n = ticked().length;
    for (const box of all) box.closest('tr, li')?.classList.toggle('is-ticked', box.checked);
    for (const a of alls()) {
      a.checked = n > 0 && n === all.length;
      a.indeterminate = n > 0 && n < all.length;
    }
    for (const button of actions) {
      if (n) {
        button.removeAttribute('aria-disabled');
        if (reason) button.removeAttribute('aria-describedby');
      } else {
        button.setAttribute('aria-disabled', 'true');
        if (reason) button.setAttribute('aria-describedby', reason.id);
      }
      if (button.dataset.confirmTemplate) button.dataset.confirm = fillConfirm(button.dataset.confirmTemplate, Math.max(n, 1), one, many);
    }
    if (count && announce) count.textContent = countText(n);
  }

  function setOn(on, { focusToggle = false } = {}) {
    for (const cell of cells()) cell.hidden = !on;
    bar.hidden = !on;
    if (!on) for (const box of boxes()) box.checked = false;
    if (toggle) {
      toggle.setAttribute('aria-pressed', String(on));
      if (toggleText) toggleText.textContent = on ? 'Done' : 'Select more';
    }
    try {
      history.replaceState(history.state, '', withSelect(location.pathname + location.search + location.hash, on));
    } catch {
      // An address the browser refuses to rewrite: the state still works on this page.
    }
    update({ announce: false });
    if (count) count.textContent = on ? countText(ticked().length) : '';
    if (focusToggle) toggle?.focus();
  }

  toggle?.addEventListener('click', (event) => {
    event.preventDefault();
    setOn(toggle.getAttribute('aria-pressed') !== 'true');
  });
  done?.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setOn(false, { focusToggle: true });
  });

  document.addEventListener('change', (event) => {
    const t = event.target;
    if (!(t instanceof HTMLInputElement)) return;
    if (t.matches(`[data-select-all="${CSS.escape(id)}"]`)) {
      const on = t.checked;
      for (const box of boxes()) box.checked = on;
      update();
    } else if (t.matches('input[data-select-item]') && t.getAttribute('form') === id) {
      update();
    }
  });

  // Before shell.js's confirm dialog (it listens on document in the capture phase): an
  // action with nothing ticked says why instead of sending or asking.
  window.addEventListener(
    'submit',
    (event) => {
      if (event.target !== bar) return;
      if (ticked().length) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (count) count.textContent = reason?.textContent || `Choose at least one ${one} first.`;
    },
    true,
  );

  const on = !bar.hidden;
  if (toggle) toggle.setAttribute('aria-pressed', String(on));
  update({ announce: false });
  if (count) count.textContent = on ? countText(ticked().length) : '';
}

if (typeof document !== 'undefined') {
  const init = () => {
    for (const bar of document.querySelectorAll('form[data-bulk-bar]')) {
      if (bar.dataset.selectWired) continue;
      bar.dataset.selectWired = 'ready';
      wire(bar);
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
}
