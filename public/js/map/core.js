// The scroll-map tour's pure maths (§7.2–§7.5), ported from the Appendix C prototype:
// easing, the scroll timeline, the camera, the state at a scroll position, snapping,
// the record cleaner and the MapLibre style. §7 asks for these in one module "so the
// admin pin editor (§9.5) and tests reuse it" (the editor has since been removed; the
// tests still do): nothing here touches the DOM, so Node can import it as well as the
// browser.
//
// Port, not rewrite: every function body below is the prototype's line for line.
// The prototype kept the stage size, the pins and the timeline in script-wide `let`s;
// a module can't let its importers assign those, so they live here as exported live
// bindings (read them anywhere, change them only through setStage, setReduce and
// setPins). That is the only structural change.
//
// Camera values are [centreX, centreY, visible width] in map units (§7.5: 300 per
// degree, see coastline.js).
//
// Who imports it: tour.js (everything), the Node tests (tests/api/image-framing.test.js
// for clean()) and the browser tests, which import it inside the page
// (tests/e2e/helpers/tour.js) to read the timeline and the camera.
//
// The timeline in plain words: the scroll track is cut into segments: an intro (the
// country from above), a flight to stop 1, a hold on each stop, a flight between each
// pair of stops, a flight out, and the outro. Each segment has a length in "units";
// one unit is 52 % of the window's height of scrolling (storyHeight). evalState turns a
// position along the track (0..1) into what the page should show at that point.

import { PILLARS, ART } from "./art.js";
import { PATHS, BOUNDS, CX, K, unproj, toFC } from "./coastline.js";

/* ---------- Helpers (prototype) ---------- */
// clamp to [a, b]; eio ease-in-out cubic; eo ease-out cubic; back an ease-out that
// overshoots a little (the pins' pop-in); r2 rounds to 2 decimals.
export const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
export const eio = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
export const eo = t => 1 - Math.pow(1 - t, 3);
export const back = t => 1 + 2.7 * Math.pow(t - 1, 3) + 1.7 * Math.pow(t - 1, 2);
export const r2 = v => Math.round(v * 100) / 100;
// §7.10: counts are spelled out up to twelve ("Six projects across the islands").
// They are number formatting, like digits, so they stay in code rather than the CMS;
// the sentences around them are CMS texts with a {how_many} token.
export const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
export const word = n => WORDS[n] || String(n);

/* ---------- Shared state (the prototype's globals) ---------- */
/** Stage size in CSS pixels; `mobile` is §7.5's m = W ≤ 760. */
export let W = 0, H = 0, mobile = false;
/** Reduced motion (§7.11): the media query or the srca_motion cookie, set by tour.js. */
export let reduce = false;
/** The public pins in tour order, each a clean() record plus x, y in map units. */
export let pins = [], N = 0;
/** The timeline (§7.2): segments, total length, hold centres and the outro anchor. */
export let SEG = [], T = 1, HOLD = [], OUTRO_P = 1;
let cache = {};

// The prototype cleared the flight cache on resize and on rebuild (§7.5 "clear the
// cache on resize and on rebuild"); each setter does it, so no caller can forget.
export function setStage(w, h) { W = w; H = h; mobile = W <= 760; cache = {}; }
export function setReduce(on) { reduce = Boolean(on); cache = {}; }
export function setPins(list) { pins = list; N = pins.length; cache = {}; }
export function clearCache() { cache = {}; }
// The segment that contains track position u (in units); past the end, the last one.
export const segAt = u => SEG.find(s => u < s.start + s.len) || SEG[SEG.length - 1];

