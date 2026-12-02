// Picture framing (DECISIONS §62, PR #8): which part of a picture stays in view where a
// card or a banner crops it. Shared by every screen that offers it (ORCHESTRATOR
// amendment "Framing"): the Website editor's picture panel (a website image's own
// framing, content_versions.focal_*) and the forms that set a picture's own framing
// (media.focal_*), such as a project's cover picker.
//
//   framingPad({src, x, y, editable, onChange})  the picture with the point kept in view
//       (click or drag on it), and three common crops drawn the way the site crops:
//       returns {pad, crops, set(x, y)}. x/y are % from the left/top, null = usual.
//   wireFraming(fieldset)  the no-script form version: a [data-media-framing] fieldset
//       with data-src, two number inputs [data-focal="x"|"y"], a [data-focal-usual]
//       checkbox and a .media-framing__fields wrapper; the pad is drawn before it and
//       follows the inputs (the keyboard way). Wired on load for every such fieldset.
//
// Positions are set through the CSSOM (style.left, object-position), which the CSP
// allows; no inline style attributes are written in markup.

const clamp = (v) => Math.min(100, Math.max(0, Math.round(v)));

/**
 * @param {{src: string, x?: number|null, y?: number|null, editable?: boolean,
 *   onChange?: (x: number, y: number) => void}} opts
 */
export function framingPad({ src, x = null, y = null, editable = true, onChange } = {}) {
  const el = (tag, cls, props = {}) => Object.assign(document.createElement(tag), { className: cls, ...props });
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
  const state = { x, y };
  const set = (nx, ny) => {
    state.x = nx == null ? null : clamp(nx);
    state.y = ny == null ? null : clamp(ny);
    marker.style.left = `${state.x ?? 50}%`;
    marker.style.top = `${state.y ?? 50}%`;
    for (const img of cropImgs) img.style.objectPosition = state.x == null ? '' : `${state.x}% ${state.y ?? 50}%`;
  };
  if (editable) {
    const fromPointer = (e) => {
      const r = pad.getBoundingClientRect();
      set(((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100);
      onChange?.(state.x, state.y);
    };
    pad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      pad.setPointerCapture(e.pointerId);
      fromPointer(e);
    });
    pad.addEventListener('pointermove', (e) => {
      if (pad.hasPointerCapture(e.pointerId)) fromPointer(e);
    });
  }
  set(x, y);
  return { pad, crops, set, get: () => ({ ...state }) };
}

/** The form version (see the header). */
export function wireFraming(fieldset) {
  const x = fieldset.querySelector('[data-focal="x"]');
  const y = fieldset.querySelector('[data-focal="y"]');
  const usual = fieldset.querySelector('[data-focal-usual]');
  const src = fieldset.dataset.src;
  if (!x || !y || !src || fieldset.dataset.framingWired === 'ready') return;
  fieldset.dataset.framingWired = 'ready';
  const num = (input) => (input.value.trim() === '' ? null : clamp(Number(input.value)));
  const view = framingPad({
    src,
    editable: !x.disabled,
    onChange: (nx, ny) => {
      x.value = String(nx);
      y.value = String(ny);
      if (usual) usual.checked = false;
    },
  });
  (fieldset.querySelector('.media-framing__fields') ?? fieldset.lastChild).before(view.pad, view.crops);
  const draw = () => (usual?.checked ? view.set(null, null) : view.set(num(x), num(y)));
  for (const input of [x, y]) {
    input.addEventListener('input', () => {
      if (usual) usual.checked = false;
      draw();
    });
  }
  usual?.addEventListener('change', () => {
    if (usual.checked) {
      x.value = '';
      y.value = '';
    }
    draw();
  });
  draw();
}

function init() {
  for (const set of document.querySelectorAll('[data-media-framing]')) wireFraming(set);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
}
