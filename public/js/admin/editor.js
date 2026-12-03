// The Website editor (brief §2.4; DECISIONS "Website editor"): the client of the one
// Website screen (src/views/admin/website/index.ejs).
//
//   WebsiteEditor  the page in the frame (editor-overlay.js outlines its parts), the
//                  toolbar ("N unpublished changes", Draft / Live, Preview, Publish)
//                  and the side panel
//   SectionEditor  one part of a page in the panel (amendment I1: a heading, a
//                  paragraph block, a picture), updating the page as you type, with
//                  the other parts of its section folded under it; or, from
//                  "Everything on this page", a whole section
//   BlockEditor    the controls for one text or picture: text with a counter,
//                  formatted text (Bold, Italic, List, Link), a picture (Upload a
//                  picture, choose one already uploaded, its description, its framing)
//   ListEditor     a list (partners, board members…): add, remove, Move up / Move down
//                  or drag, and each item's fields
//   publishFlow    the summary before publishing ("3 changes on About")
// Edits are drafts: nothing reaches visitors until Publish. There is no approval
// queue; Activity history keeps every change and can undo it.
//
// Every request goes to /api/admin/content and /api/admin/content-lists through
// shell.js adminFetch (CSRF header, plain-language errors). The server is the
// authority on every rule; checks here only save the owner a round trip.

import { adminFetch, confirmAction, toast } from './shell.js';
import { attachOverlay, DOCUMENTS_PART, DOCUMENTS_SECTION } from './editor-overlay.js';
import { openMediaPicker, recentPictures } from './media-picker.js';
import { uploadToLibrary } from './resize.js';
import { framingControl, framingWords, shapesForKey } from './framing.js';
import { PreviewDialog } from './editor-preview.js';
import { DocumentsPanel } from './editor-documents.js';

const DATA = JSON.parse(document.getElementById('site-editor-data')?.textContent || '{}');
const API = '/api/admin/content';
const LISTS_API = '/api/admin/content-lists';
// Autosave waits for a pause in typing, well inside §8.3's "within 2 s".
const SAVE_DELAY_MS = 800;
// Records whose cards carry numbers or dates worked out from field entries (§2.2); the
// "can't be typed in" note is only true of these, not of documents, lookups or photos.
const FIELD_DATA_SOURCES = new Set(['metric', 'project', 'business', 'pin', 'checkin', 'checkin_rule']);
const TOKEN = /\{([a-z_]+)\}/g;

