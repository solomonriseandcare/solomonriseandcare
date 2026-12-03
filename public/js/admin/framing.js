// Picture framing (DECISIONS §62, PR #8; Julian 2026-12-02: "choose what part of the
// photo is shown on the website"): which part of a picture stays in view where a card
// or a banner crops it. One control, shared by every screen that offers it:
//   - the Website editor's picture panel (a website image's own framing for that one
//     place, content_versions.focal_*: a draft, live with Publish),
//   - a project's Website section (the cover's own framing, media.focal_*),
//   - Projects on the website (the picture each project's cards show, media.focal_*).
//
//   framingControl({src, x, y, usual, shapes, editable, onChange})
//       the whole control: the picture with the point kept in view (click or drag on
//       it with a mouse or pen, tap it on a touch screen; once selected, the arrow keys
//       move it, Shift + arrow further, Home centres it), Across and Down sliders,
//       Centre and "Use the usual framing" (both leave focus on the picture), where the
//       point is in words, and previews of how the picture is cropped in the shapes
//       that place uses. Returns {el, set(x, y), setSource(src, usual), setUsual(usual),
//       get(), focus()}. x/y are % from the left/top; null = the usual framing (`usual`:
//       the point the place uses then, when known; else the centre is drawn).
//   framingPad(...)       the picture and the crops alone.
//   wireFraming(fieldset) the no-script form version: a [data-media-framing] fieldset
//       with data-src (and data-shapes, a key of SHAPES), two number inputs
//       [data-focal="x"|"y"], a [data-focal-usual] checkbox and a
//       .media-framing__fields wrapper; the picture, the crops and Centre are drawn
//       before the fields and follow them (the numbers stay the keyboard and screen
//       reader way there). Wired on load for every such fieldset; the fieldset gets
//       .framing = {setSource(src, x, y)} for a picture chosen later on the same form.
//   shapesForKey(key)     the crops a website image block's place uses, or null for a
//       picture the site never crops (logos are shown whole).
//
// Positions and shapes are set through the CSSOM (style.left, object-position,
// aspect-ratio), which the CSP allows; no inline style attributes are written in markup.
//
// Who uses it: editor.js (BlockEditor.framingControls, saved as a draft on the
// content version), editor-projects.js (the Framing dialog on Projects on the website,
// saved with the form's Save) and project-page.js (wireFraming on a project's Website
// section, and auto-wired below for any [data-media-framing] fieldset). This file
// never talks to the server: each caller saves x/y its own way (DECISIONS §62, §100).
// x and y are whole percentages 0 to 100 (clamped and rounded here; the database
// checks the same range), both set or both null.
//
// How a point turns into a crop: the website shows each picture with CSS
// object-fit: cover and object-position: x% y%, so x% across means the part x% from
// the left edge stays in view when the sides are cut off. The previews here use the
// same two properties at each shape's aspect ratio, so they show exactly what the
// website will cut away.

const clamp = (v) => Math.min(100, Math.max(0, Math.round(Number(v))));
// A finger that moves further than this (CSS px) is a swipe, not a tap.
const TAP_SLOP = 10;
let seq = 0;
const uid = (p) => `${p}-${++seq}`;

// The shapes the public site crops pictures to, measured on the site at 1440 and 390
// pixels wide (site.css, tour.css). A ratio is width / height.
export const SHAPES = Object.freeze({
  banner: [
    { label: 'Banner on a computer', ratio: 16 / 3 },
    { label: 'Banner on a phone', ratio: 3 / 2 },
  ],
  // Home's picture fills the screen behind the headline.
  screen: [
    { label: 'Computer screen', ratio: 16 / 10 },
    { label: 'Phone screen', ratio: 9 / 19.5 },
  ],
  circle: [{ label: 'On the page', ratio: 1, round: true }],
  portrait: [{ label: 'On the page', ratio: 4 / 5 }],
  // A project's cover: its cards and its own page's banner. The map tour's card never
  // shows the cover (services/pins.js: the pin's own photo, else the newest approved one).
  cover: [
    { label: 'Project card', ratio: 5 / 3 },
    { label: 'Banner on a computer', ratio: 16 / 3 },
    { label: 'Banner on a phone', ratio: 3 / 2 },
  ],
  // A project's newest approved photo, while it has no cover: its cards, the map tour's
  // card, and its own page's banner.
  projectPhoto: [
    { label: 'Project card', ratio: 5 / 3 },
    { label: 'Map card on a phone', ratio: 23 / 10 },
    { label: 'Banner on a computer', ratio: 16 / 3 },
    { label: 'Banner on a phone', ratio: 3 / 2 },
  ],
  any: [
    { label: 'Banner', ratio: 3 },
    { label: 'Card', ratio: 5 / 3 },
    { label: 'Square', ratio: 1 },
  ],
});

