// The canvas renderer (§7.6 "Canvas fallback renderer"), ported from the Appendix C
// prototype. It draws the same camera as MapLibre from the same coastline, and is
// used until MapLibre's `load` fires, whenever WebGL is missing, on slow connections
// (§7.12 rule 3), and on project pages (public/js/site/static-map.js, drawStaticMap);
// the pin editor that also used it is gone. The graticule and island labels are drawn
// here for both renderers, over whichever base map is showing.
//
// No network: the coastline is a constant in coastline.js and every colour is a
// literal or the page's --accent, so the map draws offline and with no tile server.
// Canvas text is invisible to screen readers: the tour's overlay canvas carries
// role="img" and a CMS label (tour-stage.ejs), and the project page's small map is
// aria-hidden beside the place name printed as text (project.ejs).
//
// drawCanvasBase, the graticule and the labels are the prototype's lines unchanged;
// what were script-wide variables there (the 2D context, the stage size, the pixel
// ratio, the camera) are parameters here, so several canvases can share the code.

import { PATHS, proj, unproj } from "./coastline.js";

// Path2D exists only in browsers, and only the drawing needs it: built on first use,
// so Node (tests, the server) can import this module for LABELS and the projections.
let coast = null;
export function coastPaths() {
 if (!coast) { const [SB_D, NB_D] = PATHS.split("|"); coast = {SB: new Path2D(SB_D), NB: new Path2D(NB_D)}; }
 return coast;
}

// [lon, lat, text, kind]: n = neighbour, i = island, s = sea (§7.6 table).
export const LABELS = [
 [155.2,-7.25,"Bougainville (PNG)","n"],[157.4,-6.72,"Choiseul","i"],[159.5,-7.66,"Santa Isabel","i"],[157.5,-8.92,"New Georgia","i"],
 [160.2,-10.13,"Guadalcanal","i"],[161.78,-8.75,"Malaita","i"],[161.95,-11.0,"Makira","i"],[160.3,-12.08,"Rennell","i"],
 [166.3,-12.1,"Santa Cruz Islands","i"],[157.7,-10.5,"Solomon Sea","s"],[164.2,-7.6,"Pacific Ocean","s"]
];

/**
 * Screen ↔ lon/lat for a camera drawn by this renderer (the prototype's project and
 * unproject when MapLibre is not in use).
 * @param {() => number[]} getCam the current camera [cx, cy, w]
 * @param {() => number[]} getSize the current stage size [W, H]
 */
export function canvasProjection(getCam, getSize) {
 return {
  project: (lon, lat) => { const cam = getCam(), [W, H] = getSize(); const [x, y] = proj(lon, lat), s = W / cam[2]; return [(x - cam[0]) * s + W / 2, (y - cam[1]) * s + H / 2]; },
  unproject: (sx, sy) => { const cam = getCam(), [W, H] = getSize(); const s = W / cam[2]; return unproj((sx - W / 2) / s + cam[0], (sy - H / 2) / s + cam[1]); }
 };
}

/** Ocean, neighbours, coastline halos, land and the sand rim, for camera `cam`. */
export function drawCanvasBase(octx, W, H, dpr, cam) {
 const {SB, NB} = coastPaths();
 // s: screen pixels per map unit; (ox, oy): where map unit (0, 0) lands on screen.
 // The ocean gradient is drawn in screen space, then the transform switches to map
 // space so the coastline paths are stroked and filled without converting a point.
 const s = W / cam[2], ox = W / 2 - cam[0] * s, oy = H / 2 - cam[1] * s;
 octx.setTransform(dpr, 0, 0, dpr, 0, 0);
 const g = octx.createRadialGradient(W * .5, H * .45, 0, W * .5, H * .45, Math.max(W, H) * .8);
 g.addColorStop(0, "#0c4655"); g.addColorStop(.6, "#072f3a"); g.addColorStop(1, "#041f28");
 octx.fillStyle = g; octx.fillRect(0, 0, W, H);
 octx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy); octx.lineJoin = octx.lineCap = "round";
 // Wide, faint strokes of the coastline read as reef and shallow water; the last two
 // are kept at least a few pixels wide however far the camera zooms out. Then the land,
 // and a sand rim stroked inside it (clip) so it never spills into the sea.
 const halo = (w, c) => { octx.lineWidth = w; octx.strokeStyle = c; octx.stroke(SB); };
 octx.fillStyle = "rgba(120,152,142,.3)"; octx.fill(NB);
 halo(70, "rgba(95,211,198,.05)"); halo(32, "rgba(95,211,198,.06)");
 halo(Math.max(7, 4 / s), "rgba(95,211,198,.17)"); halo(Math.max(2.6, 2 / s), "rgba(160,238,226,.38)");
 octx.fillStyle = "#2f7656"; octx.fill(SB);
 octx.save(); octx.clip(SB); octx.lineWidth = Math.max(1.4, 2.6 / s); octx.strokeStyle = "#efe6d3"; octx.stroke(SB); octx.restore();
}