const enc = encodeURIComponent;
const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const formatWhen = (d) => (d ? when.format(new Date(d)) : '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
let seq = 0;
const uid = (prefix) => `${prefix}-${++seq}`;

/** Build an element: h('p', {class: 'x', text: 'Hi'}, child, …). No HTML strings. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'hidden') el.hidden = Boolean(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

/** replaceChildren that skips null/false, which the DOM would print as "null". */
function fill(el, ...kids) {
  el.replaceChildren(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
}

/** A registry page's name as the page list says it ("Privacy policy" → "Privacy"). */
function pageLabel(name) {
  return DATA.views?.find((v) => v.registryPages?.[0] === name)?.label ?? name;
}

// ---------------------------------------------------------------------------------
// Every block editor on the screen, wherever it was opened (the side panel, a list
// item's fields, All text & images). Page-level Publish, switching pages and leaving
// the screen must first save what was typed in any of them (§8.3 autosave), not only
// in the one the panel last opened. An editor whose host was redrawn away (a list
// re-render) still finishes its own pending save, so it is kept until it has none.

const openEditors = new Set();

async function flushEditors() {
  await Promise.all([...openEditors].map((e) => e.flush()));
  for (const e of openEditors) if (!e.host.isConnected && !e.hasUnsaved()) openEditors.delete(e);
}

const hasUnsavedEdits = () => [...openEditors].some((e) => e.hasUnsaved());

// Every change to the website's content (a saved draft, a discard, a restore, a list
// edit, a publish) is followed by a 'cms:changed' event from the element it happened
// in, so the page-level publish controls can count again (DECISIONS §60: "Publish
// changes" only while there are drafts, "Up to date" otherwise).
async function write(from, url, opts) {
  const out = await adminFetch(url, opts);
  const target = from?.isConnected ? from : document;
  target.dispatchEvent(new CustomEvent('cms:changed', { bubbles: true }));
  return out;
}

function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

function warnBeforeLeaving() {
  window.addEventListener('beforeunload', (e) => {
    if (hasUnsavedEdits()) e.preventDefault();
  });
}

// ---------------------------------------------------------------------------------
// Formatted text: the §8.2 allowlist on the client, for paste cleaning and previews.
// The server sanitizes again (sanitize-html); this keeps what the owner sees in the
// box the same as what will be saved.

const RICH_TAGS = { P: 'p', DIV: 'p', H1: 'p', H2: 'p', H3: 'p', H4: 'p', H5: 'p', H6: 'p', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', A: 'a', UL: 'ul', OL: 'ol', LI: 'li', BR: 'br' };
const DROP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'OBJECT', 'NOSCRIPT', 'HEAD', 'META', 'TITLE', 'SVG']);

function safeLink(href) {
  const v = String(href ?? '').trim();
  if (/[\s\\]/.test(v) || !v) return null;
  if (/^\/(?!\/)/.test(v) || v.startsWith('#') || v.startsWith('?')) return v;
  if (/^https?:\/\//i.test(v)) {
    try {
      new URL(v);
      return v;
    } catch {
      return null;
    }
  }
  if (/^mailto:[^@/:]+@[^@/:]+$/i.test(v) || /^tel:\+?[0-9().-]{3,30}$/i.test(v)) return v;
  return null;
}

/** Copy only allowed tags (and a safe href) from `source` into `target` in `doc`. */
function copyClean(source, target, doc) {
  for (const node of source.childNodes) {
    if (node.nodeType === 3) {
      target.append(doc.createTextNode(node.nodeValue));
    } else if (node.nodeType === 1 && !DROP.has(node.tagName)) {
      const name = RICH_TAGS[node.tagName];
      if (!name) {
        copyClean(node, target, doc);
        continue;
      }
      const el = doc.createElement(name);
      if (name === 'a') {
        const href = safeLink(node.getAttribute('href'));
        if (!href) {
          copyClean(node, target, doc);
          continue;
        }
        el.setAttribute('href', href);
        if (/^https?:/i.test(href)) el.setAttribute('rel', 'noopener');
      }
      if (name !== 'br') copyClean(node, el, doc);
      target.append(el);
    }
  }
}

function cleanFragment(html, doc = document) {
  const parsed = new DOMParser().parseFromString(`<body>${html ?? ''}</body>`, 'text/html');
  const frag = doc.createDocumentFragment();
  copyClean(parsed.body, frag, doc);
  return frag;
}

function cleanRich(html) {
  const box = document.createElement('div');
  box.append(cleanFragment(html));
  return box.innerHTML;
}

function textOfHtml(html) {
  return new DOMParser().parseFromString(`<body>${html ?? ''}</body>`, 'text/html').body.textContent ?? '';
}

/** Text with its {tokens} as chips naming what the website fills in (§8.2). */
function withChips(text, tokens) {
  const names = Object.fromEntries((tokens ?? []).map((t) => [t.name, t.label]));
  const out = [];
  let last = 0;
  for (const m of String(text ?? '').matchAll(TOKEN)) {
    out.push(String(text).slice(last, m.index));
    out.push(h('span', { class: 'token-chip', text: names[m[1]] ?? DATA.tokens?.[m[1]] ?? m[1].replace(/_/g, ' ') }));
    last = m.index + m[0].length;
  }
  out.push(String(text ?? '').slice(last));
  return out;
}

// Image framing in words (DECISIONS §62) is framing.js framingWords, which says it as
// the server's change summary does (services/approvals-website.js framingWords).

// Where the page in the frame would put a picture's point with no framing of its own
// here (the placement's default, such as a banner's hand-tuned position): set by the
// WebsiteEditor once the page has loaded (editor-overlay.js usualFocal).
let usualInFrame = () => null;

// The control a part's panel puts focus on when it opens: the first one in the field's
// order that takes it. A picture's comes first: the picture itself, to frame it with the
// arrow keys (Julian 2026-12-02). Disabled ones are skipped: a viewer's read-only sliders
// can't take focus, and focus would stay behind in the page.
const FIRST_CONTROL = 'textarea, input:not([type="hidden"]):not(.visually-hidden):not(:disabled), [contenteditable="true"], .editor-framing__pad[tabindex], .editor-image__upload';

/** What the iframe should show for a value while it is edited. */
function previewValue(block, v) {
  if (!v) return null;
  const tokens = block.tokens ?? [];
  const label = (name) => tokens.find((t) => t.name === name)?.label ?? name.replace(/_/g, ' ');
  const fillChips = (s) => String(s ?? '').replace(TOKEN, (m, n) => `«${label(n)}»`);
  if (block.type === 'image') {
    return {
      type: 'image',
      imageSrc: v.image?.src ?? null,
      alt: v.decorative ? '' : v.altText ?? v.image?.libraryAlt ?? '',
      // DECISIONS §62: null = the placement's own default framing, or the picture's
      // own framing when it has one (Website editor panel, project cover).
      focal: v.focalX != null && v.focalY != null ? { x: v.focalX, y: v.focalY } : null,
      usual: v.image?.ownFocal ?? null,
    };
  }
  if (block.type === 'rich_text') return { type: 'rich_text', fragmentFrom: (doc) => cleanFragment(fillChips(v.textValue), doc) };
  return { type: block.type, text: fillChips(v.textValue) };
}

// ---------------------------------------------------------------------------------
// Media library: the picker and the upload are media-picker.js's (resize.js: §8.4
// resizing, usable-only listing), so every screen chooses images the same way.

// ---------------------------------------------------------------------------------
// The link dialog of the formatting toolbar

function askForLink({ needsText }) {
  return new Promise((resolve) => {
    const titleId = uid('link-title');
    // The dialog is outside .admin-main, so its boxes carry .control (DESIGN_SPEC 4.2, A-3).
    const addrHelpId = uid('link-addr-help');
    const addr = h('input', { type: 'text', class: 'control', id: uid('link-addr'), maxlength: 2000, autocomplete: 'off', 'aria-describedby': addrHelpId });
    const words = h('input', { type: 'text', class: 'control', id: uid('link-words'), maxlength: 200 });
    const pageSel = h(
      'select',
      { class: 'control', id: uid('link-page') },
      h('option', { value: '', text: 'Choose a page…' }),
      ...(DATA.destinations ?? []).map((d) => h('option', { value: d.path, text: d.label })),
    );
    const error = h('p', { class: 'field__error', id: uid('link-error'), role: 'alert', hidden: true });
    // The message is tied to the box it is about, and only that box is marked invalid.
    const flag = (box, message) => {
      error.hidden = false;
      error.textContent = message;
      for (const b of [addr, words]) {
        const own = b === addr ? [addrHelpId] : [];
        if (b === box) {
          b.setAttribute('aria-invalid', 'true');
          b.setAttribute('aria-describedby', [...own, error.id].join(' '));
        } else {
          b.removeAttribute('aria-invalid');
          if (own.length) b.setAttribute('aria-describedby', own.join(' '));
          else b.removeAttribute('aria-describedby');
        }
      }
      box.focus();
    };
    pageSel.addEventListener('change', () => {
      if (pageSel.value) addr.value = pageSel.value;
    });
    const dialog = h(
      'dialog',
      { class: 'editor-dialog', 'aria-labelledby': titleId },
      h(
        'form',
        {
          method: 'dialog',
          onsubmit: (e) => {
            e.preventDefault();
            const href = safeLink(addr.value);
            if (!href) return flag(addr, 'Choose a page, or paste a full web address starting with https://.');
            if (needsText && !words.value.trim()) return flag(words, 'Write the words people will click.');
            finish({ href, text: words.value.trim() });
          },
        },
        h('h2', { id: titleId, text: 'Add a link' }),
        h('div', { class: 'field' }, h('label', { class: 'field__label', for: pageSel.id, text: 'A page on this website' }), pageSel),
        h('div', { class: 'field' }, h('label', { class: 'field__label', for: addr.id, text: 'Or a web address' }), h('span', { class: 'field__help', id: addrHelpId, text: 'For example https://example.org' }), addr),
        needsText ? h('div', { class: 'field' }, h('label', { class: 'field__label', for: words.id, text: 'Words people click' }), words) : null,
        error,
        h('div', { class: 'button-row' }, h('button', { type: 'submit', class: 'button button--primary', text: 'Add link' }), h('button', { type: 'button', class: 'button', text: 'Cancel', onclick: () => finish(null) })),
      ),
    );
    let done = false;
    function finish(v) {
      if (done) return;
      done = true;
      dialog.close();
      dialog.remove();
      resolve(v);
    }
    dialog.addEventListener('close', () => finish(null));
    document.body.append(dialog);
    dialog.showModal();
    pageSel.focus();
  });
}

// ---------------------------------------------------------------------------------
// Publishing (§8.3 summary first, §8.5, §8.7)

const publishDialog = document.querySelector('[data-publish-dialog]');

function summaryLine(summary) {
  const pages = summary.pages.map(pageLabel);
  if (pages.length === 1) return `${plural(summary.count, 'change')} on ${pages[0]}`;
  return `${plural(summary.count, 'change')} on ${pages.length} pages: ${pages.join(', ')}`;
}

/**
 * Show the summary, then publish on confirm.
 * @param {{page?: string, pages?: string[], keys?: string[], lists?: string[]}} target
 * @param {{onShow?: (key: string) => void, onDone?: (result: object) => void}} [opts]
 */
async function publishFlow(target, { onShow, onDone } = {}) {
  let summary;
  try {
    summary = await adminFetch(`${API}/publish`, { method: 'POST', body: { ...target, dryRun: true } });
  } catch (err) {
    toast(err.message, { type: 'error' });
    return;
  }
  if (!summary.count) {
    toast('Nothing to publish: every change here is already on the website.', { type: 'info' });
    return;
  }
  const title = publishDialog.querySelector('[data-publish-title]');
  const body = publishDialog.querySelector('[data-publish-body]');
  const confirm = publishDialog.querySelector('[data-publish-confirm]');
  title.textContent = `Publish ${plural(summary.count, 'change')}?`;
  const problemList = summary.problems.length
    ? h(
        'div',
        { class: 'notice notice--error' },
        h('p', { text: 'These must be fixed before you can publish:' }),
        h(
          'ul',
          {},
          summary.problems.map((p) =>
            h(
              'li',
              {},
              h('strong', { text: `${p.label}: ` }),
              p.message,
              onShow ? ' ' : null,
              onShow
                ? h('button', {
                    type: 'button',
                    class: 'button button--link',
                    text: 'Show me',
                    onclick: () => {
                      publishDialog.close();
                      onShow(p.key);
                    },
                  })
                : null,
            ),
          ),
        ),
      )
    : null;
  const warningList = summary.warnings.length
    ? h('div', { class: 'notice notice--warning' }, h('p', { text: 'Please check:' }), h('ul', {}, summary.warnings.map((w) => h('li', {}, h('strong', { text: `${w.label}: ` }), w.message))))
    : null;
  fill(body,
    h('p', { class: 'publish-summary__line', text: summaryLine(summary) }),
    h(
      'ul',
      { class: 'publish-summary__list' },
      summary.changes.map((c) =>
        h(
          'li',
          {},
          h('strong', { text: c.label }),
          h('span', { class: 'publish-summary__where', text: c.kind === 'new_item' ? ` · ${pageLabel(c.page)}` : ` · ${c.section}` }),
          c.after ? h('span', { class: 'publish-summary__after', text: c.after }) : null,
        ),
      ),
    ),
    problemList,
    warningList,
    h('p', { text: `${summary.count === 1 ? 'It appears' : 'They appear'} on the website straight away. Activity history can undo ${summary.count === 1 ? 'it' : 'them'}.` }),
  );
  confirm.textContent = 'Publish now';
  confirm.disabled = summary.problems.length > 0;
  const fresh = confirm.cloneNode(true);
  confirm.replaceWith(fresh);
  fresh.addEventListener('click', async () => {
    fresh.disabled = true;
    try {
      const out = await write(document, `${API}/publish`, { method: 'POST', body: target });
      publishDialog.close();
      toast(`Published: ${plural(out.published, 'change')} live on the website now.`);
      onDone?.(out);
    } catch (err) {
      fresh.disabled = false;
      const problems = err.details?.problems;
      toast(problems?.length ? `${err.message} ${problems.map((p) => `${p.label}: ${p.message}`).join(' ')}` : err.message, { type: 'error' });
    }
  });
  publishDialog.showModal();
  (summary.problems.length ? publishDialog.querySelector('[value="cancel"]') : fresh).focus();
}

// ---------------------------------------------------------------------------------
// BlockEditor

class BlockEditor {
  /**
   * @param {HTMLElement} host where the controls are drawn
   * @param {object} block from the API
   * @param {{headingLevel?: number, onPreview?: Function, onSaved?: Function, onShow?: Function, onPublished?: Function}} [opts]
   */
  constructor(host, block, opts = {}) {
    this.host = host;
    this.block = block;
    this.opts = opts;
    this.pending = null;
    this.timer = null;
    this.inflight = null;
    this.readOnly = !DATA.canEdit;
    this.render();
    if (!this.readOnly) openEditors.add(this);
  }

  get value() {
    return this.block.current ?? this.block.live ?? {};
  }

  // ----- saving

  queue(patch) {
    if (this.readOnly) return;
    this.pending = { ...(this.pending ?? {}), ...patch };
    clearTimeout(this.timer);
    this.setStatus('Not saved yet…', 'busy');
    this.timer = setTimeout(() => this.flush(), SAVE_DELAY_MS);
  }

  hasUnsaved() {
    return Boolean(this.pending || this.inflight);
  }

  /** Send what is waiting. Resolves false when the server refused it (the status says why). */
  async flush() {
    clearTimeout(this.timer);
    if (this.inflight) await this.inflight.catch(() => {});
    if (!this.pending) return true;
    const patch = this.pending;
    this.pending = null;
    this.setStatus('Saving…', 'busy');
    this.inflight = write(this.host, `${API}/blocks/${enc(this.block.key)}`, {
      method: 'PUT',
      body: { ...patch, expectedUpdatedAt: new Date(this.block.updatedAt).toISOString() },
    });
    try {
      const { block } = await this.inflight;
      this.block = block;
      this.setStatus(block.hasDraft ? 'Saved as a draft' : 'Saved: the same as the website', 'ok');
      this.refreshMeta();
      this.opts.onSaved?.(block);
      return true;
    } catch (err) {
      this.setStatus(err.message, 'error', err.code === 'stale_update');
      // A refused value stays in the box for the owner to fix; nothing was saved.
      return false;
    } finally {
      this.inflight = null;
    }
  }

  setStatus(text, tone, offerReload = false) {
    fill(this.statusEl, text);
    this.statusEl.dataset.tone = tone ?? '';
    if (offerReload) {
      this.statusEl.append(' ', h('button', { type: 'button', class: 'button button--link', text: 'Load their version', onclick: () => this.reload() }));
    }
  }

  async reload() {
    const { block } = await adminFetch(`${API}/blocks/${enc(this.block.key)}`);
    this.block = block;
    this.pending = null;
    this.render();
    this.opts.onSaved?.(block);
    this.opts.onPreview?.(block.key, previewValue(block, block.current));
  }

  preview(v) {
    this.opts.onPreview?.(this.block.key, previewValue(this.block, { ...this.value, ...v }));
  }

  // ----- drawing

  render() {
    const b = this.block;
    const level = this.opts.headingLevel ?? 2;
    // In a one-part panel the panel's own title names the field (opts.titleId).
    this.headingId = this.opts.titleId ?? uid('block-heading');
    this.statusEl = h('p', { class: 'editor-status', role: 'status' });
    this.metaEl = h('div', { class: 'editor-meta' });
    this.versionsEl = h('div', { class: 'editor-versions', hidden: true });
    const where = b.list ? `${pageLabel(b.page)} · ${b.list.label}` : `${pageLabel(b.page)} · ${b.section}`;
    fill(this.host,
      this.opts.titleId ? null : h(`h${level}`, { id: this.headingId, class: 'editor-block__title', tabindex: -1, text: b.label }),
      this.opts.compact ? null : h('p', { class: 'editor-block__where', text: where }),
      b.help ? h('p', { class: 'field__help', text: b.help }) : null,
      this.metaEl,
      this.controls(),
      this.statusEl,
      this.actions(),
    );
    this.refreshMeta();
  }

  refreshMeta() {
    const b = this.block;
    const badges = [];
    if (b.isPlaceholder) badges.push(h('span', { class: 'badge badge--needs', text: 'Needs SRCA content' }));
    if (b.hasDraft) badges.push(h('span', { class: 'badge badge--waiting', text: 'Unpublished change' }));
    if (b.list?.itemStatus === 'draft') badges.push(h('span', { class: 'badge badge--waiting', text: 'New item: not on the website yet' }));
    const notes = [];
    if (b.isPlaceholder) notes.push(h('p', { class: 'field__help', text: 'Until SRCA writes its own words here, visitors see a neutral sentence such as “Details will be published here soon.”' }));
    fill(this.metaEl, badges.length ? h('p', { class: 'editor-badges' }, badges) : '', ...notes);
    if (this.discardBtn) this.discardBtn.hidden = !b.hasDraft;
  }

  // Per-field Publish is gone (DECISIONS "Website editor"): Publish is in the toolbar
  // and covers the whole page. What is left is tucked under "More".
  actions() {
    const more = h('details', { class: 'editor-more' });
    const row = h('div', { class: 'button-row editor-actions' });
    if (!this.readOnly) {
      this.discardBtn = h('button', { type: 'button', class: 'button button--small', text: 'Undo my changes', hidden: !this.block.hasDraft, onclick: () => this.discard() });
      row.append(this.discardBtn);
    }
    const toggle = h('button', { type: 'button', class: 'button button--small', 'aria-expanded': 'false', text: 'Earlier versions' });
    toggle.addEventListener('click', () => this.toggleVersions(toggle));
    row.append(toggle);
    more.append(h('summary', { class: 'editor-more__summary' }, 'More', h('span', { class: 'visually-hidden', text: `: ${this.block.label}` })), row, this.versionsEl);
    return more;
  }

  async discard() {
    await this.flush();
    const ok = await confirmAction({
      title: 'Undo your changes?',
      message: `Throw away the unpublished changes to “${this.block.label}”? The website keeps showing the published version, and the draft stays in Earlier versions.`,
      confirmLabel: 'Undo my changes',
    });
    if (!ok) return;
    try {
      const { block } = await write(this.host, `${API}/blocks/${enc(this.block.key)}/discard`, {
        method: 'POST',
        body: { expectedUpdatedAt: new Date(this.block.updatedAt).toISOString() },
      });
      this.block = block;
      this.render();
      this.setStatus('Changes undone. This shows the published version again.', 'ok');
      this.opts.onSaved?.(block);
      this.opts.onPreview?.(block.key, previewValue(block, block.current));
      document.getElementById(this.headingId)?.focus();
    } catch (err) {
      toast(err.message, { type: 'error' });
    }
  }

  async toggleVersions(toggle) {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    this.versionsEl.hidden = !open;
    if (!open) {
      this.opts.onPreview?.(this.block.key, previewValue(this.block, this.value));
      return;
    }
    fill(this.versionsEl, h('p', { text: 'Loading…' }));
    try {
      const { versions } = await adminFetch(`${API}/blocks/${enc(this.block.key)}/versions`);
      fill(this.versionsEl,
        h('h3', { class: 'editor-versions__title', text: 'Earlier versions' }),
        h(
          'ol',
          { class: 'editor-versions__list', reversed: true },
          versions.map((v) => this.versionRow(v)),
        ),
      );
    } catch (err) {
      fill(this.versionsEl, h('p', { class: 'field__error', text: err.message }));
    }
  }

  versionRow(v) {
    const shown = h('div', { class: 'editor-versions__preview', hidden: true }, this.valueView(v));
    const previewBtn = h('button', { type: 'button', class: 'button button--link', 'aria-expanded': 'false', text: 'Preview' });
    previewBtn.addEventListener('click', () => {
      const open = previewBtn.getAttribute('aria-expanded') !== 'true';
      previewBtn.setAttribute('aria-expanded', String(open));
      shown.hidden = !open;
      this.opts.onPreview?.(this.block.key, previewValue(this.block, open ? v : this.value));
    });
    const canRestore = !this.readOnly && !v.isDraft && !(v.isLive && !this.block.hasDraft);
    return h(
      'li',
      { class: 'editor-versions__item' },
      h(
        'p',
        { class: 'editor-versions__head' },
        h('strong', { text: `Version ${v.versionNo}` }),
        v.isLive ? h('span', { class: 'badge badge--ok', text: 'On the website' }) : null,
        v.isDraft ? h('span', { class: 'badge badge--waiting', text: 'Draft' }) : null,
      ),
      h('p', { class: 'field__help', text: `${v.savedBy}, ${formatWhen(v.savedAt)}${v.changeNote ? ` · ${v.changeNote}` : ''}` }),
      h(
        'div',
        { class: 'button-row' },
        previewBtn,
        canRestore ? h('button', { type: 'button', class: 'button button--link', text: 'Restore', onclick: () => this.restoreVersion(v) }) : null,
      ),
      shown,
    );
  }

  async restoreVersion(v) {
    await this.flush();
    const ok = await confirmAction({
      title: `Restore version ${v.versionNo}?`,
      message: `Copy version ${v.versionNo} into a new draft? Your current draft stays in this list. The website does not change until you publish.`,
      confirmLabel: 'Restore',
    });
    if (!ok) return;
    try {
      const { block } = await write(this.host, `${API}/blocks/${enc(this.block.key)}/restore/${v.id}`, { method: 'POST', body: {} });
      this.block = block;
      this.render();
      this.setStatus(`Version ${v.versionNo} copied into your draft.`, 'ok');
      this.opts.onSaved?.(block);
      this.opts.onPreview?.(block.key, previewValue(block, block.current));
      document.getElementById(this.headingId)?.focus();
    } catch (err) {
      toast(err.message, { type: 'error' });
    }
  }

  /** A read-only rendering of a value (version previews, viewers). */
  valueView(v) {
    const type = this.block.type;
    if (type === 'image') {
      return h(
        'div',
        { class: 'editor-value' },
        v.image?.thumbSrc ? h('img', { class: 'editor-image__thumb', src: v.image.thumbSrc, alt: '' }) : h('p', { text: 'No image' }),
        h('p', { text: v.decorative ? 'Decorative: screen readers skip it.' : v.altText ? `Description: ${v.altText}` : 'No description.' }),
        h('p', { class: 'editor-value__framing', text: v.focalX != null ? `Framing: ${framingWords(v.focalX, v.focalY)}` : 'Framing: the usual' }),
      );
    }
    if (type === 'rich_text') {
      const box = h('div', { class: 'editor-value editor-value--rich' });
      box.append(cleanFragment(v.textValue));
      return box;
    }
    if (type === 'link') return h('p', { class: 'editor-value' }, v.textValue || '(no label)', h('span', { class: 'block-value__dest', text: ` → ${v.href || 'no destination'}` }));
    return h('p', { class: 'editor-value' }, withChips(v.textValue || '(empty)', this.block.tokens));
  }

  controls() {
    switch (this.block.type) {
      case 'rich_text':
        return this.richControls();
      case 'image':
        return this.imageControls();
      case 'link':
        return this.linkControls();
      default:
        return this.textControls();
    }
  }

  // ----- counters and tokens

  counter(id) {
    return h('p', { class: 'editor-counter', id, 'aria-live': 'off' });
  }

  updateCounter(el, length, max, input) {
    if (!max) {
      el.textContent = plural(length, 'character');
      return true;
    }
    const over = length > max;
    el.textContent = over ? `${length} of ${max} characters: ${length - max} too many` : `${length} of ${max} characters`;
    el.dataset.tone = over ? 'error' : '';
    input?.setAttribute('aria-invalid', String(over));
    return !over;
  }

  tokenTools(insert) {
    const tokens = this.block.tokens ?? [];
    if (!tokens.length || this.readOnly) return null;
    return h(
      'div',
      { class: 'editor-tokens' },
      h('p', { class: 'field__help', text: 'Words in curly brackets are filled in by the website, for example with a number or a date. Keep them where the detail should appear.' }),
      h(
        'div',
        { class: 'button-row' },
        tokens.map((t) => h('button', { type: 'button', class: 'button token-insert', onclick: () => insert(`{${t.name}}`) }, 'Insert ', h('span', { class: 'token-chip', text: t.label }))),
      ),
    );
  }

  // ----- text

  textControls() {
    const id = uid('text');
    const countId = `${id}-count`;
    const max = this.block.maxLength;
    // A web address (a partner's website, Donate's Give online link) is one line.
    const isAddress = this.block.format === 'url' || this.block.format === 'https_url';
    const multiline = !isAddress && (!max || max > 120 || /\n/.test(this.value.textValue ?? ''));
    const input = isAddress
      ? h('input', { id, type: 'url', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://', 'aria-describedby': `${this.headingId} ${countId}`, readonly: this.readOnly })
      : h('textarea', { id, rows: multiline ? (max && max <= 400 ? 4 : 8) : 2, 'aria-describedby': `${this.headingId} ${countId}`, readonly: this.readOnly });
    input.value = this.value.textValue ?? '';
    // A short text (a heading, a button word) is shown on one line, where a line break
    // would silently become a space; only longer texts take Enter.
    if (!multiline) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') e.preventDefault();
      });
    }
    const counter = this.counter(countId);
    const live = h('p', { class: 'editor-preview', 'aria-label': 'Preview' });
    const update = () => {
      const ok = this.updateCounter(counter, input.value.length, max, input);
      fill(live, ...withChips(input.value, this.block.tokens));
      return ok;
    };
    input.addEventListener('input', () => {
      this.preview({ textValue: input.value });
      if (update()) this.queue({ textValue: input.value });
      else this.setStatus(`Too long to save: use at most ${max} characters.`, 'error');
    });
    update();
    return h(
      'div',
      { class: 'editor-control' },
      h('label', { class: 'field__label', for: id, text: isAddress ? 'Web address' : 'Text' }),
      input,
      counter,
      this.block.tokens?.length ? h('div', { class: 'editor-preview-wrap' }, h('p', { class: 'field__help', text: 'How it reads:' }), live) : null,
      this.tokenTools((t) => {
        input.setRangeText(t, input.selectionStart, input.selectionEnd, 'end');
        input.dispatchEvent(new Event('input'));
        input.focus();
      }),
    );
  }

  // ----- formatted text

  richControls() {
    const id = uid('rich');
    const labelId = `${id}-label`;
    const countId = `${id}-count`;
    const max = this.block.maxLength;
    const box = h('div', {
      id,
      class: 'editor-rich',
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-labelledby': labelId,
      'aria-describedby': countId,
      contenteditable: this.readOnly ? 'false' : 'true',
      tabindex: 0,
    });
    box.append(cleanFragment(this.value.textValue));
    const counter = this.counter(countId);
    const changed = () => {
      const html = cleanRich(box.innerHTML);
      this.preview({ textValue: html });
      if (this.updateCounter(counter, textOfHtml(html).length, max, box)) this.queue({ textValue: html });
      else this.setStatus(`Too long to save: use at most ${max} characters.`, 'error');
    };
    box.addEventListener('input', changed);
    // §8.3: pasted content is cleaned to the toolbar's formatting.
    box.addEventListener('paste', (e) => {
      e.preventDefault();
      const html = e.clipboardData.getData('text/html');
      const text = e.clipboardData.getData('text/plain');
      const clean = html
        ? cleanRich(html)
        : text
            .split(/\n{2,}/)
            .map((para) => `<p>${para.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/\n/g, '<br>')}</p>`)
            .join('');
      document.execCommand('insertHTML', false, clean);
    });
    this.updateCounter(counter, textOfHtml(this.value.textValue).length, max, box);

    const command = (cmd) => () => {
      box.focus();
      document.execCommand(cmd, false);
      changed();
    };
    const link = async () => {
      const sel = window.getSelection();
      const range = sel.rangeCount && box.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
      const answer = await askForLink({ needsText: !range || range.collapsed });
      box.focus();
      if (!answer) return;
      if (range) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
      if (range && !range.collapsed) document.execCommand('createLink', false, answer.href);
      else {
        const a = document.createElement('a');
        a.setAttribute('href', answer.href);
        a.textContent = answer.text;
        document.execCommand('insertHTML', false, a.outerHTML);
      }
      changed();
    };
    const toolbar = this.readOnly
      ? null
      : h(
          'div',
          { class: 'editor-toolbar', role: 'toolbar', 'aria-label': 'Formatting', 'aria-controls': id },
          h('button', { type: 'button', class: 'button editor-toolbar__bold', text: 'Bold', onclick: command('bold') }),
          h('button', { type: 'button', class: 'button editor-toolbar__italic', text: 'Italic', onclick: command('italic') }),
          h('button', { type: 'button', class: 'button', text: 'Link', onclick: link }),
          h('button', { type: 'button', class: 'button', text: 'Bulleted list', onclick: command('insertUnorderedList') }),
          h('button', { type: 'button', class: 'button', text: 'Numbered list', onclick: command('insertOrderedList') }),
        );
    return h('div', { class: 'editor-control' }, h('p', { class: 'field__label', id: labelId, text: 'Text' }), toolbar, box, counter, this.tokenTools((t) => {
      box.focus();
      document.execCommand('insertText', false, t);
      changed();
    }));
  }

  // ----- link or button

  linkControls() {
    const v = this.value;
    const id = uid('link');
    const countId = `${id}-count`;
    const max = this.block.maxLength;
    const label = h('input', { type: 'text', id, 'aria-describedby': countId, readonly: this.readOnly });
    label.value = v.textValue ?? '';
    const counter = this.counter(countId);
    this.updateCounter(counter, label.value.length, max, label);

    const href = v.href ?? '';
    const dests = DATA.destinations ?? [];
    const mode = /^mailto:/i.test(href) ? 'email' : /^(https?:|tel:)/i.test(href) ? 'web' : 'page';
    const name = uid('dest');
    const pageSel = h('select', { id: `${id}-page`, 'aria-label': 'Page', disabled: this.readOnly }, dests.map((d) => h('option', { value: d.path, text: d.label })));
    if (mode === 'page' && href && !dests.some((d) => d.path === href)) pageSel.prepend(h('option', { value: href, text: `This address: ${href}` }));
    pageSel.value = mode === 'page' ? href || dests[0]?.path || '' : dests[0]?.path ?? '';
    const web = h('input', { type: 'url', id: `${id}-web`, 'aria-label': 'Web address', placeholder: 'https://', readonly: this.readOnly, value: mode === 'web' ? href : '' });
    const email = h('input', { type: 'email', id: `${id}-email`, 'aria-label': 'Email address', readonly: this.readOnly, value: mode === 'email' ? href.replace(/^mailto:/i, '') : '' });
    const error = h('p', { class: 'field__error', role: 'alert', hidden: true });
    const radios = ['page', 'web', 'email'].map((m) => h('input', { type: 'radio', name, id: `${id}-r-${m}`, value: m, checked: m === mode, disabled: this.readOnly }));
    const parts = { page: pageSel, web, email };
    const currentHref = () => {
      const m = radios.find((r) => r.checked)?.value ?? 'page';
      if (m === 'page') return pageSel.value;
      if (m === 'email') return email.value.trim() ? `mailto:${email.value.trim()}` : '';
      const w = web.value.trim();
      return w && !/^[a-z]+:/i.test(w) ? `https://${w}` : w;
    };
    const sync = () => {
      const m = radios.find((r) => r.checked)?.value ?? 'page';
      for (const [k, el] of Object.entries(parts)) el.closest('.editor-dest__choice').classList.toggle('is-active', k === m);
    };
    const changed = () => {
      sync();
      const dest = currentHref();
      const okLength = this.updateCounter(counter, label.value.length, max, label);
      this.preview({ textValue: label.value });
      if (dest && !safeLink(dest)) {
        error.hidden = false;
        error.textContent = 'That is not a full web address or email address. Check it and try again.';
        return;
      }
      error.hidden = true;
      if (okLength) this.queue({ textValue: label.value, href: dest || null });
      else this.setStatus(`Too long to save: use at most ${max} characters.`, 'error');
    };
    label.addEventListener('input', changed);
    for (const el of [pageSel, web, email, ...radios]) el.addEventListener(el.tagName === 'SELECT' || el.type === 'radio' ? 'change' : 'input', changed);
    const choice = (m, text, ...controls) =>
      h('div', { class: 'editor-dest__choice' }, h('div', { class: 'check' }, radios.find((r) => r.value === m), h('label', { for: `${id}-r-${m}`, text })), ...controls);
    const out = h(
      'div',
      { class: 'editor-control' },
      h('label', { class: 'field__label', for: id, text: 'Words on the link or button' }),
      label,
      counter,
      h(
        'fieldset',
        { class: 'fieldset editor-dest' },
        h('legend', { class: 'fieldset__legend', text: 'Where it goes' }),
        // Named with aria-label rather than a visually hidden <label>: a 1×1 px label for a
        // hidden control counted as a too-small target in the a11y crawl (foundation note).
        choice('page', 'A page on this website', pageSel),
        choice('web', 'A web address', web),
        choice('email', 'An email address', email),
      ),
      error,
    );
    sync();
    return out;
  }

  // ----- image (brief §2.4: "Upload a picture or choose one already uploaded, plus
  // its description for screen readers"; framing from PR #8, shared framing.js)

  imageControls() {
    const v = this.value;
    const id = uid('img');
    const countId = `${id}-count`;
    const img = v.image ?? {};
    // Julian (2026-12-02): the picture itself is the framing control, shown open for
    // the picture on the page now and for one just chosen or uploaded, so choosing the
    // part to keep in view is part of changing a picture. A picture the site shows whole
    // (a logo) keeps a plain thumbnail.
    const shapes = shapesForKey(this.block.key);
    const framing = img.src && shapes ? this.framingControls(img, shapes) : null;
    const caption = img.isIllustration ? 'The original illustration' : img.src ? 'The picture on the page now' : 'Nothing is shown here yet';
    const figure = framing
      ? h('p', { class: 'field__help editor-image__now', text: caption })
      : h(
          'figure',
          { class: 'editor-image' },
          img.src ? h('img', { class: 'editor-image__thumb', src: img.thumbSrc ?? img.src, alt: '' }) : h('div', { class: 'editor-image__empty', text: 'No picture yet' }),
          h('figcaption', { class: 'field__help', text: caption }),
        );
    const alt = h('textarea', { id, rows: 2, maxlength: 500, 'aria-describedby': `${id}-help ${countId}`, readonly: this.readOnly, placeholder: 'For people who can’t see it' });
    alt.value = v.altText ?? '';
    const deco = h('input', { type: 'checkbox', id: `${id}-deco`, checked: Boolean(v.decorative), disabled: this.readOnly });
    const counter = this.counter(countId);
    const need = h('p', { class: 'field__error', hidden: true, text: 'Describe the picture, or tick “This picture is decorative”. You can’t publish without one.' });
    const usableNote = img.usable === false ? h('p', { class: 'notice notice--error', text: 'This photo can’t be used publicly: no consent recorded. Choose another picture.' }) : null;
    const check = () => {
      this.updateCounter(counter, alt.value.length, 500, alt);
      const missing = !deco.checked && !alt.value.trim() && Boolean(img.src) && !img.isIllustration;
      need.hidden = !missing;
      alt.required = !deco.checked;
    };
    alt.addEventListener('input', () => {
      check();
      this.preview({ altText: alt.value });
      this.queue({ altText: alt.value });
    });
    deco.addEventListener('change', () => {
      check();
      this.queue({ decorative: deco.checked });
    });
    check();

    // After a new picture: its framing is drawn at once and takes focus, so the arrow
    // keys (or a click) set the part to keep in view straight away.
    const showNewPicture = (said) => {
      this.render();
      this.setStatus(this.block.hasDraft ? `${said}. Saved as a draft` : 'Saved', 'ok');
      this.opts.onPreview?.(this.block.key, previewValue(this.block, this.block.current));
      (this.host.querySelector('.editor-framing__pad[tabindex]') ?? this.host.querySelector('.editor-image__upload'))?.focus();
    };
    const choose = async (media) => {
      if (!media) return;
      // A new picture starts from the usual framing: a point chosen for another photo
      // rarely fits it (DECISIONS §62).
      const patch = { mediaId: media.id, focalX: null, focalY: null };
      if (!alt.value.trim() && media.altText) patch.altText = media.altText;
      this.pending = { ...(this.pending ?? {}), ...patch };
      // Refused (someone else changed this part, or the connection dropped): the status
      // keeps saying why, with "Load their version"; the picture on the page stays.
      if (!(await this.flush())) return;
      showNewPicture('Picture changed');
    };
    let tools = null;
    if (!this.readOnly) {
      const file = h('input', { type: 'file', id: `${id}-file`, accept: 'image/jpeg,image/png,image/webp', class: 'visually-hidden' });
      file.addEventListener('change', async () => {
        const f = file.files?.[0];
        if (!f) return;
        this.setStatus('Preparing the picture…', 'busy');
        try {
          const fields = alt.value.trim() ? { altText: alt.value.trim() } : {};
          const { item } = await uploadToLibrary(f, { fields, onStage: (st) => st === 'sending' && this.setStatus('Uploading…', 'busy') });
          await choose(item);
        } catch (err) {
          this.setStatus(err.message, 'error');
        }
        file.value = '';
      });
      const recent = h('div', { class: 'editor-recent', role: 'group', 'aria-label': 'Pictures already uploaded' });
      recentPictures(6)
        .then((items) => {
          if (!items.length) {
            fill(recent, h('p', { class: 'field__help', text: 'No pictures uploaded yet.' }));
            return;
          }
          fill(recent,
            items.map((it) =>
              h(
                'button',
                { type: 'button', class: 'editor-recent__pick', 'aria-pressed': String(it.id === v.mediaId), onclick: () => choose(it) },
                h('img', { src: it.thumbUrl, alt: '' }),
                h('span', { class: 'visually-hidden', text: `Use ${it.altText || it.label || 'this picture'}` }),
              ),
            ),
          );
        })
        .catch(() => fill(recent, h('p', { class: 'field__help', text: 'The pictures could not be loaded. Use See all pictures.' })));
      tools = h(
        'div',
        { class: 'editor-image__tools' },
        h('p', { class: 'field__label editor-image__change', text: img.src ? 'Change the picture' : 'Add a picture' }),
        h('label', { class: 'button editor-image__upload', for: file.id, tabindex: 0, role: 'button', onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } } }, '⬆ Upload a picture'),
        file,
        h('p', { class: 'field__help editor-image__or', text: 'Or choose one already uploaded:' }),
        recent,
        h(
          'div',
          { class: 'button-row' },
          h('button', {
            type: 'button',
            class: 'button button--link',
            text: 'See all pictures',
            onclick: async () => choose(await openMediaPicker({ title: `Choose a picture: ${this.block.label}`, selectedId: v.mediaId ?? null })),
          }),
          this.block.defaultImage && v.mediaId
            ? h('button', {
                type: 'button',
                class: 'button button--link',
                text: 'Use the original illustration',
                onclick: async () => {
                  this.pending = { ...(this.pending ?? {}), mediaId: null, altText: this.block.defaultImage.alt || null, focalX: null, focalY: null };
                  if (await this.flush()) showNewPicture('Back to the original illustration');
                },
              })
            : null,
        ),
      );
    }
    return h(
      'div',
      { class: 'editor-control' },
      figure,
      framing,
      usableNote,
      tools,
      h('label', { class: 'field__label', for: id, text: 'Describe the picture' }),
      h('span', { class: 'field__help', id: `${id}-help`, text: 'Say what it shows, in a sentence, for people who can’t see it.' }),
      alt,
      counter,
      need,
      h('div', { class: 'check' }, deco, h('label', { for: deco.id, text: 'This picture is decorative' }), h('span', { class: 'field__help', text: 'Screen readers skip it. Tick this only when the picture adds nothing to the words around it.' })),
    );
  }

  /**
   * Framing (DECISIONS §62; Julian 2026-12-02): which part of the picture stays in view
   * where this place crops it, with previews in the shapes this place uses (framing.js
   * framingControl, shared with the project screens). The page in the middle follows
   * as you move. Saved as a draft like any change, so it shows in Preview, goes live
   * with Publish and Activity history can undo it; "Use the usual framing" goes back
   * to the picture's own framing or this place's default.
   */
  framingControls(img, shapes) {
    const v = this.value;
    const usual = img.ownFocal ?? usualInFrame(this.block.key, img.src);
    const control = framingControl({
      src: img.thumbSrc ?? img.src,
      x: v.focalX ?? null,
      y: v.focalY ?? null,
      usual,
      shapes,
      editable: !this.readOnly,
      legend: 'What stays in view',
      usualWords: img.ownFocal ? 'The usual framing: the picture’s own.' : 'The usual framing for this place.',
      onChange: (fx, fy) => {
        this.preview({ focalX: fx, focalY: fy });
        this.queue({ focalX: fx, focalY: fy });
      },
    });
    return control.el;
  }
}