/**
 * The crops a website image block's place uses.
 * @param {string} key the block key (a list item's field is "<item key>.<field>")
 * @returns {ReadonlyArray<{label: string, ratio: number, round?: boolean}>|null} null: shown whole
 */
export function shapesForKey(key) {
  const k = String(key ?? '');
  if (k === 'global.brand.logo' || k.endsWith('.logo')) return null;
  if (k === 'home.hero.image') return SHAPES.screen;
  if (k.endsWith('.hero.image')) return SHAPES.banner;
  if (k === 'about.history.photo') return SHAPES.circle;
  if (/^about\.founders\.(?:items\.\d+|[^.]+)\.photo$/.test(k)) return SHAPES.portrait;
  // People's photos in lists (board members, people to contact): a small circle.
  if (k.endsWith('.photo')) return SHAPES.circle;
  return SHAPES.any;
}

/** Where the point is, in words (services/approvals-website.js framingWords says it the same way). */
export function framingWords(x, y) {
  const across = x < 35 ? 'towards the left' : x > 65 ? 'towards the right' : null;
  const down = y < 35 ? 'towards the top' : y > 65 ? 'towards the bottom' : null;
  return `${[across, down].filter(Boolean).join(', ') || 'on the centre'}: ${x}% across, ${y}% down`;
}

// Make an element with a class and properties (not attributes: htmlFor, textContent).
const el = (tag, cls, props = {}) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, props);

/** A polite status line that speaks once a move settles, not at every step of a drag. */
function settledStatus() {
  const node = el('p', 'visually-hidden', { role: 'status' });
  let timer = null;
  return {
    node,
    say(text) {
      clearTimeout(timer);
      timer = setTimeout(() => {
        node.textContent = text;
      }, 400);
    },
  };
}

/**
 * The picture with its point, and the crops; pointer and keyboard on the picture.
 * Returns {pad, crops, set, get, setSource, setUsual}: the caller places pad and crops.
 * onChange(x, y) runs for every move made on the picture (pointer or keys), never for
 * set() from outside, so a caller can set the point without saving it again.
 * @param {{src: string, x?: number|null, y?: number|null, usual?: {x: number, y: number}|null,
 *   shapes?: ReadonlyArray<{label: string, ratio: number, round?: boolean}>|null, editable?: boolean,
 *   label?: string, describedBy?: string, onChange?: (x: number, y: number) => void}} opts
 */
