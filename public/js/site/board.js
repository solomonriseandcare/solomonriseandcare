// Project board filters (§6.3). The page already works without JavaScript: each chip is
// a link the server answers with the filtered board, and cards outside the filters are
// rendered with `hidden`. This module upgrades the chips to filter in place, so a
// visitor on a slow connection in the provinces (§16) changes filters without
// downloading the page again:
//  - a chip click toggles `hidden` on the cards, using the same three data attributes
//    the server matched on, so both paths show exactly the same cards;
//  - aria-current moves to the chosen chip, and every chip's href is rewritten for the
//    new state, so "open in new tab" and a shared link still land on the same view;
//  - the address bar follows with replaceState (no history entry per click; the board
//    is one page, not a trail of pages);
//  - the "Projects shown" line is a status region, so screen readers hear the new
//    count, and the "no match" message appears when nothing is left.
// Loaded as a module (deferred), so it runs after the HTML is parsed; no inline code
// (CSP, §15). Modified clicks (Ctrl, Cmd, Shift, middle button) are left to the browser.

const root = document.querySelector('[data-board]');
if (root) initBoard(root);

function initBoard(root) {
  const dataEl = document.getElementById('board-data');
  const data = dataEl ? JSON.parse(dataEl.textContent) : {};
  const path = data.path || window.location.pathname;
  const chips = [...root.querySelectorAll('[data-filter-group]')];
  const cards = [...document.querySelectorAll('[data-board-card]')];
  const none = document.querySelector('[data-board-none]');
  const clear = document.querySelector('[data-board-clear]');
  // The CMS words of "Projects shown: {count}" live in the element carrying the key, so
  // the editor overlay keeps finding it after an update.
  const countText = document.querySelector('[data-board-count] [data-cms-key]');

  const GROUPS = ['pillar', 'status', 'province'];
  const state = { pillar: '', status: '', province: '' };
  for (const chip of chips) {
    if (chip.getAttribute('aria-current') === 'true') state[chip.dataset.filterGroup] = chip.dataset.filterValue;
  }

  const hrefFor = (s) => {
    const qs = new URLSearchParams();
    for (const g of GROUPS) if (s[g]) qs.set(g, s[g]);
    const q = qs.toString();
    return q ? `${path}?${q}` : path;
  };

  const matches = (card) =>
    (!state.pillar || card.dataset.pillar === state.pillar) &&
    (!state.status || card.dataset.status === state.status) &&
    (!state.province || card.dataset.province === state.province);

  function apply() {
    let shown = 0;
    for (const card of cards) {
      const show = matches(card);
      card.hidden = !show;
      if (show) shown += 1;
    }
    for (const chip of chips) {
      const group = chip.dataset.filterGroup;
      const value = chip.dataset.filterValue;
      if (state[group] === value) chip.setAttribute('aria-current', 'true');
      else chip.removeAttribute('aria-current');
      chip.setAttribute('href', hrefFor({ ...state, [group]: value }));
    }
    if (countText && data.countTemplate) countText.textContent = data.countTemplate.replace('{count}', String(shown));
    if (none) none.hidden = shown > 0;
    window.history.replaceState(window.history.state, '', hrefFor(state));
  }

  const plainClick = (event) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

  root.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-filter-group]');
    if (!chip || !plainClick(event)) return;
    event.preventDefault();
    state[chip.dataset.filterGroup] = chip.dataset.filterValue;
    apply();
  });

  clear?.addEventListener('click', (event) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    for (const g of GROUPS) state[g] = '';
    apply();
    // The button that was clicked is now hidden; keep keyboard users at the filters.
    root.querySelector('[data-filter-group][aria-current="true"]')?.focus();
  });
}
