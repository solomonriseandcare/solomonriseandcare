// Projects on the website (brief §2.4), progressive enhancement of
// src/views/admin/website/_projects.ejs and _map-order.ejs. Without JavaScript the form
// works as it is (Move up / Move down submit and save). With it:
//   - Move up / Move down move the stop in place, keep focus on the button and say the
//     new position in a polite live region (the keyboard alternative to dragging,
//     WCAG 2.5.7);
//   - a stop can be dragged by its handle (pointer events);
//   - any change shows "Unsaved changes" by the Save button, and leaving warns;
//   - Framing (Julian 2026-12-02) opens the picture a project's cards show in the
//     shared framing control (framing.js, as in the Website editor and the project
//     page), with previews of its card and banner (and its map card, for the newest
//     photo of a project with no cover); Done fills the row's hidden fields and the
//     thumbnail follows, on every row that shows the same picture (one framing per
//     picture: the server refuses two).
// Nothing is saved until Save: the order goes with the form's hidden order fields.
//
// Loaded by src/views/admin/website/index.ejs for the "Projects on the website" view
// (GET /admin/website?page=projects). Save posts the whole form to POST
// /admin/website/projects (src/routes/admin/website.js, website.publish), which
// writes projects (show_on_website, card text), map pins (on the map, tour order)
// and the pictures' own framing (media.focal_x / focal_y) live at once: projects have
// no drafts (DECISIONS §78). The server refuses a row changed by someone else since
// the page was drawn (the hidden updatedAt fields), and two rows that frame the same
// picture differently. The hidden order inputs are in the Map order panel, outside
// the <form>, tied to it by form="projects-form"; their DOM order is the tour order.
// Draft, deleted and example projects are filtered by the server when it lists the
// rows; nothing here decides who appears.

import { SHAPES, framingControl } from './framing.js';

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
// True after any change until the form is submitted (the beforeunload warning).
let dirty = false;

// Show "Unsaved changes" by Save (a role="status" line in the toolbar).
function markDirty() {
  dirty = true;
  if (unsaved) unsaved.hidden = false;
}

// After a move: the visible stop numbers, and Move up disabled on the first stop and
// Move down on the last (as the server draws them).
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

// "Solomon Water is now stop 2." in the polite live region under the list.
function announce(li) {
  if (!live || !list) return;
  const n = [...list.children].indexOf(li) + 1;
  live.textContent = `${li.querySelector('.web-order__name').textContent} is now stop ${n}.`;
}

if (list) {
  // Move up / Move down are submit buttons (name="move" value="<pin>:up") that save at
  // once without JavaScript; here they move the stop in place instead, and the hidden
  // order inputs move with it.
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

  // Dragging by the handle with pointer events (mouse, pen or finger; the handle has
  // touch-action: none in editor.css so a finger drags instead of scrolling). The
  // pointer is captured by the handle, so moves keep arriving while it is over other
  // stops; the dragged stop jumps before or after the stop under the pointer. The
  // handle is aria-hidden: the Move buttons are the keyboard way (WCAG 2.5.7).
  // pointerup marks the form changed only when the stop moved (a tap or click on the
  // handle changes nothing). Only the dragged stop moves, so a new index means a new
  // order.
  let dragging = null;
  let startIndex = -1;
  list.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('[data-drag-handle]');
    if (!handle) return;
    e.preventDefault();
    dragging = handle.closest('.web-order__stop');
    startIndex = [...list.children].indexOf(dragging);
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
    const moved = [...list.children].indexOf(dragging) !== startIndex;
    if (moved) {
      announce(dragging);
      markDirty();
    }
    dragging = null;
  };
  list.addEventListener('pointerup', end);
  list.addEventListener('pointercancel', end);
}

// ---------------------------------------------------------------------------------
// Framing of each project's picture

// A hidden field's value as a number, or null for empty (the usual framing).
const num = (v) => (v === undefined || String(v).trim() === '' ? null : Number(v));

// The row's 56 px thumbnail follows the framing (object-position through the CSSOM),
// so the table shows the choice before Save.
function showFraming(cell) {
  const thumb = cell.querySelector('[data-project-thumb]');
  const x = num(cell.querySelector('[data-focal="x"]')?.value);
  const y = num(cell.querySelector('[data-focal="y"]')?.value);
  if (thumb) thumb.style.objectPosition = x == null ? '' : `${x}% ${y ?? 50}%`;
}

// The media id of the picture a row shows (its hidden framingFor field).
const pictureOf = (cell) => cell.querySelector('input[name$="[framingFor]"]')?.value ?? '';

/** This row's picture cell and every other row's that shows the same picture. */
function cellsShowing(cell) {
  const picture = pictureOf(cell);
  const cells = [...form.querySelectorAll('[data-project-row] .web-projects__pic')].filter((c) => c !== cell && picture && pictureOf(c) === picture && c.querySelector('[data-focal="x"]'));
  return [cell, ...cells];
}

