// Projects on the website (brief §2.4), progressive enhancement of
// src/views/admin/website/_projects.ejs and _map-order.ejs. Without JavaScript the form
// works as it is (Move up / Move down submit and save). With it:
//   - Move up / Move down move the stop in place, keep focus on the button and say the
//     new position in a polite live region (the keyboard alternative to dragging,
//     WCAG 2.5.7);
//   - a stop can be dragged by its handle (pointer events);
//   - any change shows "Unsaved changes" by the Save button, and leaving warns.
// Nothing is saved until Save: the order goes with the form's hidden order fields.

// The page list is a disclosure on narrow screens, open beside the page on wide ones
// (the same rule as editor.js).
const pages = document.querySelector('[data-web-pages]');
if (pages) {
  const wide = window.matchMedia('(min-width: 64rem)');
  const syncPages = () => {
    pages.open = wide.matches;
  };
  wide.addEventListener('change', syncPages);
  syncPages();
}

const form = document.querySelector('[data-projects-form]');
const list = document.querySelector('[data-map-order]');
const live = document.querySelector('[data-order-live]');
const unsaved = document.querySelector('[data-projects-unsaved]');
let dirty = false;

function markDirty() {
  dirty = true;
  if (unsaved) unsaved.hidden = false;
}

function renumber() {
  if (!list) return;
  const stops = [...list.querySelectorAll('.web-order__stop')];
  stops.forEach((li, i) => {
    li.querySelector('.web-order__n').textContent = String(i + 1);
    const up = li.querySelector('[data-move="up"]');
    const down = li.querySelector('[data-move="down"]');
    if (up) up.disabled = i === 0;
    if (down) down.disabled = i === stops.length - 1;
  });
}

function announce(li) {
  if (!live || !list) return;
  const n = [...list.children].indexOf(li) + 1;
  live.textContent = `${li.querySelector('.web-order__name').textContent} is now stop ${n}.`;
}

if (list) {
  list.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-move]');
    if (!btn) return;
    e.preventDefault();
    const li = btn.closest('.web-order__stop');
    if (btn.dataset.move === 'up' && li.previousElementSibling) li.previousElementSibling.before(li);
    else if (btn.dataset.move === 'down' && li.nextElementSibling) li.nextElementSibling.after(li);
    renumber();
    markDirty();
    announce(li);
    // Keep focus on the same button, or on its partner when it reached the end.
    (btn.disabled ? li.querySelector(`[data-move="${btn.dataset.move === 'up' ? 'down' : 'up'}"]`) : btn)?.focus();
  });

  let dragging = null;
  list.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('[data-drag-handle]');
    if (!handle) return;
    e.preventDefault();
    dragging = handle.closest('.web-order__stop');
    dragging.classList.add('is-dragging');
    handle.setPointerCapture(e.pointerId);
  });
  list.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    for (const li of list.children) {
      if (li === dragging) continue;
      const r = li.getBoundingClientRect();
      if (e.clientY > r.top && e.clientY < r.bottom) {
        if (e.clientY < r.top + r.height / 2) li.before(dragging);
        else li.after(dragging);
        renumber();
        break;
      }
    }
  });
  const end = () => {
    if (!dragging) return;
    dragging.classList.remove('is-dragging');
    announce(dragging);
    dragging = null;
    markDirty();
  };
  list.addEventListener('pointerup', end);
  list.addEventListener('pointercancel', end);
}

if (form) {
  // A project hidden from the website comes off the map too (the server applies the
  // same rule).
  form.addEventListener('change', (e) => {
    const show = e.target.closest('[data-project-show]');
    if (!show || show.checked) return;
    const map = show.closest('tr')?.querySelector('[data-project-map]');
    if (map) map.checked = false;
  });
  form.addEventListener('input', markDirty);
  form.addEventListener('change', markDirty);
  form.addEventListener('submit', () => {
    dirty = false;
  });
  window.addEventListener('beforeunload', (e) => {
    if (dirty) e.preventDefault();
  });
  // After a refused save, the list of problems takes focus so it is read out first.
  document.querySelector('[data-projects-errors]')?.focus();
}