// ---------------------------------------------------------------------------------
// ListEditor (§8.3 lists: add, remove, reorder by drag or buttons, edit item fields)

class ListEditor {
  /**
   * @param {HTMLElement} host
   * @param {string} listKey
   * @param {{headingLevel?: number, onChange?: Function, onPreview?: Function, onSaved?: Function, openItem?: number}} [opts]
   */
  constructor(host, listKey, opts = {}) {
    this.host = host;
    this.key = listKey;
    this.opts = opts;
    this.open = new Set(opts.openItem ? [opts.openItem] : []);
    this.readOnly = !DATA.canEdit;
    this.announce = h('p', { class: 'visually-hidden', role: 'status' });
    this.load();
  }

  async load(focus) {
    try {
      const { list, removed } = await adminFetch(`${LISTS_API}/${enc(this.key)}`);
      this.list = list;
      this.removed = removed;
      this.render(focus);
    } catch (err) {
      fill(this.host, h('p', { class: 'field__error', text: err.message }));
    }
  }

  titleOf(item) {
    const first = this.list.fields.find((f) => f.type === 'text');
    return (first && item.fields[first.name]?.current?.textValue) || 'Untitled item';
  }

  // Lists are staged (DECISIONS "Website editor"): a new order or a removal of an item
  // on the website waits for Publish like any change, so anyone who edits may move items.

