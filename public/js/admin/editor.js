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
//                  picture, choose one already uploaded, its description, its framing,
//                  Remove picture and Undo this unpublished change, DECISIONS §163)
//   ListEditor     a list (partners, board members…): add, remove, Move up / Move down
//                  or drag, and each item's fields
//   publishFlow    the summary before publishing ("3 changes on About")
// Edits are drafts: nothing reaches visitors until Publish. There is no approval
// queue; Activity history keeps every change and can undo it.
//
// Every request goes to /api/admin/content and /api/admin/content-lists through
// shell.js adminFetch (CSRF header, plain-language errors). The server is the
// authority on every rule; checks here only save the owner a round trip.
//
// Where it runs and who loads it:
//   GET /admin/website?page=<view id> (src/routes/admin/website.js, website.view)
//   renders src/views/admin/website/index.ejs, which loads this module for every view
//   except Projects on the website (editor-projects.js) and Share kit (flyers.js). The
//   route puts the screen's settings in <script type="application/json"
//   id="site-editor-data"> (read once into DATA below): the page list (views), the
//   current view id, link destinations, the {token} names, the address of editor.css,
//   frameSrc (/{path}?edit=1, or ?preview=1 for someone who may only look), previewSrc
//   (/{path}?preview=1&ribbon=0), staffTz (the staff time zone, for the dates in
//   Earlier versions) and canEdit / canPublish. Those two flags only decide
//   which buttons are drawn; the API checks website.view / website.edit /
//   website.publish again on every request (routes/api/admin/content.js), and the words
//   of emails need more (guardEmailWords there).
//
// The main flow, for a page view (Home, About, Header & footer…):
//   1. the iframe loads the public page in edit mode; cms.js marks every editable
//      element with data-cms-part / data-cms-key / data-cms-source (edit and preview
//      modes only, so visitors never get the markers);
//   2. WebsiteEditor.onFrameLoad attaches editor-overlay.js to the framed document:
//      outlines, one Tab stop per part, clicks and Enter routed to select();
//   3. select() opens the part in the side panel: a SectionEditor for a block, a
//      ListEditor for a list, a "From projects" note for data-driven parts, or the
//      Accountability documents summary;
//   4. typing updates the framed page at once (overlay.preview) and, after a pause,
//      saves a draft (PUT /api/admin/content/blocks/:key: a new content_versions row,
//      content_blocks.draft_version_id points at it; services/approvals-website.js);
//   5. every write dispatches 'cms:changed', so the toolbar counts again ("3
//      unpublished changes", a dry-run POST /api/admin/content/publish);
//   6. Publish shows the dry-run summary (changes, problems, warnings) in the publish
//      dialog, then publishes for real: in one transaction the drafts become the live
//      versions and new list items go live or marked ones leave, each change writing
//      an audit row (Activity history, which can Undo it), and the CMS cache is
//      cleared so visitors get the new words at once (§77, §78).
// A "words" view (error messages, staff sign-in) has no page to show: renderWords()
// draws one card per registry section instead, and the same panel opens it.
//
// Safety: every element is built with h() and textContent, never from an HTML string.
// The one exception is formatted text, which goes through cleanFragment (the §8.2
// allowlist, rebuilt node by node from an inert DOMParser document) before it reaches
// the panel or the framed page; the server sanitizes it again before saving. No inline
// handlers or style attributes are written (CSP); sizes go through the CSSOM.
//
// There is no offline mode here (unlike the field app): a save that fails says why in
// the part's status line and is held to be tried again at the next save; leaving the
// page, or opening something that redraws the panel, with a save still waiting or
// held asks first (settleEditors).

import { adminFetch, confirmAction, toast } from './shell.js';
import { attachOverlay, DOCUMENTS_PART, DOCUMENTS_SECTION } from './editor-overlay.js';
import { openMediaPicker, recentPictures } from './media-picker.js';
import { kindOf, uploadToLibrary } from './resize.js';
import { framingControl, framingWords, shapesForKey } from './framing.js';
import { PreviewDialog } from './editor-preview.js';
import { DocumentsPanel } from './editor-documents.js';

// The screen's settings from the route (see the header). An empty object when the
// island is missing, so the module does nothing on a page that is not the editor.
const DATA = JSON.parse(document.getElementById('site-editor-data')?.textContent || '{}');
const API = '/api/admin/content';
const LISTS_API = '/api/admin/content-lists';
// Autosave waits for a pause in typing, well inside §8.3's "within 2 s".
const SAVE_DELAY_MS = 800;
// Records whose cards carry numbers or dates worked out from field entries (§2.2); the
// "can't be typed in" note is only true of these, not of documents, lookups or photos.
// Nothing in this file reads it at present: the source panel (showSource) takes its
// wording from the server's describeSource answer. Kept as the list of those types.
const FIELD_DATA_SOURCES = new Set(['metric', 'project', 'business', 'pin', 'checkin', 'checkin_rule']);
// A template token in a text ("{project_count} projects"): the website fills it in
// when it draws the page (services/cms.js TOKENS). Lower case and underscores only, so
// ordinary curly brackets in prose are left alone.
const TOKEN = /\{([a-z_]+)\}/g;

const enc = encodeURIComponent;
// Dates in Earlier versions (when a version was saved, when a list item was removed) are
// on the admin's one clock, as every other admin screen prints them (src/admin/format.js
// dateTimeFormat): "Dec 2, 2026, 8:07 PM" in the staff time zone the route sends
// (DATA.staffTz), so Activity and this list agree whichever zone the reader is in. A
// zone this browser does not know falls back to its own clock rather than breaking the
// editor.
const when = (() => {
  const opts = { dateStyle: 'medium', timeStyle: 'short' };
  try {
    return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: DATA.staffTz || undefined });
  } catch {
    return new Intl.DateTimeFormat('en-US', opts);
  }
})();
const formatWhen = (d) => (d ? when.format(new Date(d)) : '');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// Ids for label/for and aria-describedby pairs. Unique for the life of the page, so a
// redrawn panel never reuses an id that an older, still-connected element holds.
let seq = 0;
const uid = (prefix) => `${prefix}-${++seq}`;

