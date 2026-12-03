// The satellite map viewer (brief §1.9), shared by the field app (Location block and the
// full-screen map) and the admin's project Location picker, which imports it from
// /field/. No library: <img> tiles from the configured provider (Esri World Imagery),
// positioned with CSSOM transforms from this external script (CSP allows that; no
// style= markup anywhere), an SVG pin, and the provider's credit in a readable bar.
//
// Online only (DECISIONS, the satellite map): the provider's terms forbid storing its
// tiles outside its own software, so the service worker never touches them (sw.js
// returns early for every other origin). The browser's own HTTP cache may keep them as
// the provider's headers allow. Without tiles (none configured, offline with nothing
// cached, tiles failing, or Data Saver on the mini map) the viewer draws the island
// mini map (minimap.js) with the EXACT point as its star and shows the coordinates.
//
// API (MASTER_PLAN §3.14):
//   mountSatMap(container, {
//     tiles: {url, attribution} | null,   null or a non-http(s) url → fallback at once
//     lat, lon,                           view centre
//     pin: {lat, lon} | null,             default {lat, lon}; null → no pin
//     zoom: 16, minZoom, maxZoom,         defaults 13/19 (link, view), 6/19 (picker)
//     mode: 'link' | 'view' | 'picker',
//     href,                               link mode: the whole map is a link
//     controls,                           zoom −/+ buttons (default: mode !== 'link')
//     saveData,                           start on the fallback without asking for tiles
//     labels: {map, open, zoomIn, zoomOut, offline, noTiles?},   the caller translates
//     describedBy,                        aria-describedby ids (picker)
//     onPick(p, how),                     picker: p = {lat, lon} at 6 decimals,
//                                         how = 'pointer' | 'key'; return false to refuse
//     me: {lat, lon, accuracy} | null,    GPS dot, fallback drawing only
//   }) → { setPin(lat, lon, {centre}), setView({lat, lon, zoom}), view(), state(), destroy() }
// The container gets data-satmap-state="tiles"|"fallback" and data-satmap-zoom.

import { TILE, project, unproject, tilesInView, toScreen, fromScreen, fillTemplate, roundExact, formatCoord } from './tilemath.js';
import { drawMiniMap } from './minimap.js';