  /** Would this order change what visitors see? (Only published items are shown.) */
  changesWebsite(ids) {
    const live = new Set(this.list.items.filter((i) => i.status === 'published').map((i) => i.id));
    const before = this.list.items.map((i) => i.id).filter((id) => live.has(id));
    return before.join() !== ids.filter((id) => live.has(id)).join();
  }

  render(focus) {
    const l = this.list;
    const level = this.opts.headingLevel ?? 2;
    const full = l.maxItems && l.items.length >= l.maxItems;
    this.itemsEl = h('ol', { class: 'list-editor__items' });
    l.items.forEach((item, i) => this.itemsEl.append(this.itemRow(item, i)));
    const ids = l.items.map((i) => i.id);
    const canUndo = !this.readOnly && this.undoOrder && this.undoOrder.join() !== ids.join() && [...this.undoOrder].sort().join() === [...ids].sort().join();
    fill(this.host,
      h(`h${level}`, { class: 'editor-block__title', tabindex: -1, text: l.label }),
      h('p', { class: 'editor-block__where', text: `${pageLabel(l.page)} · ${plural(l.items.length, 'item')}${l.maxItems ? `, up to ${l.maxItems}` : ''}` }),
      l.items.length ? h('p', { class: 'field__help', text: this.readOnly ? '' : 'Drag an item by its handle, or use Move up and Move down. New items appear on the website once you publish.' }) : h('p', { text: 'This list is empty, so the page shows its “nothing here yet” sentence.' }),
      l.orderPending
        ? h(
            'p',
            { class: 'notice notice--warning list-editor__pending' },
            'New order, not published yet. ',
            this.readOnly ? null : h('button', { type: 'button', class: 'button button--link', 'data-list-order-discard': '', text: 'Put the old order back', onclick: () => this.discardOrder() }),
          )
        : null,
      this.itemsEl,
      this.readOnly
        ? null
        : h(
            'div',
            { class: 'button-row' },
            h('button', { type: 'button', class: 'button button--primary', text: 'Add an item', disabled: Boolean(full), onclick: () => this.add() }),
            canUndo && !l.orderPending ? h('button', { type: 'button', class: 'button', 'data-list-undo': '', text: 'Undo the new order', onclick: () => this.undoMove() }) : null,
            full ? h('span', { class: 'field__help', text: `This list is full (${l.maxItems} items).` }) : null,
          ),
      this.removed?.length && !this.readOnly ? this.removedSection() : null,
      this.announce,
    );
    if (focus) this.host.querySelector(focus)?.focus();
  }

