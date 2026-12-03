// The offline mini-map on the project screen (§10.2 screen 3). It is the §7.6 canvas
// renderer drawing the precached coastline from coastline.js: no map library and no
// tiles (§10.12), so it works in airplane mode and costs ~9 KB once.

// Who calls it: satmap.js renderFallback, whenever the satellite tiles cannot show
// (offline, no provider configured, tiles failing, Data Saver). coastline.js is the
// public site's map data (precached by sw.js), so the island shapes are the same ones
// the website's map draws. All colours are drawn on a canvas, so the CSP style rules do
// not apply here, and the canvas is aria-hidden or named by its container (satmap.js).
import { PATHS, proj, KM } from '/js/map/coastline.js';

const [SB_D, NB_D] = PATHS.split('|');
let SB = null;
let NB = null;

// Narrowest view, in map units (~0.37 km each, §7.5): about 130 km across, enough to
// show the island around the project rather than a featureless patch of land or sea.
const MIN_W = 360;
// The whole country (the tour's overview width), the widest a mini-map ever gets.
const MAX_W = 4500;
// A GPS fix this far outside the islands (a phone abroad, a bad fix) is left out of the
// framing, so the project area stays readable.
const NEAR = { lon0: 150, lon1: 175, lat0: -16, lat1: 0 };

const near = (p) => p && p.lon >= NEAR.lon0 && p.lon <= NEAR.lon1 && p.lat >= NEAR.lat0 && p.lat <= NEAR.lat1;

/** Great-circle distance in km. Public project points are rounded to ~1 km (§2.7), so this is "about". */
export function distanceKm(a, b) {
  const R = 6371;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// The view [centre x, centre y, width] in coastline units: the whole country with no
// point, else a box around the project's star and the GPS dot.
function camera(points, W, H) {
  if (!points.length) return [2090, 1155, 4180];
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  // 1.6× the span leaves room around both markers; height is converted to width units.
  const w = Math.min(MAX_W, Math.max(MIN_W, (x1 - x0) * 1.6, ((y1 - y0) * 1.6 * W) / H));
  return [(x0 + x1) / 2, (y0 + y1) / 2, w];
}

// A five-pointed star path (the project's spot), radius r in screen px.
function star(ctx, x, y, r) {
  ctx.beginPath();
  for (let i = 0; i < 10; i += 1) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.45 : r;
    ctx.lineTo(x + rr * Math.cos(a), y + rr * Math.sin(a));
  }
  ctx.closePath();
}

/**
 * Draw the mini-map. Call again on resize or when the GPS fix changes.
 * @param {HTMLCanvasElement} canvas  sized by CSS; the bitmap follows devicePixelRatio
 * @param {{area?: {lat:number, lon:number}|null, me?: {lat:number, lon:number, accuracy?:number}|null}} where
 */
export function drawMiniMap(canvas, { area = null, me = null } = {}) {
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  if (!W || !H) return;
  // Capped at 2: a 3× bitmap triples the fill cost on a cheap phone for no visible gain.
  const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  SB ??= new Path2D(SB_D);
  NB ??= new Path2D(NB_D);

  const areaXY = area ? proj(area.lon, area.lat) : null;
  const meXY = near(me) ? proj(me.lon, me.lat) : null;
  const cam = camera([areaXY, meXY].filter(Boolean), W, H);
  const s = W / cam[2];
  const ox = W / 2 - cam[0] * s;
  const oy = H / 2 - cam[1] * s;
  const ctx = canvas.getContext('2d');

  // Base layers exactly as the §7.6 canvas fallback (drawCanvasBase in Appendix C).
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const g = ctx.createRadialGradient(W * 0.5, H * 0.45, 0, W * 0.5, H * 0.45, Math.max(W, H) * 0.8);
  g.addColorStop(0, '#0c4655');
  g.addColorStop(0.6, '#072f3a');
  g.addColorStop(1, '#041f28');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
  ctx.lineJoin = ctx.lineCap = 'round';
  const halo = (w, c) => {
    ctx.lineWidth = w;
    ctx.strokeStyle = c;
    ctx.stroke(SB);
  };
  ctx.fillStyle = 'rgba(120,152,142,.3)';
  ctx.fill(NB);
  halo(70, 'rgba(95,211,198,.05)');
  halo(32, 'rgba(95,211,198,.06)');
  halo(Math.max(7, 4 / s), 'rgba(95,211,198,.17)');
  halo(Math.max(2.6, 2 / s), 'rgba(160,238,226,.38)');
  ctx.fillStyle = '#2f7656';
  ctx.fill(SB);
  ctx.save();
  ctx.clip(SB);
  ctx.lineWidth = Math.max(1.4, 2.6 / s);
  ctx.strokeStyle = '#efe6d3';
  ctx.stroke(SB);
  ctx.restore();

  // Markers in screen pixels so they keep their size at every zoom.
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const toScreen = ([x, y]) => [ox + x * s, oy + y * s];
  if (meXY) {
    const [x, y] = toScreen(meXY);
    const accPx = me.accuracy ? (me.accuracy / 1000 / KM) * s : 0;
    if (accPx > 8) {
      ctx.beginPath();
      ctx.arc(x, y, Math.min(accPx, W), 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(95,211,198,.18)';
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fillStyle = '#1a73e8';
    ctx.fill();
  }
  if (areaXY) {
    const [x, y] = toScreen(areaXY);
    star(ctx, x, y, 12);
    ctx.fillStyle = '#f2c14e';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#123a52';
    ctx.stroke();
  }
}
