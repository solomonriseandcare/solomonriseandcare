// The image picker every editing screen embeds (§8.3 "Replace image (opens the
// library)", §8.4 "the image picker offers usable field photos alongside website
// images", §9.5 the pin editor's "library / upload" photo sources).
//
// It lists only pictures the public may see (GET /api/admin/media?filter=picker, which
// reads v_media_public_usable), so a screen can't save a photo that publishing would
// refuse for lack of consent (§8.7). It can also upload a new image (resize.js), which
// becomes a website image and is chosen at once.
//
// Use it from a script (the website editor, a project's page):
//      import { openMediaPicker } from '/js/admin/media-picker.js';
//      const item = await openMediaPicker({ title: 'Choose an image', selectedId });
//      // null when cancelled, else {id, label, altText, width, height, thumbUrl, url, kind, …}
//    allowUpload: false hides the upload part (for viewers, who can't upload).
//    requireDescription: true asks for the new image's description before its file,
//    for screens whose picture has no description field of its own: §8.7 refuses to
//    publish an image without one, so asking here saves a trip back. The website
//    editor's image blocks carry their own description, so asking there too would be
//    redundant entry (3.3.7).
//
// Accessibility: a modal <dialog> (focus stays inside, Escape cancels, focus returns
// to the button that opened it); the pictures are one radio group, so arrow keys move
// between them and each is announced with its description; result counts and upload
// progress are announced in a live region. Styles are set through element.style so the
// dialog needs nothing from the page's stylesheet beyond the shared admin classes.
//
// Callers: editor.js (a picture block's "See all pictures", and recentPictures for
// its row of six), project-page.js (a project's cover, imported on demand).
// Server side: GET /api/admin/media?filter=picker (routes/api/admin/media.js) answers
// a page of {items, page, pageCount, total}; picker items are only website images and
// approved field photos whose people consented to the website, never board files,
// help pictures or files in Recently deleted. Uploads go through resize.js to POST
// /api/admin/media (website.edit there), which creates the media row and refuses a
// file that still carries GPS. Choosing a picture saves nothing by itself: the caller
// saves the choice (a draft for a website block).

import { adminFetch } from './shell.js';
import { kindOf, uploadToLibrary } from './resize.js';

// The "Show" filter: value sent as ?kind=, and its label.
const SHOW_OPTIONS = [
  ['', 'All pictures you can use'],
  ['site_image', 'Website images'],
  ['field_photo', 'Field photos'],
];

let seq = 0;

// Build an element: class, text (textContent), style (an object for the CSSOM, which
// the CSP allows), aria-*/data-*/for/role as attributes, anything else as a property
// (value, checked, disabled, hidden…). No HTML strings.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'style') Object.assign(node.style, v);
    else if (k.startsWith('aria-') || k.startsWith('data-') || k === 'for' || k === 'role') node.setAttribute(k, v);
    else node[k] = v;
  }
  node.append(...children.filter(Boolean));
  return node;
}

/**
 * Open the picker and wait for a choice.
 * @param {{ title?: string, selectedId?: string|null, allowUpload?: boolean, requireDescription?: boolean }} [opts]
 * @returns {Promise<object|null>} the chosen library item, or null when cancelled
 */