  itemRow(item, index) {
    const l = this.list;
    const fieldsId = uid('item-fields');
    const isOpen = this.open.has(item.id);
    const fields = h('div', { class: 'list-editor__fields', id: fieldsId, hidden: !isOpen });
    const li = h('li', { class: 'list-editor__item', 'data-item-id': item.id });
    const title = this.titleOf(item);
    const editBtn = h('button', { type: 'button', class: 'button', 'aria-expanded': String(isOpen), 'aria-controls': fieldsId, 'data-item-edit': item.id }, isOpen ? 'Close' : this.readOnly ? 'Details' : 'Edit', h('span', { class: 'visually-hidden', text: `: ${title}` }));
    editBtn.addEventListener('click', () => {
      const open = editBtn.getAttribute('aria-expanded') !== 'true';
      if (open) this.open.add(item.id);
      else this.open.delete(item.id);
      this.render(`[data-item-edit="${item.id}"]`);
    });
    li.append(
      h(
        'div',
        { class: 'list-editor__row' },
        this.readOnly ? null : h('span', { class: 'list-editor__handle', 'aria-hidden': 'true', title: 'Drag to move', draggable: 'true', text: '⋮⋮' }),
        h('span', { class: `list-editor__title${item.pendingRemove ? ' list-editor__title--removing' : ''}`, text: title }),
        item.isDraft ? h('span', { class: 'badge badge--waiting', text: 'New, not published' }) : null,
        item.pendingRemove ? h('span', { class: 'badge badge--waiting', text: 'Will be removed when you publish' }) : null,
        h(
          'span',
          { class: 'button-row list-editor__buttons' },
          editBtn,
          this.readOnly
            ? null
            : [
                h('button', { type: 'button', class: 'button', disabled: index === 0, 'data-item-up': item.id, onclick: () => this.move(item.id, -1) }, 'Move up', h('span', { class: 'visually-hidden', text: `: ${title}` })),
                h('button', { type: 'button', class: 'button', disabled: index === l.items.length - 1, 'data-item-down': item.id, onclick: () => this.move(item.id, 1) }, 'Move down', h('span', { class: 'visually-hidden', text: `: ${title}` })),
                item.pendingRemove
                  ? h('button', { type: 'button', class: 'button', 'data-item-keep': item.id, onclick: () => this.keep(item, title) }, 'Keep it', h('span', { class: 'visually-hidden', text: `: ${title}` }))
                  : h('button', { type: 'button', class: 'button button--danger', onclick: () => this.remove(item, title) }, 'Remove', h('span', { class: 'visually-hidden', text: `: ${title}` })),
              ],
        ),
      ),
      fields,
    );
    if (isOpen) {
      for (const f of l.fields) {
        const block = item.fields[f.name];
        if (!block) continue;
        const host = h('div', { class: 'list-editor__field', 'data-item-field': f.name });
        fields.append(host);
        new BlockEditor(host, block, {
          headingLevel: (this.opts.headingLevel ?? 2) + 1,
          onPreview: this.opts.onPreview,
          onSaved: (b) => {
            item.fields[f.name] = b;
            if (f.type === 'text') li.querySelector('.list-editor__title').textContent = this.titleOf(item);
            this.opts.onSaved?.(b);
          },
          // Publishing a field of a new item turns the whole item on, so the list is
          // redrawn; focus returns to the same field's heading in the redraw.
          onPublished: async (out) => {
            await this.load(`[data-item-id="${item.id}"] [data-item-field="${f.name}"] .editor-block__title`);
            this.announce.textContent = 'Published. It is on the website now.';
            this.opts.onChange?.();
          },
        });
      }
    }
    if (!this.readOnly) this.wireDrag(li);
    return li;
  }

  // Only the handle is draggable: a draggable row would stop people selecting text in
  // the item's own fields. Move up / Move down do the same without a pointer (§16).
  wireDrag(li) {
    const handle = li.querySelector('.list-editor__handle');
    handle?.addEventListener('dragstart', (e) => {
      this.dragging = li;
      li.classList.add('is-dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', li.dataset.itemId);
      e.dataTransfer.setDragImage(li, 16, 16);
    });
    li.addEventListener('dragover', (e) => {
      if (!this.dragging || this.dragging === li) return;
      e.preventDefault();
      const r = li.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      li.parentElement.insertBefore(this.dragging, after ? li.nextSibling : li);
    });
    handle?.addEventListener('dragend', () => {
      if (!this.dragging) return;
      this.dragging.classList.remove('is-dragging');
      this.dragging = null;
      const ids = [...this.itemsEl.children].map((c) => Number(c.dataset.itemId));
      const before = this.list.items.map((i) => i.id);
      if (ids.join() !== before.join()) this.saveOrder(ids, li.dataset.itemId);
    });
  }

  async saveOrder(ids, movedId, focus, { undo = false } = {}) {
    // A redraw would show fields from before a save still waiting to be sent.
    await flushEditors();
    const before = this.list.items.map((i) => i.id);
    const live = this.changesWebsite(ids);
    try {
      const { list } = await write(this.host, `${LISTS_API}/${enc(this.key)}/items/reorder`, { method: 'POST', body: { itemIds: ids } });
      this.list = list;
      // The order has no versions (§5.2), so the step back is kept here instead (§8.7).
      this.undoOrder = undo ? null : before;
      this.render(focus);
      const pos = ids.indexOf(Number(movedId)) + 1;
      const item = list.items.find((i) => i.id === Number(movedId));
      if (undo) this.announce.textContent = 'The earlier order is back.';
      else this.announce.textContent = item ? `Moved “${this.titleOf(item)}” to position ${pos} of ${ids.length}.` : 'Order saved.';
      toast(`${undo ? 'Earlier order put back.' : 'New order saved.'}${live ? ' It goes live when you publish.' : ''}`);
      this.opts.onChange?.();
    } catch (err) {
      toast(err.message, { type: 'error' });
      this.load(focus);
    }
  }