/**
 * Build an element: h('p', {class: 'x', text: 'Hi'}, child, …). No HTML strings.
 * `text` sets textContent (so server words can never become markup), on… keys become
 * event listeners (the CSP forbids inline handlers), false/null/undefined attributes
 * are left out and `true` writes an empty attribute. Children that are strings become
 * text nodes; null and false children are skipped.
 */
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

/**
 * A registry page's name as the page list says it ("Privacy policy" → "Privacy").
 * The registry (src/content/registry.js) names pages one way and the page list
 * (services/website-editor.js websiteViews) another; this maps the first to the second
 * for the summary lines and the "where" lines, falling back to the registry name.
 */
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

/**
 * Send every editor's waiting save now (each BlockEditor.flush), then forget editors
 * whose controls are gone and have nothing left to send. Called before anything that
 * redraws the panel or reads the drafts: opening another part, switching Draft/Live,
 * Preview, Publish, list moves, following a link out of the frame.
 * Resolves true when every save went through, false when one failed: that editor's
 * status line says why, and it holds the words it could not send and tries them again
 * at the next flush (see BlockEditor.flush). Preview and Publish go on either way;
 * anything that redraws the panel or leaves the screen uses settleEditors, which asks.
 */
async function flushEditors() {
  const ok = await Promise.all([...openEditors].map((e) => e.flush()));
  for (const e of openEditors) if (!e.host.isConnected && !e.hasUnsaved()) openEditors.delete(e);
  return ok.every(Boolean);
}

/**
 * flushEditors before a redraw of the panel or leaving the screen (DECISIONS §23). When
 * a save failed (no connection, the session ended, someone else saved first, a refused
 * value), the redraw would throw the typed words away, so the person is asked first.
 * Resolves true to go on: everything was saved, or they chose "Leave it", which drops
 * what every editor held and forgets editors whose controls are gone. Resolves false
 * when they cancelled: the caller then changes nothing, so the words stay in their box.
 */
async function settleEditors() {
  if (await flushEditors()) return true;
  const ok = await confirmAction({
    title: 'Your last change was not saved',
    message: 'Leave it? What you typed will be lost.',
    confirmLabel: 'Leave it',
  });
  if (!ok) return false;
  for (const e of openEditors) {
    e.forget();
    if (!e.host.isConnected) openEditors.delete(e);
  }
  return true;
}

// True while any editor has a save waiting for the pause in typing, on the wire, or
// held after it failed (the beforeunload warning below).
const hasUnsavedEdits = () => [...openEditors].some((e) => e.hasUnsaved());

// Every change to the website's content (a saved draft, a discard, a restore, a list
// edit, a publish) is followed by a 'cms:changed' event from the element it happened
// in, so the page-level publish controls can count again (DECISIONS §60: "Publish
// changes" only while there are drafts, "Up to date" otherwise).
// `from` is the element the change happened in; when it has been redrawn away the
// event goes to the document instead, so the count still runs. Errors from adminFetch
// pass straight through (no event: nothing changed).
async function write(from, url, opts) {
  const out = await adminFetch(url, opts);
  const target = from?.isConnected ? from : document;
  target.dispatchEvent(new CustomEvent('cms:changed', { bubbles: true }));
  return out;
}

// Run fn once, `ms` after the last call (the toolbar count after a burst of saves).
function debounce(fn, ms) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// The browser's own "Leave site?" question while a save is still waiting or a failed
// one is held (closing the tab, a sidebar link, Back). preventDefault is the modern way
// to ask; browsers show their own words, not ours.
function warnBeforeLeaving() {
  window.addEventListener('beforeunload', (e) => {
    if (hasUnsavedEdits()) e.preventDefault();
  });
}

// ---------------------------------------------------------------------------------
// Formatted text: the §8.2 allowlist on the client, for paste cleaning and previews.
// The server sanitizes again (sanitize-html); this keeps what the owner sees in the
// box the same as what will be saved.

// Source tag → the tag it becomes. Headings and divs (from a pasted web page or Word)
// become plain paragraphs, b/i become strong/em, so the owner can't add a second page
// heading or a font. Any tag not listed is unwrapped: its text is kept, the tag goes.
const RICH_TAGS = { P: 'p', DIV: 'p', H1: 'p', H2: 'p', H3: 'p', H4: 'p', H5: 'p', H6: 'p', STRONG: 'strong', B: 'strong', EM: 'em', I: 'em', A: 'a', UL: 'ul', OL: 'ol', LI: 'li', BR: 'br' };
// Tags dropped with everything inside them: their "text" is code or metadata, never
// words for the page.
const DROP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'IFRAME', 'OBJECT', 'NOSCRIPT', 'HEAD', 'META', 'TITLE', 'SVG']);

/**
 * A link address the website accepts, or null. Allowed: a path on this site ("/about",
 * not the protocol-relative "//evil.example"), "#part" and "?query", a full http(s)
 * address that the URL parser accepts, a single mailto: address and a tel: number.
 * Anything else (javascript:, data:, an address with spaces or backslashes, which
 * browsers would "repair") is refused. The server sanitizes again with the same tags
 * and schemes (services/cms.js RICH_OPTIONS); this copy is what the link dialog, the
 * link fields and paste cleaning use.
 */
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

/**
 * Copy only allowed tags (and a safe href) from `source` into `target` in `doc`.
 * Rebuilds fresh elements rather than moving the parsed ones, so no attribute (style,
 * on…, class) survives: the only attribute ever written is a checked href (plus
 * rel="noopener" on outside links). A link with a refused address keeps its words as
 * plain text. `doc` is the document the nodes are for: the admin page, or the framed
 * public page for the live preview (nodes must be created in their own document).
 */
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

// Parse with DOMParser: its document is inert (no scripts run, no images load), so
// even hostile pasted HTML does nothing while it is being cleaned.
function cleanFragment(html, doc = document) {
  const parsed = new DOMParser().parseFromString(`<body>${html ?? ''}</body>`, 'text/html');
  const frag = doc.createDocumentFragment();
  copyClean(parsed.body, frag, doc);
  return frag;
}

// The cleaned HTML as a string: what is saved for a formatted text. Safe to read back
// through innerHTML because it was rebuilt by copyClean from allowed tags only.
function cleanRich(html) {
  const box = document.createElement('div');
  box.append(cleanFragment(html));
  return box.innerHTML;
}

