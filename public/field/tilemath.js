// Pure map maths for the satellite viewer (satmap.js), the field Location block, the
// admin location picker and the server (src/services/location.js). No imports and no
// DOM, so node tests and the server can load it as-is.
//
// Web Mercator ("slippy map") tiles, 256 px, zoom z: the world is 256·2^z px wide.
// Coordinates are rounded the way Postgres rounds numeric: decimal-exact, half away
// from zero, so the public point the database derives (round(exact_lat, 2)) is the
// one the admin is shown before saving.

// Why it is shared: the admin picker shows the public point (2 decimals, about 1 km) next
// to the exact one before saving, and the server checks and stores the same numbers.
// Computing both with one function in the browser and on the server means what the
// admin sees is exactly what the database derives. Tested in
// tests/api/satmap-math.test.js.
export const TILE = 256;

/** The box every exact project point must be in (the projects CHECKs use the same numbers). */
export const SOLOMONS_BOUNDS = Object.freeze({ latMin: -12.9, latMax: -4.9, lonMin: 155.0, lonMax: 170.5 });

const MAX_LAT = 85.05112878;
const clampLat = (lat) => Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));

/**
 * World pixel coordinates of a point at zoom z.
 * @returns {{x: number, y: number}}
 */
// Latitude is clamped to Web Mercator's limit (about ±85°), where y would be infinite.
export function project(lat, lon, z) {
  const s = TILE * 2 ** z;
  const sin = Math.sin((clampLat(lat) * Math.PI) / 180);
  return {
    x: ((lon + 180) / 360) * s,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s,
  };
}

/**
 * The inverse of project().
 * @returns {{lat: number, lon: number}}
 */
export function unproject(x, y, z) {
  const s = TILE * 2 ** z;
  return {
    lat: (Math.atan(Math.sinh(Math.PI - (2 * Math.PI * y) / s)) * 180) / Math.PI,
    lon: (x / s) * 360 - 180,
  };
}

/** The tile holding a point. */
export function tileXY(lat, lon, z) {
  const p = project(lat, lon, z);
  return { x: Math.floor(p.x / TILE), y: Math.floor(p.y / TILE) };
}

/** The view's top-left corner in world px: integers, so tiles never leave hairline seams. */
function origin({ cx, cy, width, height }) {
  return { ox: Math.round(cx - width / 2), oy: Math.round(cy - height / 2) };
}

/**
 * Every tile a view needs, with its offset from the view's top-left corner.
 * @param {{z: number, cx: number, cy: number, width: number, height: number}} view
 *   cx, cy: the view centre in world px at zoom z
 * @returns {Array<{z: number, x: number, y: number, left: number, top: number, key: string}>}
 *   x is wrapped into the world (antimeridian); key keeps the unwrapped x, so two
 *   copies of one tile side by side are two images
 */
// Columns wrap around the world (x mod 2^z); rows past the poles are left out.
export function tilesInView(view) {
  const { z, width, height } = view;
  const { ox, oy } = origin(view);
  const n = 2 ** z;
  const x0 = Math.floor(ox / TILE);
  const x1 = Math.floor((ox + width - 1) / TILE);
  const y0 = Math.max(0, Math.floor(oy / TILE));
  const y1 = Math.min(n - 1, Math.floor((oy + height - 1) / TILE));
  const out = [];
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      out.push({ z, x: ((x % n) + n) % n, y, left: x * TILE - ox, top: y * TILE - oy, key: `${z}/${x}/${y}` });
    }
  }
  return out;
}

/** A point's position in px inside the view (0,0 = its top-left corner). */
export function toScreen(view, lat, lon) {
  const { ox, oy } = origin(view);
  const p = project(lat, lon, view.z);
  return { x: p.x - ox, y: p.y - oy };
}

/** The point under view px (sx, sy). */
export function fromScreen(view, sx, sy) {
  const { ox, oy } = origin(view);
  return unproject(ox + sx, oy + sy, view.z);
}

/** The tile URL: {z}, {x} and {y} replaced; everything else (the key) kept. */
export function fillTemplate(template, { z, x, y }) {
  return String(template).replaceAll('{z}', String(z)).replaceAll('{x}', String(x)).replaceAll('{y}', String(y));
}

