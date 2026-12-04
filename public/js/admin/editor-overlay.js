// The Website editor's overlay (brief §2.4; DECISIONS "Website editor"; amendment I1):
// attached by editor.js to the page in the editor's frame (/{path}?edit=1). The page is
// edited in PARTS, never word by word (amendment I1, as admin-prototype.html draws
// it): one part = one block (a heading, a paragraph block, a picture, a button's
// words) or one list. The server marks every editable element with its part
// (data-cms-part, its name data-cms-part-label and, for a block, its registry section
// data-cms-part-section; cms.js, edit and preview only). Hovering or focusing a part
// outlines it with one box and its name; clicking it, or Enter, opens it in the side
// panel.
//
// Parts worked out from data (the map tour, project cards, figures: data-cms-source)
// carry a "From projects" badge and open a note saying where they are changed.
//
// It runs in the admin page and reaches into the same-origin iframe, so no editor code
// is ever sent to visitors; the only thing added to the framed document is editor.css,
// a same-origin stylesheet its CSP allows. Boxes are positioned through the CSSOM.
// Nodes belong to the iframe's realm, so checks use nodeType and closest().
//
// Called by editor.js WebsiteEditor.onFrameLoad on every load of the frame (Draft mode
// only), and again after each reload: a new document gets a new overlay; the old one
// goes with its document. Nothing here talks to the server: it reports clicks back
// (onSelect, onBlockedLink, onEscape) and draws what it is told (preview, markDraft).
//
// The markers it reads, written by the server (services/cms.js) only when the page is
// drawn in edit mode (?edit=1, website.edit) or preview mode (?preview=1, or ?edit=1
// for someone with website.view only; cmsMode), never for visitors:
//   data-cms-part           the part an element belongs to ("block:<key>", "list:<key>")
//   data-cms-part-label     its name for the outline's tag ("Edit: Our mission")
//   data-cms-part-section   its registry "<page>|<section>"
//   data-cms-key            the content block it shows (one element per place)
//   data-cms-source         "<type>:<id>" for something worked out from data
//   data-cms-draft          the block has an unpublished draft
//
// Accessibility: each part gets exactly one Tab stop (its first visible element),
// Enter or Space opens it, Escape clears the selection; the outline boxes and badges
// are in an aria-hidden layer, so screen readers hear the page itself. Elements hidden
// from assistive technology never take focus (axe aria-hidden-focus).

const EDITABLE = '[data-cms-part], [data-cms-source]';
// Elements that take focus by themselves: their tabindex is never touched, so the
// page's own links and buttons keep working as Tab stops.
const FOCUSABLE = 'a[href], button, input, select, textarea, summary, iframe, [contenteditable]';
// Accountability's documents (records, not CMS blocks) open the documents panel.
export const DOCUMENTS_PART = 'documents';
export const DOCUMENTS_SECTION = 'Accountability|Reports and documents';
// Header & footer blocks live on the registry page "Everywhere".
const CHROME_SECTION = 'Everywhere|';

/** Where a source type is changed, for its badge ("From projects"). */
export function fromLabel(type) {
  if (['open_problem', 'application', 'milestone'].includes(type)) return 'From the University board';
  if (['pillar', 'focus_area', 'province', 'inquiry_type', 'support_type', 'giving_range'].includes(type)) return 'From Data';
  if (type === 'document') return 'Accountability documents';
  return 'From projects';
}

/**
 * Attach the overlay to the page now in `frame`. Returns the overlay's methods (see the
 * object at the end), or null when the frame has no document yet. Side effects on the
 * framed document only: editor.css linked once, html.cms-editing (and
 * html.cms-chrome-only with `inert` on <main> for Header & footer), tabindex on part
 * elements, an aria-hidden layer of boxes and badges, and capture-phase listeners that
 * stop links and forms.
 * @param {HTMLIFrameElement} frame
 * @param {{
 *   cssHref: string,
 *   onSelect: (info: {part: string, label: string, key: string|null, source: string|null, section: string|null, el: Element}) => void,
 *   onBlockedLink?: (href: string) => void,
 *   onEscape?: () => void,
 *   chromeOnly?: boolean,
 * }} opts
 */