// The words of a formatted text without its tags: what the character counter counts
// (the limit is on what visitors read, not on the markup) and the words cards' sample.
function textOfHtml(html) {
  return new DOMParser().parseFromString(`<body>${html ?? ''}</body>`, 'text/html').body.textContent ?? '';
}

/**
 * Text with its {tokens} as chips naming what the website fills in (§8.2).
 * Returns an array of strings and <span class="token-chip"> elements for h() or
 * fill(). A chip's name comes from the block's own token list, then the screen-wide
 * list (DATA.tokens), then the token itself with spaces for underscores.
 */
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

/**
 * What the iframe should show for a value while it is edited: the shape
 * editor-overlay.js preview() takes. Tokens are shown as «Their name» (the real number
 * or date is only known when the server draws the page). An image gives its address,
 * its alt text (empty when decorative) and its framing point; formatted text gives a
 * function that builds the cleaned nodes in the framed document. Null for no value.
 */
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

/**
 * Ask for a link in a modal <dialog> built here (added to <body>, removed when it
 * closes). The person chooses a page of this website (DATA.destinations) or pastes an
 * address; `needsText` adds "Words people click" when nothing was selected in the text.
 * Resolves {href, text} on Add link, or null on Cancel or Escape (the dialog's own
 * close event). A refused address or missing words show one message, tied to the box
 * it is about (aria-invalid + aria-describedby), and focus goes to that box.
 */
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
    // finish() runs once: closing the dialog fires 'close' again, which must not
    // resolve a second time with null.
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

// The publish dialog is in the page's markup (index.ejs), so its Cancel button works as
// a plain <form method="dialog">; this file fills its title and body each time.
const publishDialog = document.querySelector('[data-publish-dialog]');

// "3 changes on About" or "5 changes on 2 pages: About, Header & footer".
function summaryLine(summary) {
  const pages = summary.pages.map(pageLabel);
  if (pages.length === 1) return `${plural(summary.count, 'change')} on ${pages[0]}`;
  return `${plural(summary.count, 'change')} on ${pages.length} pages: ${pages.join(', ')}`;
}

