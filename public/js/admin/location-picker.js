// The project page's Location section (brief §2.3.2): the satellite map with the
// project's exact pin. Click or tap places the pin (the view does not jump); zoom −/+
// re-centres on the pin; a mouse drag pans; with the map focused, arrow keys move the
// pin 4 px (Shift: 32 px) and + / − zoom. Typing coordinates (6 decimals) moves the pin;
// pasting "-9.431234, 159.955678" (Google Maps' right-click copy) into either box fills
// both. No drag is ever needed (WCAG 2.5.7). The inputs are the form's fields
// (exactLat, exactLon, address); the server checks them again and its database trigger
// derives the rounded public point the line under the boxes previews.
//
// Markup: src/views/partials/admin/location-picker.ejs. Auto-initialises every
// [data-location-picker] on the page.

import { mountSatMap } from '/field/satmap.js';
import { formatCoord, inBounds, parseCoordPair, roundPublic, toMicro } from '/field/tilemath.js';

const HONIARA = { lat: -9.4319, lon: 159.9556 };
const MAP_LABEL = "Satellite map of the project's spot. Click to move the pin.";
const OFFLINE =
  'The satellite map is not available. Type the coordinates instead; you can copy them from Google Maps (right-click the spot).';
const OUTSIDE = 'That spot is outside the Solomon Islands.';

const parse = (text) => {
  const m = toMicro(String(text ?? ''));
  return Number.isNaN(m) ? null : m / 1e6;
};
const numOrNull = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));

function publicLine(exact, publicPoint) {
  if (exact) return `The website shows only a rough point: ${formatCoord(exact.lat, 2)}, ${formatCoord(exact.lon, 2)}.`;
  if (publicPoint) {
    return `The website shows a rough point: ${formatCoord(publicPoint.lat, 2)}, ${formatCoord(publicPoint.lon, 2)}. Set the exact spot to replace it.`;
  }
  return 'Not on the website map until a spot is set.';
}

function setInvalid(input, errorId, invalid) {
  const ids = new Set((input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean));
  if (invalid) {
    input.setAttribute('aria-invalid', 'true');
    ids.add(errorId);
  } else {
    input.removeAttribute('aria-invalid');
    ids.delete(errorId);
  }
  if (ids.size) input.setAttribute('aria-describedby', [...ids].join(' '));
}

export function initLocationPicker(root) {
  if (root.dataset.locationPickerReady) return null;
  root.dataset.locationPickerReady = 'true';
  const readonly = root.dataset.readonly === 'true';
  const latInput = root.querySelector('input[name="exactLat"]');
  const lonInput = root.querySelector('input[name="exactLon"]');
  const mapEl = root.querySelector('[data-satmap]');
  const errorEl = root.querySelector('.locpick__error');
  const publicEl = root.querySelector('.locpick__public');
  const liveEl = root.querySelector('[data-location-live]');
  if (!latInput || !lonInput || !mapEl) return null;
  const errorId = errorEl?.id ?? '';
  const publicPoint =
    numOrNull(root.dataset.publicLat) != null && numOrNull(root.dataset.publicLon) != null
      ? { lat: Number(root.dataset.publicLat), lon: Number(root.dataset.publicLon) }
      : null;

  const exactFromInputs = () => {
    const lat = parse(latInput.value);
    const lon = parse(lonInput.value);
    return lat != null && lon != null && inBounds(lat, lon) ? { lat, lon } : null;
  };
  const exact = exactFromInputs();
  const start = exact ? { ...exact, zoom: 17 } : publicPoint ? { ...publicPoint, zoom: 15 } : { ...HONIARA, zoom: 12 };

  const showError = (text) => {
    if (errorEl) errorEl.textContent = text;
  };
  const updatePublic = () => {
    if (publicEl) publicEl.textContent = publicLine(exactFromInputs(), publicPoint);
  };

  let lastLive = 0;
  const announce = (text) => {
    if (!liveEl) return;
    const now = Date.now();
    if (now - lastLive < 500) return;
    lastLive = now;
    liveEl.textContent = text;
  };

  const fire = (input) => {
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  let applying = false;
  const map = mountSatMap(mapEl, {
    tiles: mapEl.dataset.satmapTiles ? { url: mapEl.dataset.satmapTiles, attribution: mapEl.dataset.satmapAttribution ?? '' } : null,
    lat: start.lat,
    lon: start.lon,
    pin: exact,
    zoom: start.zoom,
    minZoom: 6,
    maxZoom: 19,
    mode: readonly ? 'view' : 'picker',
    controls: true,
    describedBy: root.dataset.describedBy || undefined,
    labels: { map: MAP_LABEL, zoomIn: 'Zoom in', zoomOut: 'Zoom out', offline: OFFLINE, noTiles: OFFLINE },
    onPick(p, how) {
      if (!inBounds(p.lat, p.lon)) {
        showError(OUTSIDE);
        return false;
      }
      showError('');
      applying = true;
      latInput.value = formatCoord(p.lat);
      lonInput.value = formatCoord(p.lon);
      setInvalid(latInput, errorId, false);
      setInvalid(lonInput, errorId, false);
      fire(latInput);
      fire(lonInput);
      applying = false;
      updatePublic();
      if (how === 'key') announce(`Pin at ${formatCoord(p.lat)}, ${formatCoord(p.lon)}`);
      return true;
    },
  });
  root.satmap = map;
  updatePublic();
  if (readonly) return map;

  const onTyped = () => {
    if (applying) return;
    const latText = latInput.value.trim();
    const lonText = lonInput.value.trim();
    if (!latText && !lonText) {
      setInvalid(latInput, errorId, false);
      setInvalid(lonInput, errorId, false);
      showError('');
      map.setPin(null, null);
      updatePublic();
      return;
    }
    const lat = parse(latText);
    const lon = parse(lonText);
    if (lat == null || lon == null) {
      // Wait for the second box; flag a box only when it holds something unreadable.
      setInvalid(latInput, errorId, Boolean(latText) && lat == null);
      setInvalid(lonInput, errorId, Boolean(lonText) && lon == null);
      showError(latText && lonText ? 'Enter the coordinates as numbers, like -9.431234 and 159.955678.' : '');
      updatePublic();
      return;
    }
    if (!inBounds(lat, lon)) {
      setInvalid(latInput, errorId, true);
      setInvalid(lonInput, errorId, true);
      showError('Set a location inside the Solomon Islands.');
      updatePublic();
      return;
    }
    setInvalid(latInput, errorId, false);
    setInvalid(lonInput, errorId, false);
    showError('');
    map.setPin(lat, lon, { centre: true });
    updatePublic();
  };
  for (const input of [latInput, lonInput]) {
    input.addEventListener('change', onTyped);
    input.addEventListener('paste', (e) => {
      const pair = parseCoordPair(e.clipboardData?.getData('text') ?? '');
      if (!pair) return;
      e.preventDefault();
      latInput.value = formatCoord(pair.lat);
      lonInput.value = formatCoord(pair.lon);
      fire(latInput);
      fire(lonInput);
    });
  }
  return map;
}

/** For callers that render the partial later (and tests): the public point a spot gets. */
export function previewPublicPoint(lat, lon) {
  return { lat: roundPublic(lat), lon: roundPublic(lon) };
}

for (const root of document.querySelectorAll('[data-location-picker]')) initLocationPicker(root);
