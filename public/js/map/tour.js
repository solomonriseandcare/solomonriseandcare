// The Home page's scroll-map tour (§7), ported from the Appendix C prototype. The
// prototype is the source of truth for how the tour looks, moves and feels: apply(),
// rebuild(), resize(), the scroll smoothing and snapping, go(), scrollToY(),
// jumpToStop(), initML(), the route drawing and frame() are its code, in its order.
// What changed is what the porting map lists, and each change is marked "Port:":
//   - ES modules: the maths in core.js, the markup in art.js, the canvas renderer in
//     canvas.js, the §7.8 pin–card link in connector.js; the admin half went to the
//     staff-only pin editor (/admin/map, §9.5), so every adminOpen branch is gone
//     (that editor is gone too since the redesign: the map card is on each project's
//     page now, services/pins.js setProjectFeature);
//   - the data layer is an API adapter (§7.10): the page's #pins-data first, then
//     GET /api/public/map-pins every 30 s with If-None-Match while the page is visible,
//     each feature through the same clean() and the same onData();
//   - visitor-facing words come from the CMS (#tour-strings, §7.13);
//   - MapLibre and Lenis are self-hosted and injected after first paint, MapLibre not
//     at all on slow connections or without WebGL (§7.12 rule 3);
//   - the accent colour is read from --accent at start-up (§6.4).
// Added for the real site: the "Reduce motion" toggle and its cookie (§7.11), the
// pin–card link and two-way highlight (§7.8), and the static layout the editor uses
// (§7.1 "Edit mode").
//
// Where it runs: Home only. boot.js imports it when the page has #stage. The markup it
// drives comes from src/views/public/home.ejs and its tour partials: #story (the tall
// scroll track), #stage (the sticky map box), #map (MapLibre's container), #ov (the
// overlay canvas), #pins, #dots, #cards, #rail, the hero, cue, outro and HUD elements,
// and three JSON islands: #pins-data (the API's FeatureCollection, printed by the
// server), #project-dots and #tour-strings (the CMS words). Elements are found by id.
//
// How it works, in one breath: the page's scroll position inside #story becomes a
// progress value p from 0 to 1 (readProg); core.js turns p into a state (which stop,
// which card is open and by how much, where the camera is: evalState); apply() draws
// that state every animation frame (canvas or MapLibre underneath, the overlay on top,
// pins and cards moved with transforms). Clicking a pin, a rail button or a card arrow
// scrolls the page to that stop's position, and the same loop flies the camera there.
//
// What it sends to the server: only GET /api/public/map-pins every 30 s (with
// If-None-Match, credentials same-origin so staff previews work) and the GETs for
// /media/:id photos and the self-hosted /vendor scripts. Nothing is posted. The only
// thing it stores is the srca_motion cookie.
//
// Without JavaScript the page shows the static layout (tour.css html:not(.js)): the
// hero, the cue and the closing panel with its links, one under another; the projects
// themselves are on the Projects pages, which need no script. Offline (a dropped
// connection) the tour keeps the pins it has; a failed poll is logged and the next one
// tries again.
//
// Home no longer has the Featured list under the tour (no .item[data-pin] is rendered),
// so the ".item" branches below (stopOf, onPoint) and tour.css's .list / .item rules are
// kept but have nothing to act on today.

import { proj, unproj, KM } from "./coastline.js";
import {
 clamp, eio, eo, back, word, W, H, mobile, reduce, pins, N, SEG, HOLD, OUTRO_P,
 setStage, setReduce, setPins, clearCache, buildTimeline, storyHeight, overview, evalState, snapTarget, toML,
 isPublic, byOrder, fromCollection, mapStyle, MAP_OPTIONS
} from "./core.js";
import { esc, fill, ARROW, artHTML, cardBody, exampleBadge, withoutExampleWords } from "./art.js";
import { drawCanvasBase, drawGraticule, drawLabels, accentRGB } from "./canvas.js";
import { cardBox, drawConnector } from "./connector.js";

// The tour's own layout (tour.css) applies once <html> has the "js" class; without it
// the page keeps the static, script-free layout. nav.js sets it too; setting it here
// keeps the tour from depending on another module having run first.
document.documentElement.classList.add("js");

/* ---------- Helpers ---------- */
const $ = id => document.getElementById(id);
// Read a <script type="application/json"> island; null when missing or broken, so a bad
// payload degrades to "no data" instead of stopping the script.
const readJSON = id => { const el = $(id); if (!el) return null; try { return JSON.parse(el.textContent); } catch (e) { return null; } };

// Port: visitor-facing words (§7.12 rule 7). home.ejs prints the CMS texts the script
// needs as JSON; S is keyed by block key, so a swapped text keeps its data-cms-key.
const S = readJSON("tour-strings") || {};
const t = (key, vars) => fill(S[key] ?? "", vars);
const setText = (el, key, vars) => { if (!el) return; el.textContent = t(key, vars); el.dataset.cmsKey = key; };
const CARD_WORDS = {seeProject: S["home.featured.see_project"], metricLine: S["home.tour.metric_line"], help: S["project.help.label"]};

// §7.11: reduced motion follows the visitor's system setting unless they chose
// otherwise with the toggle, which the srca_motion cookie remembers for a year (§14).
const motionChoice = (document.cookie.match(/(?:^|;\s*)srca_motion=(reduce|full)(?:;|$)/) || [])[1];
setReduce(motionChoice ? motionChoice === "reduce" : matchMedia("(prefers-reduced-motion: reduce)").matches);
document.documentElement.classList.toggle("tour-reduced", reduce);

/* ---------- State ---------- */
const story = $("story"), stage = $("stage"), ov = $("ov"), octx = ov.getContext("2d"), pinsEl = $("pins"), dotsEl = $("dots");
// Whether example projects carry their "Example" label (§2.3). An admin can turn the
// labels off (Website → Projects on the website, "Mark example projects with an Example
// label"; DECISIONS §151): home.ejs then prints data-example-labels="0" on #story, and
// the tour treats every stop and dot as a normal one: no badge on a card, no "(Example)"
// after a dot's name, no hero chip, the usual closing words and no note.
const LABEL_EXAMPLES = story.dataset.exampleLabels !== "0";
// Every other published project as a small red dot, unnumbered and never flown to (user
// request, 2026-12-01): name, point and example flag, from home.ejs's #project-dots.
// Hovering one shows its name, followed by "(Example)" (global.example_badge) for an
// example project (§2.3, D7: every example record is badged) while the labels are on
// (LABEL_EXAMPLES); they are decoration for screen readers, who have Our impact's list.
const DOTS = (readJSON("project-dots") || [])
 .map(d => ({name: typeof d.name === "string" ? d.name.slice(0, 120) : "", lat: Number(d.lat), lon: Number(d.lon), isExample: d.isExample === true}))
 .filter(d => d.name && Number.isFinite(d.lat) && Number.isFinite(d.lon));