/**
 * Show the summary, then publish on confirm.
 *
 * Two calls to the same address (POST /api/admin/content/publish, website.publish):
 * first with dryRun: true, which changes nothing and answers {count, pages, changes,
 * problems, warnings}; then, on "Publish now", without it. Problems (a picture with no
 * description, a required text left empty: services/approvals-website.js
 * publishSummary) disable the button, and each can offer "Show me", which closes the
 * dialog and opens that part. Warnings are shown but do not block. The server checks
 * the problems again when it publishes, so a stale summary cannot slip one through;
 * its refusal comes back as err.details.problems and is read out in the status line.
 * Side effects of the real publish: see step 6 in the file header.
 *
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
  // A fresh copy of the button drops the click listener of the last time the dialog
  // opened (which would publish the earlier target as well).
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
  // Focus goes to the button that can act: Cancel while problems block publishing.
  (summary.problems.length ? publishDialog.querySelector('[value="cancel"]') : fresh).focus();
}

// ---------------------------------------------------------------------------------
// BlockEditor
//
// The controls for one content block (one row of content_blocks): a short or long
// text, formatted text, a link or button, or a picture. It draws into `host`, keeps the
// block as the API last returned it (this.block: {key, type, label, live, draft,
// current, hasDraft, updatedAt, maxLength, tokens, …}; services/approvals-website.js
// toBlock) and autosaves.
//
// Autosave and conflicts (§8.3 "Draft saved within 2 s"): each change is merged into
// this.pending and sent 800 ms after the last one, as PUT
// /api/admin/content/blocks/:key with only the fields that changed and
// expectedUpdatedAt (the block's updated_at as this editor last saw it). If someone
// else saved the block since, the server refuses with 'stale_update' (no lost update)
// and the status line offers "Load their version". One request at a time per block:
// a second save waits for the first, so they arrive in order. Saving creates a new
// content_versions row (a draft; services/versions.js saveDraft, audited) unless the
// value is the same as the working copy; it never changes the live website.
// A person who may only look (DATA.canEdit false) gets read-only controls and is never
// added to openEditors, so nothing is ever sent for them.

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
    // A patch whose save failed, held until it is sent at the next flush or the person
    // lets it go (settleEditors' "Leave it", "Load their version", Undo, Restore).
    this.failed = null;
    this.timer = null;
    this.inflight = null;
    this.readOnly = !DATA.canEdit;
    this.render();
    if (!this.readOnly) openEditors.add(this);
  }

  // What the controls show: the draft when there is one, else the live version, else
  // nothing (a block that has never had a value).
  get value() {
    return this.block.current ?? this.block.live ?? {};
  }

  // ----- saving

  // Merge a change into the waiting save and (re)start the 800 ms pause. Later fields
  // win over earlier ones, so a burst of typing sends one request with the last text.
  queue(patch) {
    if (this.readOnly) return;
    this.pending = { ...(this.pending ?? {}), ...patch };
    clearTimeout(this.timer);
    this.setStatus('Not saved yet…', 'busy');
    this.timer = setTimeout(() => this.flush(), SAVE_DELAY_MS);
  }

  hasUnsaved() {
    return Boolean(this.pending || this.inflight || this.failed);
  }

  // Drop what is waiting or held without sending it (the person chose "Leave it", or
  // the draft was undone or replaced by a restore).
  forget() {
    clearTimeout(this.timer);
    this.pending = null;
    this.failed = null;
  }

  /**
   * Send what is waiting. Resolves false when the server refused it (the status says why).
   * Waits for a save already on the wire first, so it is sent with the updatedAt that
   * save returned. On success the block, the badges and the framed page's Draft badge
   * (opts.onSaved) follow the server's answer. On failure (a refused value, a
   * stale_update, no connection) the patch is held in this.failed: the words stay in
   * the box, hasUnsaved() stays true (so leaving the page warns and settleEditors asks
   * before a redraw), and the next flush sends it again, so a dropped connection is
   * retried. "Load their version" drops it.
   */
  async flush() {
    clearTimeout(this.timer);
    if (this.inflight) await this.inflight.catch(() => {});
    if (!this.pending && !this.failed) return true;
    // Taken before the request: changes typed while it is on the wire start a new
    // pending patch, sent by the next flush. A held patch goes with it, under anything
    // typed since (later words win).
    const patch = { ...(this.failed ?? {}), ...(this.pending ?? {}) };
    this.pending = null;
    this.failed = null;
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
      // Nothing was saved: hold the patch (the words stay in the box) until it is sent
      // or let go. Text typed meanwhile is in this.pending and wins at the next flush.
      this.failed = patch;
      return false;
    } finally {
      this.inflight = null;
    }
  }

  // The part's status line (role="status", so it is read out politely): "Saving…",
  // "Saved as a draft", or the server's reason. tone colours it (editor.css
  // .editor-status[data-tone]); offerReload adds "Load their version" after a conflict.
  setStatus(text, tone, offerReload = false) {
    fill(this.statusEl, text);
    this.statusEl.dataset.tone = tone ?? '';
    if (offerReload) {
      this.statusEl.append(' ', h('button', { type: 'button', class: 'button button--link', text: 'Load their version', onclick: () => this.reload() }));
    }
  }

  // "Load their version": fetch the block again (GET …/blocks/:key), throw away what
  // was waiting and redraw, so the next save carries the new updatedAt. A failed fetch
  // is not caught here: the old status line stays.
  async reload() {
    const { block } = await adminFetch(`${API}/blocks/${enc(this.block.key)}`);
    this.block = block;
    this.forget();
    this.render();
    this.opts.onSaved?.(block);
    this.opts.onPreview?.(block.key, previewValue(block, block.current));
  }

  // Show a changed field in the framed page at once (before it is saved), merged with
  // the rest of the current value.
  preview(v) {
    this.opts.onPreview?.(this.block.key, previewValue(this.block, { ...this.value, ...v }));
  }

  // ----- drawing

  // Draw everything into the host: the title (unless the panel's own title names the
  // field), where it is, its help, badges, the controls for its type, the status line
  // and "More". Called again after a discard, a restore, "Load their version" or a new
  // picture, so the controls always start from this.block.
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

  // The badges above the controls: "Needs SRCA content" (is_placeholder: the starting
  // text is a stand-in, §8.8), "Unpublished change", and for a list item that was never
  // published "New item". Also shows or hides "Undo my changes".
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
    if (this.imageUndoEl) this.imageUndoEl.hidden = !b.hasDraft;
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

  // "Undo my changes": after a confirmation, POST …/blocks/:key/discard (website.edit)
  // with expectedUpdatedAt. The server points content_blocks.draft_version_id back at
  // the published version (services/versions.js discardDraft, audited); the draft's
  // version row stays, so it is still in Earlier versions. The website never
  // changed, so nothing goes live. Focus returns to the field's heading.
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
      // A held failed save is part of what was undone.
      this.forget();
      this.render();
      this.setStatus('Changes undone. This shows the published version again.', 'ok');
      this.opts.onSaved?.(block);
      this.opts.onPreview?.(block.key, previewValue(block, block.current));
      document.getElementById(this.headingId)?.focus();
    } catch (err) {
      toast(err.message, { type: 'error' });
    }
  }

  // "Earlier versions": a disclosure (aria-expanded) that loads the block's versions
  // (GET …/blocks/:key/versions: up to 100 content_versions rows, newest first, with
  // who saved each and its change note) when it opens. Closing it puts the current
  // value back in the framed page, in case a version was being previewed there.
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

  // One version in the list: its number, "On the website" / "Draft", who and when,
  // Preview (shows it in the panel and in the framed page; nothing is saved) and
  // Restore. Restore is offered only to editors, and never for the draft itself or for
  // the live version while there is no draft (both would copy what is already there).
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

  // Restore (§8.5): POST …/blocks/:key/restore/:versionId copies that version into a
  // new draft (the server checks the version belongs to this block). Like any draft it
  // reaches visitors only with Publish.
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
      // The restored version replaces the draft, a held failed save included.
      this.forget();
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

  // The controls for the block's type (content_blocks.block_type). 'text' and anything
  // unknown get the plain text box.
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

  // The "12 of 80 characters" line under a box. aria-live off: it is read when the box
  // is focused (aria-describedby), not at every key press.
  counter(id) {
    return h('p', { class: 'editor-counter', id, 'aria-live': 'off' });
  }

  // Update a counter and mark the box invalid when it is over its limit
  // (content_blocks.max_length; the server refuses too long a text as well). Returns
  // false when over, and the callers then neither save nor send the value.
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

  // "Insert {token}" buttons for a text that has template tokens (the server lists the
  // ones in the block's starting text and its current text, so a deleted one can be
  // put back). `insert`
  // puts the token at the cursor in that type of box.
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

  // A plain text: one box, a counter, and for texts with tokens a "How it reads" line
  // with chips. Each key press previews in the page; it is saved only while within the
  // limit. A web address (registry format 'url' / 'https_url') gets type="url"; the
  // server checks its form when it is saved (checkFormat).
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

  // Formatted text: a contenteditable box (role="textbox", labelled by "Text") with a
  // toolbar of Bold, Italic, Link, Bulleted list and Numbered list. The browser's
  // execCommand does the formatting; every change is passed through cleanRich, so what
  // is saved and previewed is only the §8.2 allowlist whatever the browser produced.
  // The counter counts the words people read, not the tags.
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
    // HTML from the clipboard (a web page, Word) is cleaned; plain text is escaped and
    // split into paragraphs at blank lines, with single line breaks kept as <br>.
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
    // Link: remember the selection (the dialog takes focus and the browser forgets it),
    // ask, then put the selection back. Selected words become the link; with nothing
    // selected the dialog also asks for the words, and a new <a> is inserted (built
    // with textContent, so the words are never read as HTML).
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

  // A link or button: its words (textValue) and where it goes (href), chosen as one of
  // three radio choices: a page of this website (DATA.destinations, with the current
  // address kept as an option if it is not in the list), a web address (https:// is
  // added when no scheme was typed) or an email address (saved as mailto:). Only the
  // chosen choice's box shows (editor.css .editor-dest__choice.is-active). An address
  // safeLink refuses is not saved and an error says so; an empty destination saves null.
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
    // Which choice starts selected, from the saved address: mailto: is an email,
    // http(s): and tel: go in the web address box, anything else (a path) is a page.
    // With no address saved yet the page list shows its first page; that page is
    // saved only once something here changes.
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
    // The address the chosen choice gives, as it will be saved ('' for none).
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

  // A picture block: the framing control (or a thumbnail for a logo), a warning when
  // the chosen photo may no longer be shown publicly (no consent: media `usable`
  // false, from v_media_public_usable), "Change the picture" (Upload, the six newest
  // usable pictures, See all pictures, and "Use the original illustration" for a block
  // with a registry default, else "Remove picture"; then "Undo this unpublished change"
  // while there is one, DECISIONS §163), the description for screen readers and "This picture is
  // decorative". The description is what §8.7 checks at Publish: a picture with
  // neither a description nor the decorative tick is a problem that blocks publishing,
  // and the "need" line says so here first. Saved fields: mediaId, altText,
  // decorative, focalX, focalY (content_versions; the server checks the picture is an
  // image in the library: approvals-website.js checkImage).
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
    // A list item's starting portrait (a founder's) is "the original picture"; a fixed
    // place's registry drawing is "the original illustration" (DECISIONS §163).
    const original = this.block.defaultImage?.committed ? 'the original picture' : 'the original illustration';
    const caption = img.isIllustration ? (img.isCommitted ? 'The original picture' : 'The original illustration') : img.src ? 'The picture on the page now' : 'Nothing is shown here yet';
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
    // The registry's own illustrations carry their description in code, so only an
    // uploaded picture needs one typed here.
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
    // Use a library picture here (from the recent row, the picker or a fresh upload):
    // save at once rather than after the typing pause, then redraw with the new picture
    // and its framing control. The picture's own library description fills an empty
    // description box (the server does the same when none is sent).
    const choose = async (media) => {
      if (!media) return;
      // A new picture starts from the usual framing: a point chosen for another photo
      // rarely fits it (DECISIONS §62). The picture already here (the pressed
      // thumbnail, or "Use this picture" with the picker unchanged) keeps its framing:
      // saving the same value makes no new version.
      const same = media.id === this.value.mediaId;
      const patch = same ? { mediaId: media.id } : { mediaId: media.id, focalX: null, focalY: null };
      if (!alt.value.trim() && media.altText) patch.altText = media.altText;
      this.pending = { ...(this.pending ?? {}), ...patch };
      // Refused (someone else changed this part, or the connection dropped): the status
      // keeps saying why, with "Load their version"; the picture on the page stays.
      if (!(await this.flush())) return;
      showNewPicture('Picture changed');
    };
    // Where "no picture" is not a choice, the panel says how to take one out instead.
    const removeNote = v.mediaId && this.block.defaultImage
      ? h('p', { class: 'field__help', text: `This place always shows a picture. To take yours out, use ${original}.` })
      : v.mediaId && this.block.required
        ? h('p', { class: 'field__help', text: 'This place needs a picture, so it can’t be left empty. Upload or choose another to replace this one.' })
        : null;
    let tools = null;
    if (!this.readOnly) {
      // Upload a picture: the file is shrunk, stripped of camera data (GPS included)
      // and sent to the media library by resize.js (POST /api/admin/media, which
      // creates a media row), then chosen here. The description typed so far goes with
      // it, so the library copy has one too. `accept` only filters the file dialog, so
      // a file picked with "All files" is checked here (kindOf) before anything is
      // sent: uploadToLibrary also takes PDFs, which would land in the library as
      // documents.
      const file = h('input', { type: 'file', id: `${id}-file`, accept: 'image/jpeg,image/png,image/webp', class: 'visually-hidden' });
      file.addEventListener('change', async () => {
        const f = file.files?.[0];
        if (!f) return;
        if (kindOf(f) !== 'image') {
          this.setStatus('Choose a JPEG, PNG or WebP picture.', 'error');
          file.value = '';
          return;
        }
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
      // The six newest pictures the website may use (only consented, usable ones:
      // media-picker.js recentPictures), as buttons; the one in use is aria-pressed.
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
        // The visible "button" is the file input's <label> (a styled file input cannot
        // be made to look like the other buttons); Enter and Space open the file dialog
        // as a real button would. The hidden input stays focusable too, and its focus
        // ring is drawn on this label (editor.css).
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
          // Back to the place's own picture: mediaId null (the page then draws the
          // registry's illustration, or a list item's starting picture, cms.js R57) with
          // its description and the usual framing.
          this.block.defaultImage && v.mediaId
            ? h('button', {
                type: 'button',
                class: 'button button--link',
                text: `Use ${original}`,
                onclick: async () => {
                  this.pending = { ...(this.pending ?? {}), mediaId: null, altText: this.block.defaultImage.alt || null, focalX: null, focalY: null };
                  if (await this.flush()) showNewPicture(`Back to ${original}`);
                },
              })
            : null,
          // Remove picture (DECISIONS §163, Julian: "you can't take out a picture once
          // you put one in"): mediaId null in the draft, with its description and
          // framing, so Publish shows no picture here. Only where "no picture" is a
          // real choice: a place with its own illustration goes back to it (the button
          // above), and a place that needs a picture says so instead (removeNote).
          v.mediaId && !this.block.defaultImage && !this.block.required
            ? h('button', {
                type: 'button',
                class: 'button button--link',
                'data-image-remove': '',
                text: 'Remove picture',
                onclick: async () => {
                  this.pending = { ...(this.pending ?? {}), mediaId: null, altText: null, decorative: false, focalX: null, focalY: null };
                  if (await this.flush()) showNewPicture('Picture removed');
                },
              })
            : null,
        ),
        removeNote,
        this.imageUndoRow(),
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
   * "Undo this unpublished change" beside the picture (DECISIONS §163, Julian: "that
   * picture is stuck there until I publish the change"): the same discard as "Undo my
   * changes" under More (this.discard: a confirmation, then POST …/blocks/:key/discard),
   * shown where the picture is changed, so a picture put in by mistake can go back to
   * what the website shows now (another picture, or none) without publishing anything.
   * Visible only while this part has an unpublished change; refreshMeta keeps it in step
   * after a framing or description save.
   */
  imageUndoRow() {
    this.imageUndoEl = h(
      'div',
      { class: 'editor-image__undo', hidden: !this.block.hasDraft },
      h('button', { type: 'button', class: 'button button--small', 'data-image-undo': '', text: 'Undo this unpublished change', onclick: () => this.discard() }),
      h('p', { class: 'field__help', text: 'Puts back what the website shows now: the published picture, or no picture if it has none.' }),
    );
    return this.imageUndoEl;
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
    // What "the usual framing" means here: the picture's own framing (media.focal_*)
    // when it has one, else the point the page itself uses for this place, measured in
    // the framed page (editor-overlay.js usualFocal), else the centre.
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
//
// A website list (partners, board members, people to contact…: LISTS in
// src/content/registry.js) is rows of content_list_items, each with its own content
// blocks for its fields (keys "<list key>.<item id>.<field>"). Item states: 'draft' (added, never
// published: not on the website), 'published', 'removed' (kept for "Put back").
// Staging (§78): a new item shows only after Publish; removing a live item sets
// pending_remove and a new order of live items is held in pending_sort_order, both
// applied by the next Publish. A never-published item is removed at once.
// Every action calls /api/admin/content-lists/:key… (website.edit) and the answer is
// the whole list again, which is redrawn. The framed page is reloaded afterwards
// (opts.onChange), because adding, removing or moving changes the page's structure.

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

  // GET /api/admin/content-lists/:key: the list with its items (and each item's field
  // blocks) and the removed items for "Put back"; then redraw and focus `focus` (a
  // selector), so keyboard users stay where they were.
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

  // An item's name in the list: its first text field (a partner's name, a person's
  // name), else "Untitled item".
  titleOf(item) {
    const first = this.list.fields.find((f) => f.type === 'text');
    return (first && item.fields[first.name]?.current?.textValue) || 'Untitled item';
  }

  // Lists are staged (DECISIONS "Website editor"): a new order or a removal of an item
  // on the website waits for Publish like any change, so anyone who edits may move items.

  /**
   * Would this order change what visitors see? (Only published items are shown.)
   * Compares the order of the published items alone, before and after; moving a draft
   * item around them changes nothing public. Decides whether the toast adds "It goes
   * live when you publish".
   */
  changesWebsite(ids) {
    const live = new Set(this.list.items.filter((i) => i.status === 'published').map((i) => i.id));
    const before = this.list.items.map((i) => i.id).filter((id) => live.has(id));
    return before.join() !== ids.filter((id) => live.has(id)).join();
  }

  // Draw the list: its title, where it is, the "New order, not published yet" notice
  // (orderPending, with "Put the old order back"), one row per item, Add an item
  // (disabled once maxItems is reached; the server refuses more too), "Undo the new
  // order" and the removed items. Every redraw builds new BlockEditors for open items
  // from this.list, so callers flush waiting saves first where they can.
  render(focus) {
    const l = this.list;
    const level = this.opts.headingLevel ?? 2;
    const full = l.maxItems && l.items.length >= l.maxItems;
    this.itemsEl = h('ol', { class: 'list-editor__items' });
    // While a row is dragged, the whole list (gaps and the dragged row itself included)
    // accepts the drop, so a drop anywhere on it ends with dropEffect 'move'; only a
    // cancelled drag (Escape, a drop outside the list) ends with 'none' (wireDrag).
    const asDropTarget = (e) => {
      if (this.dragging) e.preventDefault();
    };
    this.itemsEl.addEventListener('dragover', asDropTarget);
    this.itemsEl.addEventListener('drop', asDropTarget);
    l.items.forEach((item, i) => this.itemsEl.append(this.itemRow(item, i)));
    const ids = l.items.map((i) => i.id);
    // "Undo the new order" only while the remembered order is a real change and still
    // names exactly the same items (an add or a removal since makes it meaningless).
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

  // One item: the drag handle, its title, badges ("New, not published", "Will be
  // removed when you publish"), Edit / Close (a disclosure for its fields), Move up,
  // Move down and Remove (or Keep it). Every button's visible word is followed by the
  // item's title in a visually hidden span, so "Move up: Solomon Water" is unambiguous
  // to screen readers. An open item gets one BlockEditor per field.
  itemRow(item, index) {
    const l = this.list;
    const fieldsId = uid('item-fields');
    const isOpen = this.open.has(item.id);
    const fields = h('div', { class: 'list-editor__fields', id: fieldsId, hidden: !isOpen });
    const li = h('li', { class: 'list-editor__item', 'data-item-id': item.id });
    const title = this.titleOf(item);
    const editBtn = h('button', { type: 'button', class: 'button', 'aria-expanded': String(isOpen), 'aria-controls': fieldsId, 'data-item-edit': item.id }, isOpen ? 'Close' : this.readOnly ? 'Details' : 'Edit', h('span', { class: 'visually-hidden', text: `: ${title}` }));
    // Opening or closing an item redraws the whole list from this.list, so what was
    // typed is saved first: each field's onSaved below keeps this.list up to date, and
    // the redrawn fields start from the saved text and its updatedAt.
    editBtn.addEventListener('click', async () => {
      const open = editBtn.getAttribute('aria-expanded') !== 'true';
      if (!(await settleEditors())) return;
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
          // Left from per-field Publish, which is gone (DECISIONS §78): BlockEditor never
          // calls onPublished now, so this never runs. Publishing happens from the
          // toolbar, and the list is redrawn by WebsiteEditor.afterPublish (reopen).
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
  // HTML drag and drop: while dragging, dragover moves the dragged row before or after
  // the row under the pointer (top or bottom half), so the list shows the new order
  // live; dragend saves it if it differs. dragend also fires when the drag is cancelled
  // (Escape, a drop outside the list: dropEffect 'none'); the saved order is then drawn
  // again instead. The handle is aria-hidden: the Move buttons are the accessible way
  // (WCAG 2.5.7).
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
    handle?.addEventListener('dragend', (e) => {
      if (!this.dragging) return;
      this.dragging.classList.remove('is-dragging');
      this.dragging = null;
      if (e.dataTransfer?.dropEffect === 'none') {
        this.render();
        return;
      }
      const ids = [...this.itemsEl.children].map((c) => Number(c.dataset.itemId));
      const before = this.list.items.map((i) => i.id);
      if (ids.join() !== before.join()) this.saveOrder(ids, li.dataset.itemId);
    });
  }

  // POST …/items/reorder {itemIds} (website.edit). When the order of the live items
  // changes, the server keeps the whole new order in pending_sort_order until Publish;
  // when only draft items moved, it saves sort_order at once. On success the
  // list is redrawn, the move is announced in the polite status ("Moved X to position
  // 2 of 5") and the earlier order is remembered for "Undo the new order" (the order
  // has no versions of its own). On failure the list is loaded again from the server.
  async saveOrder(ids, movedId, focus, { undo = false } = {}) {
    // A redraw would show fields from before a save still waiting to be sent. If the
    // person keeps a failed save instead, nothing moves (a dragged row goes back).
    if (!(await settleEditors())) {
      this.render(focus);
      return;
    }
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

  // "Undo the new order": save the remembered order back (one step only).
  undoMove() {
    if (this.undoOrder) this.saveOrder(this.undoOrder, null, '.editor-block__title', { undo: true });
  }

  // Move up (delta -1) or Move down (+1): swap with the neighbour and save.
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

  // Add an item: POST …/items (website.edit) creates a draft item at the end with
  // empty fields (status 'draft', so not on the website yet), opens it and puts focus
  // in its first box.
  async add() {
    if (!(await settleEditors())) return;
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

  // Remove, after a confirmation that says what happens: DELETE …/items/:id. A draft
  // item leaves at once (status 'removed', in "Removed items"); a live one is marked
  // pending_remove and stays on the website until the next Publish.
  async remove(item, title) {
    const ok = await confirmAction({
      title: 'Remove this item?',
      message: item.isDraft
        ? `Remove “${title}” from the list? It was never published. You can put it back later.`
        : `Remove “${title}” from the list? It leaves the website when you publish. Until then you can keep it.`,
      confirmLabel: 'Remove',
    });
    if (!ok) return;
    if (!(await settleEditors())) return;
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

  // "Keep it": clear pending_remove on a live item marked for removal
  // (POST …/items/:id/keep). Like add and remove, it saves what is waiting first, so
  // the list the server answers (and the redraw) has the typed words.
  async keep(item, title) {
    if (!(await settleEditors())) return;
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

  // "Put the old order back": drop pending_sort_order on every item
  // (POST …/order/discard), so the live order stands. What is waiting is saved first,
  // as before every redraw.
  async discardOrder() {
    if (!(await settleEditors())) return;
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

  // "Removed items (n)": a disclosure listing items removed earlier, each with Put back
  // (POST …/items/:id/restore), which brings it back as a draft to publish again.
  // Editors only.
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
                if (!(await settleEditors())) return;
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

// Data: GET /api/admin/content/section?page=&section= (website.view) answers the
// section's blocks in registry order and alsoOn (the page-list views that show this
// registry page, for "Also on: …").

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

  // Fetch the section, then draw one part (loadOne) or the whole section. In a whole
  // section, blocks that the framed page holds but does not draw (screen-reader-only
  // words, a message shown after a form is sent) go under "Not shown on the page";
  // blocks the page does not hold at all also go there. Without an overlay (a words
  // view) everything is "shown". Focus goes to the clicked field's first control, else
  // to the panel title, without scrolling the page; the panel itself is scrolled.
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
    // Accountability's "Reports and documents" section also gets the documents summary
    // (editor-documents.js): documents are records, edited on their own screen.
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
    // Keys are escaped for the selector (CSS.escape): they contain dots.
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

  /**
   * One part: the clicked block (or Accountability's documents), then the others folded.
   * The panel title is the block's own label and the BlockEditor draws no second
   * heading (titleId). "Other parts of …" lists the section's other blocks as buttons
   * (onOpenKey), with "Unpublished" and "not shown on the page" notes. A key that is no
   * longer in the section (the registry changed since the page loaded) says so.
   */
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

// The heading of a data-driven part's panel, by the area the server says it comes from.
const SOURCE_FROM = { projects: 'From projects', board: 'From the University board', data: 'From Data', website: 'From the website' };
// 64rem is the three-column breakpoint of editor.css (.web-editor).
const NARROW = window.matchMedia('(max-width: 63.99rem)');
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)');

/**
 * The whole screen: the page list, the toolbar, the framed page and the panel.
 * Built once on load from [data-site-editor]. It owns the overlay (rebuilt on every
 * frame load), what the panel shows (this.current, so it can be reopened after a
 * publish) and the unpublished count. Draft mode frames the page with drafts and
 * editing markers (DATA.frameSrc); Live mode frames the public address itself, as
 * visitors see it, with no overlay and nothing to click.
 */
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
    // Any saved change anywhere on the screen: count the unpublished changes again,
    // once a burst of saves has settled.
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
      // A module script runs after parsing, so the frame may already have loaded
      // before the listener above existed: attach now in that case (an about:blank
      // frame is complete too, but has an empty body).
      if (this.frame.contentDocument?.readyState === 'complete' && this.frame.contentDocument.body?.childElementCount) this.onFrameLoad();
      this.fit();
    } else {
      this.renderWords();
      this.count();
    }
  }

  /**
   * What Publish (and the count) covers: this view's pages, plus what its page shows.
   * The registry pages of the view, plus every block key and list drawn in the framed
   * page, so the header and footer drafts seen on About are published with About. The
   * caps match the API's limits (targetSchema).
   */
  target() {
    const keys = (this.overlay?.keys() ?? []).slice(0, 500);
    const lists = (this.overlay?.lists() ?? []).slice(0, 30);
    return { pages: this.view.registryPages.slice(0, 12), ...(keys.length ? { keys } : {}), ...(lists.length ? { lists } : {}) };
  }

  // The "N unpublished changes" pill: a dry-run publish of target(). Also marks the
  // Publish button aria-disabled when there is nothing to publish (it stays focusable
  // and says why when pressed). Requests are not ordered: a slow earlier count can
  // finish after a newer one and show its number until the next change.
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
      else {
        // Unknown, not "nothing": Publish then lets publishFlow's own dry run answer.
        this.changes = null;
        this.pill.textContent = 'Couldn’t count the changes';
      }
    }
  }

  // Toolbar Publish (and Preview's Publish): save what is waiting, count again, then
  // the summary and publish (publishFlow). Only a count of 0 says "up to date"; when
  // the count failed (this.changes null), publishFlow's own dry run toasts the real
  // error or "Nothing to publish".
  async publish() {
    await flushEditors();
    await this.count();
    if (this.changes === 0) {
      toast('Nothing to publish: this page is up to date.', { type: 'info' });
      return;
    }
    publishFlow(this.target(), { onShow: (k) => this.showKey(k), onDone: () => this.afterPublish() });
  }

  // After a publish: the page again (now without Draft badges), the same panel again
  // (its blocks have no drafts now) and the count ("Up to date").
  async afterPublish() {
    this.reloadFrame();
    await this.reopen();
    this.count();
  }

  // ----- the frame

  // Size the frame to its stage (a ResizeObserver calls this). The frame is laid out at
  // a computer width (at least 900 px) and scaled down with a CSS transform, so the
  // page in the middle column looks as it does on a laptop; the height is divided by
  // the scale so the scaled frame still fills the stage. Set through the CSSOM (CSP).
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

  // Reload the framed page (after a list change, a publish, a documents change, a new
  // impact figure), keeping its scroll position; onFrameLoad builds a new overlay.
  reloadFrame() {
    if (!this.frame) return;
    this.restoreScroll = this.frame.contentWindow?.scrollY ?? 0;
    this.attachedTo = null;
    this.frame.contentWindow?.location.reload();
  }

  // The Draft / Live toggle (aria-pressed buttons). Live shows the public page itself,
  // so the editor can compare; the panel then only says so. The green ring round the
  // canvas (.web-editor.is-live) marks Live mode.
  async setMode(mode) {
    if (mode === this.mode || !['draft', 'live'].includes(mode)) return;
    if (!(await settleEditors())) return;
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

  // Each time the frame loads a page: attach the overlay once per document (the guard
  // stops a second attach when both the load event and the constructor's check fire),
  // tell the picture panels how to measure the usual framing, restore the scroll after
  // a reload and count. Live mode attaches nothing. contentDocument is only readable
  // because the framed page is on the same origin as the admin.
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

  // A click on a link in the framed page (links never open while editing): when it
  // points at another page in the page list, go and edit that page instead (after
  // saving, or asking when a save failed); otherwise say why nothing happened.
  blockedLink(href) {
    const path = String(href ?? '').split(/[?#]/)[0] || '/';
    const view = DATA.views.find((v) => v.path === path && v.kind === 'page');
    if (view && view.id !== this.view.id) {
      settleEditors().then((go) => go && window.location.assign(`/admin/website?page=${enc(view.id)}`));
    } else {
      toast('Links don’t open while you edit. Choose another page from the list on the left.', { type: 'info' });
    }
  }

  // ----- the panel

  // The panel with nothing chosen (as index.ejs first draws it).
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

  // Callbacks handed to every editor (arrow functions, so `this` is the screen): show a
  // value being typed in the framed page, and mark a saved block's Draft badge there.
  previewInFrame = (key, v) => {
    if (v) this.overlay?.preview(key, v);
  };

  savedInFrame = (block) => {
    this.overlay?.markDraft(block.key, block.hasDraft);
  };

  // The overlay's onSelect: a part was clicked or opened with Enter. Saves what is
  // waiting in the old panel (asking first when a save failed; cancelled, the old panel
  // stays), then opens the right kind of panel for the part id ("list:<key>",
  // "documents", "source:<type>:<id>" or a block's part).
  async select({ part, key, source, section }) {
    if (!(await settleEditors())) return;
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
        if (!(await settleEditors())) return;
        this.showKey(k);
      },
      onOpenDocuments: async () => {
        if (!(await settleEditors())) return;
        this.overlay?.selectPart(DOCUMENTS_PART);
        this.showPart(DOCUMENTS_SECTION, null, { documents: true });
      },
    });
    await editor.load();
  }

  // A whole registry section in the panel (from "Everything on this page" and the
  // words views).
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

  // A website list in the panel (ListEditor).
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

  // A part worked out from data ("source:<type>:<id>", e.g. a project card or an
  // impact number): it can't be typed in here. GET /api/admin/content/sources/:type/:id
  // says where it comes from and, when the person may open it, a link to the screen
  // that changes it (the server decides what may be named: board records need
  // board.view, Projects records projects.view). The three impact figures have their
  // own panel (showKeyFigure).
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

  // GET /admin/website/key-figures gives the slots, the indicators, the areas of work
  // and canManage. An admin gets a small form (metric, area) posted back to the same
  // address; the change is live at once (no draft) and the framed page reloads when it
  // changed. Indicators not yet public are listed but disabled, except the one in use.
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

  // Draw the panel again as it was (after a publish), from this.current.
  async reopen() {
    const c = this.current;
    if (!c) return;
    if (c.kind === 'part') await this.showPart(c.where, c.key, { documents: c.documents });
    else if (c.kind === 'section') await this.showSection(c.page, c.section, c.clickedKey);
    else if (c.kind === 'list') this.showList(c.listKey);
  }

  // The foot of every panel: "Everything on this page", and on narrow screens (where
  // the panel is under the page) "Back to the page".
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
  // One GET /api/admin/content?page=<registry page> per page of the view, in parallel:
  // each answers the page's blocks and lists. Header & footer is the registry page
  // "Everywhere".
  async pagesContent() {
    const pages = this.view.kind === 'chrome' ? ['Everywhere'] : this.view.registryPages;
    const all = await Promise.all(pages.map((p) => adminFetch(`${API}?page=${enc(p)}`).then((d) => ({ page: p, ...d }))));
    return all;
  }

  // "Everything on this page": every section and list of the view's pages, including
  // words that are never drawn (the keyboard and screen-reader way to reach them).
  async showEverything() {
    if (this.mode === 'live') await this.setMode('draft');
    if (!(await settleEditors())) return;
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

  // One page's group: its sections (in the order the API gives the blocks) with
  // "Unpublished" and "Needs SRCA content" badges, then its lists with item counts.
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

// The view's own name for its first registry page (and for Everywhere); other pages
// of the view keep their registry name.
function groupHeading(page, view) {
  return h('h3', { text: page === view.registryPages[0] || page === 'Everywhere' ? view.label : page });
}

// ---------------------------------------------------------------------------------

// Start: only on the Website screen, and only when the route gave the page list.
const root = document.querySelector('[data-site-editor]');
if (root && DATA.views) new WebsiteEditor(root);
