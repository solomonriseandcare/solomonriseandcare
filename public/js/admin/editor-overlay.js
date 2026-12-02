// The visual editor's overlay (§8.3): attached by editor.js to the page in the editor's
// iframe (/{path}?edit=1). Every element with data-cms-key or data-cms-source gets a
// dashed outline and its plain-language label on hover or keyboard focus; choosing one
// tells the editor, which opens the side panel. Live previews and "Draft" markers are
// written back into the page from here.
//
// It runs in the admin page and reaches into the same-origin iframe, rather than being
// a script the public layout loads: the page under edit stays exactly what visitors
// get (plus the CMS's edit-mode markers), and no editor code is ever sent to them. The
// only thing added to the framed document is editor.css, a same-origin stylesheet the
// page's CSP allows. Nodes belong to the iframe's realm, so checks use nodeType and
// closest() instead of instanceof.

const EDITABLE = '[data-cms-key], [data-cms-source]';
const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]';
const RIBBON_TEXT = 'Draft: this preview shows changes that are not published yet';

/**
 * @param {HTMLIFrameElement} frame
 * @param {{
 *   cssHref: string,
 *   labelFor: (info: {key: string|null, source: string|null, el: Element}) => string,
 *   onSelect: (info: {key: string|null, source: string|null, el: Element}) => void,
 *   onBlockedLink?: (href: string) => void,
 *   onEscape?: () => void,
 * }} opts
 */