const dotExample = ` (${esc(S["global.example_badge"] || "Example")})`;
if (dotsEl) dotsEl.innerHTML = DOTS.map(d => `<span class="dot"><span class="tip">${esc(d.name)}${LABEL_EXAMPLES && d.isExample ? dotExample : ""}</span></span>`).join("");
const dotEls = dotsEl ? [...dotsEl.children] : [];
// §7.1 "Edit mode": in the visual editor the tour is laid out statically (tour.css
// .story--static), so the script draws the map once and never drives anything by scroll.
const staticMode = story.classList.contains("story--static");
let all = null, cards = [], pinEls = [], railBtns = [];
let dpr = 1, vhForLen = 0, cam = [2090, 1155, 4500], lastSt = null;
let ml = null, useML = false;
// Port: "Read --accent at start-up; it defaults to coral". The canvas can't read CSS
// variables while drawing, so the route and the §7.8 connector take this copy.
const rgb = accentRGB();
let hl = -1; // §7.8 rule 5: the stop whose pin or card is hovered or focused
// Layout drawOverlay needs, read on resize and rebuild rather than in every frame: how
// far below the stage's top the fixed top bar leaves things in clear view, the rail's
// left edge and each pin label's width (filled in as labels are first placed, and
// emptied when the pins or the fonts change).
let clearTop = 0, railX = 0, tipW = [];

/* ---------- Map: MapLibre when it loads, the canvas chart until then (and as the fallback) ---------- */
// lon/lat → stage pixels and back, through whichever renderer is drawing. Everything
// placed over the map (pins, dots, routes, labels) goes through these two, so the
// overlay lines up with both base maps.
const project = (lon, lat) => {
 if (useML) { const q = ml.project([lon, lat]); return [q.x, q.y]; }
 const [x, y] = proj(lon, lat), s = W / cam[2]; return [(x - cam[0]) * s + W / 2, (y - cam[1]) * s + H / 2];
};
const unproject = (sx, sy) => {
 if (useML) { const q = ml.unproject([sx, sy]); return [q.lng, q.lat]; }
 const s = W / cam[2]; return unproj((sx - W / 2) / s + cam[0], (sy - H / 2) / s + cam[1]);
};
// Start MapLibre in #map once its script has loaded. Until its `load` event the canvas
// keeps drawing; after it, useML switches projection and drawing over. Any error while
// creating it leaves the canvas in charge for good.
function initML() {
 if (!window.maplibregl || ml) return;
 try {
  ml = new maplibregl.Map(Object.assign({container: "map", style: mapStyle()}, MAP_OPTIONS));
  interact(false);
  // Port: the map is decoration under the overlay canvas, which carries the role and
  // label (§7.11 "The map div is aria-hidden"). MapLibre makes its own canvas
  // focusable, which would add an invisible stop to the tab order.
  ml.getCanvas().tabIndex = -1;
  ml.on("load", () => { useML = true; dirty = true; });
  ml.on("render", () => { if (useML) drawOverlay(lastSt); });
  ml.on("error", e => { console.warn("Map:", e && e.error ? e.error.message : e); });
 } catch (e) { ml = null; useML = false; }
}
// The tour drives the camera from the scroll, so MapLibre's own pan, zoom and keyboard
// handlers stay off (a drag on the map scrolls the page as normal).
function interact(on) {
 if (!ml) return;
 [ml.dragPan, ml.scrollZoom, ml.doubleClickZoom, ml.touchZoomRotate, ml.keyboard, ml.boxZoom].forEach(h => on ? h.enable() : h.disable());
 if (on) ml.touchZoomRotate.disableRotation();
}
// The dashed route from stop a to stop b: a quadratic curve bowed to one side (the
// control point is the midpoint pushed out by 18 % of the distance), drawn up to
// fraction t of its length, with a dot at the moving end while it is still drawing.
function route(a, b, t, alpha) {
 const A = pins[a], B = pins[b], dx = B.x - A.x, dy = B.y - A.y, cx = (A.x + B.x) / 2 - dy * .18, cy = (A.y + B.y) / 2 + dx * .18;
 const pt = u => project(...unproj((1 - u) * (1 - u) * A.x + 2 * (1 - u) * u * cx + u * u * B.x, (1 - u) * (1 - u) * A.y + 2 * (1 - u) * u * cy + u * u * B.y));
 octx.beginPath(); const s0 = pt(0); octx.moveTo(s0[0], s0[1]);
 for (let k = 1; k <= 48; k++) { const u = Math.min(k / 48, t), q = pt(u); octx.lineTo(q[0], q[1]); if (u >= t) break; }
 octx.setLineDash([5, 6]); octx.lineWidth = 1.7; octx.strokeStyle = `rgba(${rgb},${alpha})`; octx.stroke(); octx.setLineDash([]);
 if (t < 1) { const q = pt(t); octx.beginPath(); octx.arc(q[0], q[1], 3.5, 0, 7); octx.fillStyle = `rgb(${rgb})`; octx.fill(); }
}
// Graticule, routes, labels and pin positions, drawn over whichever base map is showing.
// Called from apply() for the canvas and from MapLibre's `render` event, so the overlay
// redraws whenever either base map does. Routes already flown stay faint (.42); the one
// being flown is drawn bright up to routeT.
function drawOverlay(st) {
 octx.setTransform(dpr, 0, 0, dpr, 0, 0);
 if (useML) octx.clearRect(0, 0, W, H);
 drawGraticule(octx, W, H, project, unproject);
 if (st) {
  SEG.forEach(sg => { if (sg.type === "fly" && sg.a >= 0 && sg.b >= 0 && sg.start + sg.len <= st.seg.start + 1e-6) route(sg.a, sg.b, 1, .42); });
  if (st.seg.type === "fly" && st.seg.a >= 0 && st.seg.b >= 0 && st.routeT > 0) route(st.seg.a, st.seg.b, st.routeT, .95);
 }
 drawLabels(octx, W, H, project, (X, kind) => !mobile && st && kind === "i" && X > W - 150);
 if (st) {
  const inA = st.seg.type === "intro" ? st.intro : 1;
  // Port: the prototype staggered the pop-in by .07 per pin, which leaves pins from
  // the eleventh on at scale 0 for good; past seven pins the stagger shrinks so the
  // last one still lands as the intro ends. Up to seven pins it is the prototype's.
  const lag = Math.min(.07, .45 / Math.max(1, N - 1));
  // Where each open card is drawn: its connector starts there, and a pin under it is
  // hidden from sight, so it leaves the tab order below.
  const boxes = cards.map((c, i) => (st.card[i] || 0) > .001 ? cardBox(c.el, st.card[i], {mobile, reduce}) : null);
  const focused = document.activeElement, top = staticMode ? 0 : clearTop;
  // The other projects' dots arrive with the pins and sit under them.
  const dk = reduce ? (inA > .4 ? 1 : 0) : eo(clamp((inA - .3) / .4));
  dotEls.forEach((el, i) => {
   const [x, y] = project(DOTS[i].lon, DOTS[i].lat);
   el.style.visibility = dk > .01 ? "visible" : "hidden";
   el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) scale(${dk.toFixed(3)})`;
  });
  pinEls.forEach((el, i) => {
   const k = reduce ? (inA > .4 ? 1 : 0) : back(clamp((inA - .3 - i * lag) / .25)), [x, y] = project(pins[i].lon, pins[i].lat);
   el.style.visibility = k > .01 ? "visible" : "hidden";
   el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) scale(${k.toFixed(3)})`;
   el.classList.toggle("on", i === st.active);
   // Port (§7.8 rule 4): during holds the other pins dim to 45 %, except one that has
   // keyboard focus, whose focus ring would fade below 3:1 with it (WCAG 1.4.11).
   el.style.opacity = st.seg.type === "hold" && i !== st.active && el !== focused ? ".45" : "";
   // Port (§7.11, WCAG 2.4.3 and 2.4.11): only a pin wholly on the stage, below the
   // fixed top bar and not under an open card, is in the tab order. The camera leaves
   // most pins far off the stage, and tabbing onto one made the browser scroll it into
   // view: the page, so the tour jumped to another stop, and the stage itself.
   const reach = k > .01 && x >= 22 && x <= W - 22 && y >= top + 22 && y <= H - 22 && !boxes.some(b => b && x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1);
   if (!staticMode && el.tabIndex !== (reach ? 0 : -1)) el.tabIndex = reach ? 0 : -1;
   if (i === st.active || i === hl) placeTip(el, i, x);
   // Port (§7.8 rules 2–3): each open card's line, ring and notch, following the pin.
   if (boxes[i]) drawConnector(octx, {box: boxes[i], px: x, py: y, a: st.card[i], mobile, reduce, active: i === st.active, hl: i === hl, rgb});
  });
 }
}
// Port (§7.8 rule 4): the active pin now shows its title for good, where the prototype
// showed it only on hover, so the label must stay on the stage. It sits beside the pin,
// as the prototype drew it, while there is room before the stage's edge (the rail's, on
// desktop); otherwise it is centred above the pin, clear of the connector, which comes
// in from the side on desktop and from below on a phone.
const TIP_X = 12; // the label starts 34 px into the 44 px pin: 12 px right of its centre
function placeTip(el, i, x) {
 const tip = el.firstElementChild;
 if (tipW[i] == null) { el.classList.remove("tip-up"); tipW[i] = tip.offsetWidth; }
 const up = x + TIP_X + tipW[i] > (mobile || !railX ? W : railX) - 8;
 el.classList.toggle("tip-up", up);
 if (!up) return;
 // tour.css caps a label above a pin at the stage's width less 32 px; it is moved
 // sideways just enough to keep 16 px from either edge.
 const w = Math.min(tipW[i], W - 32), left = x - w / 2;
 tip.style.setProperty("--tip-dx", (clamp(left, 16, W - 16 - w) - left).toFixed(1) + "px");
}