export function framingPad({ src, x = null, y = null, usual = null, shapes = SHAPES.any, editable = true, label = 'The picture. The ring marks the part kept in view', describedBy, onChange } = {}) {
  const marker = el('span', 'editor-framing__marker');
  marker.setAttribute('aria-hidden', 'true');
  const img = el('img', 'editor-framing__img', { src, alt: '', draggable: false });
  const pad = el('div', 'editor-framing__pad');
  pad.append(img, marker);
  const crops = el('div', 'editor-framing__crops');
  crops.setAttribute('aria-hidden', 'true');
  const cropImgs = [];
  for (const s of shapes ?? SHAPES.any) {
    const fig = el('figure', `editor-framing__crop${s.round ? ' editor-framing__crop--round' : ''}`);
    const box = el('div', 'editor-framing__crop-box');
    // Each shape is drawn at about the same area; a very wide banner fills the row.
    const heightRem = Math.max(3.5, Math.min(6, 4.5 / Math.sqrt(s.ratio)));
    fig.style.width = `min(100%, ${(heightRem * s.ratio).toFixed(2)}rem)`;
    box.style.aspectRatio = String(s.ratio);
    const cimg = el('img', '', { src, alt: '' });
    cropImgs.push(cimg);
    box.append(cimg);
    fig.append(box, el('figcaption', '', { textContent: s.label }));
    crops.append(fig);
  }
  // x/y null means "the usual framing": the ring is then drawn (dashed) at `usual`, or
  // at the centre when the usual point is not known.
  const state = { x, y, usual };
  const draw = () => {
    const px = state.x ?? state.usual?.x ?? 50;
    const py = state.y ?? state.usual?.y ?? 50;
    marker.style.left = `${px}%`;
    marker.style.top = `${py}%`;
    pad.classList.toggle('is-usual', state.x == null);
    for (const c of cropImgs) c.style.objectPosition = `${px}% ${py}%`;
  };
  const set = (nx, ny) => {
    state.x = nx == null ? null : clamp(nx);
    state.y = nx == null ? null : clamp(ny ?? 50);
    draw();
  };
  const change = (nx, ny) => {
    set(nx, ny);
    onChange?.(state.x, state.y);
  };
  if (editable) {
    pad.tabIndex = 0;
    // A two-way control has no ARIA role of its own: "application" lets screen readers
    // pass the arrow keys through. The sliders or number boxes beside it are the plain
    // alternative.
    pad.setAttribute('role', 'application');
    pad.setAttribute('aria-roledescription', 'framing');
    pad.setAttribute('aria-label', label);
    if (describedBy) pad.setAttribute('aria-describedby', describedBy);
    // The pointer's place on the picture as a percentage of its width and height (the
    // pad is exactly the picture's size: editor.css).
    const fromPointer = (e) => {
      const r = pad.getBoundingClientRect();
      if (!r.width || !r.height) return;
      change(((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100);
    };
    // A finger only sets the point with a tap: a swipe that starts on the picture
    // scrolls the page (touch-action in editor.css), so it never reframes the picture
    // or saves a draft. Two fingers (a pinch) are not a tap either. A mouse or a pen
    // sets it where it presses and drags it.
    // tap.id is the finger that may still become a tap (null once it moved too far,
    // or a second finger came down); fingers counts the fingers on the picture.
    const tap = { id: null, x: 0, y: 0, fingers: 0 };
    const far = (e) => Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > TAP_SLOP;
    const lift = (e) => {
      tap.fingers = Math.max(0, tap.fingers - 1);
      const mine = e.pointerId === tap.id;
      if (mine) tap.id = null;
      return mine;
    };
    pad.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.pointerType === 'touch') {
        // The first finger of a new touch starts the count again.
        tap.fingers = e.isPrimary ? 1 : tap.fingers + 1;
        Object.assign(tap, tap.fingers === 1 ? { id: e.pointerId, x: e.clientX, y: e.clientY } : { id: null });
        return;
      }
      // Mouse or pen: take focus (so the arrow keys work next) and capture the
      // pointer, so a drag that leaves the picture keeps moving the point (clamped).
      e.preventDefault();
      pad.focus({ preventScroll: true });
      pad.setPointerCapture?.(e.pointerId);
      fromPointer(e);
    });
    pad.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') {
        if (e.pointerId === tap.id && far(e)) tap.id = null;
        return;
      }
      if (pad.hasPointerCapture?.(e.pointerId)) fromPointer(e);
    });
    pad.addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'touch' || !lift(e) || far(e)) return;
      pad.focus({ preventScroll: true });
      fromPointer(e);
    });
    pad.addEventListener('pointercancel', (e) => {
      if (e.pointerType === 'touch') lift(e);
    });
    // Keys on the focused picture: arrows move 1% (Shift: 10%) from where the ring is
    // now (the usual point when there is no framing yet); Home centres it.
    pad.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 10 : 1;
      const cx = state.x ?? state.usual?.x ?? 50;
      const cy = state.y ?? state.usual?.y ?? 50;
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (moves[e.key]) {
        e.preventDefault();
        change(cx + moves[e.key][0], cy + moves[e.key][1]);
      } else if (e.key === 'Home') {
        e.preventDefault();
        change(50, 50);
      }
    });
  }
  draw();
  return {
    pad,
    crops,
    set,
    get: () => ({ x: state.x, y: state.y }),
    setSource(nextSrc, nextUsual = null) {
      img.src = nextSrc;
      for (const c of cropImgs) c.src = nextSrc;
      state.usual = nextUsual;
      draw();
    },
    setUsual(nextUsual) {
      state.usual = nextUsual;
      draw();
    },
  };
}

/**
 * The whole framing control (see the header).
 * @param {{src: string, x?: number|null, y?: number|null, usual?: {x: number, y: number}|null,
 *   shapes?: ReadonlyArray<{label: string, ratio: number, round?: boolean}>|null, editable?: boolean,
 *   legend?: string, usualWords?: string, onChange?: (x: number|null, y: number|null) => void}} opts
 */