/* ---------- Scroll timeline built from the published pins ---------- */
// Segments in order, each {type, len, a, b, start}: a and b are stop indexes, -1 the
// overview and -2 the outro frame. HOLD is each stop's centre as a fraction of the
// track (where a click on a pin scrolls to); OUTRO_P is where the closing card is read.
// With no pins the track is just intro and outro.
export function buildTimeline() {
 SEG = []; T = 0;
 const add = (type, len, a, b) => { SEG.push({type, len, a, b, start: T}); T += len; };
 add("intro", 1.2);
 if (N) {
  add("fly", 1.1, -1, 0);
  for (let i = 0; i < N; i++) { add("hold", 1, i); if (i < N - 1) add("fly", 1.35, i, i + 1); }
  add("fly", 1.1, N - 1, -2);
 }
 add("outro", 1.2);
 HOLD = SEG.filter(s => s.type === "hold").map(s => (s.start + s.len / 2) / T);
 const o = SEG[SEG.length - 1]; OUTRO_P = (o.start + o.len * .55) / T;
}
/** §7.2 track height for a viewport height: one timeline unit is 52% of it. */
export const storyHeight = vh => Math.round(T * .52 * vh + vh);

/* ---------- Camera: [centreX, centreY, visible map width] in map units ---------- */
// overview: the whole country, fitted to the stage (a little narrower box on phones).
// outroFrame: the overview pulled back and shifted so the islands sit above the card.
// frameAt: a camera that puts pin p at screen point (tx, ty) at its own zoom (span).
// stopFrame: where a stop is framed (right of the card on desktop, above the bottom
// sheet on phones). holdFrame: the slow 6 % push-in while holding on a stop.
export function overview() {
 const x0 = mobile ? 200 : 0, x1 = mobile ? 3650 : 4180, y0 = 230, y1 = 2080;
 const s = Math.min(W * (mobile ? .98 : .9) / (x1 - x0), H * (mobile ? .6 : .82) / (y1 - y0));
 return [(x0 + x1) / 2, (y0 + y1) / 2, W / s];
}
export function outroFrame() { const o = overview(), w = o[2] * (mobile ? 1 : 1.08), s = W / w; return [o[0], o[1] + H * (mobile ? .17 : .15) / s, w]; }
export function frameAt(p, tx, ty, k = 1) { const s = Math.min(W, H) / p.span * k; return [p.x - (tx - W / 2) / s, p.y - (ty - H / 2) / s, W / s]; }
export function stopFrame(i) { const p = pins[i]; return frameAt(p, mobile ? W * .5 : W * (W > 1100 ? .64 : .7), mobile ? H * .27 : H * .5, mobile ? 1.1 : .68); }
export function holdFrame(i, t) {
 const f = stopFrame(i), p = pins[i], k = 1 - (reduce ? 0 : .06 * t);
 return [p.x + (f[0] - p.x) * k, p.y + (f[1] - p.y) * k, f[2] * k];
}
// Smooth zoom-and-pan (van Wijk & Nuij 2003, as in d3.interpolateZoom): pulls back, travels, dives in.
export function zoomPath(p0, p1, rho = 1.45) {
 const [ux0, uy0, w0] = p0, [ux1, uy1, w1] = p1, dx = ux1 - ux0, dy = uy1 - uy0, d2 = dx * dx + dy * dy, q2 = rho * rho, q4 = q2 * q2;
 if (d2 < 1e-9) { const S = Math.log(w1 / w0) / rho; return t => [ux0 + t * dx, uy0 + t * dy, w0 * Math.exp(rho * t * S)]; }
 const d1 = Math.sqrt(d2), b0 = (w1 * w1 - w0 * w0 + q4 * d2) / (2 * w0 * q2 * d1), b1 = (w1 * w1 - w0 * w0 - q4 * d2) / (2 * w1 * q2 * d1);
 const r0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0), r1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1), S = (r1 - r0) / rho;
 return t => { const s = t * S, u = w0 / (q2 * d1) * (Math.cosh(r0) * Math.tanh(rho * s + r0) - Math.sinh(r0)); return [ux0 + u * dx, uy0 + u * dy, w0 * Math.cosh(r0) / Math.cosh(rho * s + r0)]; };
}
// The camera path for one flight, memoised per pair of stops (zoomPath does real maths,
// and a flight is evaluated every frame while scrolling). The setters above empty the
// memo whenever the stage, motion setting or pins change.
export function flight(a, b) {
 const key = a + ">" + b;
 if (!cache[key]) { const A = a < 0 ? overview() : holdFrame(a, 1), B = b === -2 ? outroFrame() : b < 0 ? overview() : holdFrame(b, 0); cache[key] = {A, B, f: zoomPath(A, B)}; }
 return cache[key];
}
// The prototype's camera expressed as a MapLibre camera: centre in lon/lat, zoom from the visible width.
// Web Mercator shows 360° in 512 px at zoom 0, so the zoom that fits dlon degrees
// across W pixels is log2(360·W / (512·dlon)). Mercator stretches latitude a little
// at 9°S, which is why MapLibre and the canvas line up closely but not exactly.
export function toML(c) { const [lon, lat] = unproj(c[0], c[1]), dlon = c[2] / (CX * K); return {center: [lon, lat], zoom: Math.log2(360 * W / (512 * dlon))}; }