/* ---------- Apply a scroll state to the page ---------- */
// apply(st) is the one place that writes to the page each frame: the base map, the
// cards' shutter (clip-path, opacity, transform), the hero's fade, the cue, veil,
// outro, rail, the scale bar and position readout, and the live region. It only writes
// styles; reading layout is kept to the few values it needs, so frames stay cheap.
const w1 = $("w1"), w2 = $("w2"), heroEl = $("hero"), his = [...heroEl.querySelectorAll(".hi")], cue = $("cue"), veil = $("veil"), outro = $("outro"), rail = $("rail"), live = $("live");
let lastActive = -2, lastKm = "";
// Port (§16 "no large downloads"): a card's photo is fetched as its stop comes near, one
// stop ahead of the visitor either way (the next stop while holding on one, the target
// of a flight as it starts, the first stop once the intro is under way), instead of
// every card's full-size photo with the page (art.js artHTML, `defer`).
function loadNear(st) {
 const s = st.seg, near = s.type === "hold" ? [s.a - 1, s.a, s.a + 1] : s.type === "fly" ? [s.a, s.b] : s.type === "intro" && st.intro > 0 ? [0] : [];
 for (const i of near) {
  const c = cards[i];
  if (c && c.img) { c.img.src = c.img.dataset.src; c.img.removeAttribute("data-src"); c.img = null; }
 }
}
function apply(st) {
 lastSt = st; cam = st.cam;
 // MapLibre redraws on its own frame and calls drawOverlay from its `render` event; the
 // canvas is drawn here, base first and overlay on top.
 if (useML) { ml.jumpTo(toML(cam)); ml.triggerRepaint(); } else { drawCanvasBase(octx, W, H, dpr, cam); drawOverlay(st); }
 loadNear(st);
 cards.forEach((c, i) => {
  // a is how open card i is (0 closed, 1 open). A closed card is hidden, inert and
  // aria-hidden, so its links and buttons are out of the tab order and the reading
  // order; those three are written only when the state flips, not every frame.
  const a = st.card[i] || 0, show = a > .001;
  if (show !== c.vis) { c.vis = show; c.el.style.visibility = show ? "visible" : "hidden"; c.el.inert = !show; c.el.setAttribute("aria-hidden", String(!show)); }
  if (!show) return;
  if (reduce) { c.el.style.opacity = a; return; }
  const ins = ((1 - eo(a)) * 49).toFixed(2); // shutter opens fast, closes late
  c.el.style.clipPath = `inset(${ins}% 0 ${ins}% 0 round 18px)`;
  c.el.style.opacity = Math.min(1, a * 1.8);
  c.el.style.transform = `translate3d(${((1 - a) * -14).toFixed(1)}px,calc(var(--base) + ${((1 - a) * 16).toFixed(1)}px),0) scale(${(.95 + .05 * a).toFixed(3)})`;
  if (c.art) c.art.style.transform = `scale(${(1.16 - .16 * a).toFixed(3)})`;
  c.st.forEach((e, j) => { const b = clamp((a - .18 - j * .05) / (.82 - j * .05)); e.style.opacity = b; e.style.transform = `translateY(${((1 - b) * 12).toFixed(1)}px)`; });
 });
 const it = st.seg.type === "intro" ? st.intro : 1;
 heroEl.style.visibility = it < 1 ? "visible" : "hidden";
 if (it < 1) {
  const e = eio(it), m = reduce ? 0 : e * 42;
  w1.style.transform = `translateX(${-m}vw)`; w2.style.transform = `translateX(${m}vw)`;
  w1.style.opacity = w2.style.opacity = 1 - clamp(it * 1.5);
  // Port: once faded out, the hero's lines leave the tab order and the reading order too.
  his.forEach(h => { const o = 1 - clamp(it * 2.4); h.style.opacity = o; h.style.visibility = o > 0 ? "" : "hidden"; });
 }
 // The scroll hint stays through the whole tour (user request, 2026-12-01) and fades
 // only as the closing card appears. On phones each project card is a bottom sheet, so
 // the hint sits just above whichever card is showing rather than behind it.
 cue.style.opacity = 1 - clamp(st.outro || 0);
 let cueBottom = "";
 if (W <= 760) {
  let top = Infinity;
  for (const c of cards) if (c.vis) top = Math.min(top, c.el.getBoundingClientRect().top);
  if (top < Infinity) cueBottom = `${Math.max(26, Math.round(stage.getBoundingClientRect().bottom - top + 10))}px`;
 }
 if (cue.style.bottom !== cueBottom) cue.style.bottom = cueBottom;
 veil.style.opacity = st.seg.type === "intro" ? 1 - eo(it) : st.outro * .5;
 outro.style.visibility = st.outro > .01 ? "visible" : "hidden"; outro.style.opacity = st.outro;
 outro.style.transform = `translate(-50%,${((1 - st.outro) * 18).toFixed(1)}px)`;
 const rv = !N ? 0 : st.seg.type === "intro" ? clamp((it - .75) / .25) : st.seg.type === "outro" ? 1 - st.outro : 1;
 rail.style.opacity = rv; rail.style.visibility = rv > .01 ? "visible" : "hidden";
 railBtns.forEach((b, i) => b.classList.toggle("on", i === st.active));
 // The HUD's scale bar: the largest "nice" distance that fits in 120 px at this zoom,
 // and the camera centre as degrees south and east.
 const s = W / cam[2], kmPx = KM / s, nice = [1, 2, 5, 10, 20, 50, 100, 200, 500].filter(n => n / kmPx <= 120).pop() || 1;
 const kmTxt = nice + " km"; if (kmTxt !== lastKm) { lastKm = kmTxt; $("km").textContent = kmTxt; }
 $("kmbar").style.width = (nice / kmPx).toFixed(1) + "px";
 const [lon, lat] = unproj(cam[0], cam[1]); $("pos").textContent = `${(-lat).toFixed(2)}° S  ${lon.toFixed(2)}° E`;
 // Port (§7.8 rule 7): "Stop {n} of {N}: {title}, {area}" when a hold starts, and the
 // region is cleared between stops so the next stop is announced afresh.
 if (st.active !== lastActive && (st.seg.type === "hold" || st.active < 0)) {
  lastActive = st.active; live.textContent = st.active >= 0 ? t("home.tour.live_stop", {n: st.active + 1, total: N, name: pins[st.active].title, area: pins[st.active].area}) : "";
 } else if (st.seg.type === "fly" && lastActive >= 0) { lastActive = -2; live.textContent = ""; }
}

