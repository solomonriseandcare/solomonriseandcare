// Our impact's tag filter. The page already works without JavaScript: each chip is a
// link the server answers with the filtered list, and cards outside the filter are
// rendered with `hidden`. This module filters in place instead, so changing tags on a
// slow connection doesn't download the page again (§16):
//  - a chip click toggles `hidden` on the cards by their data-tags, the same tags the
//    server matched on, so both paths show exactly the same cards;
//  - aria-current moves to the chosen chip, and the address bar follows with
//    replaceState, so a shared link still lands on the same view;
//  - the "Projects shown" line is a status region, so screen readers hear the count.
// Loaded as a module (deferred) with no inline code (CSP, §15). Modified clicks (Ctrl,
// Cmd, Shift, middle button) are left to the browser.

const root = document.querySelector('[data-impact]');
if (root) initImpact(root);

function initImpact(root) {
  const dataEl = document.getElementById('impact-data');
  const data = dataEl ? JSON.parse(dataEl.textContent) : {};
  const chips = [...root.querySelectorAll('[data-tag]')];
  const cards = [...root.querySelectorAll('[data-impact-card]')];
  const none = root.querySelector('[data-impact-none]');
  const countText = root.querySelector('[data-impact-count] [data-cms-key]');
  if (!chips.length) return;

  let current = chips.find((c) => c.getAttribute('aria-current') === 'true')?.dataset.tag ?? '';

  const hrefFor = (tag) => `${window.location.pathname}${tag ? `?tag=${encodeURIComponent(tag)}` : ''}#our-work`;

  function apply() {
    let shown = 0;
    for (const card of cards) {
      const show = !current || (card.dataset.tags || '').split(' ').includes(current);
      card.hidden = !show;
      if (show) shown += 1;
    }
    for (const chip of chips) {
      if (chip.dataset.tag === current) chip.setAttribute('aria-current', 'true');
      else chip.removeAttribute('aria-current');
    }
    if (countText && data.countTemplate) countText.textContent = data.countTemplate.replace('{count}', String(shown));
    if (none) none.hidden = shown > 0;
    window.history.replaceState(window.history.state, '', hrefFor(current));
  }

  const plainClick = (event) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

  root.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-tag]');
    if (!chip || !chips.includes(chip) || !plainClick(event)) return;
    event.preventDefault();
    current = chip.dataset.tag;
    apply();
  });
}
