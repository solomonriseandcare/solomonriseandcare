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
//
// Where it runs: the project page's Location section (_sec-location.ejs includes the
// partial; show.ejs and new.ejs, routes/admin/projects.js), and any other admin page
// that includes the same partial. It is loaded by the partial itself as a module.
//
// Privacy (DECISIONS §69): the exact point and the address are staff and field data
// only. This file never sends them anywhere: it only fills the form's inputs, which
// travel with the page's one Save. The line under the boxes previews the rounded public
// point (two decimals, about 1 km) that the database trigger projects_public_point
// writes into public_lat / public_lon; the website only ever reads those.
//
// The satellite tiles (DECISIONS §68: Esri World Imagery, online only) come from the
// URL the server writes on the map element (data-satmap-tiles). Offline, or with no
// tiles configured, satmap.js shows the OFFLINE words and the typed boxes still work.
//
// Shared code: satmap.js and tilemath.js are the field app's own modules, served from
// /field/. Using them here keeps one rounding rule (roundPublic matches Postgres's
// round(numeric, 2), half away from zero) and one bounds box (SOLOMONS_BOUNDS) for the
// admin page, the field app and the database CHECK.

import { mountSatMap } from '/field/satmap.js';
import { formatCoord, inBounds, parseCoordPair, roundPublic, toMicro } from '/field/tilemath.js';

// Where an unset map opens: Honiara, SRCA's base.
const HONIARA = { lat: -9.4319, lon: 159.9556 };
const MAP_LABEL = "Satellite map of the project's spot. Click to move the pin.";
const OFFLINE =
  'The satellite map is not available. Type the coordinates instead; you can copy them from Google Maps (right-click the spot).';
const OUTSIDE = 'That spot is outside the Solomon Islands.';

// Reads one typed coordinate. toMicro works on the text in millionths of a degree (no
// floating point drift; it accepts the Unicode minus and a leading +); null when it is
// not a number.
const parse = (text) => {
  const m = toMicro(String(text ?? ''));
  return Number.isNaN(m) ? null : m / 1e6;
};
// A data-* attribute's number, or null when it is empty or not a number.
const numOrNull = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));

/**
 * The sentence under the boxes saying what the website shows: the rounded form of the
 * point typed now, else the public point saved before (a project may have a rough
 * public point from before exact points existed, §69 "no backfill"), else nothing.
 * @param {{lat: number, lon: number}|null} exact the point in the boxes, if valid
 * @param {{lat: number, lon: number}|null} publicPoint the saved public point
 * @returns {string}
 */
function publicLine(exact, publicPoint) {
  if (exact) return `The website shows only a rough point: ${formatCoord(exact.lat, 2)}, ${formatCoord(exact.lon, 2)}.`;
  if (publicPoint) {
    return `The website shows a rough point: ${formatCoord(publicPoint.lat, 2)}, ${formatCoord(publicPoint.lon, 2)}. Set the exact spot to replace it.`;
  }
  return 'Not on the website map until a spot is set.';
}

/**
 * Marks one box as invalid (aria-invalid and the shared error line added to its
 * aria-describedby) or valid again, keeping any other ids already in describedby.
 * When the set ends up empty the attribute is left as it was; the error line is then
 * empty, so a screen reader reads nothing extra.
 */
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

/**
 * Sets up one location picker: mounts the satellite map with the pin, and keeps the
 * map and the two coordinate boxes in step both ways.
 * - Map → boxes: a click, a tap or the arrow keys pick a spot (onPick). A spot outside
 *   the Solomon Islands box is refused with a message and the pin stays put.
 * - Boxes → map: on change (not on every keystroke) the typed pair moves the pin and
 *   centres the map; a half-typed pair waits for the second box.
 * - Paste: a "lat, lon" pair pasted into either box fills both.
 * Read-only pages (data-readonly="true": a viewer, or a deleted project) get a map in
 * view mode and no box handling.
 * Idempotent: a second call on the same root does nothing.
 * @param {HTMLElement} root the [data-location-picker] element
 * @returns {object|null} the satmap handle (also stored as root.satmap), or null when
 *   the markup is incomplete or it was already set up
 */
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
  // Opening view: close in on the exact pin, a little wider on the rough public point,
  // or the Honiara area when nothing is set.
  const start = exact ? { ...exact, zoom: 17 } : publicPoint ? { ...publicPoint, zoom: 15 } : { ...HONIARA, zoom: 12 };

  const showError = (text) => {
    if (errorEl) errorEl.textContent = text;
  };
  const updatePublic = () => {
    if (publicEl) publicEl.textContent = publicLine(exactFromInputs(), publicPoint);
  };

  // Arrow keys can move the pin many times a second; the live region speaks at most
  // twice a second so a screen reader is not flooded.
  let lastLive = 0;
  const announce = (text) => {
    if (!liveEl) return;
    const now = Date.now();
    if (now - lastLive < 500) return;
    lastLive = now;
    liveEl.textContent = text;
  };

  // Tells the rest of the page (the unsaved-changes note in project-page.js) that a box
  // changed, as if the person had typed it.
  const fire = (input) => {
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  // True while onPick writes the boxes, so the change events it fires don't come back
  // through onTyped and move the map a second time.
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
    // The map asks before it moves the pin: returning false keeps the pin where it was.
    // `how` is 'key' for the arrow keys (announced), else a pointer.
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

  // Typed coordinates → the pin. Both boxes empty clears the pin (the Save then clears
  // the exact point; the public point stays, §69).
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
    // Pasting a pair ("-9.431234, 159.955678" or Google Maps' "(-9.43, 159.95)") fills
    // both boxes; a single number pastes normally.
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

// Auto-start on every picker in the page.
for (const root of document.querySelectorAll('[data-location-picker]')) initLocationPicker(root);