// Who calls it: location.js (field app, modes 'link' on the project screen and 'view' on
// the full-screen map) and public/js/admin/location-picker.js (admin, mode 'picker').
// The tile URL template and key come from the server's MAP_TILES_URL setting through the
// bootstrap (field) or the page (admin); the CSP allows that host in img-src only on
// /field and /admin pages (src/middleware/csp.js). Tests: tests/e2e/satmap.spec.js and
// tests/api/satmap-math.test.js (tilemath.js).
const SVG_NS = 'http://www.w3.org/2000/svg';
/** No tile loaded this long after asking → fallback. */
const WATCHDOG_MS = 10_000;
/** Honiara, the start view when there is nothing else to show. */
const HONIARA = { lat: -9.4319, lon: 159.9556 };

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function svgEl(name, attrs) {
  const el = document.createElementNS(SVG_NS, name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/** The prototype's pin (field-app-prototype.html pinSvg). */
function pinIcon() {
  const svg = svgEl('svg', { class: 'satmap__pin', viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' });
  svg.append(
    svgEl('path', { fill: 'currentColor', stroke: '#fff', 'stroke-width': '1.5', d: 'M12 22s7-6.3 7-12a7 7 0 0 0-14 0c0 5.7 7 12 7 12z' }),
    svgEl('circle', { cx: '12', cy: '10', r: '2.6', fill: '#fff' }),
  );
  return svg;
}

/** The prototype's "open full screen" corners. */
function expandIcon() {
  const span = document.createElement('span');
  span.className = 'satmap__expand';
  span.setAttribute('aria-hidden', 'true');
  const svg = svgEl('svg', {
    viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', focusable: 'false',
  });
  svg.append(svgEl('path', { d: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5' }));
  span.append(svg);
  return span;
}

function usableTiles(tiles) {
  return tiles && typeof tiles.url === 'string' && /^https?:\/\//i.test(tiles.url) ? tiles : null;
}

/**
 * Mount a map in `container` (a block element; its height comes from CSS:
 * .satmap--mini, .satmap--full, .satmap--picker).
 */
// The labels' English defaults are for the admin; the field app always passes its own
// words in the person's language (location.js labelsOf).
export function mountSatMap(container, opts = {}) {
  const mode = ['link', 'view', 'picker'].includes(opts.mode) ? opts.mode : 'view';
  const labels = {
    map: 'Satellite map. The pin shows the spot.',
    open: 'Open map',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    offline: 'No internet. Simple map only.',
    ...(opts.labels ?? {}),
  };
  const minZoom = opts.minZoom ?? (mode === 'picker' ? 6 : 13);
  const maxZoom = opts.maxZoom ?? 19;
  const tiles = usableTiles(opts.tiles);
  const controls = opts.controls ?? mode !== 'link';
  const onPick = typeof opts.onPick === 'function' ? opts.onPick : null;
  let me = opts.me && isNum(opts.me.lat) && isNum(opts.me.lon) ? opts.me : null;

  let pin = opts.pin === undefined ? (isNum(opts.lat) && isNum(opts.lon) ? { lat: opts.lat, lon: opts.lon } : null) : opts.pin;
  if (pin && !(isNum(pin.lat) && isNum(pin.lon))) pin = null;
  const start = isNum(opts.lat) && isNum(opts.lon) ? { lat: opts.lat, lon: opts.lon } : (pin ?? HONIARA);
  let z = clamp(Math.round(opts.zoom ?? 16), minZoom, maxZoom);
  let { x: cx, y: cy } = project(start.lat, start.lon, z);
  let W = 0;
  let H = 0;

  // 'tiles' | 'fallback'; why the fallback shows: 'none' (no provider), 'saveData', 'failed'.
  let state = tiles && !opts.saveData ? 'tiles' : 'fallback';
  let reason = !tiles ? 'none' : opts.saveData ? 'saveData' : null;
  let loaded = 0;
  let failed = 0;
  let watchdog = 0;
  const imgs = new Map();
  const cleanups = [];
  const listen = (target, type, fn, options) => {
    target.addEventListener(type, fn, options);
    cleanups.push(() => target.removeEventListener(type, fn, options));
  };

  // ---- DOM ----
  container.classList.add('satmap');
  container.replaceChildren();
  const viewEl = document.createElement(mode === 'link' ? 'a' : 'div');
  viewEl.className = 'satmap__view';
  if (mode === 'link') {
    viewEl.href = opts.href ?? '#';
    viewEl.setAttribute('aria-label', labels.open);
  } else if (mode === 'picker') {
    viewEl.setAttribute('role', 'application');
    viewEl.tabIndex = 0;
    viewEl.setAttribute('aria-label', labels.map);
    if (opts.describedBy) viewEl.setAttribute('aria-describedby', opts.describedBy);
  } else {
    viewEl.setAttribute('role', 'img');
    viewEl.setAttribute('aria-label', labels.map);
  }
  const layer = document.createElement('div');
  layer.className = 'satmap__layer';
  const canvas = document.createElement('canvas');
  canvas.className = 'satmap__fallback';
  canvas.hidden = true;
  if (mode !== 'view') {
    // In link mode the link names itself; in view mode the view is the image.
    canvas.setAttribute('aria-hidden', 'true');
  }
  const pinEl = pinIcon();
  viewEl.append(layer, canvas, pinEl);
  if (mode === 'link') viewEl.append(expandIcon());

  const attr = document.createElement('p');
  attr.className = 'satmap__attr';
  attr.textContent = tiles?.attribution ?? '';

  const zoomBox = document.createElement('div');
  zoomBox.className = 'satmap__zoom';
  const zoomInBtn = document.createElement('button');
  const zoomOutBtn = document.createElement('button');
  for (const [btn, kind, text, label] of [
    [zoomInBtn, 'zoom-in', '+', labels.zoomIn],
    [zoomOutBtn, 'zoom-out', '−', labels.zoomOut],
  ]) {
    btn.type = 'button';
    btn.className = 'satmap__btn';
    btn.dataset.satmap = kind;
    btn.setAttribute('aria-label', label);
    btn.textContent = text;
    zoomBox.append(btn);
  }

  const note = document.createElement('p');
  note.className = 'satmap__note';
  note.setAttribute('aria-live', 'polite');
  note.hidden = true;
  const noteText = document.createElement('span');
  const coords = document.createElement('span');
  coords.className = 'satmap__coords';
  note.append(noteText, coords);

  container.append(viewEl, attr);
  if (controls) container.append(zoomBox);
  container.append(note);

  // ---- rendering ----
  const view = () => ({ z, cx, cy, width: W, height: H });

  function placePin() {
    // An SVG element has no `hidden` property: the attribute itself (satmap.css hides it).
    pinEl.toggleAttribute('hidden', !pin || state !== 'tiles');
    if (!pin) return;
    const p = toScreen(view(), pin.lat, pin.lon);
    pinEl.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px)`;
  }

  function clearTiles() {
    for (const img of imgs.values()) img.remove();
    imgs.clear();
  }

  // Add an <img> for each tile the view needs that is not there yet, move every tile to
  // its place, and remove the ones that left the view. A watchdog falls back to the island
  // map when no tile at all has loaded after 10 s (a slow or blocked provider).
  function renderTiles() {
    const needed = tilesInView(view());
    const keep = new Set();
    for (const t of needed) {
      keep.add(t.key);
      let img = imgs.get(t.key);
      if (!img) {
        img = document.createElement('img');
        img.className = 'satmap__tile';
        img.alt = '';
        img.draggable = false;
        img.decoding = 'async';
        // Only the site's origin as Referer, so a referrer-restricted key works under the
        // site's Referrer-Policy: same-origin. No crossOrigin: pixels are never read.
        img.referrerPolicy = 'strict-origin';
        img.addEventListener('load', onTileLoad);
        img.addEventListener('error', onTileError);
        img.src = fillTemplate(tiles.url, t);
        imgs.set(t.key, img);
        layer.append(img);
      }
      img.style.transform = `translate(${t.left}px, ${t.top}px)`;
    }
    for (const [key, img] of imgs) {
      if (!keep.has(key)) {
        img.remove();
        imgs.delete(key);
      }
    }
    if (!loaded && !watchdog) {
      watchdog = setTimeout(() => {
        watchdog = 0;
        if (!loaded && state === 'tiles') toFallback('failed');
      }, WATCHDOG_MS);
    }
    return needed.length;
  }

  function onTileLoad() {
    loaded += 1;
    if (watchdog) {
      clearTimeout(watchdog);
      watchdog = 0;
    }
  }

  // Two failed tiles, or every tile failing, before any loaded: the provider is not
  // reachable, so show the island map instead of grey squares. Once one tile loaded, a
  // later failure only hides that tile.
  function onTileError(e) {
    e.target.classList.add('satmap__tile--failed');
    failed += 1;
    if (!loaded && state === 'tiles' && (failed >= 2 || failed >= imgs.size)) toFallback('failed');
  }

  function renderFallback() {
    // The star is the pin only: with no spot set, the island map shows no star.
    drawMiniMap(canvas, { area: pin, me });
    coords.textContent = pin ? `${formatCoord(pin.lat)}, ${formatCoord(pin.lon)}` : '';
  }

  function syncChrome() {
    container.dataset.satmapState = state;
    container.dataset.satmapZoom = String(z);
    const onTiles = state === 'tiles';
    layer.hidden = !onTiles;
    canvas.hidden = onTiles;
    attr.hidden = !onTiles;
    // On the fallback the zoom buttons would change nothing visible.
    zoomBox.hidden = !onTiles;
    // The admin picker: a mouse drag pans, a tap or click places the pin, arrow keys move it
    // 4 px (32 px with Shift), + and - zoom. Touch never pans (so the page still scrolls on
    // a phone); the zoom buttons and the coordinate boxes are the way to move there.
    if (mode === 'picker') {
      // The island map is not the tile view: it cannot place a pin, so the map leaves
      // the tab order and the coordinate boxes are the way in.
      viewEl.tabIndex = onTiles ? 0 : -1;
      viewEl.setAttribute('role', onTiles ? 'application' : 'img');
    }
    zoomInBtn.disabled = z >= maxZoom;
    zoomOutBtn.disabled = z <= minZoom;
    // No note for Data Saver, nor for "no provider" unless the caller gave words for it:
    // the caller shows the coordinates under the map then.
    note.hidden = onTiles || reason === 'saveData' || (reason === 'none' && !labels.noTiles);
    noteText.textContent = reason === 'none' && labels.noTiles ? `${labels.noTiles} ` : reason === 'none' ? '' : `${labels.offline} `;
  }

  function render() {
    syncChrome();
    if (!W || !H) return; // hidden screen: drawn when it becomes visible
    if (state === 'tiles') renderTiles();
    else renderFallback();
    placePin();
  }

  function toFallback(why) {
    if (state === 'fallback' && reason === why) return;
    state = 'fallback';
    reason = why;
    if (watchdog) {
      clearTimeout(watchdog);
      watchdog = 0;
    }
    clearTiles();
    render();
  }

  // Back online after a failure: try the tiles again. Data Saver is never overridden.
  function retryTiles() {
    if (!tiles || reason === 'saveData' || state === 'tiles') return;
    state = 'tiles';
    reason = null;
    loaded = 0;
    failed = 0;
    clearTiles();
    render();
  }

  function centreOn(lat, lon) {
    ({ x: cx, y: cy } = project(lat, lon, z));
  }

  // Zoom keeps the pin (or the centre when there is no pin) at the centre of the view.
  function setZoom(next) {
    const nz = clamp(next, minZoom, maxZoom);
    if (nz === z) return;
    const keep = pin ?? unproject(cx, cy, z);
    z = nz;
    centreOn(keep.lat, keep.lon);
    render();
  }

  // ---- events ----
  if (controls) {
    listen(zoomInBtn, 'click', () => setZoom(z + 1));
    listen(zoomOutBtn, 'click', () => setZoom(z - 1));
  }
  listen(window, 'online', retryTiles);

  let observer = null;
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(() => {
      const w = viewEl.clientWidth;
      const h = viewEl.clientHeight;
      if (w === W && h === H) return;
      W = w;
      H = h;
      render();
    });
    observer.observe(viewEl);
  }
  W = viewEl.clientWidth;
  H = viewEl.clientHeight;

  function pick(sx, sy, how) {
    const raw = fromScreen(view(), sx, sy);
    const p = { lat: roundExact(raw.lat), lon: roundExact(raw.lon) };
    if (onPick && onPick(p, how) === false) return false;
    pin = p;
    placePin();
    if (state === 'fallback') renderFallback();
    return true;
  }

  if (mode === 'picker') {
    let drag = null;
    listen(viewEl, 'pointerdown', (e) => {
      if (e.button !== 0 || state !== 'tiles') return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, cx, cy, type: e.pointerType, panning: false };
    });
    listen(viewEl, 'pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id || drag.type !== 'mouse' || state !== 'tiles') return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.panning && Math.hypot(dx, dy) > 5) {
        drag.panning = true;
        container.classList.add('satmap--panning');
        try {
          viewEl.setPointerCapture(e.pointerId);
        } catch {
          /* the pointer may already be gone */
        }
      }
      if (drag.panning) {
        cx = drag.cx - dx;
        cy = drag.cy - dy;
        render();
      }
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const d = drag;
      drag = null;
      container.classList.remove('satmap--panning');
      if (e.type !== 'pointerup' || d.panning) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) >= 10) return;
      const rect = viewEl.getBoundingClientRect();
      pick(e.clientX - rect.left, e.clientY - rect.top, 'pointer');
    };
    listen(viewEl, 'pointerup', end);
    listen(viewEl, 'pointercancel', end);

    listen(viewEl, 'keydown', (e) => {
      if (e.altKey || e.ctrlKey || e.metaKey || state !== 'tiles') return;
      const step = e.shiftKey ? 32 : 4;
      const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setZoom(z + 1);
        return;
      }
      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        setZoom(z - 1);
        return;
      }
      const mv = moves[e.key];
      if (!mv || !W || !H) return;
      e.preventDefault();
      // The first arrow with no pin places it at the centre.
      const from = pin ? toScreen(view(), pin.lat, pin.lon) : { x: W / 2, y: H / 2 };
      const sx = pin ? from.x + mv[0] : from.x;
      const sy = pin ? from.y + mv[1] : from.y;
      if (!pick(sx, sy, 'key')) return;
      // Keep the pin in view: the view follows it near the edges.
      const margin = 24;
      const at = toScreen(view(), pin.lat, pin.lon);
      if (at.x < margin || at.x > W - margin || at.y < margin || at.y > H - margin) {
        centreOn(pin.lat, pin.lon);
        render();
      }
    });
  }

  render();

  return {
    /** Move the pin (null removes it); {centre: true} also centres the view on it. */
    setPin(lat, lon, { centre = false } = {}) {
      pin = isNum(lat) && isNum(lon) ? { lat, lon } : null;
      if (pin && centre) centreOn(pin.lat, pin.lon);
      render();
    },
    setView({ lat, lon, zoom } = {}) {
      if (isNum(zoom)) z = clamp(Math.round(zoom), minZoom, maxZoom);
      const c = isNum(lat) && isNum(lon) ? { lat, lon } : unproject(cx, cy, z);
      centreOn(c.lat, c.lon);
      render();
    },
    /** {z, cx, cy, width, height}: the tilemath view (for tests and the admin picker). */
    view,
    state() {
      const c = unproject(cx, cy, z);
      return { state, reason, zoom: z, pin: pin ? { ...pin } : null, centre: c, tile: TILE, loaded, failed };
    },
    /** Update the GPS dot (fallback drawing only). */
    setMe(next) {
      me = next && isNum(next.lat) && isNum(next.lon) ? next : null;
      if (state === 'fallback' && W && H) renderFallback();
    },
    destroy() {
      observer?.disconnect();
      if (watchdog) clearTimeout(watchdog);
      for (const off of cleanups.splice(0)) off();
      clearTiles();
      container.replaceChildren();
      delete container.dataset.satmapState;
      delete container.dataset.satmapZoom;
    },
  };
}