/* ---------- State for a scroll position ---------- */
// The page at track position p (0..1): the segment and how far into it (t), the camera,
// how open each card is (card[i], 0..1), the active stop, the intro and outro progress,
// and how much of the current route is drawn (routeT). Pure: same p, same answer.
// Under reduced motion every change is a cut, never an animation.
export function evalState(p) {
 const u = clamp(p) * T, seg = segAt(u), t = clamp((u - seg.start) / seg.len);
 const st = {seg, t, cam: null, card: new Array(N).fill(0), active: -1, intro: 1, outro: 0, routeT: 0};
 if (seg.type === "intro") {
  const o = overview(); st.intro = t; st.cam = reduce ? o : [o[0], o[1], o[2] * (1.14 - .14 * eio(t))];
 } else if (seg.type === "hold") {
  st.cam = holdFrame(seg.a, t); st.card[seg.a] = 1; st.active = seg.a;
 } else if (seg.type === "fly") {
  const {A, B, f} = flight(seg.a, seg.b), tt = eio(clamp((t - .12) / .76));
  if (reduce) st.cam = t < .5 ? A : B;
  else { const c = f(tt); c[2] *= 1 + .28 * Math.sin(Math.PI * tt); st.cam = c; } // extra pull-back so even short hops zoom out
  if (seg.a >= 0) st.card[seg.a] = 1 - eo(clamp(t / .2));
  if (seg.b >= 0) st.card[seg.b] = eo(clamp((t - .8) / .2));
  st.active = t < .5 ? seg.a : seg.b; st.routeT = tt;
 } else { st.cam = N ? outroFrame() : overview(); st.outro = eo(clamp(t / .35)); }
 return st;
}

/* ---------- Magnetic stops (§7.4) ---------- */
// The prototype read the scroll direction from a script-wide `dir`; it belongs to the
// page's scroll listener (tour.js), so it arrives as an argument: 1 down, -1 up.
// Returns the progress value to glide to, or null to stay. Inside the middle 80 % of a
// hold, stay; at its edges, pull back to its centre. During a flight, go on to the next
// stop (or the outro) when scrolling down, back to the previous one when scrolling up.
// The very start of the intro and the end of the outro are left alone.
export function snapTarget(p, dir) {
 const u = p * T, seg = segAt(u), t = (u - seg.start) / seg.len;
 if (p <= 0 || p >= 1) return null;
 if (seg.type === "hold") return t > .1 && t < .9 ? null : HOLD[seg.a]; // stops are magnetic
 if ((seg.type === "intro" && t < .25) || (seg.type === "outro" && t > .3)) return null;
 const pts = [...HOLD, OUTRO_P];
 if (dir > 0) return pts.find(x => x > p + 1e-4) ?? null;
 const prev = [0, ...pts].filter(x => x < p - 1e-4); return prev.length ? prev[prev.length - 1] : null;
}