/* ---------- Rebuild everything that depends on the data ---------- */
// Called whenever the pin list changes (first data, a poll with a real change): keeps
// the public pins (isPublic) in tour order, rebuilds the cards, pins and rail as HTML
// (every data value through esc()), recomputes the timeline and the track height, and,
// if the visitor was holding on a stop that still exists, puts them back on it.
function rebuild() {
 const keep = lastSt && lastSt.seg.type === "hold" && pins[lastSt.seg.a] ? pins[lastSt.seg.a].id : null;
 setPins((all || []).filter(isPublic).sort(byOrder).map(r => { const [x, y] = proj(r.lon, r.lat); return Object.assign({}, r, {x, y}); }));
 const badge = p => LABEL_EXAMPLES ? exampleBadge(p, S["global.example_badge"]) : "";
 // Port (porting map "Card body", §7.8): stop numbers on the card, the pin and the
 // footer; CMS words for the buttons and labels; data-i ties a card to its pin for the
 // two-way highlight. The previous/next arrows are back (user request, 2026-12-01,
 // after a team request had removed them); the last card's right arrow finishes the tour.
 $("cards").innerHTML = pins.map((p, i) => `<article class="card surface-light" data-i="${i}" aria-labelledby="h2-${esc(p.id)}" inert aria-hidden="true">
  <figure>${artHTML(p, "full", true)}${badge(p)}</figure><div class="cb">${cardBody(p, "h2", "h2", i + 1, CARD_WORDS)}
  <div class="cf st"><span data-cms-key="home.tour.stop_count">${esc(t("home.tour.stop_count", {n: i + 1, total: N}))}</span><span class="nav">
   <button type="button" data-go="${i - 1}" aria-label="${esc(t("home.tour.previous"))}"${i ? "" : " disabled"}>${ARROW(0)}</button>
   <button type="button" data-go="${i + 1}" aria-label="${esc(t(i < N - 1 ? "home.tour.next" : "home.tour.finish"))}">${ARROW(1)}</button></span></div></div></article>`).join("");
 // Port (R39 review): in the editor's static layout a pin does nothing (the editor makes
 // the whole #pins part its one Tab stop), and with sixteen or more stops on the country
 // overview neighbouring pins overlap, so there they are drawn markers, not buttons
 // (WCAG 2.5.8 counts only controls). On the live tour they stay buttons: an overlapped
 // pin's stop is also reached by the rail and the cards' buttons (2.5.8's "equivalent").
 pinsEl.innerHTML = pins.map((p, i) => staticMode
  ? `<span class="pin" data-n="${i + 1}" aria-hidden="true"><span class="tip">${esc(p.title)}</span></span>`
  : `<button class="pin" type="button" data-go="${i}" data-n="${i + 1}" aria-label="${esc(t("home.tour.pin_label", {name: p.title, area: p.area}))}"><span class="tip">${esc(p.title)}</span></button>`).join("");
 $("rail").innerHTML = pins.map((p, i) => { const place = p.area.split(",")[0].replace(/ area$/, ""); return `<button type="button" data-go="${i}" aria-label="${esc(t("home.tour.rail_item", {place, name: p.title}))}"><span class="l">${esc(place)}</span><i></i></button>`; }).join("");
 cards = [...$("cards").querySelectorAll(".card")].map(el => ({el, art: el.querySelector("figure > *"), st: [...el.querySelectorAll(".st")], vis: false, img: el.querySelector("img[data-src]")}));
 pinEls = [...pinsEl.querySelectorAll(".pin")]; railBtns = [...$("rail").children];
 measure();
 if (!staticMode) {
  setText($("lede"), all === null ? "home.hero.loading" : N ? (N === 1 ? "home.hero.lede_one" : "home.hero.lede") : "home.hero.lede_none", {how_many: word(N).toLowerCase()});
  setText($("outro-h"), N ? (N === 1 ? "home.outro.heading_one" : "home.outro.heading") : "home.outro.heading_none", {how_many: word(N)});
  if (all !== null) showExamples(LABEL_EXAMPLES && pins.some(p => p.isExample) ? (pins.every(p => p.isExample) ? "only" : "mixed") : "none");
 }
 buildTimeline(); setStoryHeight(); clearCache(); lastActive = -2; hl = -1;
 const j = keep ? pins.findIndex(p => p.id === keep) : -1;
 if (j >= 0 && !staticMode) jumpToStop(j); else { target = prog = readProg(); }
 dirty = true;
}

