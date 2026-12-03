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
//
// Where it runs: Our impact (/about/impact) only; src/routes/public.js impactData()
// lists it in the page's `scripts`, and src/views/public/impact.ejs draws the markup it
// looks for:
//   [data-impact]                 the projects section (the click listener sits here)
//   [data-tag="slug"]             each chip link; "" is the All chip
//   [data-impact-card]            each project card, with data-tags="slug slug …"
//   [data-impact-count]           the "N projects shown" line (role="status")
//   [data-impact-none]            "No projects match", shown when nothing is left
//   #impact-data                  a JSON <script> (not run) holding the count sentence
//                                 with its {count} token, from the CMS
// Nothing is sent to the server: filtering is entirely in the page. Offline or with
// JavaScript off, the chips are ordinary links and the server filters instead.

const root = document.querySelector('[data-impact]');
if (root) initImpact(root);

/** Wire the chips of one Our impact projects section. Does nothing without chips. */
function initImpact(root) {
  // The page's data block is type="application/json", so the CSP allows it and the
  // browser never runs it; JSON.parse reads the CMS sentence safely as data.
  const dataEl = document.getElementById('impact-data');
  const data = dataEl ? JSON.parse(dataEl.textContent) : {};
  const chips = [...root.querySelectorAll('[data-tag]')];
  const cards = [...root.querySelectorAll('[data-impact-card]')];
  const none = root.querySelector('[data-impact-none]');
  // The count's text lives in the CMS span inside the status line (cms.text always
  // wraps it in an element with data-cms-key), so only that span's text is replaced.
  const countText = root.querySelector('[data-impact-count] [data-cms-key]');
  if (!chips.length) return;

  // Start from the chip the server marked current (the ?tag= in the address).
  let current = chips.find((c) => c.getAttribute('aria-current') === 'true')?.dataset.tag ?? '';

  // The address a chip stands for, the same shape the server's links use.
  const hrefFor = (tag) => `${window.location.pathname}${tag ? `?tag=${encodeURIComponent(tag)}` : ''}#our-work`;

  /**
   * Show the cards of the current tag (all cards for ""), mark the chosen chip, update
   * the count (announced by the role="status" line) and the "none" message, and put
   * the matching address in the bar without adding a history entry.
   */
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

  // One delegated listener for every chip. Keyboard users get the same path: Enter on
  // a focused link fires a click with button 0. Focus stays on the chip they pressed.
  root.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-tag]');
    if (!chip || !chips.includes(chip) || !plainClick(event)) return;
    event.preventDefault();
    current = chip.dataset.tag;
    apply();
  });
}