/* ---------- Records ---------- */
// Records come from a shared database: treat every field as untrusted and coerce it.
// The prototype's clean() plus the fields the real card needs (porting map, "Card
// body"): the focus area's own name, the photo's description and pixel size, the first
// public metric, the project's address and the example flag. The server already validated and
// rounded all of it (§7.12 rule 5); this is the browser's own guard, because the
// same function also reads whatever the pin editor has typed so far. The metric keeps
// the server's ready-made valueText/unitText/asOfText (services/pins.js), so a card
// prints "1,250" and "Dec 1, 2026" exactly as the project page does.
export const PHOTO_ID = /^[A-Za-z0-9_.:-]{1,200}$/;
// Only this site's own project and business pages: a card link never leaves the site.
const SITE_PATH = /^\/(projects|our-businesses)\/[a-z0-9][a-z0-9-]{0,99}$/;
// A project's address, for the card's "Help with this project" (/get-involved?project=).
const SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/;
// Text is cut to the card's lengths here (title and area to 60, as the card form's own
// limits). The server's area_label may be up to 120 characters and a title can fall
// back to a project name of up to 120, so a longer title or area ends in "…" (still 60
// at most): the card, the pin's label, the rail and the "Stop n of N" announcement then
// show that words are missing. 60 stays the cap because the pin's label (.tip in
// tour.css) does not wrap.
export function clean(id, d) {
 d = d || {};
 const s = (v, n) => (typeof v === "string" ? v : "").trim().slice(0, n);
 const cut = (v, n) => { const t = s(v, 10000); return t.length > n ? t.slice(0, n - 1).trimEnd() + "\u2026" : t; };
 const num = v => (typeof v === "number" && isFinite(v)) ? v : (typeof v === "string" && v.trim() !== "" && isFinite(+v) ? +v : NaN);
 // A photo's pixel size, for the <img>'s width and height (§16); 0 when unknown.
 const px = v => { const n = num(v); return n >= 1 && n <= 10000 ? Math.round(n) : 0; };
 const lat = num(d.lat), lon = num(d.lon), m = d.metric && typeof d.metric === "object" ? d.metric : null;
 return {
  id: String(id), title: cut(d.title, 60), area: cut(d.area, 60), desc: s(d.desc, 280),
  pillar: PILLARS[d.pillar] ? d.pillar : "edu", art: ART[d.art] ? d.art : "tank",
  lat: lat >= BOUNDS.lat0 && lat <= BOUNDS.lat1 ? lat : NaN, lon: lon >= BOUNDS.lon0 && lon <= BOUNDS.lon1 ? lon : NaN,
  span: isFinite(num(d.span)) ? clamp(num(d.span), 200, 700) : 330,
  photo: typeof d.photo === "string" && PHOTO_ID.test(d.photo) ? d.photo : "", consent: d.consent === true, photoW: px(d.photoW), photoH: px(d.photoH),
  // The picture's framing (DECISIONS §62): [% across, % down] as whole numbers, or null.
  photoFocus: Array.isArray(d.photoFocus) && d.photoFocus.length === 2 && d.photoFocus.every(v => Number.isInteger(v) && v >= 0 && v <= 100) ? [d.photoFocus[0], d.photoFocus[1]] : null,
  status: ["draft", "published", "withdrawn"].includes(d.status) ? d.status : "draft",
  order: isFinite(num(d.order)) ? num(d.order) : 999, updatedAt: s(d.updatedAt, 40),
  focusName: s(d.focusName, 60), photoAlt: s(d.photoAlt, 500),
  metric: m && isFinite(num(m.value)) ? {label: s(m.label, 80), value: num(m.value), unit: s(m.unit, 40), asOf: s(m.asOf, 40), valueText: s(m.valueText, 40), unitText: s(m.unitText, 40), asOfText: s(m.asOfText, 40)} : null,
  url: typeof d.url === "string" && SITE_PATH.test(d.url) ? d.url : "", isExample: d.isExample === true,
  slug: typeof d.slug === "string" && SLUG.test(d.slug) ? d.slug : ""
 };
}
// placed: has a point inside the box. isPublic: what the tour shows (published, placed,
// titled, with an area). byOrder: tour order, as services/pins.js sortByTour.
export const placed = r => isFinite(r.lat) && isFinite(r.lon);
export const isPublic = r => r.status === "published" && placed(r) && r.title && r.area;
export const byOrder = (a, b) => a.order - b.order || a.title.localeCompare(b.title);

