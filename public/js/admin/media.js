// Photos & files (§8.4): uploading by drag and drop or the button, with each image
// resized in the browser first (resize.js) and a progress bar per file, and Replace on
// a file's detail page done the same way.
//
// The page works without this script: the upload and replace forms post as they are
// (src/routes/admin/media.js), which suits PDFs and images already within the limits.
// This script only takes those forms over, so nothing on the page depends on it.
//
// Files go one at a time: decoding a camera original takes hundreds of megabytes of
// memory, and the owner's computer may not be new.

import { toast } from './shell.js';
import { uploadToLibrary } from './resize.js';

const TOAST_KEY = 'srca.media.toast';

/** A message to show after the reload that brings new files into the grid. */
function toastAfterReload(message) {
  try {
    sessionStorage.setItem(TOAST_KEY, message);
  } catch {
    // Storage blocked (private mode): the reload still shows the files.
  }
  window.location.reload();
}

function showPendingToast() {
  let message = null;
  try {
    message = sessionStorage.getItem(TOAST_KEY);
    sessionStorage.removeItem(TOAST_KEY);
  } catch {
    message = null;
  }
  if (message) toast(message);
}

function percent(fraction) {
  return `${Math.round(fraction * 100)}%`;
}

// ---------------------------------------------------------------------------------
// Upload panel

/** One row in the upload list: name, what is happening, a progress bar, then the result. */
function uploadRow(list, file) {
  const li = document.createElement('li');
  li.className = 'media-upload__item';
  li.style.padding = '0.5rem 0';
  const name = document.createElement('strong');
  name.textContent = file.name;
  const status = document.createElement('span');
  status.className = 'field__help';
  status.textContent = 'Waiting…';
  const bar = document.createElement('progress');
  bar.max = 1;
  bar.value = 0;
  bar.hidden = true;
  // The visible status line names the file's state; the bar gets its own name so a
  // screen reader announces what it measures.
  bar.setAttribute('aria-label', `Upload progress for ${file.name}`);
  li.append(name, document.createElement('br'), status, document.createElement('br'), bar);
  list.append(li);
  return {
    stage(stage) {
      status.textContent = stage === 'preparing' ? 'Making it smaller and removing hidden camera details…' : 'Sending…';
      bar.hidden = stage !== 'sending';
    },
    progress(fraction) {
      bar.value = fraction;
      status.textContent = `Sending… ${percent(fraction)}`;
    },
    done(item, duplicate) {
      bar.hidden = true;
      status.textContent = duplicate ? 'Already in Photos & files, so it was not added again. ' : 'Added. ';
      const link = document.createElement('a');
      link.href = `/admin/media/${item.id}`;
      link.textContent = item.isPdf ? 'Open it' : 'Describe it for people who can’t see it';
      status.append(link);
    },
    failed(message) {
      bar.hidden = true;
      status.textContent = `Not added: ${message}`;
      status.classList.add('field__error');
    },
  };
}

function wireUpload(panel) {
  const form = panel.querySelector('[data-media-upload-form]');
  const input = form?.querySelector('input[type="file"]');
  const list = panel.querySelector('[data-media-upload-list]');
  const button = panel.querySelector('[data-media-upload-button]');
  if (!form || !input || !list) return;

  let busy = false;
  const queue = [];
  const results = { added: 0, already: 0, failed: 0 };

  async function run() {
    if (busy) return;
    busy = true;
    if (button) button.disabled = true;
    while (queue.length) {
      const { file, row } = queue.shift();
      try {
        const out = await uploadToLibrary(file, { onStage: row.stage, onProgress: row.progress });
        row.done(out.item, out.duplicate);
        results[out.duplicate ? 'already' : 'added'] += 1;
      } catch (err) {
        row.failed(err.message);
        results.failed += 1;
      }
    }
    busy = false;
    if (button) button.disabled = false;
    finish();
  }

  function finish() {
    const { added, already, failed } = results;
    results.added = 0;
    results.already = 0;
    results.failed = 0;
    if (added && !failed && !already) {
      toastAfterReload(added === 1 ? 'Added. Open it to describe it for people who can’t see it.' : `${added} files added. Open each one to describe it.`);
      return;
    }
    if (!added && !failed) {
      toast(already === 1 ? 'That file is already in Photos & files.' : 'Those files are already in Photos & files.', { type: 'info' });
      return;
    }
    if (failed || already) {
      const parts = [added ? `${added} added` : null, already ? `${already} already here` : null, failed ? `${failed} not added` : null].filter(Boolean);
      toast(`${parts.join(', ')}. The list says why.`, { type: failed ? 'error' : 'info' });
      if (added && !panel.querySelector('[data-media-refresh]')) {
        const refresh = document.createElement('button');
        refresh.type = 'button';
        refresh.className = 'button';
        refresh.dataset.mediaRefresh = '';
        refresh.textContent = 'Show the new files';
        refresh.addEventListener('click', () => window.location.reload());
        list.after(refresh);
      }
    }
  }

  function add(files) {
    for (const file of files) queue.push({ file, row: uploadRow(list, file) });
    run();
  }

  // Choosing files starts them at once: a second "Upload" press is one more step to
  // forget. The button still works for anyone who expects to press it.
  input.addEventListener('change', () => {
    if (input.files?.length) add([...input.files]);
    input.value = '';
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (input.files?.length) {
      add([...input.files]);
      input.value = '';
    } else {
      input.focus();
      input.click();
    }
  });

  // Drag and drop onto the whole panel (§8.4). Not the only way in (WCAG 2.5.7): the
  // file button does the same.
  const highlight = (on) => {
    panel.style.outline = on ? '3px dashed currentColor' : '';
    panel.style.outlineOffset = on ? '4px' : '';
  };
  let depth = 0;
  panel.addEventListener('dragenter', (event) => {
    if (![...(event.dataTransfer?.types ?? [])].includes('Files')) return;
    event.preventDefault();
    depth += 1;
    highlight(true);
  });
  panel.addEventListener('dragover', (event) => {
    if (![...(event.dataTransfer?.types ?? [])].includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  panel.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) highlight(false);
  });
  panel.addEventListener('drop', (event) => {
    event.preventDefault();
    depth = 0;
    highlight(false);
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length) add(files);
  });
}