export function framingControl({ src, x = null, y = null, usual = null, shapes = SHAPES.any, editable = true, legend = 'What stays in view', usualWords = 'The usual framing for this place.', onChange } = {}) {
  const id = uid('framing');
  const helpId = `${id}-help`;
  const wordsId = `${id}-words`;
  const help = el('p', 'field__help', {
    id: helpId,
    textContent: editable
      ? 'Where the website crops this picture, the part under the ring stays in view. Click or drag on the picture (on a phone, tap it), or select it and use the arrow keys.'
      : 'Where the website crops this picture, the part under the ring stays in view.',
  });
  const words = el('p', 'editor-framing__words', { id: wordsId });
  const status = settledStatus();
  const slider = (axis, text) => {
    const input = el('input', '', { type: 'range', id: `${id}-${axis}`, min: 0, max: 100, step: 1, disabled: !editable });
    return { input, label: el('label', 'field__help', { htmlFor: input.id, textContent: text }) };
  };
  const across = slider('x', 'Across');
  const down = slider('y', 'Down');
  const centre = el('button', 'button button--small', { type: 'button', textContent: 'Centre' });
  const reset = el('button', 'button button--link', { type: 'button', textContent: 'Use the usual framing' });
  let fx = x == null ? null : clamp(x);
  let fy = fx == null ? null : clamp(y ?? 50);
  let usualPoint = usual;
  let view = null;

  // Bring the picture, the sliders (with aria-valuetext in words), the words line and
  // the buttons in line with fx/fy. `announce` also says the new place in the status
  // line once moves settle (not on the first draw or a set() from outside).
  // Centre hides when the point is already centred, "Use the usual framing" when it is
  // already the usual; both only for editors.
  const draw = (announce) => {
    const px = fx ?? usualPoint?.x ?? 50;
    const py = fy ?? usualPoint?.y ?? 50;
    view.set(fx, fy);
    across.input.value = String(px);
    down.input.value = String(py);
    across.input.setAttribute('aria-valuetext', `${px}% across, from the left`);
    down.input.setAttribute('aria-valuetext', `${py}% down, from the top`);
    words.textContent = fx == null ? `${usualWords}${usualPoint ? ` It keeps the part ${framingWords(px, py)} in view.` : ''}` : `Keeps the part ${framingWords(fx, fy)} in view.`;
    reset.hidden = fx == null || !editable;
    centre.hidden = !editable || (fx === 50 && fy === 50);
    if (announce) status.say(words.textContent);
  };
  // Every move from the person (picture, sliders, Centre, usual): draw, announce and
  // report it to the caller, which saves it (editor.js queues a draft save).
  const change = (nx, ny) => {
    fx = nx == null ? null : clamp(nx);
    fy = nx == null ? null : clamp(ny ?? 50);
    draw(true);
    onChange?.(fx, fy);
  };
  view = framingPad({ src, x: fx, y: fy, usual, shapes, editable, describedBy: `${helpId} ${wordsId}`, onChange: (nx, ny) => change(nx, ny) });
  if (editable) {
    // Moving one slider from the usual framing fixes the other axis where the usual
    // point has it, so nothing jumps.
    across.input.addEventListener('input', () => change(Number(across.input.value), fy ?? usualPoint?.y ?? 50));
    down.input.addEventListener('input', () => change(fx ?? usualPoint?.x ?? 50, Number(down.input.value)));
    // Centre hides itself once the point is centred (as "Use the usual framing" does
    // once it is the usual): focus goes to the picture, never lost to the page.
    centre.addEventListener('click', () => {
      change(50, 50);
      view.pad.focus();
    });
    reset.addEventListener('click', () => {
      change(null, null);
      view.pad.focus();
    });
  }
  // A fieldset with a legend groups the picture, the sliders and the buttons under
  // one name ("What stays in view") for screen readers. A viewer gets the picture, the
  // words and disabled sliders, without the buttons.
  const fieldset = el('fieldset', 'editor-framing');
  const sliders = el('div', 'editor-framing__sliders');
  sliders.append(across.label, across.input, down.label, down.input);
  const buttons = el('div', 'button-row editor-framing__buttons');
  buttons.append(centre, reset);
  const previews = el('div', 'editor-framing__previews');
  if (shapes?.length) previews.append(el('p', 'field__help editor-framing__previews-title', { textContent: 'How the website crops it:' }), view.crops);
  fieldset.append(el('legend', 'field__label', { textContent: legend }), help, view.pad, words, status.node);
  if (editable) fieldset.append(buttons);
  fieldset.append(sliders, previews);
  draw(false);
  return {
    el: fieldset,
    get: () => ({ x: fx, y: fy }),
    set(nx, ny) {
      fx = nx == null ? null : clamp(nx);
      fy = nx == null ? null : clamp(ny ?? 50);
      draw(false);
    },
    setSource(nextSrc, nextUsual = null) {
      usualPoint = nextUsual;
      view.setSource(nextSrc, nextUsual);
      draw(false);
    },
    setUsual(nextUsual) {
      usualPoint = nextUsual;
      view.setUsual(nextUsual);
      draw(false);
    },
    focus: () => view.pad.focus(),
  };
}

