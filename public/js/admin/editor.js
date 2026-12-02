// The website editor (§8.3): one set of controls for every block type, used by both
// Website → Edit pages (the page in an iframe, controls in a side panel) and Website →
// All text & images (the same controls opened in place, for keyboard users).
//
//   BlockEditor   the controls for one block: text with a "42 of 60 characters"
//                 counter, formatted text (Bold, Italic, Link, lists; paste cleaned),
//                 image (library, upload, description or decorative), link (label and
//                 a page or web address), plus autosave, Publish this change, Discard
//                 draft and See earlier versions
//   ListEditor    add, remove, drag or Move up / Move down, and each item's fields
//   publishFlow   the summary before publishing ("3 changes on Home", §8.3), with the
//                 §8.7 problems that block it and warnings that don't
//   VisualEditor  the iframe, the overlay (editor-overlay.js), widths, the panel
//
// Every request goes to /api/admin/content and /api/admin/content-lists through
// shell.js adminFetch (CSRF header, plain-language errors). The server is the
// authority on every rule; checks here only save the owner a round trip.

import { adminFetch, confirmAction, toast } from './shell.js';
import { attachOverlay } from './editor-overlay.js';
import { openMediaPicker } from './media-picker.js';
import { uploadToLibrary } from './resize.js';

const DATA = JSON.parse(document.getElementById('site-editor-data')?.textContent || '{}');
const API = '/api/admin/content';
const LISTS_API = '/api/admin/content-lists';
// Autosave waits for a pause in typing, well inside §8.3's "within 2 s".
const SAVE_DELAY_MS = 800;
const WIDTHS = { phone: 390, tablet: 820, desktop: 1280 };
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

function pageLabel(name) {
  return DATA.pages?.find((p) => p.name === name)?.label ?? name;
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

/**
 * How many changes a page's content holds that are not on the website, counted the
 * way the publish summary counts them (a new list item is one change, however many
 * fields it has), and how many of those were already sent for approval.
 * @param {{blocks: object[], lists: object[]}} data from GET /api/admin/content?page=
 * @param {string[]} [extraKeys] block keys the visual editor knows have drafts
 */
function countChanges(data, extraKeys = []) {
  const itemField = /\.\d+\.[a-z][a-z0-9_]*$/;
  const own = new Set(data.blocks.filter((b) => b.hasDraft).map((b) => b.key));
  for (const k of extraKeys) if (!itemField.test(k)) own.add(k);
  let changes = own.size;
  for (const l of data.lists) for (const it of l.items) changes += it.isDraft ? 1 : Object.values(it.fields).filter((f) => f?.hasDraft).length;
  const waiting = data.blocks.filter((b) => b.hasDraft && b.approval).length;
  return { changes, waiting };
}

/** Redraw a [data-publish-state] block (partials/admin/publish-state.ejs) for new counts. */
function setPublishState(root, { changes, waiting = 0 }) {
  if (!root) return;
  const scope = root.dataset.publishScope || 'this page';
  const status = root.querySelector('[data-publish-status]');
  const button = root.querySelector('[data-publish-button]');
  root.dataset.drafts = String(changes);
  if (status) {
    if (changes) {
      fill(status,
        h('span', { class: 'badge badge--waiting', text: 'Not published' }), ' ',
        h('span', { text: `${plural(changes, 'change')} on ${scope} ${changes === 1 ? 'is' : 'are'} not on the website yet${waiting ? ` (${waiting} sent for approval)` : ''}.` }),
      );
    } else {
      fill(status, h('span', { class: 'badge badge--ok', text: 'Up to date' }));
    }
  }
  if (button) {
    // If the button the person just used goes away, focus moves to the words that
    // replace it rather than falling back to the top of the page.
    const hadFocus = document.activeElement === button;
    button.hidden = !changes;
    if (hadFocus && !changes && status) {
      status.tabIndex = -1;
      status.focus();
    }
  }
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

/**
 * Image framing in words (DECISIONS §62), as the server's change summary says it
 * (services/approvals-website.js framingWords).
 */
function framingWords(x, y) {
  const across = x < 35 ? 'towards the left' : x > 65 ? 'towards the right' : null;
  const down = y < 35 ? 'towards the top' : y > 65 ? 'towards the bottom' : null;
  return `${[across, down].filter(Boolean).join(', ') || 'on the centre'}: ${x}% across, ${y}% down`;
}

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
      // DECISIONS §62: null = the placement's own default framing.
      focal: v.focalX != null && v.focalY != null ? { x: v.focalX, y: v.focalY } : null,
    };
  }
  if (block.type === 'rich_text') return { type: 'rich_text', fragmentFrom: (doc) => cleanFragment(fillChips(v.textValue), doc) };
  return { type: block.type, text: fillChips(v.textValue) };
}

// ---------------------------------------------------------------------------------
// Media library: the picker and the upload are Photos & files' own (media-picker.js,
// resize.js: §8.4 resizing, usable-only listing), so every screen chooses images the
// same way.

// ---------------------------------------------------------------------------------
// The link dialog of the formatting toolbar