// Port (§7.12 rule 1, §7.13): the "Example data" chip in the hero and the outro's
// example wording show exactly while example pins are visible,
// which can change while the page is open (the setting, a newly published pin).
// kind (final polish D7, R39): "none", "only" (every stop is an example: the example
// text) or "mixed" (example stops beside SRCA's own: the usual text and, under it, the
// note tour-stage.ejs printed, "Projects marked Example are samples, not real SRCA work.").
// With the labels off (LABEL_EXAMPLES false) rebuild always asks for "none", and the
// page has no note to show.
function showExamples(kind) {
 const on = kind !== "none";
 const kick = heroEl.querySelector(".kick"), chip = kick.querySelector(".chip");
 if (on && !chip) { const c = document.createElement("span"); c.className = "chip"; setText(c, "home.hero.example_chip"); kick.append(" ", c); }
 else if (!on && chip) { if (chip.previousSibling && chip.previousSibling.nodeType === 3) chip.previousSibling.remove(); chip.remove(); }
 setText($("outro-p"), kind === "only" ? "home.outro.text_example" : "home.outro.text");
 const note = $("outro-note");
 if (note) note.hidden = kind !== "mixed";
}

/* ---------- Sizing ---------- */
// On every window resize: the stage's size, the canvas's backing store (capped at 2×
// device pixels to save memory), and the track height. The track is sized from the
// window height only when the width changes, so a phone's address bar sliding in and
// out (a height-only resize) doesn't change the page length under the visitor's finger.
function resize() {
 const nw = stage.clientWidth, nh = stage.clientHeight;
 if (nw !== W) vhForLen = 0;
 setStage(nw, nh); dpr = Math.min(devicePixelRatio || 1, 2);
 ov.width = Math.round(W * dpr); ov.height = Math.round(H * dpr);
 if (!vhForLen) { vhForLen = innerHeight; setStoryHeight(); }
 stage.style.setProperty("--stage-w", W + "px"); // caps a pin label above its pin (tour.css)
 measure();
 dirty = true;
}
// Layout values drawOverlay needs, read once per resize or rebuild rather than per frame.
function measure() {
 // The page's scroll-padding-top (site.css: the bar's height and a little more) is the
 // line a browser scrolls a focused element below, so it is the line to stay under.
 clearTop = Math.max(topBar ? topBar.offsetHeight : 0, parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0);
 fitRail();
 railX = rail.offsetLeft; // 0 while the rail is hidden (phones): labels then run to the stage's edge
 tipW = [];
}
// Port (final polish R39 review): the rail stays between the fixed top bar and the
// "Reduce motion" controls under it, however many stops there are (WCAG 2.4.11: a
// focused stop is never under the bar; 2.5.8: no target under 24 px, none overlapping
// another control). tour.css's 36 px rows with 2 px gaps, centred in the stage, while
// they fit; with more stops (R39's example projects) the rows shrink toward 24 px (their
// place-name pill tightens its line-height to fit), then lose their gap, and the rail
// centres in the free band; when even that doesn't fit (a short window), the rail goes,
// as on phones (§7.7), and the cards' buttons, the pins and scrolling still reach every
// stop. Sizes through the CSSOM (strict CSP); a shrunk row has a fixed height, so the
// rail's height is known without reading the layout back.
const RAIL_ROW_MIN = 24, RAIL_ROW_MAX = 36, RAIL_GAP = 2, RAIL_PAD = 8;
function fitRail() {
 rail.style.display = rail.style.top = rail.style.gap = "";
 const rows = railBtns.map(b => [b, b.querySelector(".l")]);
 for (const [b, l] of rows) { b.style.minHeight = b.style.height = ""; if (l) l.style.lineHeight = ""; }
 const n = railBtns.length;
 if (!n || getComputedStyle(rail).display === "none") return; // phones and edit mode: tour.css hides it
 const ctl = stage.querySelector(".tour-ctl");
 const top = clearTop + RAIL_PAD, bottom = (ctl ? ctl.offsetTop : H) - RAIL_PAD, room = bottom - top;
 let gap = RAIL_GAP, row = Math.min(RAIL_ROW_MAX, Math.floor((room - gap * (n - 1)) / n));
 if (row < RAIL_ROW_MIN) { gap = 0; row = Math.min(RAIL_ROW_MAX, Math.floor(room / n)); }
 if (row < RAIL_ROW_MIN) { rail.style.display = "none"; return; }
 if (row < RAIL_ROW_MAX) for (const [b, l] of rows) { b.style.minHeight = b.style.height = row + "px"; if (l) l.style.lineHeight = "1.2"; }
 if (gap !== RAIL_GAP) rail.style.gap = "0px";
 // Worked out rather than measured: under reduced motion site.css gives every property
 // a 0.01 ms transition, so a size read straight after the change is still the old one.
 const tall = n * row + gap * (n - 1);
 if (H / 2 - tall / 2 < top || H / 2 + tall / 2 > bottom) rail.style.top = Math.round(top + room / 2) + "px";
}
// A rebuild can shorten the track under a visitor who isn't scrolling, so the bar's
// float is re-checked with every new height.
function setStoryHeight() { if (!staticMode) { story.style.height = storyHeight(vhForLen) + "px"; floatBar(); } }