export function openMediaPicker({ title = 'Choose an image', selectedId = null, allowUpload = true, requireDescription = false } = {}) {
  seq += 1;
  const id = `media-picker-${seq}`;
  // Focus goes back here when the dialog closes.
  const opener = document.activeElement;
  // Every item drawn so far, by id, so "Use this picture" can hand back the whole item.
  const items = new Map();
  let page = 1;
  let pageCount = 1;
  // The chosen item's id; starts as the picture already in use, so "Use this picture"
  // is enabled at once and hands that picture back unchanged.
  let chosen = selectedId;
  // The newest request: an older answer that arrives late is ignored.
  let loading = null;

  const heading = el('h2', { class: 'confirm-dialog__heading', id: `${id}-title`, text: title });
  const intro = el('p', {
    class: 'field__help',
    id: `${id}-intro`,
    text: 'Only pictures that may be shown on the website are listed: website images, and field photos whose consent allows it.',
  });

  const search = el('input', { class: 'control', type: 'search', id: `${id}-q`, maxLength: 100 });
  const show = el('select', { class: 'control', id: `${id}-kind` }, ...SHOW_OPTIONS.map(([value, label]) => el('option', { value, text: label })));
  const searchButton = el('button', { type: 'button', class: 'button', text: 'Search' });
  const filters = el(
    'div',
    { role: 'search', style: { display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'end' } },
    el('div', { class: 'field', style: { flex: '1 1 16rem', margin: '0' } }, el('label', { class: 'field__label', for: search.id, text: 'Description, caption or project contains' }), search),
    el('div', { class: 'field', style: { flex: '0 1 14rem', margin: '0' } }, el('label', { class: 'field__label', for: show.id, text: 'Show' }), show),
    searchButton,
  );

  const status = el('p', { role: 'status', style: { margin: '1rem 0 0.5rem' } });
  const grid = el('div', {
    style: {
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fill, minmax(10rem, 1fr))',
      gap: '0.75rem',
      maxHeight: 'min(40vh, 28rem)',
      overflowY: 'auto',
      padding: '0.25rem',
    },
  });
  const group = el('fieldset', { class: 'fieldset', style: { margin: '0', padding: '0', border: '0' } }, el('legend', { class: 'visually-hidden', text: 'Pictures' }), grid);
  // .button sets display, which beats the hidden attribute, so visibility is set here.
  const more = el('button', { type: 'button', class: 'button', text: 'Show more pictures', style: { marginTop: '0.75rem', display: 'none' } });

  const uploadInput = el('input', { class: 'control', type: 'file', id: `${id}-upload`, accept: 'image/jpeg,image/png,image/webp' });
  const uploadBar = el('progress', { max: 1, value: 0, hidden: true, 'aria-label': 'Upload progress' });
  const uploadStatus = el('p', { class: 'field__help', role: 'status' });
  const altInput = allowUpload && requireDescription ? el('input', { class: 'control', type: 'text', id: `${id}-alt`, maxLength: 500 }) : null;
  const altField = altInput
    ? el(
        'div',
        { class: 'field', style: { marginTop: '1.25rem' } },
        el('label', { class: 'field__label', for: altInput.id, text: 'Or upload a new image: first describe it' }),
        el('span', { class: 'field__help', id: `${id}-alt-help`, text: 'What the picture shows, for people who can’t see it. It is needed before the picture can go on the website.' }),
        altInput,
      )
    : null;
  if (altInput) altInput.setAttribute('aria-describedby', `${id}-alt-help`);
  const upload = allowUpload
    ? el(
        'div',
        { class: 'field', style: { marginTop: altField ? '0.75rem' : '1.25rem' } },
        el('label', { class: 'field__label', for: uploadInput.id, text: altField ? 'Then choose the image' : 'Or upload a new image' }),
        el('span', { class: 'field__help', id: `${id}-upload-help`, text: 'JPEG, PNG or WebP. It is made smaller and hidden camera details are removed before it is sent.' }),
        uploadInput,
        uploadBar,
        uploadStatus,
      )
    : null;
  if (upload) uploadInput.setAttribute('aria-describedby', `${id}-upload-help`);

  const cancel = el('button', { type: 'button', class: 'button', text: 'Cancel' });
  const use = el('button', { type: 'button', class: 'button button--primary', text: 'Use this picture', disabled: !chosen });
  const buttons = el('div', { class: 'button-row', style: { justifyContent: 'flex-end', marginTop: '1.5rem' } }, cancel, use);

  const body = el('div', { class: 'confirm-dialog__form' }, heading, intro, filters, status, group, more, altField, upload, buttons);
  const dialog = el(
    'dialog',
    {
      class: 'confirm-dialog media-picker',
      'aria-labelledby': heading.id,
      'aria-describedby': intro.id,
      style: { width: 'min(64rem, calc(100vw - 2rem))', maxHeight: 'calc(100vh - 2rem)', overflowY: 'auto' },
    },
    body,
  );

  // Draw the chosen card's border (its radio is visually hidden) and enable "Use this
  // picture" once something is chosen.
  function markChosen() {
    for (const option of grid.querySelectorAll('label')) {
      const radio = option.querySelector('input');
      option.style.borderColor = radio.checked ? 'var(--ink)' : 'var(--line)';
      option.style.boxShadow = radio.checked ? '0 0 0 2px var(--ink)' : '';
    }
    use.disabled = !chosen;
  }

  // One picture as a card: a <label> holding a visually hidden radio, the thumbnail
  // (alt="" because the label's words name it), its description or label, and what it
  // is ("Field photo · Honiara clinic · Example"). The width and height attributes
  // reserve its space before it loads (no layout shift).
  function option(item) {
    items.set(item.id, item);
    const radio = el('input', { type: 'radio', name: `${id}-choice`, value: item.id, checked: item.id === chosen, class: 'visually-hidden' });
    const w = 160;
    const h = item.width && item.height ? Math.max(1, Math.round((w * item.height) / item.width)) : 120;
    const img = el('img', { src: item.thumbUrl, alt: '', width: w, height: h, loading: 'lazy', decoding: 'async', style: { width: '100%', height: 'auto', borderRadius: '8px' } });
    const label = el(
      'label',
      {
        style: {
          // Positioned, so the visually hidden radio stays inside its card and
          // focusing it never scrolls the list somewhere else.
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.375rem',
          padding: '0.5rem',
          border: '2px solid var(--line)',
          borderRadius: '12px',
          background: 'var(--white)',
          cursor: 'pointer',
        },
      },
      radio,
      img,
      el('span', { text: item.label }),
      el('span', { class: 'field__help', text: [item.kindLabel, item.project?.name, item.isExample ? 'Example' : null].filter(Boolean).join(' · ') }),
    );
    // The radio is visually hidden, so its focus ring is drawn on the card instead
    // (WCAG 2.4.7).
    radio.addEventListener('focus', () => {
      label.style.outline = '2px solid var(--ink)';
      label.style.outlineOffset = '2px';
    });
    radio.addEventListener('blur', () => {
      label.style.outline = '';
    });
    radio.addEventListener('change', () => {
      chosen = item.id;
      markChosen();
    });
    // A double click is the quick way to choose; the button is the way for everyone.
    label.addEventListener('dblclick', () => {
      chosen = item.id;
      finish(item);
    });
    return label;
  }

  // Load the current page of results (a new search replaces the grid; "Show more"
  // appends the next page) and say how many there are. The query goes in the address
  // as URLSearchParams (encoded), and the server matches it as plain text.
  async function load({ append = false } = {}) {
    const params = new URLSearchParams({ filter: 'picker', page: String(page) });
    if (search.value.trim()) params.set('q', search.value.trim());
    if (show.value) params.set('kind', show.value);
    const request = adminFetch(`/api/admin/media?${params}`);
    loading = request;
    status.textContent = 'Loading pictures…';
    try {
      const data = await request;
      if (loading !== request) return; // a newer search has started
      pageCount = data.pageCount;
      if (!append) grid.replaceChildren();
      // "Show more" skips pictures already drawn: the list is newest first in offset
      // pages, so an upload made in the picker (prepended) shifts the next page by one
      // and it starts with a picture already shown. The grid is checked, not `items`,
      // which keeps pictures from earlier searches whose cards were replaced.
      const fresh = append ? data.items.filter((it) => !grid.querySelector(`input[value="${CSS.escape(String(it.id))}"]`)) : data.items;
      grid.append(...fresh.map(option));
      const hasMore = data.page < pageCount;
      more.style.display = hasMore ? '' : 'none';
      status.textContent = data.total
        ? `${data.total === 1 ? '1 picture' : `${data.total} pictures`}${hasMore ? `, showing ${grid.children.length}` : ''}.`
        : search.value.trim()
          ? 'No pictures match. Try another word.'
          : 'No pictures can be used on the website yet. Upload one below, or approve field photos in Field entries.';
      markChosen();
    } catch (err) {
      status.textContent = err.message;
    }
  }

  function runSearch() {
    page = 1;
    load();
  }

  // The promise openMediaPicker returns. finish() settles it once (an item or null)
  // and closes the dialog; the close event covers Escape and removes the dialog.
  let resolveChoice;
  const result = new Promise((resolve) => {
    resolveChoice = resolve;
  });
  let settled = false;
  function finish(item) {
    if (settled) return;
    settled = true;
    resolveChoice(item ?? null);
    dialog.close();
  }

  searchButton.addEventListener('click', runSearch);
  show.addEventListener('change', runSearch);
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      runSearch();
    }
  });
  more.addEventListener('click', () => {
    page += 1;
    load({ append: true });
  });
  cancel.addEventListener('click', () => finish(null));
  use.addEventListener('click', () => finish(chosen ? items.get(chosen) ?? { id: chosen } : null));
  dialog.addEventListener('close', () => {
    if (!settled) {
      settled = true;
      resolveChoice(null); // Escape
    }
    dialog.remove();
    if (opener instanceof HTMLElement) opener.focus();
  });

  // Upload from inside the picker: only images (a PDF or SVG is refused before any
  // work), with the description first when the caller asked for one. The new picture
  // is added to the top of the grid, chosen and focused; the caller still has to press
  // "Use this picture". A file already in the library (same bytes) comes back as that
  // item (duplicate) instead of a second copy.
  uploadInput.addEventListener('change', async () => {
    const file = uploadInput.files?.[0];
    // Cleared at once, so choosing the same file again fires 'change' again.
    uploadInput.value = '';
    if (!file) return;
    if (kindOf(file) !== 'image') {
      uploadStatus.textContent = 'Choose a JPEG, PNG or WebP image.';
      return;
    }
    const altText = altInput ? altInput.value.trim() : '';
    if (altInput) {
      altInput.removeAttribute('aria-invalid');
      if (!altText) {
        altInput.setAttribute('aria-invalid', 'true');
        uploadStatus.textContent = 'Describe the image first, then choose the file again.';
        altInput.focus();
        return;
      }
    }
    uploadInput.disabled = true;
    try {
      const out = await uploadToLibrary(file, {
        fields: altText ? { altText } : {},
        onStage: (stage) => {
          uploadStatus.textContent = stage === 'preparing' ? 'Making it smaller and removing hidden camera details…' : 'Sending…';
          uploadBar.hidden = stage !== 'sending';
        },
        onProgress: (fraction) => {
          uploadBar.value = fraction;
          uploadStatus.textContent = `Sending… ${Math.round(fraction * 100)}%`;
        },
      });
      uploadBar.hidden = true;
      chosen = out.item.id;
      if (!items.has(out.item.id)) grid.prepend(option(out.item));
      markChosen();
      uploadStatus.textContent = altText && !out.duplicate
        ? 'Uploaded and chosen.'
        : `${out.duplicate ? 'It was already uploaded' : 'Uploaded'} and chosen. Describe it where you use it, so everyone can understand it.`;
      grid.querySelector(`input[value="${CSS.escape(out.item.id)}"]`)?.focus();
    } catch (err) {
      uploadBar.hidden = true;
      uploadStatus.textContent = `Not uploaded: ${err.message}`;
    } finally {
      uploadInput.disabled = false;
    }
  });

  document.body.append(dialog);
  dialog.showModal();
  search.focus();
  load();
  return result;
}

/**
 * The newest pictures the website may use (website images and approved, consented
 * project photos), for the Website editor's "Or choose one already uploaded" row.
 * @param {number} [limit]
 * @returns {Promise<Array<{id: string, label: string, altText: string|null, thumbUrl: string, url: string}>>}
 */
export async function recentPictures(limit = 6) {
  // The first page of the picker's own list (newest first), cut to `limit`.
  const data = await adminFetch('/api/admin/media?filter=picker&page=1');
  return (data.items ?? []).slice(0, limit);
}