/**
 * The form version (see the header). Progressive enhancement of a fieldset the server
 * drew (a project's Website section: src/views/admin/projects/_sec-website.ejs): its
 * two number boxes stay the real form fields that are posted; this adds the picture,
 * the words and Centre in front of them and keeps both in step. Every change fires a
 * bubbling 'input' event on the fieldset, so the page's "unsaved changes" logic sees
 * it. Runs once per fieldset (data-framing-wired). A [data-focal-usual] checkbox, when
 * there is one, means "the usual framing": ticking it empties both numbers.
 */
export function wireFraming(fieldset) {
  const x = fieldset.querySelector('[data-focal="x"]');
  const y = fieldset.querySelector('[data-focal="y"]');
  const usual = fieldset.querySelector('[data-focal-usual]');
  const src = fieldset.dataset.src;
  if (!x || !y || !src || fieldset.dataset.framingWired === 'ready') return;
  fieldset.dataset.framingWired = 'ready';
  const num = (input) => (input.value.trim() === '' ? null : clamp(input.value));
  const words = el('p', 'editor-framing__words', { id: uid('framing-words') });
  const status = settledStatus();
  const centre = el('button', 'button button--small', { type: 'button', textContent: 'Centre' });
  const changed = () => fieldset.dispatchEvent(new Event('input', { bubbles: true }));
  let view = null;
  // Read the boxes and draw. One number typed and the other empty counts as framed,
  // with 50 for the empty one (as the server reads it).
  const draw = (announce = false) => {
    const fx = usual?.checked ? null : num(x);
    const fy = usual?.checked ? null : num(y);
    const framed = fx != null || fy != null;
    view.set(framed ? (fx ?? 50) : null, fy ?? 50);
    words.textContent = framed ? `Keeps the part ${framingWords(fx ?? 50, fy ?? 50)} in view.` : 'The usual framing.';
    centre.hidden = x.matches(':disabled');
    if (announce) status.say(words.textContent);
  };
  view = framingPad({
    src,
    shapes: SHAPES[fieldset.dataset.shapes] ?? SHAPES.any,
    // Disabled itself or inside a disabled form (a viewer's read-only page).
    editable: !x.matches(':disabled'),
    describedBy: [fieldset.getAttribute('aria-describedby'), words.id].filter(Boolean).join(' '),
    onChange: (nx, ny) => {
      x.value = String(nx);
      y.value = String(ny);
      if (usual) usual.checked = false;
      draw(true);
      changed();
    },
  });
  centre.addEventListener('click', () => {
    x.value = '50';
    y.value = '50';
    if (usual) usual.checked = false;
    draw(true);
    changed();
  });
  const previews = el('div', 'editor-framing__previews');
  previews.append(el('p', 'field__help editor-framing__previews-title', { textContent: 'How the website crops it:' }), view.crops);
  const buttons = el('div', 'button-row editor-framing__buttons');
  buttons.append(centre);
  (fieldset.querySelector('.media-framing__fields') ?? fieldset.lastChild).before(view.pad, words, status.node, buttons, previews);
  for (const input of [x, y]) {
    input.addEventListener('input', () => {
      if (usual) usual.checked = false;
      draw(true);
    });
  }
  usual?.addEventListener('change', () => {
    if (usual.checked) {
      x.value = '';
      y.value = '';
    }
    draw(true);
  });
  draw();
  // A different picture chosen on the same form (a project's new cover).
  fieldset.framing = {
    setSource(nextSrc, nx = null, ny = null) {
      fieldset.dataset.src = nextSrc;
      view.setSource(nextSrc, null);
      x.value = nx == null ? '' : String(nx);
      y.value = ny == null ? '' : String(ny);
      if (usual) usual.checked = nx == null;
      draw();
    },
    refresh: () => draw(),
  };
}

// Wire every server-drawn framing fieldset on the page once the DOM is ready.
function init() {
  for (const set of document.querySelectorAll('[data-media-framing]')) wireFraming(set);
}

// The typeof check lets Node tests import SHAPES, shapesForKey and framingWords
// without a DOM.
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
}