  undoMove() {
    if (this.undoOrder) this.saveOrder(this.undoOrder, null, '.editor-block__title', { undo: true });
  }

  move(id, delta) {
    const ids = this.list.items.map((i) => i.id);
    const at = ids.indexOf(id);
    const to = at + delta;
    if (to < 0 || to >= ids.length) return;
    [ids[at], ids[to]] = [ids[to], ids[at]];
    // Keep focus on the same button of the moved item, so repeated presses keep moving it.
    const edge = delta < 0 ? to === 0 : to === ids.length - 1;
    const focus = edge ? `[data-item-${delta < 0 ? 'down' : 'up'}="${id}"]` : `[data-item-${delta < 0 ? 'up' : 'down'}="${id}"]`;
    this.saveOrder(ids, id, focus);
  }

  async add() {
    await flushEditors();
    try {
      const { item, list } = await write(this.host, `${LISTS_API}/${enc(this.key)}/items`, { method: 'POST', body: {} });
      this.list = list;
      this.undoOrder = null;
      this.open.add(item.id);
      this.render();
      this.host.querySelector(`[data-item-id="${item.id}"] .list-editor__fields input, [data-item-id="${item.id}"] .list-editor__fields textarea, [data-item-id="${item.id}"] .list-editor__fields [contenteditable="true"]`)?.focus();
      this.announce.textContent = 'New item added at the end of the list. Fill in its fields, then publish.';
      this.opts.onChange?.();
    } catch (err) {
      toast(err.message, { type: 'error' });
    }
  }

  async remove(item, title) {
    const ok = await confirmAction({
      title: 'Remove this item?',
      message: item.isDraft
        ? `Remove “${title}” from the list? It was never published. You can put it back later.`
        : `Remove “${title}” from the list? It leaves the website when you publish. Until then you can keep it.`,
      confirmLabel: 'Remove',
    });
    if (!ok) return;
    await flushEditors();
    try {
      const { list } = await write(this.host, `${LISTS_API}/${enc(this.key)}/items/${item.id}`, { method: 'DELETE' });
      this.list = list;
      this.undoOrder = null;
      this.open.delete(item.id);
      await this.load('.editor-block__title');
      toast(item.isDraft ? 'Item removed.' : 'Item will be removed when you publish.');
      this.opts.onChange?.();
    } catch (err) {
      toast(err.message, { type: 'error' });
    }
  }

  async keep(item, title) {
    try {
      const { list } = await write(this.host, `${LISTS_API}/${enc(this.key)}/items/${item.id}/keep`, { method: 'POST', body: {} });
      this.list = list;
      this.render(`[data-item-edit="${item.id}"]`);
      this.announce.textContent = `“${title}” stays in the list.`;
      this.opts.onChange?.();
    } catch (err) {
      toast(err.message, { type: 'error' });
    }
  }

  async discardOrder() {
    try {
      const { list } = await write(this.host, `${LISTS_API}/${enc(this.key)}/order/discard`, { method: 'POST', body: {} });
      this.list = list;
      this.undoOrder = null;
      this.render('.editor-block__title');
      this.announce.textContent = 'The order on the website is back.';
      this.opts.onChange?.();
    } catch (err) {
      toast(err.message, { type: 'error' });
    }
  }