// Up to three integer digits (longitudes reach 180) and any number of decimals.
const DECIMAL = /^-?\d{1,3}(\.\d*)?$/;

/**
 * Integer micro-degrees, decimal-exact: '-9.4312345' → -9431235 (half away from zero at
 * the 7th decimal, as Postgres stores numeric(9,6)). Strings are trimmed, a U+2212
 * minus becomes '-', a leading '+' is dropped. Numbers go through toFixed(7) first.
 * Anything else (exponents, commas, empty) → NaN.
 * @param {string|number} value
 */
export function toMicro(value) {
  let s;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return NaN;
    s = value.toFixed(7);
  } else if (typeof value === 'string') {
    s = value.trim().replace(/−/g, '-').replace(/^\+/, '');
  } else {
    return NaN;
  }
  if (!DECIMAL.test(s)) return NaN;
  const negative = s.startsWith('-');
  const [int, frac = ''] = s.replace('-', '').split('.');
  const digits = frac.padEnd(7, '0');
  // Whole micro-degrees from the first six decimals, then round on the seventh. Working on
  // the digits as text avoids binary floating point (0.1 + 0.2 style) errors.
  let micro = Number(int) * 1e6 + Number(digits.slice(0, 6));
  if (Number(digits[6]) >= 5) micro += 1;
  return negative && micro !== 0 ? -micro : micro;
}

/** A coordinate rounded to 6 decimals (what numeric(9,6) stores). */
export function roundExact(v) {
  return toMicro(v) / 1e6;
}

/**
 * The public point: round to 6 decimals, then to 2, half away from zero, exactly as
 * Postgres round(numeric(9,6), 2) does on the stored value.
 */
export function roundPublic(v) {
  const m = toMicro(v);
  if (Number.isNaN(m)) return NaN;
  const h = Math.floor((Math.abs(m) + 5000) / 10000);
  return h === 0 ? 0 : (Math.sign(m) * h) / 100;
}

/** '-9.431234' (6 decimals) or '-9.43' (2): an exact fixed string, ASCII minus. */
export function formatCoord(v, decimals = 6) {
  if (decimals === 2) {
    const r = roundPublic(v);
    return Number.isNaN(r) ? '' : r.toFixed(2);
  }
  const m = toMicro(v);
  if (Number.isNaN(m)) return '';
  const a = Math.abs(m);
  return `${m < 0 ? '-' : ''}${Math.floor(a / 1e6)}.${String(a % 1e6).padStart(6, '0')}`;
}

/** Inclusive box test. */
export function inBounds(lat, lon, b = SOLOMONS_BOUNDS) {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= b.latMin && lat <= b.latMax && lon >= b.lonMin && lon <= b.lonMax;
}

/**
 * "-9.431234, 159.955678", "(−9.43 159.95)" (Google Maps' right-click copy) → {lat, lon},
 * or null when it is not two plausible coordinates.
 */
// For pasting a point copied from a maps app into the admin's coordinate boxes.
export function parseCoordPair(text) {
  if (typeof text !== 'string') return null;
  const s = text.trim().replace(/−/g, '-').replace(/^[([]\s*/, '').replace(/\s*[)\]]$/, '');
  const parts = s.split(/\s*[,;]\s*|\s+/).filter(Boolean);
  if (parts.length !== 2) return null;
  const [lat, lon] = parts.map((p) => roundExact(p));
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

/** 'android' | 'ios' | 'other', for the Directions link. */
export function platformOf(userAgent = '', maxTouchPoints = 0) {
  const ua = String(userAgent);
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)) return 'ios';
  return 'other';
}

/**
 * Opens the phone's own maps app at the spot: a geo: link on Android, Apple Maps on
 * iOS, Google Maps elsewhere. Six decimals.
 */
// The label is URL-encoded, so a project name cannot break out of the link.
export function directionsUrl(lat, lon, { label = '', platform = 'other' } = {}) {
  const ll = `${formatCoord(lat)},${formatCoord(lon)}`;
  const name = encodeURIComponent(label || '');
  if (platform === 'android') return `geo:${ll}?q=${ll}${name ? `(${name})` : ''}`;
  if (platform === 'ios') return `https://maps.apple.com/?ll=${ll}&q=${name || ll}`;
  return `https://www.google.com/maps/search/?api=1&query=${formatCoord(lat)}%2C${formatCoord(lon)}`;
}