/** Lines every 1° (2° when more than 12° of longitude show) with their °E / °S labels. */
export function drawGraticule(octx, W, H, project, unproject) {
 const [lonA, latA] = unproject(0, 0), [lonB, latB] = unproject(W, H), [lonC, latC] = unproject(W / 2, H / 2);
 const step = lonB - lonA > 12 ? 2 : 1;
 octx.beginPath(); octx.strokeStyle = "rgba(234,242,243,.07)"; octx.lineWidth = 1;
 octx.font = "600 11px 'Noto Sans', system-ui, sans-serif"; octx.fillStyle = "rgba(234,242,243,.34)"; octx.textBaseline = "middle"; octx.textAlign = "left";
 for (let lon = Math.ceil(lonA / step) * step; lon <= lonB; lon += step) { const x = Math.round(project(lon, latC)[0]) + .5; octx.moveTo(x, 0); octx.lineTo(x, H); octx.fillText(lon + "°E", x + 5, H - 14); }
 for (let lat = Math.floor(latA / step) * step; lat >= latB; lat -= step) { const y = Math.round(project(lonC, lat)[1]) + .5; octx.moveTo(0, y); octx.lineTo(W, y); octx.fillText(lat < 0 ? -lat + "°S" : lat > 0 ? lat + "°N" : "0°", 8, y - 9); }
 octx.stroke();
}

/**
 * Sea, neighbour and island names. `hide(X, kind)` drops a label; the tour uses it to
 * keep island names clear of the rail on desktop (§7.6: x > W − 150).
 */
export function drawLabels(octx, W, H, project, hide = () => false) {
 octx.textAlign = "center";
 for (const [lon, lat, txt, kind] of LABELS) {
  const [X, Y] = project(lon, lat);
  if (X < -240 || X > W + 240 || Y < -40 || Y > H + 40 || hide(X, kind)) continue;
  if (kind === "s") { octx.font = "600 22px 'Noto Sans', system-ui, sans-serif"; octx.fillStyle = "rgba(234,242,243,.24)"; }
  else if (kind === "n") { octx.font = "600 11px 'Noto Sans', system-ui, sans-serif"; octx.fillStyle = "rgba(234,242,243,.4)"; }
  else { octx.font = "600 11px 'Noto Sans', system-ui, sans-serif"; octx.fillStyle = "rgba(242,193,78,.8)"; }
  octx.fillText(txt, X, Y);
 }
}

/**
 * The accent colour as "r,g,b" for canvas strokes (porting map: "Read --accent at
 * startup; it defaults to coral"). The brand setting (§6.4) arrives as a hex value in
 * /brand.css; anything unreadable keeps the prototype's coral.
 * @param {Element} [el] where to read the custom property
 */
export function accentRGB(el = document.documentElement) {
 const v = getComputedStyle(el).getPropertyValue("--accent").trim();
 let m = /^#([0-9a-f]{6})$/i.exec(v);
 if (m) return [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16)).join(",");
 m = /^#([0-9a-f]{3})$/i.exec(v);
 if (m) return [...m[1]].map(c => parseInt(c + c, 16)).join(",");
 m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(v);
 return m ? `${m[1]},${m[2]},${m[3]}` : "255,107,87";
}

/**
 * A small still map centred on one place (§6.3 project pages: "a small static map (the
 * canvas renderer, §7.6)"). Same basemap, graticule and labels as the tour, framed as
 * the tour frames a stop (frameAt with the pin's zoom `span`), with the prototype's
 * pin dot in the accent colour. Redraws itself when its box changes size.
 * Privacy: it is given the project's public point (2 decimals, about 1 km), never the
 * exact spot; the project page prints only that rounded point.
 * @param {HTMLCanvasElement} canvas
 * @param {{lon: number, lat: number, span?: number}} place public (rounded) location
 */
export function drawStaticMap(canvas, {lon, lat, span = 700}) {
 const ctx = canvas.getContext("2d");
 const draw = () => {
  const W = canvas.clientWidth, H = canvas.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
  if (!W || !H) return;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  const [x, y] = proj(lon, lat), s = Math.min(W, H) / span, cam = [x, y, W / s];
  const {project, unproject} = canvasProjection(() => cam, () => [W, H]);
  drawCanvasBase(ctx, W, H, dpr, cam);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawGraticule(ctx, W, H, project, unproject);
  drawLabels(ctx, W, H, project);
  // The tour's pin, drawn rather than placed as a button: nothing here is interactive.
  const [px, py] = project(lon, lat);
  ctx.beginPath(); ctx.arc(px, py, 10, 0, 7); ctx.fillStyle = "#08323c"; ctx.fill();
  ctx.beginPath(); ctx.arc(px, py, 7, 0, 7); ctx.fillStyle = `rgb(${accentRGB(canvas)})`; ctx.fill();
 };
 draw();
 if (window.ResizeObserver) new ResizeObserver(draw).observe(canvas);
 if (document.fonts) document.fonts.ready.then(draw);
 return draw;
}