// One <dialog> for the whole screen, made on the first Framing click and refilled
// for each row.
function framingDialog() {
  const dialog = document.createElement('dialog');
  dialog.className = 'editor-dialog web-frame-dialog';
  dialog.setAttribute('aria-labelledby', 'frame-dialog-title');
  document.body.append(dialog);
  return dialog;
}

/**
 * Fill the dialog for one row and open it: the framing control on the row's picture,
 * with the shapes that picture is cropped to (a cover: its cards and banner; the
 * newest photo of a project with no cover: the map card too). Done copies the point
 * into the row's hidden focalX / focalY fields (and those of every row showing the
 * same picture) and fires 'change' so "Unsaved changes" shows; Cancel and Escape
 * leave the fields as they were. Focus returns to the Framing button either way.
 * The framing as drawn (focalXWas / focalYWas) is not touched: the server compares
 * it with focalX / focalY to tell whether this row was reframed here, so a row not
 * reframed never undoes framing someone set elsewhere since the screen was opened.
 */
function openFraming(link, dialog) {
  const cell = link.closest('td');
  const xIn = cell.querySelector('[data-focal="x"]');
  const yIn = cell.querySelector('[data-focal="y"]');
  const name = link.dataset.projectName ?? '';
  let chosen = { x: num(xIn.value), y: num(yIn.value) };
  const control = framingControl({
    src: link.dataset.src,
    x: chosen.x,
    y: chosen.y,
    shapes: link.dataset.isCover ? SHAPES.cover : SHAPES.projectPhoto,
    legend: 'What stays in view',
    usualWords: 'The usual framing: the centre of the picture.',
    onChange: (fx, fy) => {
      chosen = { x: fx, y: fy };
    },
  });
  const title = Object.assign(document.createElement('h2'), { id: 'frame-dialog-title', textContent: `Framing: ${name}` });
  const about = Object.assign(document.createElement('p'), {
    className: 'field__help',
    textContent: `${link.dataset.isCover ? 'Its cover picture, as its project cards and its banner show it' : 'Its newest approved photo (it has no cover), as its project cards, its map card and its banner show it'}. The framing belongs to the picture, so it is the same wherever the picture appears. To choose a different cover, open the project’s Website section.`,
  });
  const done = Object.assign(document.createElement('button'), { type: 'button', className: 'button button--primary', textContent: 'Done' });
  const cancel = Object.assign(document.createElement('button'), { type: 'button', className: 'button', textContent: 'Cancel' });
  const note = Object.assign(document.createElement('p'), { className: 'field__help', textContent: 'Done keeps it on this screen; Save puts it on the website.' });
  const row = Object.assign(document.createElement('div'), { className: 'button-row' });
  row.append(done, cancel);
  dialog.replaceChildren(title, about, control.el, note, row);
  const close = () => {
    dialog.close();
    link.focus();
  };
  done.addEventListener('click', () => {
    const before = `${xIn.value}|${yIn.value}`;
    const x = chosen.x == null ? '' : String(chosen.x);
    const y = chosen.x == null ? '' : String(chosen.y ?? 50);
    // The framing belongs to the picture: every project showing the same picture (one
    // library picture chosen as two covers) follows, as Save will frame it once.
    for (const other of cellsShowing(cell)) {
      other.querySelector('[data-focal="x"]').value = x;
      other.querySelector('[data-focal="y"]').value = y;
      showFraming(other);
    }
    if (`${xIn.value}|${yIn.value}` !== before) form.dispatchEvent(new Event('change', { bubbles: true }));
    close();
  });
  cancel.addEventListener('click', close);
  dialog.onclose = () => link.focus();
  dialog.showModal();
  control.focus();
}

if (form) {
  let dialog = null;
  for (const link of form.querySelectorAll('[data-frame-picture]')) {
    // A link without JavaScript (to the project's Website section), a button here.
    // For someone who may not open Projects the server draws a hidden <span> instead
    // of the link (nothing to follow), which becomes the same button. The data-* values
    // are copied across (data-is-cover is "1" or "", never absent).
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'button button--small web-projects__frame';
    btn.dataset.src = link.dataset.src;
    btn.dataset.projectName = link.dataset.projectName;
    btn.dataset.isCover = link.dataset.isCover;
    btn.append(...link.childNodes);
    link.replaceWith(btn);
    showFraming(btn.closest('td'));
    btn.addEventListener('click', () => {
      dialog ??= framingDialog();
      openFraming(btn, dialog);
    });
  }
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
  // Submitting is leaving on purpose: no warning for it.
  form.addEventListener('submit', () => {
    dirty = false;
  });
  window.addEventListener('beforeunload', (e) => {
    if (dirty) e.preventDefault();
  });
  // After a refused save, the list of problems takes focus so it is read out first.
  document.querySelector('[data-projects-errors]')?.focus();
}