export function attachOverlay(frame, { cssHref, labelFor, onSelect, onBlockedLink, onEscape }) {
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc?.body || !win) return null;
  const esc = (s) => (win.CSS?.escape ? win.CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));

  if (!doc.getElementById('srca-editor-css')) {
    const link = doc.createElement('link');
    link.id = 'srca-editor-css';
    link.rel = 'stylesheet';
    link.href = cssHref;
    doc.head.append(link);
  }
  doc.documentElement.classList.add('cms-editing');

  // Text spans and images are not focusable; in the editor they must be, so a keyboard
  // user can reach every editable thing with Tab and choose it with Enter (§16).
  for (const el of doc.querySelectorAll(EDITABLE)) {
    if (!el.matches(FOCUSABLE)) el.tabIndex = 0;
  }

  const tag = doc.createElement('div');
  tag.className = 'cms-overlay-label';
  tag.setAttribute('aria-hidden', 'true');
  tag.hidden = true;
  doc.body.append(tag);

  let hovered = null;
  let selected = null;

  const infoOf = (el) => ({ key: el.getAttribute('data-cms-key'), source: el.getAttribute('data-cms-source'), el });

  function placeTag(el) {
    const r = el.getBoundingClientRect();
    tag.textContent = labelFor(infoOf(el));
    tag.hidden = false;
    const top = r.top + win.scrollY - tag.offsetHeight - 4;
    const left = Math.min(r.left + win.scrollX, win.scrollX + doc.documentElement.clientWidth - tag.offsetWidth - 4);
    tag.style.top = `${Math.max(win.scrollY, top)}px`;
    tag.style.left = `${Math.max(win.scrollX, left)}px`;
  }

  function setHover(el) {
    if (hovered === el) return;
    hovered?.classList.remove('cms-hover');
    hovered = el;
    if (el) {
      el.classList.add('cms-hover');
      placeTag(el);
    } else {
      tag.hidden = true;
    }
  }

  function select(el) {
    selected?.classList.remove('cms-selected');
    selected = el;
    el.classList.add('cms-selected');
    onSelect(infoOf(el));
  }

  const editableFrom = (node) => (node?.nodeType === 1 ? node.closest(EDITABLE) : node?.parentElement?.closest(EDITABLE)) ?? null;

  doc.addEventListener('mouseover', (e) => setHover(editableFrom(e.target)));
  doc.addEventListener('mouseleave', () => setHover(null));
  doc.addEventListener('focusin', (e) => setHover(e.target.nodeType === 1 && e.target.matches(EDITABLE) ? e.target : null));
  win.addEventListener('scroll', () => hovered && placeTag(hovered), { passive: true });

  // Capture phase, ahead of the page's own scripts: while editing, a click chooses
  // what to edit and never follows a link or sends a form.
  doc.addEventListener(
    'click',
    (e) => {
      const el = editableFrom(e.target);
      if (el) {
        e.preventDefault();
        e.stopPropagation();
        select(el);
        return;
      }
      const link = e.target.nodeType === 1 ? e.target.closest('a[href]') : null;
      if (link) {
        e.preventDefault();
        e.stopPropagation();
        onBlockedLink?.(link.getAttribute('href'));
        return;
      }
      // Menu toggles (type="button") keep working so dropdown labels can be reached.
      const submit = e.target.nodeType === 1 ? e.target.closest('button[type="submit"], button:not([type]), input[type="submit"]') : null;
      if (submit?.form) e.preventDefault();
    },
    true,
  );
  doc.addEventListener('submit', (e) => e.preventDefault(), true);
  doc.addEventListener(
    'keydown',
    (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.nodeType === 1 && e.target.matches(EDITABLE)) {
        e.preventDefault();
        e.stopPropagation();
        select(e.target);
      } else if (e.key === 'Escape') {
        onEscape?.();
      }
    },
    true,
  );

  const elementsFor = (key) => [...doc.querySelectorAll(`[data-cms-key="${esc(key)}"]`)];
  const badgesOf = (el) => [...el.children].filter((c) => c.classList.contains('cms-badge'));
  // The words an empty image slot showed ("No image yet"), to put back if the picture
  // is taken away again before the page reloads.
  const emptySlotText = new WeakMap();

  /**
   * An image block with no picture yet is an edit-mode stand-in (cms.img's
   * .cms-empty-image span), not an <img>. The chosen picture is drawn inside it rather
   * than swapped in, so the element the editor selected, its Tab stop, its data-cms-*
   * markers and its Draft badge all stay as they are.
   */
  function previewInEmptySlot(el, v, badges) {
    if (!emptySlotText.has(el)) {
      emptySlotText.set(el, [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join('').trim());
    }
    if (!v.imageSrc) {
      el.classList.remove('cms-empty-image--filled');
      el.replaceChildren(doc.createTextNode(emptySlotText.get(el)), ...badges);
      return;
    }
    const img = el.querySelector('img.cms-image-preview') ?? doc.createElement('img');
    img.className = 'cms-image-preview';
    img.src = v.imageSrc;
    img.alt = v.alt ?? '';
    el.classList.add('cms-empty-image--filled');
    el.replaceChildren(img, ...badges);
  }

  function ensureRibbon() {
    if (doc.querySelector('.draft-ribbon')) return;
    const p = doc.createElement('p');
    p.className = 'draft-ribbon';
    p.setAttribute('role', 'status');
    p.textContent = RIBBON_TEXT;
    doc.body.append(p);
  }

  return {
    /** Distinct keys on the page, in page order. */
    keys() {
      return [...new Set([...doc.querySelectorAll('[data-cms-key]')].map((el) => el.getAttribute('data-cms-key')))];
    },

    /** Keys the page shows as drafts. */
    draftKeys() {
      return [...new Set([...doc.querySelectorAll('[data-cms-key][data-cms-draft]')].map((el) => el.getAttribute('data-cms-key')))];
    },

    /**
     * Show a value in the page while it is being typed (§8.3 "live preview").
     * @param {string} key
     * @param {{type: string, text?: string, fragmentFrom?: (doc: Document) => DocumentFragment,
     *   imageSrc?: string|null, alt?: string}} v
     */
    preview(key, v) {
      for (const el of elementsFor(key)) {
        const badges = badgesOf(el);
        if (v.type === 'image') {
          if (el.classList.contains('cms-empty-image')) {
            previewInEmptySlot(el, v, badges);
          } else if (el.tagName === 'IMG' && v.imageSrc) {
            el.removeAttribute('srcset');
            if (el.getAttribute('src') !== v.imageSrc && !el.src.endsWith(v.imageSrc)) el.src = v.imageSrc;
            el.alt = v.alt ?? '';
            // Framing (DECISIONS §62), shown in the page's own frame as it is adjusted.
            // The saved framing is a class with an !important rule (site.css), so the
            // preview is set the same way through the CSSOM, which the CSP allows.
            if (v.focal) el.style.setProperty('object-position', `${v.focal.x}% ${v.focal.y}%`, 'important');
            else {
              el.style.removeProperty('object-position');
              for (const c of [...el.classList]) if (c === 'cms-framed' || /^cms-f[xy]-\d+$/.test(c)) el.classList.remove(c);
            }
          }
        } else if (v.type === 'rich_text' && v.fragmentFrom) {
          el.replaceChildren(v.fragmentFrom(doc), ...badges);
        } else {
          el.replaceChildren(doc.createTextNode(v.text ?? ''), ...badges);
        }
      }
    },

    /** Mark a key as a saved draft ("Draft" badge and the ribbon, §8.3), or not. */
    markDraft(key, isDraft) {
      for (const el of elementsFor(key)) {
        el.toggleAttribute('data-cms-draft', isDraft);
        const badge = badgesOf(el).find((b) => b.classList.contains('cms-badge--draft'));
        if (isDraft && !badge && el.tagName !== 'IMG') {
          const b = doc.createElement('span');
          b.className = 'cms-badge cms-badge--draft';
          b.textContent = 'Draft';
          el.append(b);
        } else if (!isDraft) {
          badge?.remove();
        }
      }
      if (isDraft) ensureRibbon();
    },

    /** Select (and scroll to) the first element of a key, as if it had been clicked. */
    focusKey(key) {
      const el = elementsFor(key)[0];
      if (!el) return false;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      selected?.classList.remove('cms-selected');
      selected = el;
      el.classList.add('cms-selected');
      return true;
    },

    clearSelection() {
      selected?.classList.remove('cms-selected');
      selected = null;
    },
  };
}