// The porting map's API adapter: one GeoJSON Feature of GET /api/public/map-pins (or
// the page's #pins-data copy of it, §11.1) through the same clean(). The API lists
// published pins only, and sends a photo only when it is publicly usable and its
// consent was confirmed (§7.10), so status and consent follow from being listed.
// The photo arrives as its /media/ address; clean() wants the bare id.
const MEDIA_URL = /^\/media\/([A-Za-z0-9_.:-]{1,200})(?:\?|$)/;
export function fromFeature(f) {
 const p = (f && f.properties) || {}, c = (f && f.geometry && f.geometry.coordinates) || [];
 const photo = typeof p.photo === "string" ? (MEDIA_URL.exec(p.photo) || [])[1] : undefined;
 return clean(p.id, {
  title: p.title, area: p.area, desc: p.desc, pillar: p.focus, focusName: p.focusName, art: p.art, span: p.span,
  lon: c[0], lat: c[1], photo, consent: Boolean(photo), photoAlt: p.photoAlt, photoW: p.photoWidth, photoH: p.photoHeight, photoFocus: p.photoFocus, metric: p.metric,
  url: p.projectUrl, slug: p.projectSlug, order: p.order, updatedAt: p.updatedAt, isExample: p.isExample, status: "published"
 });
}
/** Features with an id, cleaned: what onData() receives. */
export const fromCollection = fc => (fc && Array.isArray(fc.features) ? fc.features : [])
 .filter(f => f && f.properties && f.properties.id != null).map(fromFeature);

/* ---------- MapLibre style (§7.6) ---------- */
// The basemap is the same coastline as the canvas renderer, given to MapLibre as two
// GeoJSON sources built in the browser (no tile server, no outside request): reef and
// shelf bands are wide lines along the coast, then the land fill and its sand rim.
export const phys = (km, minPx) => { // a width that stays the same size on the ground, never thinner than minPx
 const px = z => Math.max(minPx, km * 1000 * Math.pow(2, z) / 77200);
 return ["interpolate", ["exponential", 2], ["zoom"], 4, px(4), 8, px(8), 12, px(12)];
};
// The prototype built this inside initML(); the pin editor draws the same basemap
// (§9.5), so it is a function both call. No background layer: the stage's gradient
// shows through.
export function mapStyle() {
 const [SB_D, NB_D] = PATHS.split("|");
 // Production: point this style at the self-hosted Protomaps file instead, e.g.
 // sources: {base: {type: "vector", url: "pmtiles://https://<your-cloudfront>/solomon-islands.pmtiles"}}
 // with the pmtiles protocol registered, and show "© OpenStreetMap contributors".
 const style = {version: 8, sources: {land: {type: "geojson", data: toFC(SB_D)}, near: {type: "geojson", data: toFC(NB_D)}}, layers: [
  {id: "near", type: "fill", source: "near", paint: {"fill-color": "rgba(120,152,142,0.3)"}},
  // Solid colour bands (lagoon mixed into the ocean colour): see-through wide lines streak where their segments overlap.
  {id: "shelf1", type: "line", source: "land", layout: {"line-join": "round", "line-cap": "round"}, paint: {"line-color": "#0e414b", "line-width": phys(26, 2)}},
  {id: "shelf2", type: "line", source: "land", layout: {"line-join": "round", "line-cap": "round"}, paint: {"line-color": "#134b53", "line-width": phys(12, 1.5)}},
  {id: "reef", type: "line", source: "land", layout: {"line-join": "round", "line-cap": "round"}, paint: {"line-color": "#1e5d62", "line-width": phys(2.6, 4)}},
  {id: "reef2", type: "line", source: "land", layout: {"line-join": "round", "line-cap": "round"}, paint: {"line-color": "#488486", "line-width": phys(1, 2)}},
  {id: "rim", type: "line", source: "land", layout: {"line-join": "round"}, paint: {"line-color": "#efe6d3", "line-width": ["interpolate", ["linear"], ["zoom"], 5, 2.4, 11, 5]}},
  {id: "land", type: "fill", source: "land", paint: {"fill-color": "#2f7656"}}
 ]};
 return style;
}
/** The prototype's map options (initML), without the container. */
export const MAP_OPTIONS = {center: [161, -9.3], zoom: 5, attributionControl: false, renderWorldCopies: false, fadeDuration: 0, minZoom: 3, maxZoom: 13, dragRotate: false, pitchWithRotate: false, touchPitch: false};