// ---------------------------------------------------------------------------------
// Replace on the detail page

function wireReplace(form) {
  const input = form.querySelector('input[type="file"]');
  const status = form.querySelector('[data-media-replace-status]');
  const submit = form.querySelector('button[type="submit"]');
  const bar = document.createElement('progress');
  bar.max = 1;
  bar.value = 0;
  bar.hidden = true;
  bar.setAttribute('aria-label', 'Upload progress for the new file');
  status?.before(bar);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const file = input?.files?.[0];
    if (!file) {
      input?.focus();
      if (status) status.textContent = 'Choose the new file first.';
      return;
    }
    submit.disabled = true;
    try {
      const out = await uploadToLibrary(file, {
        replaceId: form.dataset.mediaId,
        onStage: (stage) => {
          if (status) status.textContent = stage === 'preparing' ? 'Making it smaller and removing hidden camera details…' : 'Sending…';
          bar.hidden = stage !== 'sending';
        },
        onProgress: (fraction) => {
          bar.value = fraction;
          if (status) status.textContent = `Sending… ${percent(fraction)}`;
        },
      });
      toastAfterReload(out.changed ? 'Replaced. Every page using it now shows the new file. Check that the description still fits.' : 'That is the same file, so nothing changed.');
    } catch (err) {
      bar.hidden = true;
      if (status) status.textContent = '';
      toast(err.message, { type: 'error' });
      submit.disabled = false;
    }
  });
}

// ---------------------------------------------------------------------------------
// Framing (DECISIONS §52): the picture to click or drag on, with a marker, and three
// common crops (banner, card, square) drawn the way the site crops, kept in step with
// the two number fields the form posts. Styles go through the CSSOM (the CSP allows no
// style attributes).

function wireFraming(set) {
  const x = set.querySelector('[data-focal="x"]');
  const y = set.querySelector('[data-focal="y"]');
  const usual = set.querySelector('[data-focal-usual]');
  const src = set.dataset.src;
  if (!x || !y || !src) return;
  const editable = !x.disabled;
  const el = (tag, cls, attrs = {}) => Object.assign(document.createElement(tag), { className: cls, ...attrs });
  const marker = el('span', 'editor-framing__marker');
  marker.setAttribute('aria-hidden', 'true');
  const pad = el('div', 'editor-framing__pad');
  pad.append(el('img', 'editor-framing__img', { src, alt: '', draggable: false }), marker);
  const crops = el('div', 'editor-framing__crops');
  crops.setAttribute('aria-hidden', 'true');
  const cropImgs = [];
  for (const [k, label] of [['wide', 'Banner'], ['card', 'Card'], ['square', 'Square']]) {
    const fig = el('figure', `editor-framing__crop editor-framing__crop--${k}`);
    const img = el('img', '', { src, alt: '' });
    cropImgs.push(img);
    fig.append(img, el('figcaption', '', { textContent: label }));
    crops.append(fig);
  }
  set.querySelector('.media-framing__fields').before(pad, crops);

  const num = (input) => (input.value.trim() === '' ? null : Math.min(100, Math.max(0, Math.round(Number(input.value)))));
  const draw = () => {
    const fx = usual.checked ? null : num(x);
    const fy = usual.checked ? null : num(y);
    const set2 = fx != null || fy != null;
    marker.style.left = `${fx ?? 50}%`;
    marker.style.top = `${fy ?? 50}%`;
    for (const img of cropImgs) img.style.objectPosition = set2 ? `${fx ?? 50}% ${fy ?? 50}%` : '';
  };
  if (editable) {
    const fromPointer = (e) => {
      const r = pad.getBoundingClientRect();
      x.value = String(Math.min(100, Math.max(0, Math.round(((e.clientX - r.left) / r.width) * 100))));
      y.value = String(Math.min(100, Math.max(0, Math.round(((e.clientY - r.top) / r.height) * 100))));
      usual.checked = false;
      draw();
    };
    pad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      pad.setPointerCapture(e.pointerId);
      fromPointer(e);
    });
    pad.addEventListener('pointermove', (e) => {
      if (pad.hasPointerCapture(e.pointerId)) fromPointer(e);
    });
    for (const input of [x, y]) input.addEventListener('input', () => { usual.checked = false; draw(); });
    usual.addEventListener('change', () => {
      if (usual.checked) {
        x.value = '';
        y.value = '';
      }
      draw();
    });
  }
  draw();
}

function init() {
  showPendingToast();
  for (const set of document.querySelectorAll('[data-media-framing]')) wireFraming(set);
  for (const panel of document.querySelectorAll('[data-media-upload]')) wireUpload(panel);
  for (const form of document.querySelectorAll('form[data-media-replace]')) wireReplace(form);
  // Thumbnails fill their card; the width and height attributes still reserve the
  // space (and keep the proportions) before each one loads.
  for (const img of document.querySelectorAll('.media-card__img, .media-card__file')) {
    img.style.width = '100%';
    img.style.height = 'auto';
  }
  // The preview is 400 px wide; on a phone it shrinks to the panel instead of
  // widening the page.
  for (const img of document.querySelectorAll('.media-detail__img')) {
    img.style.maxWidth = '100%';
    img.style.height = 'auto';
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();