function askForLink({ needsText }) {
  return new Promise((resolve) => {
    const titleId = uid('link-title');
    const addr = h('input', { type: 'text', id: uid('link-addr'), maxlength: 2000, autocomplete: 'off' });
    const words = h('input', { type: 'text', id: uid('link-words'), maxlength: 200 });
    const pageSel = h('select', { id: uid('link-page') }, h('option', { value: '', text: 'Choose a page…' }), ...(DATA.destinations ?? []).map((d) => h('option', { value: d.path, text: d.label })));
    const error = h('p', { class: 'field__error', role: 'alert', hidden: true });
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
            if (!href) {
              error.hidden = false;
              error.textContent = 'Choose a page, or paste a full web address starting with https://.';
              addr.setAttribute('aria-invalid', 'true');
              addr.focus();
              return;
            }
            if (needsText && !words.value.trim()) {
              error.hidden = false;
              error.textContent = 'Write the words people will click.';
              words.focus();
              return;
            }
            finish({ href, text: words.value.trim() });
          },
        },
        h('h2', { id: titleId, text: 'Add a link' }),
        h('div', { class: 'field' }, h('label', { class: 'field__label', for: pageSel.id, text: 'A page on this website' }), pageSel),
        h('div', { class: 'field' }, h('label', { class: 'field__label', for: addr.id, text: 'Or a web address' }), h('span', { class: 'field__help', text: 'For example https://example.org' }), addr),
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
 * Show the summary, then publish (or send for approval) on confirm.
 * @param {{page?: string, keys?: string[]}} target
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
  const sending = summary.sendForApproval;
  const title = publishDialog.querySelector('[data-publish-title]');
  const body = publishDialog.querySelector('[data-publish-body]');
  const confirm = publishDialog.querySelector('[data-publish-confirm]');
  title.textContent = sending ? 'Send for approval' : 'Publish changes';
  const problemList = summary.problems.length
    ? h(
        'div',
        { class: 'notice notice--error' },
        h('p', { text: sending ? 'Fix these before sending:' : 'These must be fixed before you can publish:' }),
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
          h('span', { class: 'publish-summary__where', text: c.kind === 'new_item' ? ` · ${pageLabel(c.page)}` : ` · ${pageLabel(c.page)}, ${c.section}` }),
          c.after ? h('span', { class: 'publish-summary__after', text: c.after }) : null,
        ),
      ),
    ),
    problemList,
    warningList,
    h('p', {
      text: sending
        ? `An admin reviews ${summary.count === 1 ? 'it and publishes it' : 'them and publishes them'}. The website does not change until then.`
        : `${summary.count === 1 ? 'It appears' : 'They appear'} on the website straight away. You can go back to an earlier version at any time.`,
    }),
  );
  confirm.textContent = sending ? 'Send for approval' : 'Publish now';
  confirm.disabled = summary.problems.length > 0;
  const fresh = confirm.cloneNode(true);
  confirm.replaceWith(fresh);
  fresh.addEventListener('click', async () => {
    fresh.disabled = true;
    try {
      const out = await write(document, `${API}/publish`, { method: 'POST', body: target });
      publishDialog.close();
      if (out.sentForApproval) toast(`Sent ${plural(out.sentForApproval, 'change')} for approval. An admin will publish ${out.sentForApproval === 1 ? 'it' : 'them'}.`);
      else toast(`Published ${plural(out.published, 'change')}. ${out.published === 1 ? 'It is' : 'They are'} on the website now.`);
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

  async flush() {
    clearTimeout(this.timer);
    if (this.inflight) await this.inflight.catch(() => {});
    if (!this.pending) return;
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
      this.setStatus(block.hasDraft ? 'Draft saved' : 'Saved: this is the same as the website', 'ok');
      this.refreshMeta();
      this.opts.onSaved?.(block);
    } catch (err) {
      this.setStatus(err.message, 'error', err.code === 'stale_update');
      // A refused value stays in the box for the owner to fix; nothing was saved.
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
    this.headingId = uid('block-heading');
    this.statusEl = h('p', { class: 'editor-status', role: 'status' });
    this.metaEl = h('div', { class: 'editor-meta' });
    this.versionsEl = h('div', { class: 'editor-versions', hidden: true });
    const where = b.list ? `${pageLabel(b.page)} · ${b.list.label}` : `${pageLabel(b.page)} · ${b.section}`;
    fill(this.host,
      h(`h${level}`, { id: this.headingId, class: 'editor-block__title', tabindex: -1, text: b.label }),
      h('p', { class: 'editor-block__where', text: where }),
      b.help ? h('p', { class: 'field__help', text: b.help }) : null,
      this.metaEl,
      this.controls(),
      this.statusEl,
      this.actions(),
      this.versionsEl,
    );
    this.refreshMeta();
  }

  refreshMeta() {
    const b = this.block;
    const badges = [];
    if (b.isPlaceholder) badges.push(h('span', { class: 'badge badge--needs', text: 'Needs SRCA content' }));
    if (b.hasDraft) badges.push(h('span', { class: 'badge badge--waiting', text: 'Draft: not on the website yet' }));
    else if (b.live) badges.push(h('span', { class: 'badge badge--ok', text: 'Same as the website' }));
    if (b.list?.itemStatus === 'draft') badges.push(h('span', { class: 'badge badge--waiting', text: 'New item: not on the website yet' }));
    const notes = [];
    if (b.isPlaceholder) notes.push(h('p', { class: 'field__help', text: 'Until SRCA writes its own words here, visitors see a neutral sentence such as “Details will be published here soon.”' }));
    if (b.approval) {
      notes.push(
        h(
          'p',
          { class: 'notice notice--warning' },
          `Sent for approval ${formatWhen(b.approval.requestedAt)}${b.approval.requestedBy ? ` by ${b.approval.requestedBy}` : ''}. An admin will publish it.`,
          b.approval.changedSince ? ' It was changed after it was sent; the admin sees the newest version.' : '',
        ),
      );
    } else if (b.sentBackNote) {
      notes.push(h('div', { class: 'notice notice--warning' }, h('p', {}, h('strong', { text: 'An admin sent this back: ' }), b.sentBackNote)));
    }
    fill(this.metaEl, badges.length ? h('p', { class: 'editor-badges' }, badges) : '', ...notes);
    if (this.discardBtn) this.discardBtn.hidden = !b.hasDraft;
    if (this.publishBtn) this.publishBtn.hidden = !(b.hasDraft || b.list?.itemStatus === 'draft');
  }

  actions() {
    const row = h('div', { class: 'button-row editor-actions' });
    if (!this.readOnly && DATA.canPublish) {
      this.publishBtn = h('button', {
        type: 'button',
        class: 'button button--primary',
        hidden: !(this.block.hasDraft || this.block.list?.itemStatus === 'draft'),
        text: DATA.sendForApproval ? 'Send this change for approval' : 'Publish this change',
        onclick: async () => {
          await this.flush();
          publishFlow({ keys: [this.block.key] }, { onShow: this.opts.onShow, onDone: (out) => this.afterPublish(out) });
        },
      });
      row.append(this.publishBtn);
    }
    if (!this.readOnly) {
      this.discardBtn = h('button', { type: 'button', class: 'button', text: 'Discard draft', hidden: !this.block.hasDraft, onclick: () => this.discard() });
      row.append(this.discardBtn);
    }
    const toggle = h('button', { type: 'button', class: 'button', 'aria-expanded': 'false', text: 'See earlier versions' });
    toggle.addEventListener('click', () => this.toggleVersions(toggle));
    row.append(toggle);
    return row;
  }

  // reload() redraws the block, which removes the Publish button that had focus; focus
  // goes back to the block's heading, as after Discard and Restore, so a keyboard user
  // carries on from here instead of from the top of the page (WCAG 2.4.3). A list
  // redraws itself on onPublished and places focus in its own redraw; this host is then
  // gone and there is nothing left to focus here.
  async afterPublish(out) {
    await this.reload().catch((err) => toast(err.message, { type: 'error' }));
    await this.opts.onPublished?.(out);
    if (!this.host.isConnected) return;
    this.setStatus(out?.sentForApproval ? 'Sent for approval. An admin will publish it.' : 'Published. This is on the website now.', 'ok');
    this.host.querySelector(`#${this.headingId}`)?.focus();
  }

  async discard() {
    await this.flush();
    const ok = await confirmAction({
      title: 'Discard draft?',
      message: `Throw away your unpublished changes to “${this.block.label}”? The website keeps showing the published version, and the draft stays in See earlier versions.`,
      confirmLabel: 'Discard draft',
    });
    if (!ok) return;
    try {
      const { block } = await write(this.host, `${API}/blocks/${enc(this.block.key)}/discard`, {
        method: 'POST',
        body: { expectedUpdatedAt: new Date(this.block.updatedAt).toISOString() },
      });
      this.block = block;
      this.render();
      this.setStatus('Draft discarded. This shows the published version again.', 'ok');
      this.opts.onSaved?.(block);
      this.opts.onPreview?.(block.key, previewValue(block, block.current));
      this.host.querySelector(`#${this.headingId}`)?.focus();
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
      this.host.querySelector(`#${this.headingId}`)?.focus();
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
    const multiline = !max || max > 120 || /\n/.test(this.value.textValue ?? '');
    const input = h('textarea', { id, rows: multiline ? (max && max <= 400 ? 4 : 8) : 2, 'aria-describedby': countId, readonly: this.readOnly });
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
      h('label', { class: 'field__label', for: id, text: 'Text' }),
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
    const pageSel = h('select', { id: `${id}-page`, disabled: this.readOnly }, dests.map((d) => h('option', { value: d.path, text: d.label })));
    if (mode === 'page' && href && !dests.some((d) => d.path === href)) pageSel.prepend(h('option', { value: href, text: `This address: ${href}` }));
    pageSel.value = mode === 'page' ? href || dests[0]?.path || '' : dests[0]?.path ?? '';
    const web = h('input', { type: 'url', id: `${id}-web`, placeholder: 'https://', readonly: this.readOnly, value: mode === 'web' ? href : '' });
    const email = h('input', { type: 'email', id: `${id}-email`, readonly: this.readOnly, value: mode === 'email' ? href.replace(/^mailto:/i, '') : '' });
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
        choice('page', 'A page on this website', h('label', { class: 'visually-hidden', for: pageSel.id, text: 'Page' }), pageSel),
        choice('web', 'A web address', h('label', { class: 'visually-hidden', for: web.id, text: 'Web address' }), web),
        choice('email', 'An email address', h('label', { class: 'visually-hidden', for: email.id, text: 'Email address' }), email),
      ),
      error,
    );
    sync();
    return out;
  }

  // ----- image

  imageControls() {
    const v = this.value;
    const id = uid('img');
    const countId = `${id}-count`;
    const img = v.image ?? {};
    const thumb = img.src ? h('img', { class: 'editor-image__thumb', src: img.thumbSrc ?? img.src, alt: '' }) : h('div', { class: 'editor-image__empty', text: 'No image yet' });
    const figure = h('figure', { class: 'editor-image' }, thumb, h('figcaption', { class: 'field__help', text: img.isIllustration ? 'The original illustration' : img.src ? 'The image on the page' : 'Nothing is shown here yet' }));
    const alt = h('textarea', { id, rows: 3, maxlength: 500, 'aria-describedby': `${id}-help ${countId}`, readonly: this.readOnly });
    alt.value = v.altText ?? '';
    const deco = h('input', { type: 'checkbox', id: `${id}-deco`, checked: Boolean(v.decorative), disabled: this.readOnly });
    const counter = this.counter(countId);
    const need = h('p', { class: 'field__error', hidden: true, text: 'Add a description, or tick “This image is decorative”. You can’t publish without one.' });
    const usableNote = img.usable === false ? h('p', { class: 'notice notice--error', text: 'This photo can’t be used publicly: no consent recorded. Choose another image.' }) : null;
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

    const choose = async (media) => {
      if (!media) return;
      // A new picture starts from the usual framing: a point chosen for another photo
      // rarely fits it (DECISIONS §62).
      const patch = { mediaId: media.id, focalX: null, focalY: null };
      if (!alt.value.trim() && media.altText) patch.altText = media.altText;
      this.pending = { ...(this.pending ?? {}), ...patch };
      await this.flush();
      this.render();
      this.setStatus(this.block.hasDraft ? 'Image changed. Draft saved' : 'Saved', 'ok');
      this.opts.onPreview?.(this.block.key, previewValue(this.block, this.block.current));
      this.host.querySelector('.editor-image__replace')?.focus();
    };
    const file = h('input', { type: 'file', id: `${id}-file`, accept: 'image/jpeg,image/png,image/webp', class: 'visually-hidden' });
    file.addEventListener('change', async () => {
      const f = file.files?.[0];
      if (!f) return;
      this.setStatus('Preparing the image…', 'busy');
      try {
        const fields = alt.value.trim() ? { altText: alt.value.trim() } : {};
        const { item } = await uploadToLibrary(f, { fields, onStage: (s) => s === 'sending' && this.setStatus('Uploading…', 'busy') });
        await choose(item);
      } catch (err) {
        this.setStatus(err.message, 'error');
      }
      file.value = '';
    });
    const buttons = this.readOnly
      ? null
      : h(
          'div',
          { class: 'button-row' },
          h('button', {
            type: 'button',
            class: 'button editor-image__replace',
            text: 'Replace image',
            onclick: async () => choose(await openMediaPicker({ title: `Choose an image: ${this.block.label}`, selectedId: v.mediaId ?? null })),
          }),
          h('label', { class: 'button', for: file.id, text: 'Upload new' }),
          file,
          this.block.defaultImage && v.mediaId
            ? h('button', {
                type: 'button',
                class: 'button button--link',
                text: 'Use the original illustration',
                onclick: async () => {
                  this.pending = { ...(this.pending ?? {}), mediaId: null, altText: this.block.defaultImage.alt || null };
                  await this.flush();
                  this.render();
                  this.opts.onPreview?.(this.block.key, previewValue(this.block, this.block.current));
                },
              })
            : null,
        );
    return h(
      'div',
      { class: 'editor-control' },
      figure,
      usableNote,
      buttons,
      h('div', { class: 'check' }, deco, h('label', { for: deco.id, text: 'This image is decorative' }), h('span', { class: 'field__help', text: 'Screen readers skip it. Tick this only when the picture adds nothing to the words around it.' })),
      h('label', { class: 'field__label', for: id, text: 'Describe this image for people who can’t see it' }),
      h('span', { class: 'field__help', id: `${id}-help`, text: 'Say what the picture shows, in a sentence. Needed unless the image is decorative.' }),
      alt,
      counter,
      need,
      this.framingControls(img),
    );
  }

  /**
   * Framing (DECISIONS §62): which part of the picture stays in view where a card or a
   * banner crops it. Click or drag on the picture, or use the two sliders (the keyboard
   * way); the page in Edit visually follows as you move, and three common crops show
   * here too, for All text & images and for widths the page isn't open at. Saved as a
   * draft like any change; "Use the usual framing" goes back to the placement's own.
   */
  framingControls(img) {
    if (!img.src) return null;
    const v = this.value;
    let fx = v.focalX ?? null;
    let fy = v.focalY ?? null;
    const id = uid('frame');
    const marker = h('span', { class: 'editor-framing__marker', 'aria-hidden': 'true' });
    const pad = h('div', { class: 'editor-framing__pad' }, h('img', { class: 'editor-framing__img', src: img.thumbSrc ?? img.src, alt: '', draggable: 'false' }), marker);
    const slider = (axis, label) =>
      h('input', { type: 'range', id: `${id}-${axis}`, min: 0, max: 100, step: 1, disabled: this.readOnly, 'aria-label': label });
    const across = slider('x', 'Across, from left to right');
    const down = slider('y', 'Down, from top to bottom');
    const crops = [
      ['wide', 'Banner'],
      ['card', 'Card'],
      ['square', 'Square'],
    ].map(([k, label]) => h('figure', { class: `editor-framing__crop editor-framing__crop--${k}` }, h('img', { src: img.src, alt: '' }), h('figcaption', { text: label })));
    const words = h('p', { class: 'field__help', 'aria-live': 'polite' });
    const reset = h('button', { type: 'button', class: 'button button--link', text: 'Use the usual framing' });
    const draw = () => {
      const x = fx ?? 50;
      const y = fy ?? 50;
      marker.style.left = `${x}%`;
      marker.style.top = `${y}%`;
      across.value = String(x);
      down.value = String(y);
      across.setAttribute('aria-valuetext', `${x}% across`);
      down.setAttribute('aria-valuetext', `${y}% down`);
      for (const c of crops) c.querySelector('img').style.objectPosition = fx == null ? '' : `${x}% ${y}%`;
      words.textContent = fx == null ? 'Usual framing: the picture’s own framing from Photos & files if it has one, otherwise this place’s default.' : `Keeps the part ${framingWords(fx, fy)} in view here.`;
      reset.hidden = fx == null || this.readOnly;
    };
    const set = (x, y) => {
      fx = x == null ? null : Math.min(100, Math.max(0, Math.round(x)));
      fy = y == null ? null : Math.min(100, Math.max(0, Math.round(y)));
      draw();
      this.preview({ focalX: fx, focalY: fy });
      this.queue({ focalX: fx, focalY: fy });
    };
    if (!this.readOnly) {
      const fromPointer = (e) => {
        const r = pad.getBoundingClientRect();
        set(((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100);
      };
      pad.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        pad.setPointerCapture(e.pointerId);
        fromPointer(e);
      });
      pad.addEventListener('pointermove', (e) => {
        if (pad.hasPointerCapture(e.pointerId)) fromPointer(e);
      });
      across.addEventListener('input', () => set(Number(across.value), fy ?? 50));
      down.addEventListener('input', () => set(fx ?? 50, Number(down.value)));
      reset.addEventListener('click', () => set(null, null));
    }
    draw();
    return h(
      'fieldset',
      { class: 'editor-framing' },
      h('legend', { class: 'field__label', text: 'Framing' }),
      h('p', { class: 'field__help', text: this.readOnly ? 'The part of the picture kept in view where a card or banner crops it.' : 'Where a card or banner crops the picture, choose the part to keep in view: click or drag on the picture, or use the sliders. The page shows it as you move.' }),
      pad,
      h('div', { class: 'editor-framing__sliders' },
        h('label', { class: 'field__help', for: across.id, text: 'Across' }), across,
        h('label', { class: 'field__help', for: down.id, text: 'Down' }), down),
      h('div', { class: 'editor-framing__crops', 'aria-hidden': 'true' }, crops),
      words,
      reset,
    );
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

  // A new order applies at once (reorderItems), so moving items that are on the website
  // is a publish: while approval is required an editor may only move new items, and
  // the server refuses the rest. The controls follow the same rule so nobody is offered
  // a move that would be refused.
  get orderLocked() {
    return !DATA.canPublish || Boolean(DATA.sendForApproval);
  }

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
    const liveCount = l.items.filter((i) => i.status === 'published').length;
    this.itemsEl = h('ol', { class: 'list-editor__items' });
    l.items.forEach((item, i) => this.itemsEl.append(this.itemRow(item, i)));
    const ids = l.items.map((i) => i.id);
    const canUndo = !this.readOnly && this.undoOrder && this.undoOrder.join() !== ids.join() && [...this.undoOrder].sort().join() === [...ids].sort().join();
    fill(this.host,
      h(`h${level}`, { class: 'editor-block__title', tabindex: -1, text: `${l.label} (list)` }),
      h('p', { class: 'editor-block__where', text: `${pageLabel(l.page)} · ${plural(l.items.length, 'item')}${l.maxItems ? `, up to ${l.maxItems}` : ''}` }),
      l.items.length ? h('p', { class: 'field__help', text: this.readOnly ? '' : 'Drag an item by its handle, or use Move up and Move down. New items appear on the website once published.' }) : h('p', { text: 'This list is empty, so the page shows its “nothing here yet” sentence.' }),
      !this.readOnly && this.orderLocked && liveCount > 1
        ? h('p', { class: 'notice notice--warning', text: 'While approval is required, an admin changes the order of items that are on the website. You can still move new items.' })
        : null,
      this.itemsEl,
      this.readOnly
        ? null
        : h(
            'div',
            { class: 'button-row' },
            h('button', { type: 'button', class: 'button button--primary', text: 'Add an item', disabled: Boolean(full), onclick: () => this.add() }),
            canUndo ? h('button', { type: 'button', class: 'button', 'data-list-undo': '', text: 'Undo the new order', onclick: () => this.undoMove() }) : null,
            full ? h('span', { class: 'field__help', text: `This list is full (${l.maxItems} items).` }) : null,
          ),
      this.removed?.length && !this.readOnly ? this.removedSection() : null,
      this.announce,
    );
    if (focus) this.host.querySelector(focus)?.focus();
  }

  itemRow(item, index) {
    const l = this.list;
    // Swapping two items that are both on the website changes the website.
    const lockedWith = (other) => this.orderLocked && item.status === 'published' && other?.status === 'published';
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
        h('span', { class: 'list-editor__title', text: title }),
        item.isDraft ? h('span', { class: 'badge badge--waiting', text: 'New, not published' }) : null,
        h(
          'span',
          { class: 'button-row list-editor__buttons' },
          editBtn,
          this.readOnly
            ? null
            : [
                h('button', { type: 'button', class: 'button', disabled: index === 0 || lockedWith(l.items[index - 1]), 'data-item-up': item.id, onclick: () => this.move(item.id, -1) }, 'Move up', h('span', { class: 'visually-hidden', text: `: ${title}` })),
                h('button', { type: 'button', class: 'button', disabled: index === l.items.length - 1 || lockedWith(l.items[index + 1]), 'data-item-down': item.id, onclick: () => this.move(item.id, 1) }, 'Move down', h('span', { class: 'visually-hidden', text: `: ${title}` })),
                h('button', { type: 'button', class: 'button button--danger', onclick: () => this.remove(item, title) }, 'Remove', h('span', { class: 'visually-hidden', text: `: ${title}` })),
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
            this.announce.textContent = out?.sentForApproval ? 'Sent for approval. An admin will publish it.' : 'Published. It is on the website now.';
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
    if (live && this.orderLocked) {
      // Only a drag gets here (the buttons are switched off); put the item back.
      toast('While approval is required, an admin changes the order of items that are on the website.', { type: 'info' });
      this.render(focus);
      return;
    }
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
      toast(`${undo ? 'Earlier order put back.' : 'New order saved.'}${live ? ' The website shows it now.' : ''}`);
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
        : `Remove “${title}” from the list? It disappears from the website now. You can put it back later.`,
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
      toast(item.isDraft ? 'Item removed.' : 'Item removed from the website.');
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
// Website → Edit pages

class VisualEditor {
  constructor(root) {
    this.root = root;
    this.frame = root.querySelector('[data-editor-frame]');
    this.stage = root.querySelector('[data-editor-stage]');
    this.panel = root.querySelector('[data-editor-panel]');
    this.status = root.querySelector('[data-editor-status]');
    this.state = root.querySelector('[data-publish-state]');
    this.pageSelect = root.querySelector('[data-editor-page]');
    this.current = DATA.current;
    this.width = 'desktop';
    // DECISIONS §62: 'draft' is the page with saved drafts, where editing happens;
    // 'live' is the page exactly as visitors see it, for comparing in place.
    this.view = 'draft';
    this.showing = root.querySelector('[data-editor-showing]');
    this.blocks = new Map();
    this.lists = [];
    this.editor = null;

    root.querySelector('[data-editor-page-open]')?.classList.add('visually-hidden');
    root.querySelector('[data-editor-page-form]').addEventListener('submit', (e) => {
      e.preventDefault();
      this.openPage(this.pageSelect.value);
    });
    this.pageSelect.addEventListener('change', () => this.openPage(this.pageSelect.value));
    for (const btn of root.querySelectorAll('[data-editor-width]')) btn.addEventListener('click', () => this.setWidth(btn.dataset.editorWidth));
    for (const btn of root.querySelectorAll('[data-editor-view]')) btn.addEventListener('click', () => this.setView(btn.dataset.editorView));
    root.querySelector('[data-editor-publish]')?.addEventListener('click', () => this.publish());
    root.querySelector('[data-editor-everything]').addEventListener('click', () => this.showEverything());
    // Any saved change, discard, restore or publish: count this page's drafts again.
    document.addEventListener('cms:changed', debounce(() => this.loadPageData(), 300));
    this.frame.addEventListener('load', () => this.onFrameLoad());
    new ResizeObserver(() => this.fit()).observe(this.stage);
    warnBeforeLeaving();
    // The iframe may have loaded before this module ran.
    if (this.frame.contentDocument?.readyState === 'complete' && this.frame.contentDocument.body?.childElementCount) this.onFrameLoad();
    this.fit();
  }

  pageInfo() {
    return DATA.pages.find((p) => p.name === this.current);
  }

  async openPage(name) {
    await flushEditors();
    const page = DATA.pages.find((p) => p.name === name);
    if (!page) return;
    this.current = name;
    this.pageSelect.value = name;
    history.replaceState(null, '', `/admin/website/edit?page=${enc(name)}`);
    this.showFacts(page);
    this.idle();
    this.loadFrame();
  }

  /** The page in the frame: with drafts and the editing overlay, or as it is live. */
  loadFrame() {
    const page = this.pageInfo();
    if (!page) return;
    const live = this.view === 'live';
    this.frame.title = live ? `${page.label} page, as visitors see it now` : `${page.label} page, as visitors see it, with your drafts`;
    this.attachedTo = null;
    this.overlay = null;
    this.frame.src = live ? page.path : `${page.path}?edit=1`;
  }

  setView(view) {
    if (view === this.view || !['draft', 'live'].includes(view)) return Promise.resolve();
    return flushEditors().then(() => {
      this.view = view;
      for (const btn of this.root.querySelectorAll('[data-editor-view]')) btn.setAttribute('aria-pressed', String(btn.dataset.editorView === view));
      const live = view === 'live';
      this.root.classList.toggle('is-live', live);
      if (this.showing) {
        fill(this.showing,
          h('span', { class: `badge ${live ? 'badge--ok' : 'badge--waiting'}`, text: live ? 'Live' : 'Draft' }), ' ',
          live
            ? 'What visitors see now. Switch to Draft to make changes.'
            : 'With your saved changes. Visitors don’t see these until they are published.',
        );
      }
      if (live) {
        fill(this.panel,
          h('h2', { id: 'editor-panel-title', class: 'site-editor__panel-title', text: 'Viewing the live page' }),
          h('p', { text: 'This is the page as visitors see it now, without your drafts. Choose Draft to compare and to make changes.' }),
        );
        this.editor = null;
        this.listEditor = null;
      } else {
        this.idle();
      }
      this.loadFrame();
    });
  }

  // The bar's kind, live address, preview and "Switch to the text list" follow the page.
  showFacts(page) {
    const r = this.root;
    const set = (sel, fn) => {
      const el = r.querySelector(sel);
      if (el) fn(el);
    };
    set('[data-editor-kind]', (el) => (el.textContent = page.kind ?? ''));
    set('[data-editor-path]', (el) => (el.textContent = page.path));
    set('[data-editor-live-link]', (el) => el.setAttribute('href', page.path));
    set('[data-editor-preview-link]', (el) => el.setAttribute('href', `${page.path}?preview=1`));
    set('[data-editor-text-link]', (el) => el.setAttribute('href', `/admin/website/text?page=${enc(page.name)}`));
  }

  reloadFrame() {
    const y = this.frame.contentWindow?.scrollY ?? 0;
    this.restoreScroll = y;
    this.frame.contentWindow?.location.reload();
  }

  setWidth(w) {
    this.width = w;
    for (const btn of this.root.querySelectorAll('[data-editor-width]')) btn.setAttribute('aria-pressed', String(btn.dataset.editorWidth === w));
    this.fit();
  }

  // The page is drawn at the chosen device width and scaled down to fit the stage, so
  // "Desktop" really lays out as a desktop even in a narrow admin window.
  fit() {
    const target = WIDTHS[this.width];
    const avail = this.stage.clientWidth;
    const scale = Math.min(1, avail / target);
    const height = this.stage.clientHeight;
    this.frame.style.width = `${target}px`;
    this.frame.style.height = `${Math.round(height / scale)}px`;
    this.frame.style.transform = scale < 1 ? `scale(${scale})` : '';
    this.frame.style.marginLeft = scale < 1 ? '0' : `${Math.max(0, Math.round((avail - target) / 2))}px`;
  }

  async onFrameLoad() {
    const doc = this.frame.contentDocument;
    // The constructor's "already loaded" check and the load event can both see the
    // same document; one overlay per document.
    if (!doc?.body || this.attachedTo === doc) return;
    this.attachedTo = doc;
    // The live view is only for looking: no overlay, nothing to select or edit.
    if (this.view === 'live') {
      await this.loadPageData();
      return;
    }
    // Links inside the frame are blocked by the overlay, but a page could still
    // navigate itself; anything outside this site's pages is not edited here.
    const path = this.frame.contentWindow.location.pathname;
    const known = DATA.pages.find((p) => p.path === path && p.name === this.current) ?? DATA.pages.find((p) => p.path === path);
    if (known && known.name !== this.current) {
      this.current = known.name;
      this.pageSelect.value = known.name;
    }
    this.overlay = attachOverlay(this.frame, {
      cssHref: DATA.editorCss,
      labelFor: ({ key, source, el }) => this.labelFor(key, source, el),
      onSelect: (info) => this.select(info),
      onBlockedLink: (href) => this.blockedLink(href),
      onEscape: () => this.overlay?.clearSelection(),
    });
    if (this.restoreScroll) {
      this.frame.contentWindow.scrollTo(0, this.restoreScroll);
      this.restoreScroll = 0;
    }
    await this.loadPageData();
  }

  async loadPageData() {
    try {
      const data = await adminFetch(`${API}?page=${enc(this.current)}`);
      this.blocks = new Map(data.blocks.map((b) => [b.key, b]));
      this.lists = data.lists;
      this.updateStatus();
    } catch (err) {
      // Say what happened and what to do; the drafts themselves are safe on the server.
      this.status.textContent = `We could not check this page’s unpublished changes. ${err.message}`;
    }
  }

  draftCount() {
    const own = [...this.blocks.values()].filter((b) => b.hasDraft).map((b) => b.key);
    // A new item (or one put back) is published with its fields, even unchanged ones.
    const items = this.lists.flatMap((l) => l.items.flatMap((it) => Object.values(it.fields).filter((f) => f && (f.hasDraft || it.isDraft)).map((f) => f.key)));
    const shown = this.overlay?.draftKeys() ?? [];
    return new Set([...own, ...items, ...shown]);
  }

  // Counted the way the publish summary counts: a new list item is one change, however
  // many fields it has.
  changeCount() {
    const itemField = /\.\d+\.[a-z][a-z0-9_]*$/;
    const own = new Set([...this.blocks.values()].filter((b) => b.hasDraft).map((b) => b.key));
    for (const k of this.overlay?.draftKeys() ?? []) if (!itemField.test(k)) own.add(k);
    let n = own.size;
    for (const l of this.lists) for (const it of l.items) n += it.isDraft ? 1 : Object.values(it.fields).filter((f) => f?.hasDraft).length;
    return n;
  }

  updateStatus() {
    const { waiting } = countChanges({ blocks: [...this.blocks.values()], lists: this.lists });
    setPublishState(this.state, { changes: this.changeCount(), waiting });
  }

  labelFor(key, source, el) {
    if (key) {
      const b = this.blocks.get(key);
      return b?.label ?? el.getAttribute('data-cms-label') ?? 'Website text';
    }
    return 'Comes from SRCA’s records';
  }

  blockedLink(href) {
    const path = String(href ?? '').split(/[?#]/)[0];
    const page = DATA.pages.find((p) => p.path === path);
    if (page && page.name !== this.current) {
      toast(`Opening ${page.label} in the editor.`, { type: 'info' });
      this.openPage(page.name);
    } else {
      toast('Links don’t open while you edit. Choose another page from the Page list.', { type: 'info' });
    }
  }

  idle() {
    this.editor = null;
    this.listEditor = null;
    fill(this.panel,
      h('h2', { id: 'editor-panel-title', class: 'site-editor__panel-title', text: 'Choose something to change' }),
      h('p', { text: 'Click any outlined text, picture or button on the page, or press Tab to move through them and Enter to choose one.' }),
    );
  }

  previewInFrame = (key, v) => {
    if (v) this.overlay?.preview(key, v);
  };

  savedInFrame = (block) => {
    this.overlay?.markDraft(block.key, block.hasDraft);
    if (this.blocks.has(block.key)) this.blocks.set(block.key, block);
    this.updateStatus();
  };

  async select({ key, source }) {
    await flushEditors();
    if (!key) return this.showSource(source);
    try {
      const { block } = await adminFetch(`${API}/blocks/${enc(key)}`);
      this.showBlock(block);
    } catch (err) {
      toast(err.message, { type: 'error' });
    }
    return undefined;
  }

  showBlock(block) {
    const host = h('div', { class: 'site-editor__block' });
    const extra = [];
    if (block.list) {
      extra.push(
        h(
          'div',
          { class: 'site-editor__list-note' },
          h('p', { text: `This is part of the list “${block.list.label}”.` }),
          h('button', { type: 'button', class: 'button', text: DATA.canEdit ? 'Edit the whole list' : 'See the whole list', onclick: () => this.showList(block.list.key, block.list.itemId) }),
        ),
      );
    }
    const emptyOf = this.lists.find((l) => l.emptyKey === block.key);
    if (emptyOf) {
      extra.push(
        h(
          'div',
          { class: 'site-editor__list-note' },
          h('p', { text: `Visitors see this sentence while the list “${emptyOf.label}” has nothing in it.` }),
          h('button', { type: 'button', class: 'button', text: DATA.canEdit ? 'Add items to the list' : 'See the list', onclick: () => this.showList(emptyOf.key) }),
        ),
      );
    }
    fill(this.panel, host, ...extra);
    this.listEditor = null;
    this.editor = new BlockEditor(host, block, {
      onPreview: this.previewInFrame,
      onSaved: this.savedInFrame,
      onShow: (k) => this.showKey(k),
      // The block has already redrawn itself from the server; only the page behind it
      // needs reloading to show the published state.
      onPublished: () => this.reloadFrame(),
    });
    host.querySelector('.editor-block__title')?.focus();
  }

  showList(listKey, openItem) {
    this.editor = null;
    const host = h('div', { class: 'site-editor__block' });
    fill(this.panel, host);
    this.listEditor = new ListEditor(host, listKey, {
      openItem,
      onPreview: this.previewInFrame,
      onSaved: this.savedInFrame,
      // Adding, removing or moving items changes the page's structure, so it is
      // redrawn from the server rather than patched in place.
      onChange: () => {
        this.reloadFrame();
      },
    });
  }

  async showSource(source) {
    this.editor = null;
    this.listEditor = null;
    const [type, ...rest] = String(source ?? '').split(':');
    const id = rest.join(':');
    fill(this.panel, h('p', { text: 'Loading…' }));
    try {
      const { source: s } = await adminFetch(`${API}/sources/${enc(type)}/${enc(id)}`);
      const title = h('h2', { class: 'editor-block__title', tabindex: -1, text: 'This comes from SRCA’s records' });
      fill(this.panel,
        title,
        s.href
          ? h('p', {}, 'This comes from ', h('strong', { text: `${s.area} → ${s.name}` }), '. Edit it there.')
          : h('p', { text: 'It is filled in from SRCA’s records, not typed on this page, so it can’t be changed here.' }),
        FIELD_DATA_SOURCES.has(type) ? h('p', { class: 'field__help', text: 'Numbers and dates from field data can’t be typed in. Only their labels and explanations are page text.' }) : null,
        s.href ? h('p', {}, h('a', { class: 'button button--primary', href: s.href, text: `Open ${s.name}` })) : null,
      );
      title.focus();
    } catch (err) {
      fill(this.panel, h('p', { class: 'field__error', text: err.message }));
    }
  }

  showKey(key) {
    this.overlay?.focusKey(key);
    this.select({ key });
  }

  async showEverything() {
    // Everything on this page is for editing: show the drafts first.
    if (this.view === 'live') await this.setView('draft');
    await flushEditors();
    this.editor = null;
    this.listEditor = null;
    await this.loadPageData();
    const bySection = new Map();
    for (const b of this.blocks.values()) {
      if (!bySection.has(b.section)) bySection.set(b.section, []);
      bySection.get(b.section).push(b);
    }
    const onPage = new Set(this.overlay?.keys() ?? []);
    const title = h('h2', { class: 'editor-block__title', tabindex: -1, text: `Everything on ${this.pageInfo()?.label ?? this.current}` });
    fill(this.panel,
      title,
      h('p', { class: 'field__help', text: 'Items marked “not on the page” only appear in some situations, such as the browser-tab title or a message after a form is sent.' }),
      ...[...bySection.entries()].map(([section, blocks]) =>
        h(
          'section',
          { class: 'site-editor__group' },
          h('h3', { text: section }),
          h(
            'ul',
            { class: 'site-editor__everything' },
            blocks.map((b) =>
              h(
                'li',
                {},
                h('button', { type: 'button', class: 'button button--link', onclick: () => this.showKey(b.key) }, b.label),
                b.hasDraft ? h('span', { class: 'badge badge--waiting', text: 'Draft' }) : null,
                b.isPlaceholder ? h('span', { class: 'badge badge--needs', text: 'Needs SRCA content' }) : null,
                onPage.has(b.key) ? null : h('span', { class: 'field__help', text: ' (not on the page)' }),
              ),
            ),
          ),
        ),
      ),
      this.lists.length
        ? h(
            'section',
            { class: 'site-editor__group' },
            h('h3', { text: 'Lists' }),
            h(
              'ul',
              { class: 'site-editor__everything' },
              this.lists.map((l) => h('li', {}, h('button', { type: 'button', class: 'button button--link', onclick: () => this.showList(l.key) }, `${l.label} (${plural(l.items.length, 'item')})`))),
            ),
          )
        : null,
    );
    title.focus();
  }

  async publish() {
    await flushEditors();
    await this.loadPageData();
    const keys = [...this.draftCount()];
    if (!keys.length) {
      toast('Nothing to publish: everything on this page is already on the website.', { type: 'info' });
      return;
    }
    publishFlow({ keys }, { onShow: (k) => this.showKey(k), onDone: () => this.afterPublish() });
  }

  // After Publish changes for the whole page: whatever the panel shows (one block, or a
  // list whose new items are now live) is redrawn from the server so its badges agree.
  async afterPublish() {
    this.reloadFrame();
    if (this.editor) await this.editor.reload().catch(() => {});
    else await this.listEditor?.load();
  }
}

// ---------------------------------------------------------------------------------
// Website → All text & images

function initTextList(root) {
  // The read-only line above each Edit button follows what was saved, so the list can
  // be scanned without reopening every item.
  const setValue = (item, block) => {
    const holder = item.querySelector('[data-block-value]');
    const v = block.current;
    if (!holder || !v) return;
    let text;
    if (block.type === 'image') text = v.decorative ? 'Decorative: screen readers skip it.' : v.altText ? `Description: ${v.altText}` : 'No description yet.';
    else if (block.type === 'rich_text') text = textOfHtml(v.textValue).replace(/\s+/g, ' ').trim();
    else if (block.type === 'link') text = `${v.textValue || 'Empty'} → ${v.href || 'no destination'}`;
    else text = v.textValue;
    if (block.type === 'image') {
      const p = holder.querySelector('p');
      if (p) p.textContent = text;
      const img = holder.querySelector('img');
      if (img && v.image?.thumbSrc) img.src = v.image.thumbSrc;
    } else {
      fill(holder, h('p', { class: `block-value${(text ?? '').trim() ? '' : ' block-value--empty'}`, text: (text ?? '').trim() ? text : 'Empty' }));
    }
  };
  const setBadges = (item, block) => {
    setValue(item, block);
    const holder = item.querySelector('[data-block-badges]');
    if (!holder) return;
    fill(holder,
      block.isPlaceholder ? h('span', { class: 'badge badge--needs', text: 'Needs SRCA content' }) : '',
      block.hasDraft ? h('span', { class: 'badge badge--waiting', text: 'Draft' }) : '',
      block.approval ? h('span', { class: 'badge badge--waiting', text: 'Waiting for approval' }) : '',
    );
  };

  warnBeforeLeaving();
  // A change inside one page's group: count that page's drafts again for its publish
  // control (DECISIONS §60), a moment after the last one.
  const refreshers = new Map();
  const refresh = (section) => {
    const name = section.dataset.textPage;
    if (!refreshers.has(name)) {
      refreshers.set(
        name,
        debounce(async () => {
          try {
            const data = await adminFetch(`${API}?page=${enc(name)}`);
            setPublishState(section.querySelector('[data-publish-state]'), countChanges(data));
          } catch {
            // The counts stay as they were; the next change or a reload tries again.
          }
        }, 400),
      );
    }
    refreshers.get(name)();
  };
  root.addEventListener('cms:changed', (e) => {
    const section = e.target instanceof Element ? e.target.closest('[data-text-page]') : null;
    if (section) refresh(section);
  });
  root.addEventListener('click', async (e) => {
    const target = e.target.nodeType === 1 ? e.target : null;
    const editBtn = target?.closest('[data-edit-block], [data-edit-list]');
    const publishBtn = target?.closest('[data-publish-page]');
    if (publishBtn) {
      // Words typed a moment ago are still waiting for autosave; the summary must count them.
      await flushEditors();
      publishFlow({ page: publishBtn.dataset.publishPage }, {
        onShow: (key) => {
          const item = root.querySelector(`[data-block-key="${CSS.escape(key)}"] [data-edit-block]`);
          item?.scrollIntoView({ block: 'center' });
          item?.focus();
        },
        onDone: () => window.location.reload(),
      });
      return;
    }
    if (!editBtn) return;
    const region = document.getElementById(editBtn.getAttribute('aria-controls'));
    const open = editBtn.getAttribute('aria-expanded') !== 'true';
    editBtn.setAttribute('aria-expanded', String(open));
    region.hidden = !open;
    if (!open) return;
    if (region.dataset.ready) {
      region.querySelector('.editor-block__title')?.focus();
      return;
    }
    region.dataset.ready = '1';
    if (editBtn.dataset.editList) {
      new ListEditor(region, editBtn.dataset.editList, { headingLevel: 4 });
      return;
    }
    fill(region, h('p', { text: 'Loading…' }));
    try {
      const { block } = await adminFetch(`${API}/blocks/${enc(editBtn.dataset.editBlock)}`);
      const item = editBtn.closest('[data-block-key]');
      new BlockEditor(region, block, {
        headingLevel: 4,
        onSaved: (b) => setBadges(item, b),
        onShow: (key) => root.querySelector(`[data-block-key="${CSS.escape(key)}"] [data-edit-block]`)?.focus(),
      });
      region.querySelector('input, textarea, [contenteditable="true"], .editor-image__replace')?.focus();
    } catch (err) {
      region.dataset.ready = '';
      fill(region, h('p', { class: 'field__error', text: err.message }));
    }
  });
}

// ---------------------------------------------------------------------------------

const visual = document.querySelector('[data-site-editor]');
if (visual) new VisualEditor(visual);
else if (document.querySelector('[data-edit-block], [data-edit-list], [data-publish-page]')) initTextList(document.querySelector('.admin-main'));