/* ---------- Scroll, smoothing, snapping ---------- */
let lenis = null, target = 0, prog = 0, dirty = true, lastY = scrollY, dir = 1, endTimer = 0, lastNow = performance.now();
// Port: Lenis arrives after first paint (§7.12 rule 3), so it starts when it loads
// rather than with the page, and stops if the visitor turns on "Reduce motion".
function startLenis() { if (lenis || reduce || !window.Lenis) return; try { lenis = new Lenis({lerp: .09, wheelMultiplier: .9}); } catch (e) { lenis = null; } }
function stopLenis() { if (lenis) { lenis.destroy(); lenis = null; } }
// The page-scroll range that maps to progress 0..1: from the top of #story to the point
// where its bottom meets the bottom of the window. readProg is where the page is now.
const range = () => { const top = story.getBoundingClientRect().top + scrollY; return [top, top + story.offsetHeight - innerHeight]; };
const readProg = () => { const [a, b] = range(); return b > a ? clamp((scrollY - a) / (b - a)) : 0; };
function scrollToY(y, dur) { if (lenis) lenis.scrollTo(y, {duration: dur, easing: eio}); else window.scrollTo({top: y, behavior: reduce ? "auto" : "smooth"}); }
function jumpToStop(i) {
 const [a, b] = range(), p = i >= 0 && i < N ? HOLD[i] : 0, y = a + p * (b - a);
 if (lenis) lenis.scrollTo(y, {immediate: true, force: true}); else window.scrollTo(0, y);
 target = prog = p; dirty = true;
}
// The outro's "Back to the start": straight to the top of the page, the headline in
// place, instead of flying back through every stop (team request, 2026-12-01).
function jumpToTop() {
 if (lenis) lenis.scrollTo(0, {immediate: true, force: true}); else window.scrollTo({top: 0, behavior: "instant"});
 target = prog = 0; dirty = true;
}
// Fly to stop i by scrolling the page to its hold point (or the start, or the outro),
// over 0.9-2.6 s depending on the distance. Returns the duration, so focus can follow
// once the flight lands.
function go(i) {
 const [a, b] = range(), p = i < 0 ? 0 : i >= N ? OUTRO_P : HOLD[i], y = a + p * (b - a);
 const dur = clamp(Math.abs(y - scrollY) / 1500, .9, 2.6);
 scrollToY(y, dur);
 return dur;
}
// 160 ms after scrolling stops: glide to the nearest stop in the direction of travel
// (core.js snapTarget, §7.4 "magnetic stops"). Never under reduced motion, and never
// when the page is above or below the tour.
function onScrollEnd() {
 if (reduce) return;
 const [a, b] = range(); if (scrollY < a - 2 || scrollY > b + 2) return;
 const p = snapTarget(readProg(), dir); if (p == null) return;
 const y = a + p * (b - a); if (Math.abs(y - scrollY) < 3) return;
 scrollToY(y, clamp(Math.abs(y - scrollY) / 900, .6, 1.6));
}

// The animation loop, every display frame for as long as the page is open (browsers
// pause it in background tabs). `prog` eases toward `target` (the scroll position), and
// the page is redrawn only when it moved or something marked the state dirty.
function frame(now) {
 const dt = Math.min(.05, (now - lastNow) / 1000); lastNow = now;
 if (lenis) lenis.raf(now);
 const k = reduce ? 1 : 1 - Math.exp(-dt * (lenis ? 16 : 10)); // light smoothing, like ScrollTrigger's scrub
 const np = prog + (target - prog) * k, moved = Math.abs(np - prog) > 1e-6;
 prog = Math.abs(target - np) < 1e-5 ? target : np;
 if (moved || dirty) { dirty = false; apply(evalState(prog)); }
 requestAnimationFrame(frame);
}

/* ---------- Pin–card link: two-way highlight (§7.8 rule 5) ---------- */
// The stop an element belongs to: a pin (data-go), a tour card (data-i) or a Featured
// list item (data-pin); -1 for anything else.
const stopOf = el => { const h = el && el.closest ? el.closest(".pin, .card, .item") : null; return h ? +(h.classList.contains("pin") ? h.dataset.go : h.classList.contains("card") ? h.dataset.i : h.dataset.pin) : -1; };
const mapInView = () => { const r = stage.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; };
// Light up stop i's pin and card (or nothing, -1). Driven by mouseover/focusin and
// mouseout/focusout on the whole document, so a pin, its card and its list item all
// light each other up without a listener per element.
function setHL(i) {
 if (i === hl) return;
 hl = i;
 pinsEl.classList.remove("tips-off"); // a label dismissed with Escape returns on the next pin
 pinEls.forEach((el, j) => el.classList.toggle("hl", j === hl));
 cards.forEach((c, j) => c.el.classList.toggle("hl", j === hl));
 dirty = true;
}
function onPoint(e) {
 const i = stopOf(e.target);
 // A list item lights its pin only while the map is on screen to show it.
 setHL(i >= 0 && e.target.closest(".item") && !mapInView() ? -1 : i);
}
function onLeave(e) { if (stopOf(e.relatedTarget) < 0) setHL(-1); }
// WCAG 1.4.13: Escape dismisses a label that hovering or focusing a pin brought up
// (tour.css .tips-off), without moving the pointer or focus. The active pin's label is
// part of the stop, not hover content, and stays.
// The project dots' names are hover content too: Escape hides the one showing, and it
// comes back when the pointer next enters a dot.
function onKey(e) {
 if (e.key !== "Escape") return;
 if (hl >= 0) pinsEl.classList.add("tips-off");
 if (dotsEl && dotsEl.querySelector(".dot:hover")) dotsEl.classList.add("tips-off");
}
dotEls.forEach(d => d.addEventListener("mouseenter", () => dotsEl.classList.remove("tips-off")));

