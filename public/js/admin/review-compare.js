// Website → Changes to approve, one page (DECISIONS §62): the live page and the draft,
// made easy to compare on any screen.
//
//   - Side by side / Live / Draft: one version at a time is easier on a phone, so a
//     narrow window starts on Draft; a wide one starts side by side.
//   - Phone / Tablet / Desktop: both pages are laid out at that width and scaled to
//     fit, as in Edit visually, so the approver sees the layout visitors get.
//   - Every changed item (data-cms-key, which the public pages carry in every mode) is
//     outlined in both pages, and each change's "Show on the page" scrolls both to it.
//
// The frames are this site's own pages (same origin), so their elements can be read
// and outlined; the outline is set through the CSSOM, which the strict style-src CSP
// allows, and never changes what the page says. Without JavaScript the two frames stay
// side by side and none of this is needed to approve or send back.

import { toast } from './shell.js';

const root = document.querySelector('[data-review-compare]');
const WIDTHS = { phone: 390, tablet: 820, desktop: 1280 };
const NARROW = window.matchMedia('(max-width: 60rem)');

function changedKeys() {
  try {
    const keys = JSON.parse(root.dataset.changedKeys || '[]');
    return Array.isArray(keys) ? keys.filter((k) => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

function init() {
  const compare = root.querySelector('[data-compare]');
  const tools = root.querySelector('[data-compare-tools]');
  const frames = [...root.querySelectorAll('[data-compare-frame]')];
  const keys = changedKeys();
  let width = 'desktop';

  tools.hidden = false;
  for (const btn of document.querySelectorAll('[data-compare-show]')) btn.hidden = false;

  const press = (attr, value) => {
    for (const btn of root.querySelectorAll(`[${attr}]`)) btn.setAttribute('aria-pressed', String(btn.getAttribute(attr) === value));
  };

  function setView(view) {
    compare.dataset.view = view;
    press('data-compare-view', view);
    fitAll();
  }

  // Lay each page out at the chosen width and scale it down into its column.
  function fit(frame) {
    const stage = frame.parentElement;
    const avail = stage.clientWidth;
    if (!avail) return;
    const target = WIDTHS[width];
    const scale = Math.min(1, avail / target);
    frame.style.width = `${target}px`;
    frame.style.height = `${Math.round(stage.clientHeight / scale)}px`;
    frame.style.transform = scale < 1 ? `scale(${scale})` : '';
    frame.style.marginLeft = scale < 1 ? '0' : `${Math.max(0, Math.round((avail - target) / 2))}px`;
  }
  function fitAll() {
    for (const f of frames) fit(f);
    // The pages reflow at their new width; mark the changes where they are now.
    requestAnimationFrame(() => requestAnimationFrame(() => frames.forEach(outline)));
  }

  function elementsFor(frame, key) {
    const doc = frame.contentDocument;
    if (!doc) return [];
    return [...doc.querySelectorAll(`[data-cms-key="${CSS.escape(key)}"]`)];
  }

  // Mark what changed: a box drawn above each changed item (coral on the draft, a
  // dashed lagoon line on the live page). A box of its own, not the item's outline,
  // because a banner's shade and a card's crop paint over an element's own outline.
  // Redrawn whenever the page reflows (a new preview width).
  function outline(frame) {
    const doc = frame.contentDocument;
    if (!doc?.body) return;
    for (const old of doc.querySelectorAll('[data-review-mark]')) old.remove();
    const draft = frame.dataset.compareFrame === 'draft';
    const win = frame.contentWindow;
    for (const key of keys) {
      for (const el of elementsFor(frame, key)) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const mark = doc.createElement('div');
        mark.dataset.reviewMark = key;
        mark.setAttribute('aria-hidden', 'true');
        Object.assign(mark.style, {
          position: 'absolute',
          left: `${r.left + win.scrollX - 4}px`,
          top: `${r.top + win.scrollY - 4}px`,
          width: `${r.width + 8}px`,
          height: `${r.height + 8}px`,
          border: draft ? '4px solid #ff6b57' : '4px dashed #2a9d8f',
          borderRadius: '6px',
          boxSizing: 'border-box',
          pointerEvents: 'none',
          zIndex: '2147483647',
        });
        doc.body.append(mark);
      }
    }
  }

  function showOnPage(key) {
    if (compare.dataset.view !== 'both' && NARROW.matches === false) setView('both');
    let found = false;
    for (const frame of frames) {
      const el = elementsFor(frame, key).find((e) => e.getBoundingClientRect().height);
      if (el) {
        el.scrollIntoView({ block: 'center' });
        found = true;
      }
    }
    if (!found) toast('This change isn’t shown on the page itself: for example a browser-tab title, or a message seen after a form is sent. Its live and draft wording are in the table.', { type: 'info' });
    else root.scrollIntoView({ block: 'start' });
  }

  for (const btn of root.querySelectorAll('[data-compare-view]')) btn.addEventListener('click', () => setView(btn.dataset.compareView));
  for (const btn of root.querySelectorAll('[data-compare-width]'))
    btn.addEventListener('click', () => {
      width = btn.dataset.compareWidth;
      press('data-compare-width', width);
      fitAll();
    });
  for (const btn of document.querySelectorAll('[data-compare-show]')) btn.addEventListener('click', () => showOnPage(btn.dataset.compareShow));

  for (const frame of frames) {
    frame.loading = 'eager';
    frame.addEventListener('load', () => {
      fit(frame);
      outline(frame);
    });
    if (frame.contentDocument?.readyState === 'complete' && frame.contentDocument.body?.childElementCount) outline(frame);
  }
  new ResizeObserver(fitAll).observe(compare);
  setView(NARROW.matches ? 'draft' : 'both');
}

if (root) init();