  removedSection() {
    return h(
      'details',
      { class: 'list-editor__removed' },
      h('summary', { text: `Removed items (${this.removed.length})` }),
      h(
        'ul',
        {},
        this.removed.map((r) =>
          h(
            'li',
            {},
            `${r.title} `,
            h('span', { class: 'field__help', text: `removed ${formatWhen(r.removedAt)} ` }),
            h('button', {
              type: 'button',
              class: 'button button--link',
              text: 'Put back',
              onclick: async () => {
                await flushEditors();
                try {
                  await write(this.host, `${LISTS_API}/${enc(this.key)}/items/${r.id}/restore`, { method: 'POST', body: {} });
                  this.undoOrder = null;
                  await this.load();
                  toast('Item put back as a draft. Publish it to show it on the website again.');
                  this.opts.onChange?.();
                } catch (err) {
                  toast(err.message, { type: 'error' });
                }
              },
            }),
          ),
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------------
// SectionEditor: one part of a page in the panel. Clicking the page opens ONE part
// (amendment I1, as admin-prototype.html's editPart() does): the clicked block alone,
// with its section's name as context and the section's other parts folded under it
// ("Other parts of Our mission"). "Everything on this page" and the words views open a
// whole registry section instead (long ones folded).

class SectionEditor {
  /**
   * @param {HTMLElement} host
   * @param {{page: string, section: string, clickedKey?: string|null, single?: boolean,
   *   documents?: boolean, overlay?: object|null, viewLabel: string, onPreview?: Function,
   *   onSaved?: Function, onDocumentsChanged?: Function, onOpenKey?: (key: string) => void,
   *   onOpenDocuments?: () => void}} opts
   *   single: one part (clickedKey, or the documents panel when documents is true)
   */
  constructor(host, opts) {
    this.host = host;
    this.opts = opts;
    this.editors = [];
  }

  async load() {
    const { page, section } = this.opts;
    fill(this.host, h('p', { text: 'Loading…' }));
    let data;
    try {
      data = await adminFetch(`${API}/section?page=${enc(page)}&section=${enc(section)}`);
    } catch (err) {
      fill(this.host, h('p', { class: 'field__error', text: err.message }));
      return;
    }
    if (this.opts.single) return this.loadOne(data);
    const overlay = this.opts.overlay;
    const shown = [];
    const hidden = [];
    for (const b of data.blocks) (overlay && overlay.has(b.key) && !overlay.isShown(b.key) ? hidden : !overlay || overlay.has(b.key) ? shown : hidden).push(b);
    const others = (data.alsoOn ?? []).filter((l) => l !== this.opts.viewLabel);
    const where = page === 'Everywhere' ? 'On every page' : others.length ? `Also on: ${others.join(', ')}` : this.opts.viewLabel;
    this.title = h('h2', { class: 'web-panel__title', id: 'editor-panel-title', tabindex: -1, text: section });
    // A long part (a form's words, the footer) opens with each field folded to its name,
    // except the one that was clicked (DECISIONS "Website editor").
    const fold = data.blocks.length > 6;
    const fields = (blocks) =>
      blocks.map((b) => {
        const holder = h('div', { class: 'section-field', 'data-field': b.key });
        if (fold) {
          const box = h('details', { class: 'section-field__fold', open: b.key === this.opts.clickedKey }, h('summary', { class: 'section-field__summary', text: b.label }), holder);
          this.editors.push(
            new BlockEditor(holder, b, {
              compact: true,
              headingLevel: 3,
              onPreview: this.opts.onPreview,
              onSaved: this.opts.onSaved,
            }),
          );
          return box;
        }
        this.editors.push(
          new BlockEditor(holder, b, {
            compact: true,
            headingLevel: 3,
            onPreview: this.opts.onPreview,
            onSaved: this.opts.onSaved,
          }),
        );
        return holder;
      });
    const isDocs = page === 'Accountability' && section === 'Reports and documents';
    const docsHost = isDocs ? h('div', { class: 'section-documents' }) : null;
    fill(this.host,
      this.title,
      h('p', { class: 'web-panel__where', text: where }),
      DATA.canEdit ? h('p', { class: 'field__help', text: 'The page updates as you type. It fits phones and computers automatically.' }) : null,
      fields(shown),
      docsHost,
      hidden.length
        ? h(
            'section',
            { class: 'section-hidden' },
            h('h3', { text: 'Not shown on the page' }),
            h('p', { class: 'field__help', text: 'Read out by screen readers, or shown only sometimes (for example after a form is sent).' }),
            fields(hidden),
          )
        : null,
    );
    if (docsHost) new DocumentsPanel(docsHost, { canEdit: DATA.canEdit, canPublish: DATA.canPublish, onChange: () => this.opts.onDocumentsChanged?.() });
    const clicked = this.opts.clickedKey ? this.host.querySelector(`[data-field="${CSS.escape(this.opts.clickedKey)}"]`) : null;
    const target = clicked?.closest('.section-field__fold') ?? clicked;
    const control = clicked?.querySelector(FIRST_CONTROL);
    (control ?? this.title).focus({ preventScroll: true });
    // Scroll the panel (not the page) so the clicked field is in view, keeping the part's
    // name at the top when it fits.
    const panel = this.host.closest('.web-panel');
    if (panel && target) {
      const top = target.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop;
      panel.scrollTop = top + target.offsetHeight > panel.clientHeight ? Math.max(0, top - 16) : 0;
    }
  }

  /** Where this section is shown: "On every page", "Also on: …" or the view's name. */
  where(data) {
    const others = (data.alsoOn ?? []).filter((l) => l !== this.opts.viewLabel);
    return this.opts.page === 'Everywhere' ? 'On every page' : others.length ? `Also on: ${others.join(', ')}` : this.opts.viewLabel;
  }

  /** One part: the clicked block (or Accountability's documents), then the others folded. */
  loadOne(data) {
    const { section, clickedKey } = this.opts;
    const block = clickedKey ? data.blocks.find((b) => b.key === clickedKey) : null;
    const isDocsSection = `${this.opts.page}|${section}` === DOCUMENTS_SECTION;
    const showDocs = isDocsSection && (this.opts.documents || !block);
    if (clickedKey && !block) {
      fill(this.host, h('p', { class: 'field__error', text: 'That part is not on the website any more. Reload the page.' }));
      return;
    }
    const titleId = 'editor-panel-title';
    this.title = h('h2', { class: 'web-panel__title', id: titleId, tabindex: -1, text: block ? block.label : section });
    const holder = block ? h('div', { class: 'section-field', 'data-field': block.key }) : null;
    const docsHost = showDocs ? h('div', { class: 'section-documents' }) : null;
    const others = data.blocks.filter((b) => b.key !== block?.key);
    const otherButtons = [
      ...others.map((b) =>
        h(
          'li',
          {},
          h('button', { type: 'button', class: 'button button--link', onclick: () => this.opts.onOpenKey?.(b.key) }, b.label),
          b.hasDraft ? h('span', { class: 'badge badge--waiting', text: 'Unpublished' }) : null,
          this.opts.overlay && !this.opts.overlay.isShown(b.key) ? h('span', { class: 'field__help section-others__note', text: 'not shown on the page' }) : null,
        ),
      ),
    ];
    // Accountability's documents are records, not words: from any part of their section
    // (even before there is a document to click on the page) one button opens them.
    const docsButton =
      isDocsSection && !showDocs
        ? h('p', { class: 'section-documents__open' }, h('button', { type: 'button', class: 'button', onclick: () => this.opts.onOpenDocuments?.() }, 'Add or change the documents'))
        : null;
    fill(this.host,
      this.title,
      h('p', { class: 'web-panel__where' }, `Part of “${section}”`, h('span', { class: 'web-panel__where-sep', 'aria-hidden': 'true', text: ' · ' }), h('span', { class: 'visually-hidden', text: ', ' }), this.where(data)),
      block && DATA.canEdit ? h('p', { class: 'field__help', text: 'The page updates as you type. It fits phones and computers automatically.' }) : null,
      holder,
      docsHost,
      docsButton,
      otherButtons.length
        ? h(
            'details',
            { class: 'section-others' },
            h('summary', { class: 'section-others__summary' }, `Other parts of “${section}”`),
            h('ul', { class: 'section-others__list' }, otherButtons),
          )
        : null,
    );
    if (holder) {
      this.editors.push(new BlockEditor(holder, block, { compact: true, titleId, onPreview: this.opts.onPreview, onSaved: this.opts.onSaved }));
    }
    if (docsHost) new DocumentsPanel(docsHost, { canEdit: DATA.canEdit, canPublish: DATA.canPublish, onChange: () => this.opts.onDocumentsChanged?.() });
    const control = holder?.querySelector(FIRST_CONTROL);
    (control ?? this.title).focus({ preventScroll: true });
    const panel = this.host.closest('.web-panel');
    if (panel) panel.scrollTop = 0;
  }
}

// ---------------------------------------------------------------------------------
// WebsiteEditor: the screen

const SOURCE_FROM = { projects: 'From projects', board: 'From the University board', data: 'From Data', website: 'From the website' };
const NARROW = window.matchMedia('(max-width: 63.99rem)');
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

class WebsiteEditor {
  constructor(root) {
    this.root = root;
    this.view = DATA.views.find((v) => v.id === DATA.current);
    this.frame = root.querySelector('[data-editor-frame]');
    this.stage = root.querySelector('[data-editor-stage]');
    this.panel = root.querySelector('[data-editor-panel]');
    this.pill = root.querySelector('[data-editor-unpublished]');
    this.publishBtn = root.querySelector('[data-editor-publish]');
    this.previewBtn = root.querySelector('[data-editor-preview]');
    this.mode = 'draft';
    this.overlay = null;
    this.current = null; // what the panel shows: {kind, …}

    this.publishBtn?.addEventListener('click', () => this.publish());
    root.querySelector('[data-editor-everything]')?.addEventListener('click', () => this.showEverything());
    for (const btn of root.querySelectorAll('[data-editor-view]')) btn.addEventListener('click', () => this.setMode(btn.dataset.editorView));
    document.addEventListener('cms:changed', debounce(() => this.count(), 400));
    const dialog = document.querySelector('[data-preview-dialog]');
    if (dialog && this.previewBtn) {
      this.preview = new PreviewDialog(dialog, {
        src: DATA.previewSrc,
        label: this.view.label,
        returnFocus: this.previewBtn,
        onPublish: () => this.publish(),
      });
      this.previewBtn.addEventListener('click', async () => {
        await flushEditors();
        this.preview.open();
      });
    }
    // The page list is a disclosure on narrow screens; open beside the page on wide ones.
    const pages = root.querySelector('[data-web-pages]');
    const wide = window.matchMedia('(min-width: 64rem)');
    const syncPages = () => {
      if (pages) pages.open = wide.matches;
    };
    wide.addEventListener('change', syncPages);
    syncPages();
    warnBeforeLeaving();
    if (this.frame) {
      this.frame.addEventListener('load', () => this.onFrameLoad());
      new ResizeObserver(() => this.fit()).observe(this.stage);
      if (this.frame.contentDocument?.readyState === 'complete' && this.frame.contentDocument.body?.childElementCount) this.onFrameLoad();
      this.fit();
    } else {
      this.renderWords();
      this.count();
    }
  }

  /** What Publish (and the count) covers: this view's pages, plus what its page shows. */
  target() {
    const keys = (this.overlay?.keys() ?? []).slice(0, 500);
    const lists = (this.overlay?.lists() ?? []).slice(0, 30);
    return { pages: this.view.registryPages.slice(0, 12), ...(keys.length ? { keys } : {}), ...(lists.length ? { lists } : {}) };
  }

  async count() {
    if (!this.pill) return;
    // Only people who may publish can ask for the summary (the API answers 403, which
    // the browser would log as an error on every page a viewer opens).
    if (!DATA.canPublish) {
      this.pill.hidden = true;
      return;
    }
    try {
      const summary = await adminFetch(`${API}/publish`, { method: 'POST', body: { ...this.target(), dryRun: true } });
      this.changes = summary.count;
      this.pill.textContent = summary.count ? `${plural(summary.count, 'unpublished change')}` : 'Up to date';
      this.pill.classList.toggle('web-unpub--none', !summary.count);
      this.publishBtn?.setAttribute('aria-disabled', String(!summary.count));
    } catch (err) {
      // Viewers can't publish, so they can't ask for the summary either.
      if (err.status === 403) this.pill.hidden = true;
      else this.pill.textContent = 'Couldn’t count the changes';
    }
  }

  async publish() {
    await flushEditors();
    await this.count();
    if (!this.changes) {
      toast('Nothing to publish: this page is up to date.', { type: 'info' });
      return;
    }
    publishFlow(this.target(), { onShow: (k) => this.showKey(k), onDone: () => this.afterPublish() });
  }

  async afterPublish() {
    this.reloadFrame();
    await this.reopen();
    this.count();
  }

  // ----- the frame

  fit() {
    if (!this.frame) return;
    const avail = this.stage.clientWidth;
    // Wide enough to lay the page out as on a computer, scaled down to fit; on a phone
    // the page is drawn at the phone's own width.
    const layout = avail >= 600 ? Math.max(avail, 900) : avail;
    const scale = Math.min(1, avail / layout);
    this.frame.style.width = `${layout}px`;
    this.frame.style.height = `${Math.round(this.stage.clientHeight / scale)}px`;
    this.frame.style.transform = scale < 1 ? `scale(${scale})` : '';
  }

  frameSrc() {
    if (this.mode === 'live') return this.view.path;
    return DATA.frameSrc;
  }

  reloadFrame() {
    if (!this.frame) return;
    this.restoreScroll = this.frame.contentWindow?.scrollY ?? 0;
    this.attachedTo = null;
    this.frame.contentWindow?.location.reload();
  }

  async setMode(mode) {
    if (mode === this.mode || !['draft', 'live'].includes(mode)) return;
    await flushEditors();
    this.mode = mode;
    for (const btn of this.root.querySelectorAll('[data-editor-view]')) btn.setAttribute('aria-pressed', String(btn.dataset.editorView === mode));
    this.root.classList.toggle('is-live', mode === 'live');
    this.frame.title = mode === 'live' ? `${this.view.label}, as visitors see it now` : `${this.view.label}, with your unpublished changes`;
    this.attachedTo = null;
    this.overlay = null;
    this.frame.src = this.frameSrc();
    if (mode === 'live') {
      this.current = null;
      fill(this.panel,
        h('h2', { id: 'editor-panel-title', class: 'web-panel__title', text: 'The live page' }),
        h('p', { text: 'This is the page as visitors see it now, without your unpublished changes. Choose Draft to make changes.' }),
      );
    } else {
      this.idle();
    }
  }

  onFrameLoad() {
    const doc = this.frame.contentDocument;
    if (!doc?.body || this.attachedTo === doc) return;
    this.attachedTo = doc;
    if (this.mode === 'live') return;
    this.overlay = attachOverlay(this.frame, {
      cssHref: DATA.editorCss,
      chromeOnly: this.view.kind === 'chrome',
      onSelect: (info) => this.select(info),
      onBlockedLink: (href) => this.blockedLink(href),
      onEscape: () => this.overlay?.clearSelection(),
    });
    usualInFrame = (key, src) => this.overlay?.usualFocal(key, src) ?? null;
    if (this.restoreScroll) {
      this.frame.contentWindow.scrollTo(0, this.restoreScroll);
      this.restoreScroll = 0;
    }
    this.count();
  }

  blockedLink(href) {
    const path = String(href ?? '').split(/[?#]/)[0] || '/';
    const view = DATA.views.find((v) => v.path === path && v.kind === 'page');
    if (view && view.id !== this.view.id) {
      flushEditors().then(() => window.location.assign(`/admin/website?page=${enc(view.id)}`));
    } else {
      toast('Links don’t open while you edit. Choose another page from the list on the left.', { type: 'info' });
    }
  }

  // ----- the panel

  idle() {
    this.current = null;
    // A viewer changes nothing: the panel says what it shows instead (F-22).
    fill(this.panel,
      h('h2', { id: 'editor-panel-title', class: 'web-panel__title', text: DATA.canEdit ? 'Edit' : 'Where it comes from' }),
      h('p', { text: DATA.canEdit ? 'Click a part of the page to change its words or picture.' : 'Click a part of the page to see its words or picture and where they come from.' }),
      h('p', { class: 'field__help', text: 'Or press Tab to move through the parts and Enter to open one.' }),
      h('p', {}, h('button', { type: 'button', class: 'button button--link', text: 'Everything on this page', onclick: () => this.showEverything() })),
    );
  }

  previewInFrame = (key, v) => {
    if (v) this.overlay?.preview(key, v);
  };

  savedInFrame = (block) => {
    this.overlay?.markDraft(block.key, block.hasDraft);
  };

  async select({ part, key, source, section }) {
    await flushEditors();
    if (part.startsWith('list:')) this.showList(part.slice(5));
    else if (part === DOCUMENTS_PART) await this.showPart(DOCUMENTS_SECTION, null, { documents: true });
    else if (part.startsWith('source:')) await this.showSource(source);
    else await this.showPart(section, key);
    this.revealPanel();
  }

  // Below 64rem the panel sits under the page: bring it into view once a part opens,
  // or the tap would seem to do nothing.
  revealPanel() {
    if (NARROW.matches) this.panel.scrollIntoView({ block: 'start', behavior: REDUCED_MOTION.matches ? 'auto' : 'smooth' });
  }

  /**
   * One part in the panel (amendment I1): a block, or Accountability's documents.
   * @param {string} where "<registry page>|<section>"
   * @param {string|null} key
   */
  async showPart(where, key, { documents = false } = {}) {
    const cut = String(where ?? '').indexOf('|');
    if (cut < 0) return this.showEverything();
    const page = where.slice(0, cut);
    const section = where.slice(cut + 1);
    this.current = { kind: 'part', where, key, documents };
    const host = h('div', { class: 'web-section' });
    fill(this.panel, host, this.backToEverything());
    const editor = new SectionEditor(host, {
      page,
      section,
      clickedKey: key,
      single: true,
      documents,
      overlay: this.overlay,
      viewLabel: this.view.label,
      onPreview: this.previewInFrame,
      onSaved: this.savedInFrame,
      onDocumentsChanged: () => this.reloadFrame(),
      onOpenKey: async (k) => {
        await flushEditors();
        this.showKey(k);
      },
      onOpenDocuments: async () => {
        await flushEditors();
        this.overlay?.selectPart(DOCUMENTS_PART);
        this.showPart(DOCUMENTS_SECTION, null, { documents: true });
      },
    });
    await editor.load();
  }

  async showSection(page, section, clickedKey = null) {
    this.current = { kind: 'section', page, section, clickedKey };
    const host = h('div', { class: 'web-section' });
    fill(this.panel, host, this.backToEverything());
    const editor = new SectionEditor(host, {
      page,
      section,
      clickedKey,
      overlay: this.overlay,
      viewLabel: this.view.label,
      onPreview: this.previewInFrame,
      onSaved: this.savedInFrame,
      onDocumentsChanged: () => this.reloadFrame(),
    });
    await editor.load();
  }

  showList(listKey) {
    this.current = { kind: 'list', listKey };
    const host = h('div', { class: 'web-section' });
    fill(this.panel, host, this.backToEverything());
    this.listEditor = new ListEditor(host, listKey, {
      onPreview: this.previewInFrame,
      onSaved: this.savedInFrame,
      // Adding, removing or moving items changes the page's structure: redrawn.
      onChange: () => this.reloadFrame(),
    });
  }

  async showSource(source) {
    this.current = { kind: 'source', source };
    const [type, ...rest] = String(source ?? '').split(':');
    const id = rest.join(':');
    fill(this.panel, h('p', { text: 'Loading…' }));
    if (type === 'key_figure') return this.showKeyFigure(id);
    try {
      const { source: s } = await adminFetch(`${API}/sources/${enc(type)}/${enc(id)}`);
      const heading = SOURCE_FROM[s.from] ?? 'From projects';
      const title = h('h2', { class: 'web-panel__title', id: 'editor-panel-title', tabindex: -1, text: heading });
      const isMetric = type === 'metric';
      fill(this.panel,
        title,
        s.href
          ? h('p', {}, 'This comes from ', h('strong', { text: `${s.area} → ${s.name}` }), '. Change it there.')
          : h('p', { text: 'It is filled in from SRCA’s records, so it can’t be changed here.' }),
        isMetric ? h('p', { class: 'field__help', text: 'Counted from approved field entries. Its name and what it counts are in Projects → Tags & indicators.' }) : null,
        s.href ? h('p', {}, h('a', { class: 'button button--primary', href: s.href, text: `Open ${s.name}` })) : null,
        this.backToEverything(),
      );
      title.focus();
    } catch (err) {
      fill(this.panel, h('p', { class: 'field__error', text: err.message }));
    }
  }

  // ----- one of the three impact figures (final polish R32, call 17): which tracked
  // indicator it shows and from which area of work. Admins choose (POST
  // /admin/website/key-figures, settings.manage, live at once); everyone else reads it.

  async showKeyFigure(id) {
    let data;
    try {
      data = await adminFetch('/admin/website/key-figures');
    } catch (err) {
      fill(this.panel, h('p', { class: 'field__error', text: err.message }));
      return;
    }
    const slot = data.slots.find((s) => s.id === id);
    const title = h('h2', { class: 'web-panel__title', id: 'editor-panel-title', tabindex: -1, text: slot ? `${slot.slot} of three` : 'Impact figure' });
    if (!slot) {
      fill(this.panel, title, h('p', { text: 'This figure is no longer one of the three.' }), this.backToEverything());
      title.focus();
      return;
    }
    const where = slot.pillarName ? `from ${slot.pillarName}` : 'from all areas of work';
    if (!data.canManage) {
      fill(
        this.panel,
        title,
        h('p', {}, 'This figure shows ', h('strong', { text: slot.label }), ` ${where}.`),
        h('p', { class: 'field__help', text: 'An admin chooses this figure. Its words are the text under the number: click them to change them.' }),
        this.backToEverything(),
      );
      title.focus();
      return;
    }
    const uidBase = uid('kf');
    // An indicator retired, made an example or deleted since it was chosen is no longer
    // in data.indicators: it stays the selected (disabled) first option, so the panel
    // shows the figure's real choice, and a Save that keeps it is refused (422) rather
    // than quietly switching to the first indicator. As _key-figures.ejs does.
    const gone = !data.indicators.some((i) => i.key === slot.metric);
    const metric = h(
      'select',
      { class: 'control', id: `${uidBase}-m` },
      gone ? h('option', { value: slot.metric, selected: true, disabled: true, text: `${slot.label} (No longer on the website)` }) : null,
      data.indicators.map((i) =>
        h('option', { value: i.key, selected: i.key === slot.metric, disabled: !i.isPublic && i.key !== slot.metric, text: i.isPublic ? i.label : `${i.label} (Not on the website yet)` }),
      ),
    );
    const pillar = h(
      'select',
      { class: 'control', id: `${uidBase}-p` },
      h('option', { value: '', selected: !slot.pillar, text: 'All areas of work' }),
      data.pillars.map((p) => h('option', { value: p.key, selected: p.key === slot.pillar, text: p.name })),
    );
    const status = h('p', { class: 'field__help', role: 'status' });
    const save = h('button', { type: 'submit', class: 'button button--primary', text: 'Save' });
    const form = h(
      'form',
      { class: 'editor-control' },
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: metric.id, text: 'This figure shows' }), metric),
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: pillar.id, text: 'from' }), pillar),
      h('p', { class: 'button-row' }, save),
      status,
    );
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      save.disabled = true;
      status.textContent = 'Saving…';
      try {
        const out = await adminFetch('/admin/website/key-figures', { method: 'POST', body: { slot: slot.id, metric: metric.value, pillar: pillar.value } });
        status.textContent = out.message;
        if (out.changed) this.reloadFrame();
      } catch (err) {
        status.textContent = err.message;
      } finally {
        save.disabled = false;
      }
    });
    fill(
      this.panel,
      title,
      h('p', { class: 'field__help', text: 'One of the big numbers on Home and Our impact. It changes on the website as soon as you save.' }),
      form,
      h('p', { class: 'field__help', text: 'The words under the number are separate: click them to change them.' }),
      this.backToEverything(),
    );
    title.focus();
  }

  /** Open the part a key belongs to (a publish problem's "Show me", "Other parts of…"). */
  async showKey(key) {
    const part = this.overlay?.partOfKey(key);
    if (part) this.overlay.selectPart(part);
    else this.overlay?.clearSelection();
    if (part?.startsWith('list:')) return this.showList(part.slice(5));
    let where = this.overlay?.sectionOfKey(key) ?? null;
    if (!where) {
      // Not drawn on this page (read out by screen readers, shown only sometimes).
      try {
        const { block } = await adminFetch(`${API}/blocks/${enc(key)}`);
        if (block.list) return this.showList(block.list.key);
        where = `${block.page}|${block.section}`;
      } catch {
        return this.showEverything();
      }
    }
    return this.showPart(where, key);
  }

  async reopen() {
    const c = this.current;
    if (!c) return;
    if (c.kind === 'part') await this.showPart(c.where, c.key, { documents: c.documents });
    else if (c.kind === 'section') await this.showSection(c.page, c.section, c.clickedKey);
    else if (c.kind === 'list') this.showList(c.listKey);
  }

  backToEverything() {
    return h(
      'p',
      { class: 'web-panel__back' },
      h('button', { type: 'button', class: 'button button--link', text: 'Everything on this page', onclick: () => this.showEverything() }),
      // Phones and tablets: the page is above the panel.
      this.frame ? h('button', { type: 'button', class: 'button button--link web-panel__to-page', text: 'Back to the page', onclick: () => this.stage.scrollIntoView({ block: 'start', behavior: REDUCED_MOTION.matches ? 'auto' : 'smooth' }) }) : null,
    );
  }

  /** Sections and lists of this view's pages (the keyboard and hidden-text home). */
  async pagesContent() {
    const pages = this.view.kind === 'chrome' ? ['Everywhere'] : this.view.registryPages;
    const all = await Promise.all(pages.map((p) => adminFetch(`${API}?page=${enc(p)}`).then((d) => ({ page: p, ...d }))));
    return all;
  }

  async showEverything() {
    if (this.mode === 'live') await this.setMode('draft');
    await flushEditors();
    this.current = { kind: 'everything' };
    fill(this.panel, h('p', { text: 'Loading…' }));
    let all;
    try {
      all = await this.pagesContent();
    } catch (err) {
      fill(this.panel, h('p', { class: 'field__error', text: err.message }));
      return;
    }
    const title = h('h2', { class: 'web-panel__title', id: 'editor-panel-title', tabindex: -1, text: `Everything on ${this.view.label}` });
    fill(this.panel,
      title,
      h('p', { class: 'field__help', text: 'Every part of this page, including words that only appear sometimes or are read out by screen readers.' }),
      all.map((d) => this.everythingGroup(d)),
    );
    title.focus();
  }

  everythingGroup(d) {
    const sections = new Map();
    for (const b of d.blocks) {
      if (!sections.has(b.section)) sections.set(b.section, { drafts: 0, needs: 0 });
      const s = sections.get(b.section);
      if (b.hasDraft) s.drafts += 1;
      if (b.isPlaceholder) s.needs += 1;
    }
    return h(
      'section',
      { class: 'web-everything' },
      groupHeading(d.page, this.view),
      h(
        'ul',
        { class: 'web-everything__list' },
        [...sections.entries()].map(([section, c]) =>
          h(
            'li',
            {},
            h('button', { type: 'button', class: 'button button--link', onclick: () => this.showSection(d.page, section) }, section),
            c.drafts ? h('span', { class: 'badge badge--waiting', text: 'Unpublished' }) : null,
            c.needs ? h('span', { class: 'badge badge--needs', text: 'Needs SRCA content' }) : null,
          ),
        ),
        d.lists.map((l) => h('li', {}, h('button', { type: 'button', class: 'button button--link', onclick: () => this.showList(l.key) }, `${l.label} (${plural(l.items.length, 'item')})`))),
      ),
    );
  }

  // ----- words views (error messages, sign-in): no page to show, so one card per part

  async renderWords() {
    const canvas = this.root.querySelector('[data-words-canvas]');
    if (!canvas) return;
    try {
      const all = await this.pagesContent();
      fill(canvas,
        h('h2', { class: 'web-words__title', text: this.view.label }),
        h('p', { class: 'field__help', text: 'These words are not on a page of their own. Choose a group to change it.' }),
        h(
          'ul',
          { class: 'web-words__list' },
          all.flatMap((d) => {
            const sections = new Map();
            for (const b of d.blocks) {
              if (!sections.has(b.section)) sections.set(b.section, []);
              sections.get(b.section).push(b);
            }
            return [...sections.entries()].map(([section, blocks]) =>
              h(
                'li',
                {},
                h(
                  'button',
                  { type: 'button', class: 'web-words__card', onclick: () => this.showSection(d.page, section) },
                  h('strong', { class: 'web-words__name', text: section }),
                  h('span', { class: 'web-words__sample', text: textOfHtml(blocks.find((b) => b.type !== 'image')?.current?.textValue ?? '').slice(0, 140) }),
                  blocks.some((b) => b.hasDraft) ? h('span', { class: 'badge badge--waiting', text: 'Unpublished' }) : null,
                ),
              ),
            );
          }),
        ),
      );
    } catch (err) {
      fill(canvas, h('p', { class: 'field__error', text: err.message }));
    }
  }
}

function groupHeading(page, view) {
  return h('h3', { text: page === view.registryPages[0] || page === 'Everywhere' ? view.label : page });
}

// ---------------------------------------------------------------------------------

const root = document.querySelector('[data-site-editor]');
if (root && DATA.views) new WebsiteEditor(root);