// Port (WCAG 2.4.3): the tour's own controls that move the visitor elsewhere would leave
// keyboard focus on a control that turns inert or hidden (a card's arrows, the outro's
// "Back to the start"), and the browser would drop it to the top of the page. Once the flight has
// landed, focus moves to the matching place at the destination. A heading that takes
// focus this way is made focusable with tabindex -1 (never tabbed to).
const focusable = el => { if (el && !el.hasAttribute("tabindex")) el.tabIndex = -1; return el; };
function focusOnLanding(dur, pick) {
 setTimeout(() => {
  const el = pick(); if (!el || el.closest("[inert]")) return;
  el.focus({preventScroll: true});
  // preventScroll keeps the page still, but it also leaves a card body that scrolls
  // (short screens, phones) at the top, so the focused arrow could sit out of sight
  // (WCAG 2.4.7, 2.4.11). Scroll only that card body until the target and its ring show.
  const cb = el.closest(".cb");
  if (cb) {
   const r = el.getBoundingClientRect(), c = cb.getBoundingClientRect(), m = 6;
   if (r.bottom + m > c.bottom) cb.scrollTop += r.bottom + m - c.bottom;
   else if (r.top - m < c.top) cb.scrollTop -= c.top - r.top + m;
  }
 }, (reduce ? 0 : dur * 1000) + 120);
}
// From a card's previous or next arrow to the same arrow on the card it led to, or to
// that card's title when the arrow is disabled there (the first card has no previous);
// "Finish the tour" leads to the outro's heading.
function cardTarget(i, forward) {
 if (i >= N) return focusable($("outro-h"));
 const c = cards[i]; if (!c) return null;
 const b = c.el.querySelectorAll(".nav button")[forward ? 1 : 0];
 return b && !b.disabled ? b : focusable(c.el.querySelector("h2"));
}

/* ---------- Data: the page's own copy, then the public API (§7.10, §11.1) ---------- */
// Staff previewing the site (§9.5 "Preview tour") see draft pins; they poll the
// API's preview answer, which it gives only to a signed-in session, so a preview never
// turns back into the public map after 30 s. The editor's static layout doesn't poll.
const API = "/api/public/map-pins" + (story.dataset.preview === "1" ? "?preview=1" : ""), POLL_MS = 30000;
const polls = !staticMode;
let etag = null, lastBody = null, lastPoll = 0;
// Port: a photo without its own description is read as the CMS's "Photo from
// {project}" (project.photos.alt), as on the project pages; the API has no CMS words.
// With the example labels off (LABEL_EXAMPLES false) a sample picture's description is
// read without its opening "Example illustration:" (withoutExampleWords, art.js), as
// the server does on the pages; the API's own copy stays as stored.
function onData(list) {
 all = list.map(r => {
  const alt = LABEL_EXAMPLES ? r.photoAlt : withoutExampleWords(r.photoAlt);
  return Object.assign(r, {photoAlt: r.photo && !alt ? t("project.photos.alt", {project: r.title}) : alt});
 });
 rebuild();
}
// Only a real change rebuilds: the first poll usually returns what the page embedded.
function accept(fc) {
 const body = JSON.stringify((fc && fc.features) || []);
 if (body === lastBody) return;
 lastBody = body; onData(fromCollection(fc));
}
// One poll. 304 means nothing changed. Any failure (offline, a 5xx, bad JSON) is logged
// and otherwise ignored: the map keeps what it has, and only a page that never got any
// data says the projects couldn't be reached.
async function poll() {
 lastPoll = Date.now();
 try {
  const headers = {Accept: "application/geo+json, application/json"};
  if (etag) headers["If-None-Match"] = etag;
  // no-store: the browser's own revalidation would turn a 304 into a silent 200 from
  // its cache; asking with the ETag ourselves keeps "nothing changed" cheap and visible.
  const res = await fetch(API, {headers, cache: "no-store", credentials: "same-origin"});
  if (res.status === 304) return;
  if (!res.ok) throw new Error("HTTP " + res.status);
  const fc = await res.json();
  etag = res.headers.get("ETag"); accept(fc);
 } catch (e) { if (all === null) setText($("lede"), "home.hero.unreachable"); console.warn("pins:", e && e.message); }
}
// First data: the page's own copy when it has one (the usual case), else a poll. Then
// a poll every 30 s while the tab is visible, plus one as soon as a hidden tab comes
// back if the last was 30 s ago or more. If nothing has arrived after 10 s, the hero says so.
function initData() {
 const timer = setTimeout(() => { if (all === null) setText($("lede"), "home.hero.unreachable"); }, 10000);
 const fc = readJSON("pins-data");
 if (fc) {
  clearTimeout(timer);
  // The page's copy is the API's body, so its ETag (when the server printed it) lets
  // even the first poll come back 304 instead of downloading the same pins again.
  etag = $("pins-data").dataset.etag || null;
  accept(fc);
 } else poll().then(() => { if (all !== null) clearTimeout(timer); });
 if (!polls) return;
 setInterval(() => { if (!document.hidden) poll(); }, POLL_MS);
 document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - lastPoll >= POLL_MS) poll(); });
}

/* ---------- Self-hosted MapLibre and Lenis, after first paint (§7.12 rule 3, §16) ---------- */
const LENIS_SRC = "/vendor/lenis/lenis.min.js", MAPLIBRE_SRC = "/vendor/maplibre-gl/maplibre-gl.js";
const motionBtn = $("motion"), loadBtn = $("loadmap");
// A classic <script src> added at run time: same-origin files under /vendor, which the
// strict CSP's script-src allows. No inline code is ever injected.
const loadScript = src => new Promise((resolve, reject) => { const s = document.createElement("script"); s.src = src; s.onload = resolve; s.onerror = reject; document.head.append(s); });
// Can this browser draw WebGL? A throwaway context is made and released at once, so the
// test doesn't hold one of the few contexts a phone allows.
function hasWebGL() {
 try {
  const c = document.createElement("canvas"), gl = c.getContext("webgl2") || c.getContext("webgl");
  if (gl && gl.getExtension("WEBGL_lose_context")) gl.getExtension("WEBGL_lose_context").loseContext();
  return Boolean(gl);
 } catch (e) { return false; }
}
// Data saver, or a connection the browser rates 3G or slower: the canvas chart is the
// same map, and MapLibre's ~800 KB would cost these visitors time and money.
function slowConnection() {
 const c = navigator.connection;
 return Boolean(c && (c.saveData === true || /^(slow-2g|2g|3g)$/.test(c.effectiveType || "")));
}
// Load MapLibre (about 800 KB) and start it: at idle on a good connection, or when a
// visitor on a slow one presses "Load detailed map".
async function loadMap() {
 // The button goes once used; keyboard focus moves to its neighbour rather than falling
 // back to the top of the page (WCAG 2.4.3).
 if (document.activeElement === loadBtn) motionBtn.focus({preventScroll: true});
 loadBtn.hidden = true; measure(); dirty = true; // the controls' row changed: refit the rail
 try { await loadScript(MAPLIBRE_SRC); initML(); } catch (e) { console.warn("Map: the detailed map didn't load."); }
}
// The second stage, after `load` and at idle: Lenis (smooth scrolling) unless motion is
// reduced, then MapLibre if WebGL works, offered as a button instead on slow connections.
async function loadExtras() {
 if (!reduce) { try { await loadScript(LENIS_SRC); startLenis(); } catch (e) { /* native scrolling is the fallback */ } }
 if (!hasWebGL()) return;
 if (slowConnection()) { loadBtn.hidden = false; measure(); dirty = true; return; }
 loadMap();
}
const whenIdle = fn => (window.requestIdleCallback ? requestIdleCallback(fn, {timeout: 2000}) : setTimeout(fn, 1));