export function attachOverlay(frame, { cssHref, onSelect, onBlockedLink, onEscape, chromeOnly = false }) {
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc?.body || !win) return null;
  // Escape a value for an attribute selector (keys hold dots and colons).
  const esc = (s) => (win.CSS?.escape ? win.CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));

  if (!doc.getElementById('srca-editor-css')) {
    const link = doc.createElement('link');
    link.id = 'srca-editor-css';
    link.rel = 'stylesheet';
    link.href = cssHref;
    doc.head.append(link);
  }
  doc.documentElement.classList.add('cms-editing');
  doc.documentElement.classList.toggle('cms-chrome-only', chromeOnly);
  // Header & footer: the page between them is a dimmed stand-in, out of the Tab order
  // and the accessibility tree.
  doc.getElementById('main')?.toggleAttribute('inert', chromeOnly);

  /**
   * The part an element belongs to, and its name.
   * An element that is only data-driven (a source and no block key) is a "source:"
   * part, or the documents part for an Accountability document; an element with its
   * own block or list part is that part even when it sits inside a data-driven card.
   */
  function partInfo(el) {
    const source = el.getAttribute('data-cms-source');
    const key = el.getAttribute('data-cms-key');
    if (el.hasAttribute('data-cms-part') && !(source && !key)) {
      return {
        part: el.getAttribute('data-cms-part'),
        label: el.getAttribute('data-cms-part-label') || 'Part of the page',
        key,
        source: null,
        section: el.getAttribute('data-cms-part-section') || null,
      };
    }
    const [type] = String(source).split(':');
    if (type === 'document') return { part: DOCUMENTS_PART, label: 'Reports and documents', key: null, source, section: DOCUMENTS_SECTION };
    return { part: `source:${source}`, label: fromLabel(type), key: null, source, section: null };
  }
  // Header & footer: only the parts that are on every page.
  const usable = (info) => !chromeOnly || String(info.section ?? '').startsWith(CHROME_SECTION);

  // The innermost editable element wins (template words inside a project card stay
  // editable as page text; the card around them is "From projects").
  const editableFrom = (node) => {
    const start = node?.nodeType === 1 ? node : node?.parentElement;
    const el = start?.closest(EDITABLE) ?? null;
    if (!el) return null;
    return usable(partInfo(el)) ? el : null;
  };

  // Drawn on screen: not inside a screen-reader-only wrapper, at least 2×2 px, not
  // hidden by CSS. Decides the Tab stop, the outlines and "Not shown on the page".
  function visible(el) {
    if (el.closest('.sr-only, .visually-hidden')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const cs = win.getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }

  // Every element of a part, found again in the document each time (the page can
  // change under the overlay: previews replace children).
  function elementsOf(part) {
    if (part.startsWith('source:')) return [...doc.querySelectorAll(`[data-cms-source="${esc(part.slice(7))}"]`)];
    if (part === DOCUMENTS_PART) return [...doc.querySelectorAll('[data-cms-source^="document:"]')];
    return [...doc.querySelectorAll(`[data-cms-part="${esc(part)}"]`)];
  }

  // ---- parts and one Tab stop each
  // parts: part id → {part, label, key, source, section, els, first}, in page order
  // (querySelectorAll order). Elements of a part this view may not edit (the page
  // body in Header & footer) lose any tabindex of their own, so they are no Tab stop.
  const parts = new Map();
  for (const el of doc.querySelectorAll(EDITABLE)) {
    const info = partInfo(el);
    if (!usable(info)) {
      if (!el.matches(FOCUSABLE)) el.removeAttribute('tabindex');
      continue;
    }
    if (!parts.has(info.part)) parts.set(info.part, { ...info, els: [] });
    parts.get(info.part).els.push(el);
  }
  // Content hidden from screen readers (a decorative banner) can't take focus (axe
  // aria-hidden-focus); it stays clickable.
  const hiddenFromAT = (el) => Boolean(el.closest('[aria-hidden="true"]'));
  for (const p of parts.values()) {
    const first = p.els.find((el) => visible(el) && !hiddenFromAT(el)) ?? null;
    p.first = first;
    for (const el of p.els) {
      if (el === first) {
        if (!el.matches(FOCUSABLE)) el.tabIndex = 0;
      } else if (!el.matches(FOCUSABLE)) {
        el.tabIndex = -1;
      }
    }
  }

  // ---- boxes
  // One absolutely positioned layer at the top of <body>, above everything
  // (editor.css .cms-part-layer), holding two boxes (hover and selected) and the
  // "From projects" badges. pointer-events: none, so clicks reach the page.
  const layer = doc.createElement('div');
  layer.className = 'cms-part-layer';
  layer.setAttribute('aria-hidden', 'true');
  doc.body.append(layer);
  const makeBox = (cls) => {
    const box = doc.createElement('div');
    box.className = `cms-part-box ${cls}`;
    const tag = doc.createElement('span');
    tag.className = 'cms-part-box__tag';
    box.append(tag);
    box.hidden = true;
    layer.append(box);
    return box;
  };
  const hoverBox = makeBox('cms-part-box--hover');
  const selectedBox = makeBox('cms-part-box--selected');
  let hovered = null;
  let hoveredEl = null;
  let selected = null;
  let selectedEl = null;

  // A block shown in two places (the same words in the footer and on Contact) is
  // outlined where it is pointed at, not as one box over the whole page.
  const ownRect = (el) => {
    if (!el?.isConnected || !visible(el)) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top + win.scrollY, left: r.left + win.scrollX, width: r.width, height: r.height };
  };

  // The smallest rectangle round every visible element of a part, in document
  // coordinates (scroll added), or null when none is drawn.
  function unionRect(part) {
    let top = Infinity;
    let left = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const el of elementsOf(part)) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      top = Math.min(top, r.top);
      left = Math.min(left, r.left);
      right = Math.max(right, r.right);
      bottom = Math.max(bottom, r.bottom);
    }
    return top === Infinity ? null : { top: top + win.scrollY, left: left + win.scrollX, width: right - left, height: bottom - top };
  }

  // Put a box round a part, 6 px outside it, with its tag ("Edit: …", or the source's
  // name for a locked data-driven part, drawn dotted). Hidden when the part is absent.
  function place(box, part, el = null) {
    const p = part && parts.get(part);
    const r = p ? ((part.startsWith('block:') && ownRect(el)) || unionRect(part)) : null;
    if (!r) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.classList.toggle('cms-part-box--locked', Boolean(p.source));
    box.firstChild.textContent = p.source ? p.label : `Edit: ${p.label}`;
    box.style.top = `${r.top - 6}px`;
    box.style.left = `${r.left - 6}px`;
    box.style.width = `${r.width + 12}px`;
    box.style.height = `${r.height + 12}px`;
  }

  // "From projects" badges on the large blocks worked out from data.
  const badges = [];
  for (const p of parts.values()) {
    if (!p.source || p.part === DOCUMENTS_PART) continue;
    for (const el of p.els) {
      if (el.parentElement?.closest('[data-cms-source]')) continue;
      badges.push({ el, label: p.label });
    }
  }
  const badgeEls = badges.map(({ label }) => {
    const b = doc.createElement('span');
    b.className = 'cms-from-badge';
    b.textContent = label;
    layer.append(b);
    return b;
  });
  // Only on blocks big enough to carry one, and never two badges on top of each other
  // (a banner picture and the project name over it are both "From projects").
  function placeBadges() {
    const placed = [];
    // Never under the site's own top bar (Home's map tour starts behind it, so a badge
    // at the block's corner would cover "Menu").
    const barBottom = Math.max(0, doc.querySelector('[data-site-top]')?.getBoundingClientRect().bottom ?? 0);
    badges.forEach(({ el }, i) => {
      const b = badgeEls[i];
      const r = el.getBoundingClientRect();
      const blockTop = Math.max(r.top, barBottom);
      let show = r.width >= 160 && r.bottom - blockTop >= 80 && visible(el);
      if (show) {
        b.hidden = false;
        const top = blockTop + win.scrollY + 6;
        const left = r.right + win.scrollX - b.offsetWidth - 6;
        const box = { top, left, bottom: top + b.offsetHeight, right: left + b.offsetWidth };
        show = !placed.some((o) => box.left < o.right + 8 && box.right > o.left - 8 && box.top < o.bottom + 40 && box.bottom > o.top - 40);
        if (show) {
          placed.push(box);
          b.style.top = `${top}px`;
          b.style.left = `${left}px`;
        }
      }
      b.hidden = !show;
    });
  }

  // Redraw the boxes and badges at most once per frame (scroll, resize, late images,
  // previews): positions are in document coordinates, so a scroll only matters to the
  // badges kept clear of the sticky top bar.
  let raf = 0;
  const redraw = () => {
    if (raf) return;
    raf = win.requestAnimationFrame(() => {
      raf = 0;
      place(hoverBox, hovered, hoveredEl);
      place(selectedBox, selected, selectedEl);
      placeBadges();
    });
  };
  win.addEventListener('scroll', redraw, { passive: true });
  win.addEventListener('resize', redraw);
  win.addEventListener('load', redraw);
  redraw();

  function setHover(part, el = null) {
    if (hovered === part && hoveredEl === el) return;
    hovered = part;
    hoveredEl = el;
    place(hoverBox, part, el);
  }

  // Select a part (click or Enter) and tell editor.js which one.
  function choose(el) {
    const info = partInfo(el);
    selected = info.part;
    selectedEl = el;
    place(selectedBox, selected, el);
    onSelect({ ...info, el });
  }

  doc.addEventListener('mouseover', (e) => {
    const el = editableFrom(e.target);
    setHover(el ? partInfo(el).part : null, el);
  });
  doc.addEventListener('mouseleave', () => setHover(null));
  doc.addEventListener('focusin', (e) => {
    const el = e.target.nodeType === 1 && e.target.matches(EDITABLE) ? e.target : null;
    const ok = el && usable(partInfo(el));
    setHover(ok ? partInfo(el).part : null, ok ? el : null);
  });

  // Capture phase, ahead of the page's own scripts: while editing, a click chooses a
  // part and never follows a link or sends a form.
  doc.addEventListener(
    'click',
    (e) => {
      const el = editableFrom(e.target);
      if (el) {
        e.preventDefault();
        e.stopPropagation();
        choose(el);
        return;
      }
      const link = e.target.nodeType === 1 ? e.target.closest('a[href]') : null;
      if (link) {
        e.preventDefault();
        e.stopPropagation();
        onBlockedLink?.(link.getAttribute('href'));
        return;
      }
      const submit = e.target.nodeType === 1 ? e.target.closest('button[type="submit"], button:not([type]), input[type="submit"]') : null;
      if (submit?.form) e.preventDefault();
    },
    true,
  );
  doc.addEventListener('submit', (e) => e.preventDefault(), true);
  // Enter or Space on a part's Tab stop opens it (capture phase, so a part that is a
  // link does not follow it); Escape anywhere in the page clears the selection.
  doc.addEventListener(
    'keydown',
    (e) => {
      const el = e.target.nodeType === 1 && e.target.matches(EDITABLE) ? e.target : null;
      if ((e.key === 'Enter' || e.key === ' ') && el && usable(partInfo(el))) {
        e.preventDefault();
        e.stopPropagation();
        choose(el);
      } else if (e.key === 'Escape') {
        onEscape?.();
      }
    },
    true,
  );

  // Every place a block is drawn (the same words can be in the footer and on Contact).
  const elementsFor = (key) => [...doc.querySelectorAll(`[data-cms-key="${esc(key)}"]`)];
  // The server's badges inside an element ("Draft", "Needs SRCA content"): kept when a
  // preview replaces the element's words.
  const badgesOf = (el) => [...el.children].filter((c) => c.classList.contains('cms-badge'));
  // The "No image yet" words of an empty picture slot, remembered so they come back
  // when the chosen picture is taken away again.
  const emptySlotText = new WeakMap();

  // A picture chosen for a slot that had none (cms.js draws a placeholder there in edit
  // mode): shown inside the slot as an <img> until the page reloads with the real one.
  function previewInEmptySlot(el, v, kids) {
    if (!emptySlotText.has(el)) {
      emptySlotText.set(el, [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join('').trim());
    }
    if (!v.imageSrc) {
      el.classList.remove('cms-empty-image--filled');
      el.replaceChildren(doc.createTextNode(emptySlotText.get(el)), ...kids);
      return;
    }
    const img = el.querySelector('img.cms-image-preview') ?? doc.createElement('img');
    img.className = 'cms-image-preview';
    img.src = v.imageSrc;
    img.alt = v.alt ?? '';
    el.classList.add('cms-empty-image--filled');
    el.replaceChildren(img, ...kids);
  }

  return {
    /** Distinct keys of the parts that can be edited here (Header & footer: only theirs), in page order. */
    keys() {
      return [...new Set([...parts.values()].flatMap((p) => p.els.map((el) => el.getAttribute('data-cms-key')).filter(Boolean)))];
    },

    /** Keys the page shows as drafts. */
    draftKeys() {
      return [...new Set([...doc.querySelectorAll('[data-cms-key][data-cms-draft]')].map((el) => el.getAttribute('data-cms-key')))];
    },

    /** Lists shown on the page (their part ids without "list:"). */
    lists() {
      return [...parts.keys()].filter((p) => p.startsWith('list:')).map((p) => p.slice(5));
    },

    /** Parts in page order: {part, label, source, section, keys}. */
    parts() {
      return [...parts.values()].map((p) => ({ part: p.part, label: p.label, source: p.source, section: p.section, keys: [...new Set(p.els.map((e) => e.getAttribute('data-cms-key')).filter(Boolean))] }));
    },

    /** Is a key drawn visibly on the page (not only read out by screen readers)? */
    isShown(key) {
      return elementsFor(key).some(visible);
    },

    /** Is a key in the page at all (visible or not)? */
    has(key) {
      return elementsFor(key).length > 0;
    },

    /**
     * Show a value in the page while it is being typed (live preview).
     * @param {string} key
     * @param {{type: string, text?: string, fragmentFrom?: (doc: Document) => DocumentFragment,
     *   imageSrc?: string|null, alt?: string, focal?: {x: number, y: number}|null,
     *   usual?: {x: number, y: number}|null}} v
     */
    preview(key, v) {
      // Only the framed copy changes; nothing is saved here. Words are set as text
      // nodes; formatted text arrives already cleaned (editor.js cleanFragment).
      for (const el of elementsFor(key)) {
        const kids = badgesOf(el);
        if (v.type === 'image') {
          if (el.classList.contains('cms-empty-image')) {
            previewInEmptySlot(el, v, kids);
          } else if (el.tagName === 'IMG' && !v.imageSrc) {
            // The picture was taken out (editor.js Remove picture, DECISIONS §163): the
            // <img> stays, so the part keeps its place, outline and click, but shows
            // nothing until the page reloads with no picture (cms-image-removed below).
            el.removeAttribute('srcset');
            el.removeAttribute('src');
            el.alt = '';
            el.classList.add('cms-image-removed');
          } else if (el.tagName === 'IMG' && v.imageSrc) {
            el.classList.remove('cms-image-removed');
            // srcset would keep showing the old picture at some widths.
            el.removeAttribute('srcset');
            if (el.getAttribute('src') !== v.imageSrc && !el.src.endsWith(v.imageSrc)) el.src = v.imageSrc;
            el.alt = v.alt ?? '';
            // Framing (DECISIONS §62), shown as it is adjusted, set through the CSSOM.
            // With none of its own here, the picture's own framing (v.usual) applies,
            // else the placement's default.
            const point = v.focal ?? v.usual ?? null;
            if (point) el.style.setProperty('object-position', `${point.x}% ${point.y}%`, 'important');
            else el.style.removeProperty('object-position');
            // The server draws a saved framing as classes (cms-framed cms-fx-N
            // cms-fy-N, site.css). Back to the usual framing: drop them, so the
            // inline value or the placement default shows instead.
            if (!v.focal) for (const c of [...el.classList]) if (c === 'cms-framed' || /^cms-f[xy]-\d+$/.test(c)) el.classList.remove(c);
          }
        } else if (v.type === 'rich_text' && v.fragmentFrom) {
          el.replaceChildren(v.fragmentFrom(doc), ...kids);
        } else {
          el.replaceChildren(doc.createTextNode(v.text ?? ''), ...kids);
        }
      }
      redraw();
    },

    /**
     * Where this place puts a picture's point when neither the place nor the picture
     * has framing of its own (DECISIONS §62: a banner's hand-tuned default, else the
     * centre): a hidden copy of the picture without framing, with `src` (the picture's
     * own address decides some defaults), is measured beside it. Null if absent.
     * @param {string} key
     * @param {string} [src]
     * @returns {{x: number, y: number}|null}
     */
    usualFocal(key, src) {
      const el = elementsFor(key).find((e) => e.tagName === 'IMG');
      if (!el?.parentNode) return null;
      // A shallow clone keeps the placement's classes (which carry its default
      // object-position) but loses the framing classes, inline style and markers; it
      // is hidden, measured and removed in the same task, so it is never painted.
      const probe = el.cloneNode(false);
      for (const c of [...probe.classList]) if (c === 'cms-framed' || /^cms-f[xy]-\d+$/.test(c)) probe.classList.remove(c);
      for (const a of ['style', 'srcset', 'data-cms-key', 'data-cms-part', 'tabindex', 'id']) probe.removeAttribute(a);
      if (src) probe.setAttribute('src', src);
      probe.setAttribute('aria-hidden', 'true');
      probe.style.setProperty('visibility', 'hidden');
      probe.style.setProperty('position', 'absolute');
      el.after(probe);
      const pos = win.getComputedStyle(probe).objectPosition;
      probe.remove();
      const m = /^(-?[\d.]+)%\s+(-?[\d.]+)%$/.exec(String(pos).trim());
      return m ? { x: Math.round(Number(m[1])), y: Math.round(Number(m[2])) } : null;
    },

    /** Mark a key as a saved draft (its "Draft" badge), or not. The unpublished count
        outside the canvas says the page has drafts (R-4: no ribbon over the page). */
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
    },

    /**
     * Select (and scroll to) a part, as if it had been clicked; false when absent.
     * The box is placed again after 350 ms, once the smooth scroll has moved the page.
     * With reduced motion asked for the page jumps instead (an explicit behavior
     * overrides editor.css's scroll-behavior rule, so it is chosen here, as editor.js
     * does with REDUCED_MOTION).
     */
    selectPart(part) {
      const p = parts.get(part);
      if (!p) return false;
      const el = p.first ?? p.els[0];
      el.scrollIntoView({ block: 'center', behavior: win.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      selected = part;
      selectedEl = el;
      win.setTimeout(() => place(selectedBox, selected, selectedEl), 350);
      return true;
    },

    /** The part a key belongs to on this page, or null. */
    partOfKey(key) {
      const el = elementsFor(key)[0];
      return el ? partInfo(el).part : null;
    },

    /** The registry "<page>|<section>" of a block on this page, or null. */
    sectionOfKey(key) {
      const el = elementsFor(key)[0];
      return el ? partInfo(el).section : null;
    },

    /** Put keyboard focus back on a part's Tab stop (after Escape in the panel). Not called by editor.js at present. */
    focusPart(part) {
      const p = parts.get(part);
      (p?.first ?? p?.els[0])?.focus();
    },

    // Hide the selected box (Escape, or a part opened that is not on this page).
    clearSelection() {
      selected = null;
      selectedEl = null;
      place(selectedBox, null);
    },

    redraw,
  };
}