// §7.11: the visible "Reduce motion" toggle. Switching it mid-tour undoes what motion
// mode set inline (the shutter's clip and transforms), which reduced mode never resets.
function setMotion(on) {
 setReduce(on);
 document.documentElement.classList.toggle("tour-reduced", on);
 document.cookie = `srca_motion=${on ? "reduce" : "full"}; path=/; max-age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
 motionBtn.setAttribute("aria-pressed", String(on));
 if (on) {
  stopLenis();
  cards.forEach(c => { c.el.style.clipPath = c.el.style.transform = ""; if (c.art) c.art.style.transform = ""; c.st.forEach(e => { e.style.opacity = e.style.transform = ""; }); });
 } else if (window.Lenis) startLenis();
 else loadScript(LENIS_SRC).then(startLenis, () => {});
 target = prog = readProg(); dirty = true;
}

/* ---------- The site's top bar over the map (§6.1, §7.1) ---------- */
// The bar is fixed on Home and floats (translucent, blurred) over the map. Below the
// tour, over the light sections, that gradient would leave its light words under
// WCAG's 4.5:1, so site.css floats it only while body has site--bar-float, which is
// kept true exactly while the tour's track (the map, or its static layout) is behind it.
const topBar = document.querySelector(".site-top");
function floatBar() { document.body.classList.toggle("site--bar-float", story.getBoundingClientRect().bottom > (topBar ? topBar.offsetHeight : 0)); }
floatBar();
addEventListener("scroll", floatBar, {passive: true});
addEventListener("resize", floatBar);

/* ---------- Start ---------- */
if (document.fonts) {
 // A new face changes the pin labels' widths too (placeTip measures them again).
 document.fonts.ready.then(() => { tipW = []; dirty = true; });
 // The canvas labels use Noto Sans weights and sizes page text may not ask for, and a
 // browser only fetches a font something uses; ask for them so the labels redraw.
 for (const f of ["600 11px 'Noto Sans'", "600 13px 'Noto Sans'", "600 22px 'Noto Sans'"]) document.fonts.load(f).then(() => { tipW = []; dirty = true; }, () => {});
}
// Port (§7.11): the stage clips the map rather than scrolling it (tour.css overflow:
// clip). A browser without overflow: clip keeps the prototype's overflow: hidden, which
// a script or the browser itself can still scroll, so any such scroll is undone.
stage.addEventListener("scroll", () => { stage.scrollLeft = stage.scrollTop = 0; });
if (staticMode) {
 // §7.1 "Edit mode": the whole country with every pin and route, drawn once per size.
 const drawStatic = () => {
  resize(); cam = overview();
  drawCanvasBase(octx, W, H, dpr, cam);
  drawOverlay({seg: {type: "outro", start: Infinity}, card: [], active: -1, intro: 1, outro: 1, routeT: 0});
  pinEls.forEach(el => { el.style.opacity = ""; });
 };
 initData(); drawStatic();
 addEventListener("resize", drawStatic);
 if (document.fonts) document.fonts.ready.then(drawStatic);
} else {
 // The live tour: size the stage, load the data, draw the first frame at once (so the
 // canvas map paints before Lenis and MapLibre arrive), then start the loop and listen.
 resize();
 initData();
 if (all === null) rebuild();
 apply(evalState(prog));
 requestAnimationFrame(frame);

 // Scrolling only records the new target and the direction; the frame loop does the
 // drawing. A passive listener, so it never delays the browser's own scrolling.
 addEventListener("scroll", () => {
  const y = scrollY; if (y !== lastY) { dir = y > lastY ? 1 : -1; lastY = y; }
  target = readProg(); clearTimeout(endTimer); endTimer = setTimeout(onScrollEnd, 160);
 }, {passive: true});
 // One delegated click listener for every tour control (pins, rail, card arrows, the
 // outro's buttons and the two in-page links), so rebuilt markup needs no rewiring.
 document.addEventListener("click", e => {
  // "Back to the start" jumps at once and hands focus to the headline it lands on.
  if (e.target.closest("[data-tour-top]")) {
   e.preventDefault(); jumpToTop();
   focusOnLanding(0, () => focusable(heroEl.querySelector("h1")));
   return;
  }
  const g = e.target.closest("[data-go]");
  // The pins and the stop list fly to their stop, and focus stays on the control, which
  // stays in view. A card's arrow turns inert with its card, so focus follows to the
  // same arrow on the card it led to once the flight lands.
  if (g && !g.disabled) {
   e.preventDefault();
   const i = +g.dataset.go, dur = go(i), card = g.closest(".card");
   if (card) focusOnLanding(dur, () => cardTarget(i, i > +card.dataset.i));
   return;
  }
  // Port: only the tour's own anchors (#results, #story); the layout's skip link to
  // #main must keep the browser's own jump, which also moves focus.
  const a = e.target.closest('a[href="#story"], a[href="#results"]'); if (!a) return;
  const el = document.querySelector(a.getAttribute("href")); if (!el) return;
  e.preventDefault(); const y = a.getAttribute("href") === "#story" ? 0 : el.getBoundingClientRect().top + scrollY;
  scrollToY(y, clamp(Math.abs(y - scrollY) / 3000, .8, 2.2));
  // "Skip the map tour" also moves keyboard focus there.
  if (el.id === "results") el.focus({preventScroll: true});
 });
 addEventListener("resize", resize);
 document.addEventListener("mouseover", onPoint);
 document.addEventListener("focusin", onPoint);
 document.addEventListener("mouseout", onLeave);
 document.addEventListener("focusout", onLeave);
 document.addEventListener("keydown", onKey);

 motionBtn.hidden = false;
 measure(); dirty = true; // the rail fits above the controls it now shows (fitRail)
 motionBtn.setAttribute("aria-pressed", String(reduce));
 motionBtn.addEventListener("click", () => setMotion(!reduce));
 loadBtn.addEventListener("click", loadMap);
 // §7.12 rule 3: after `load`, when the browser is idle, Lenis then MapLibre.
 if (document.readyState === "complete") whenIdle(loadExtras);
 else addEventListener("load", () => whenIdle(loadExtras), {once: true});
}
