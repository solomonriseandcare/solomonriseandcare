// The pin editor at /admin/map (§9.5): the Appendix C prototype's admin section
// (openAdmin … the apins handlers, writePin, removePin, recOf, errMsg), moved to its
// own staff page as the porting map's "Admin section" row asks. The code, names and
// camera are the prototype's; what changed is listed in that row and in §9.5:
//   - no "#admin" hash and no maybeOpenFromHash: the page opens in admin mode, and
//     canEdit comes from the signed-in user's roles (#pin-editor-data);
//   - "Feature a project" replaces "Add a pin": a pin's location is its project's
//     public location, and its area and focus come from the project;
//   - status adds "Send for approval" (in_review); photo source options; soft delete
//     with the new wording; versions and history;
//   - writePin / removePin call /api/admin/map-pins with the CSRF header, and errMsg
//     maps HTTP answers to the prototype's plain messages;
//   - the review an admin opens from Approvals (/admin/map?pin=<id>, §9.3): Live vs.
//     Draft, Approve and Send back with a note (§8.5);
//   - the second Escape closes the panel (§9.5 Conflicts), and "Show pins" reopens it.
//
// No DOM work happens at import time, so tests can import the API half (writePin,
// removePin, approvePin, sendBack, recOf, errMsg, clean, pinFromQuery) in Node; the
// editor starts only on its own page.

import { proj } from '../map/coastline.js';
import { ART, UPDOWN, cardBody, esc } from '../map/art.js';
// The tour's camera maths and basemap style (§7.5, §7.6): the editor frames pins with
// the same frameAt/overview/toML and draws the same MapLibre layers (§9.5 Layout:
// "the same renderer and basemap as the tour").
import { MAP_OPTIONS, clamp, frameAt, mapStyle, overview, r2, setStage, toML } from '../map/core.js';
// The canvas chart until MapLibre loads, and the graticule and labels over either.
import { accentRGB, canvasProjection, drawCanvasBase, drawGraticule, drawLabels } from '../map/canvas.js';
import { drawConnector } from '../map/connector.js';

/* ---------- Constants (prototype "Helpers") ---------- */
/** §9.5 "Feature a project" defaults: the illustration that fits the focus area. */
export const ART_FOR_FOCUS = {edu: "solar", water: "tank", shelter: "house", jobs: "bakery"};
export const STATUSES = ["draft", "in_review", "published", "withdrawn"];
const STATUS_NAMES = {draft: "Draft", in_review: "Waiting for approval", published: "Published", withdrawn: "Withdrawn"};
const STATUS_OPTIONS = {
 draft: "Draft: hidden from the public map",
 in_review: "Send for approval",
 published: "Published: on the public map",
 withdrawn: "Withdrawn: removed from the public map"
};

/* ---------- API: the prototype's writePin, removePin, recOf and errMsg ---------- */
// The prototype wrote to a shared document store; these call the admin JSON API
// (§11.3) instead. Messages keep the prototype's wording where §9.5 and the porting
// map give it, so staff see the same plain sentences the design was tested with.
export const MSG = {
 forbidden: "This save was refused. You don't have permission to change pins.",
 conflict: "Someone else changed this pin. Reload to see their version.",
 removed: "That pin was removed elsewhere.",
 connection: "That didn't save. Check your connection and try again.",
 signedOut: "You have been signed out. Please sign in again, then try once more.",
 expired: "This page was open too long. Please reload the page and try again."
};

/** A refused or failed API call, carrying what errMsg needs to choose the words. */
export class PinApiError extends Error {
 constructor(status, code, message, details) { super(message || code || "request_failed"); this.name = "PinApiError"; this.status = status; this.code = code; this.details = details; }
}

/**
 * HTTP answer → the sentence staff see (porting map, writePin row): 403 → the
 * permission message, 409 → the conflict message, otherwise the connection message.
 * A few answers get more exact words, because the connection message would send staff
 * looking for a network fault that isn't there:
 * - 404 is §9.5's "removed elsewhere";
 * - 400/422 carry the server's own validation sentence (§9.5's messages, such as
 *   "This project needs at least one approved field entry…", are enforced there too);
 * - 409 other than a stale form ("This project already has a pin…") and 403
 *   approval_required ("…only an admin can change the order…") say what to do instead;
 * - 401 and an expired form token say what happened and how to recover.
 * The API contract makes every 4xx message a plain sentence, so it can be shown as is.
 */
export function errMsg(e) {
 const st = e && e.status, own = e && e.serverMessage;
 if (st === 401) return MSG.signedOut;
 if (st === 403) return e.code === "csrf_failed" ? MSG.expired : e.code === "approval_required" && own ? own : MSG.forbidden;
 if (st === 404) return MSG.removed;
 if (st === 409) return e.code !== "stale_update" && own ? own : MSG.conflict;
 if ((st === 400 || st === 422) && own) return own;
 return MSG.connection;
}

const csrfToken = () => (typeof document !== "undefined" && document.querySelector('meta[name="csrf-token"]')?.content) || "";

/**
 * One call to the admin API: same-origin cookies, JSON both ways, and the
 * X-CSRF-Token header on every change (§15, docs/CONVENTIONS.md "CSRF").
 */
export async function api(url, {method = "GET", body} = {}) {
 const headers = {Accept: "application/json"};
 if (method !== "GET") headers["X-CSRF-Token"] = csrfToken();
 if (body !== undefined) headers["Content-Type"] = "application/json";
 let res;
 try { res = await fetch(url, {method, credentials: "same-origin", headers, body: body === undefined ? undefined : JSON.stringify(body)}); }
 catch (e) { throw new PinApiError(0, "network"); }
 let data = null;
 try { const t = await res.text(); data = t ? JSON.parse(t) : null; } catch (e) { data = null; }
 if (!res.ok) {
  const err = new PinApiError(res.status, data?.error?.code || "", data?.error?.message, data?.error?.details);
  if (res.status < 500 && data?.error?.message) err.serverMessage = data.error.message;
  throw err;
 }
 return data;
}

let API = "/api/admin/map-pins";
/** The editor reads its address from the page; tests may point it elsewhere. */
export function setApiBase(url) { API = url; }
const at = id => `${API}/${encodeURIComponent(id)}`;

/**
 * The fields a save sends (prototype recOf), in services/pins.js's names. Coordinates
 * go to 2 decimals here and are checked again on the server (§9.5 "Setting the
 * location").
 *
 * A point is sent only when this form moved it. The point is the project's public
 * location (§9.5), which the Projects screen can change while this form is open, and
 * that change doesn't touch the pin's updatedAt, so the optimistic lock can't catch
 * it: re-sending the loaded point on a text-only save would quietly put the old
 * location back. An unplaced form sends none either. A move also says where it
 * started (fromLat/fromLon), so the server refuses it with §9.5's conflict sentence
 * when the project was moved elsewhere meanwhile, instead of undoing that move.
 */
export const recOf = r => Object.assign({
 cardTitle: r.title.trim() || null,
 cardText: r.desc,
 span: r.span,
 artKey: r.art,
 photoMediaId: r.photo || null,
 photoConsentConfirmed: Boolean(r.photo) && r.consent === true,
 status: r.status
}, moved(r) ? {lat: r2(r.lat), lon: r2(r.lon)} : {},
 moved(r) && isFinite(r.lat0) && isFinite(r.lon0) ? {fromLat: r2(r.lat0), fromLon: r2(r.lon0)} : {});

/**
 * Save a pin (prototype writePin): create it for its project, or update it with the
 * updatedAt the form was loaded with (§9.5 Conflicts). The status travels with the
 * save, so "Published" publishes, or is sent for approval when this person's Publish
 * is "Send for approval" (§4 note 1), in the same transaction as the card.
 * Resolves with {pin, outcome, message}; message is §9.5's save sentence.
 * @param {string|null} id null for a new pin
 * @param {object} r the form record (clean() shape)
 */
export async function writePin(id, r) {
 if (id == null) return api(API, {method: "POST", body: {projectId: r.projectId, ...recOf(r)}});
 return api(at(id), {method: "PATCH", body: {...recOf(r), expectedUpdatedAt: r.updatedAt || null}});
}

/** Soft delete (§9.5 Delete): the pin leaves the map; the project is untouched. */
export async function removePin(id, updatedAt) {
 return api(at(id), {method: "DELETE", body: {expectedUpdatedAt: updatedAt || null}});
}

/** ↑ / ↓: swap with a neighbour; the server rewrites tour_order 1..n (§9.5 Pin list). */
export async function movePin(id, move) { return api(`${API}/reorder`, {method: "POST", body: {id: Number(id), move}}); }
export async function listPins() { return api(API); }
export async function listVersions(id) { return api(`${at(id)}/versions`); }
export async function restoreVersion(id, versionId, updatedAt) { return api(`${at(id)}/restore/${encodeURIComponent(versionId)}`, {method: "POST", body: {expectedUpdatedAt: updatedAt || null}}); }

/**
 * An admin's Approve (§8.5): publish the copy that was sent. It carries the updatedAt
 * the review was opened with, so an editor's later change is never approved unseen.
 */
export async function approvePin(id, updatedAt) { return api(`${at(id)}/publish`, {method: "POST", body: {expectedUpdatedAt: updatedAt || null}}); }
/** An admin's "Send back with a note" (§8.5): the request closes and the note waits for the editor. */
export async function sendBack(id, note) { return api(`${at(id)}/send-back`, {method: "POST", body: {note}}); }

/**
 * The pin Approvals asked to open (/admin/map?pin=<id>, §9.3), in clean()'s id form,
 * or null. Only a plain positive number is taken, since it comes from the address bar.
 */
export function pinFromQuery(search) {
 const v = new URLSearchParams(typeof search === "string" ? search : "").get("pin");
 return v && /^[1-9]\d{0,14}$/.test(v) ? v : null;
}

/* ---------- Records: the prototype's clean() over the editor API's pin ---------- */
// Treat every field as untrusted and coerce it, as the prototype did for its shared
// store: a bad value draws a sensible default instead of breaking the editor.
const s = (v, n) => (typeof v === "string" ? v : "").trim().slice(0, n);
const num = v => (typeof v === "number" && isFinite(v)) ? v : (typeof v === "string" && v.trim() !== "" && isFinite(+v) ? +v : NaN);
const ARTS = ["bakery", "tank", "house", "solar", "canoe", "coconut"];
const FOCI = ["edu", "water", "shelter", "jobs"];
let BOUNDS = {latMin: -12.9, latMax: -4.9, lonMin: 155, lonMax: 170.5};

const focusIn = f => Array.isArray(f) && f.length === 2 && f.every(v => Number.isInteger(v) && v >= 0 && v <= 100) ? [f[0], f[1]] : null;
const isoOf = v => v instanceof Date ? v.toISOString() : s(v, 40);

/** A pin from services/pins.js (listPins / getPin) → the editor's record. */
export function clean(d) {
 d = d || {};
 const lat = num(d.lat), lon = num(d.lon), focus = FOCI.includes(d.focus) ? d.focus : "edu";
 const la = lat >= BOUNDS.latMin && lat <= BOUNDS.latMax ? lat : NaN, lo = lon >= BOUNDS.lonMin && lon <= BOUNDS.lonMax ? lon : NaN;
 const lv = d.live && typeof d.live === "object" ? d.live : null;
 return {
  id: d.id == null ? null : String(d.id), projectId: d.projectId ?? null,
  name: s(d.defaultTitle || d.projectName, 120), kind: d.isBusiness ? "business" : "project",
  title: s(d.cardTitle, 60), area: s(d.area, 120), desc: s(d.cardText, 280),
  pillar: focus, focusName: s(d.focusName, 80), art: ARTS.includes(d.artKey) ? d.artKey : ART_FOR_FOCUS[focus],
  // lat0/lon0: the point as loaded, so a save sends a point only when it moved (recOf).
  lat: la, lon: lo, lat0: la, lon0: lo,
  span: isFinite(num(d.span)) ? clamp(num(d.span), 200, 700) : 330,
  photo: typeof d.photoMediaId === "string" ? d.photoMediaId : "", photoUrl: s(d.photo && d.photo.url, 300), photoAlt: s(d.photo && d.photo.alt, 500),
  // The pictures' framing (DECISIONS §62, Photos & files): [% across, % down] or null.
  photoFocus: focusIn(d.photo && d.photo.focus), latestPhotoFocus: focusIn(d.latestPhoto && d.latestPhoto.focus),
  consent: d.photoConsentConfirmed === true,
  latestPhotoUrl: s(d.latestPhoto && d.latestPhoto.url, 300), latestPhotoAlt: s(d.latestPhoto && d.latestPhoto.alt, 500),
  status: STATUSES.includes(d.status) ? d.status : "draft",
  order: isFinite(num(d.order)) ? num(d.order) : 999,
  updatedAt: isoOf(d.updatedAt),
  hasApprovedEntry: d.hasApprovedEntry === true,
  problems: Array.isArray(d.problems) ? d.problems.map(p => s(p && p.message, 300)).filter(Boolean) : [],
  isPublic: d.isPublic === true, waiting: Boolean(d.approvalRequestedAt), hasDraft: d.hasUnpublishedChanges === true,
  isExample: d.isExample === true, projectUrl: s(d.projectUrl, 300), metric: d.metric && typeof d.metric === "object" ? d.metric : null,
  // The review (§8.5): the card visitors see now beside the one sent, who sent it and
  // when, and an admin's send-back note for the editor.
  live: lv ? {title: s(lv.cardTitle, 60), desc: s(lv.cardText, 280), art: ARTS.includes(lv.artKey) ? lv.artKey : "", photo: typeof lv.photoMediaId === "string" ? lv.photoMediaId : ""} : null,
  approvalRequestedAt: isoOf(d.approvalRequestedAt), approvalRequestedBy: s(d.approvalRequestedBy, 200), approvalNote: s(d.approvalNote, 1000)
 };
}
/** A project or business without a pin → a fresh form (§9.5 "Feature a project"). */
export function fromProject(p, order) {
 return clean({
  projectId: p.id, defaultTitle: p.name, isBusiness: p.isBusiness, area: p.area, focus: p.focus, focusName: p.focusName,
  lat: p.lat, lon: p.lon, hasApprovedEntry: p.hasApprovedEntry, cardText: "", span: 330,
  artKey: ART_FOR_FOCUS[p.focus], status: "draft", order
 });
}
export const placed = r => isFinite(r.lat) && isFinite(r.lon);
/** Placed somewhere other than the point the form loaded (a form that loaded none counts). */
export const moved = r => placed(r) && !(r2(r.lat) === r2(r.lat0) && r2(r.lon) === r2(r.lon0));
const byOrder = (a, b) => a.order - b.order || (a.title || a.name).localeCompare(b.title || b.name);

/**
 * Why a pin can't be on the public map yet, for its list row (§9.5): the server's
 * first reason (services/pins.js applies the §7.10 gate), or, for a form not saved
 * yet, the same rules read from the record.
 */
export function blocker(r) {
 if (r.status === "withdrawn") return "";
 if (r.problems && r.problems.length) return r.problems[0];
 if (r.id) return "";
 if (!r.hasApprovedEntry) return "Waiting for a first approved field entry.";
 if (!placed(r)) return MSG_LOCATION;
 return "";
}
const MSG_LOCATION = "Set a location inside the Solomon Islands.";
/** "Status · area" (§9.5), saying when a live pin has changes waiting. */
export function statusLine(r) {
 const st = r.status === "published" && r.waiting ? "Published, changes waiting for approval"
  : r.status === "published" && r.hasDraft ? "Published, changes not on the map yet"
  : STATUS_NAMES[r.status];
 return `${st} · ${r.area || "No area"}`;
}

/* ======================================================================================
   The editor (prototype "Admin" section and the map it draws on)
   ====================================================================================== */
function start() {
 const $ = id => document.getElementById(id);
 const DATA = JSON.parse($("pin-editor-data").textContent);
 BOUNDS = DATA.bounds || BOUNDS;
 setApiBase(DATA.api);
 const canEdit = DATA.canEdit === true;
 const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
 // The status line (DECISIONS §62, §63), as shell.js toast() keeps it on the other admin
 // screens: a routine result replaces the last one and clears itself after 15 s; an
 // error goes in the alert region, so it is announced at once, and stays until its ✕ is
 // chosen, because a message that vanishes before it is read is worse than none (WCAG
 // 2.2.1). The same error again replaces the one already shown.
 const toastEl = $("toast"), errsEl = $("toast-err"); let toastT = 0;
 const toast = (msg, {error = false} = {}) => {
  clearTimeout(toastT); toastEl.classList.remove("show");
  if (!error) { toastEl.textContent = msg; toastEl.classList.add("show"); toastT = setTimeout(() => toastEl.classList.remove("show"), 15000); return; }
  toastEl.textContent = "";
  for (const old of errsEl.querySelectorAll(".aerr")) if (old.firstElementChild.textContent === msg) old.remove();
  const el = document.createElement("div"), p = document.createElement("p"), x = document.createElement("button");
  el.className = "aerr"; p.textContent = msg;
  x.type = "button"; x.className = "aerr__x"; x.setAttribute("aria-label", "Close this message"); x.textContent = "✕";
  el.append(p, x); errsEl.append(el);
 };
 // A refused or failed call (errMsg's words). "That pin was removed elsewhere" (404) is
 // news rather than a fault, so it is a routine message, as it is everywhere else here.
 const failed = er => toast(errMsg(er), {error: !(er && er.status === 404)});
 // Closing an error removes the button that had focus: put focus on the panel's heading,
 // just above where the message was, not the top of the document (WCAG 2.4.3).
 errsEl.addEventListener("click", e => {
  const x = e.target instanceof Element ? e.target.closest(".aerr__x") : null;
  if (!x) return;
  const had = x === document.activeElement;
  x.closest(".aerr").remove();
  if (had) { const h = $("admin-h"); h.tabIndex = -1; h.focus({preventScroll: true}); }
 });

 /* ---------- Map state (prototype "State") ---------- */
 const stage = $("stage"), ov = $("ov"), octx = ov.getContext("2d");
 let W = 0, H = 0, dpr = 1, mobile = false, cam = [2090, 1155, 4500], ml = null, useML = false, dirty = true;
 let all = null, candidates = [];

 /* ---------- Map: MapLibre when it loads, the canvas chart until then ---------- */
 const flat = canvasProjection(() => cam, () => [W, H]);
 const project = (lon, lat) => {
  if (useML) { const q = ml.project([lon, lat]); return [q.x, q.y]; }
  return flat.project(lon, lat);
 };
 const unproject = (sx, sy) => {
  if (useML) { const q = ml.unproject([sx, sy]); return [q.lng, q.lat]; }
  return flat.unproject(sx, sy);
 };
 function initML() {
  if (!window.maplibregl) return;
  try {
   ml = new maplibregl.Map({...MAP_OPTIONS, container: "map", style: mapStyle()});
   // As on the tour (tour.js initML): #map is aria-hidden and the overlay canvas carries
   // the label, so MapLibre's own focusable canvas would be a tab stop screen readers
   // can't see. Keyboard placement doesn't need it: the selected pin takes arrow keys
   // and the latitude and longitude fields take typed points (§9.5).
   ml.getCanvas().tabIndex = -1;
   interact(true);
   ml.on("load", () => { useML = true; dirty = true; adminCam(); });
   ml.on("render", () => { if (useML) drawOverlay(); });
   ml.on("click", e => { if (form && canEdit) setLoc(e.lngLat.lng, e.lngLat.lat, true); });
   ml.on("error", e => { console.warn("Map:", e && e.error ? e.error.message : e); });
  } catch (e) { ml = null; useML = false; }
 }
 // §9.5 Layout: gestures on, rotation off (the tour turns every handler off instead).
 function interact(on) {
  if (!ml) return;
  [ml.dragPan, ml.scrollZoom, ml.doubleClickZoom, ml.touchZoomRotate, ml.keyboard, ml.boxZoom].forEach(h => on ? h.enable() : h.disable());
  if (on) ml.touchZoomRotate.disableRotation();
 }
 // Graticule and labels, as the prototype's drawOverlay(null) drew them in admin mode,
 // then the editor's pins and the preview card's connector.
 function drawOverlay() {
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (useML) octx.clearRect(0, 0, W, H);
  drawGraticule(octx, W, H, project, unproject);
  drawLabels(octx, W, H, project);
  placeAdminPins();
  drawPreviewLink();
 }
 // §9.5 Live preview "with … connector": the tour's §7.8 line and notch (connector.js),
 // so the card in the panel reads as this pin's card. The panel covers the map, so on
 // desktop the line leaves from the panel's right edge level with the preview card,
 // and on a phone from the top of the bottom sheet, as the tour's sheet does.
 function drawPreviewLink() {
  if (!form || !placed(form)) return;
  const sb = stage.getBoundingClientRect(), pb = $("apanel").getBoundingClientRect(), cb = $("f-prev").getBoundingClientRect();
  const box = mobile ? {x0: pb.left - sb.left, x1: pb.right - sb.left, y0: pb.top - sb.top, y1: pb.bottom - sb.top}
   : {x0: cb.left - sb.left, x1: pb.right - sb.left, y0: Math.max(cb.top, pb.top) - sb.top, y1: Math.min(cb.bottom, pb.bottom) - sb.top};
  // Desktop: only while enough of the preview is in view to aim from.
  if (!mobile && box.y1 - box.y0 < 48) return;
  const [px, py] = project(form.lon, form.lat);
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawConnector(octx, {box, px, py, a: 1, mobile, reduce, active: true, hl: false, rgb: accentRGB()});
 }

 /* ---------- Sizing and the frame loop ---------- */
 function resize() {
  W = stage.clientWidth; H = stage.clientHeight; dpr = Math.min(devicePixelRatio || 1, 2); mobile = W <= 760;
  setStage(W, H);
  ov.width = Math.round(W * dpr); ov.height = Math.round(H * dpr);
  dirty = true;
 }
 addEventListener("resize", () => { resize(); if (!useML) adminCam(); else ml.triggerRepaint(); });
 if (document.fonts) document.fonts.ready.then(() => { dirty = true; if (useML) ml.triggerRepaint(); });
 function frame() {
  if (!useML && dirty) { dirty = false; drawCanvasBase(octx, W, H, dpr, cam); drawOverlay(); }
  requestAnimationFrame(frame);
 }
 const redraw = () => { if (useML) ml.triggerRepaint(); else dirty = true; };
 $("apanel").addEventListener("scroll", redraw, {passive: true});

 /* ---------- Admin panel (prototype "Admin") ---------- */
 const alist = $("alist"), aform = $("aform"), apins = $("apins"), apanel = $("apanel"), showBtn = $("showPanel");
 const F = n => $("f-" + n);
 // edited: the form differs from the pin it opened, so Approve (which publishes the copy
 // that was sent) would not publish what the admin is looking at.
 let form = null, editId = null, isNew = false, saving = false, drag = false, edited = false;
 const canApprove = DATA.canApprove === true;
 $("addPin").hidden = !canEdit;
 if (!canEdit) { $("anote").hidden = false; $("anote").textContent = "You can look but not change pins: only editors and admins can change the map."; }
 // §9.5 Status: "Published appears only for roles that may publish"; while approval
 // is required an editor's way to publish is "Send for approval" (§4 note 1).
 const mayPublish = DATA.canPublish === true && DATA.sendForApproval !== true;
 F("status").innerHTML = STATUSES.filter(k => k !== "published" || mayPublish).map(k => `<option value="${k}">${esc(STATUS_OPTIONS[k])}</option>`).join("");

 addEventListener("keydown", e => {
  // A dialog (the photo picker) handles its own Escape first.
  if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]")) return;
  // §9.5: Escape closes the form first, then the panel. A closed panel leaves the whole
  // map in view (on a phone the bottom sheet covers 60% of it), and "Show pins" brings
  // the panel back; leaving the page stays the "Back to admin" button's job.
  if (!$("f-confirm").hidden) { $("f-confirm").hidden = true; F("del").focus(); }
  else if (!aform.hidden) closeForm({focus: editId});
  else if (!apanel.hidden) setPanel(false);
 });
 function setPanel(open) {
  apanel.hidden = !open; showBtn.hidden = open;
  $("ahint").textContent = open ? "Select a pin to edit it, or feature a project." : "Select a pin on the map to edit it, or press Show pins.";
  adminCam(); redraw();
  if (!open) showBtn.focus();
 }
 showBtn.addEventListener("click", () => { setPanel(true); focusRow(null); });
 // Where focus goes when the form closes: the pin's own row, so the list keeps the
 // keyboard user's place; else the first row, "Feature a project" or "Back to admin".
 function focusRow(id) {
  const row = id ? alist.querySelector(`[data-edit="${CSS.escape(String(id))}"]`) : alist.querySelector(".arow");
  (row || (!$("addPin").hidden && !$("addPin").disabled ? $("addPin") : null) || document.querySelector(".ahead .x")).focus();
 }
 const sorted = () => (all || []).slice().sort(byOrder);
 function renderAdminList() {
  const list = sorted();
  alist.innerHTML = list.length ? list.map((r, i) => {
   const t = r.title || r.name || "Untitled pin", warn = blocker(r);
   // Who the pin is waiting on: the admin who can approve it, or the editor an admin
   // sent it back to (§8.5).
   const flag = r.waiting && canApprove ? "Waiting for your approval. Open it to review." : !r.waiting && r.approvalNote ? "Sent back with a note. Open it to read the note." : "";
   return `<li><button type="button" class="arow${r.id === editId ? " cur" : ""}" data-edit="${esc(r.id)}"><span class="sd ${r.status}" aria-hidden="true"></span><span class="t">${esc(t)}</span><span class="a">${esc(statusLine(r))}</span>${flag ? `<span class="w">${esc(flag)}</span>` : ""}${warn ? `<span class="w">${esc(warn)}</span>` : ""}</button>`
    + (canEdit ? `<span class="mv"><button type="button" data-move="-1" data-id="${esc(r.id)}" aria-label="${esc("Move " + t + " earlier in the tour")}"${i ? "" : " disabled"}>${UPDOWN(0)}</button><button type="button" data-move="1" data-id="${esc(r.id)}" aria-label="${esc("Move " + t + " later in the tour")}"${i < list.length - 1 ? "" : " disabled"}>${UPDOWN(1)}</button></span>` : "")
    + `</li>`;
  }).join("") : `<li class="anote">${all === null ? "Loading pins…" : "No pins yet. Feature your first project."}</li>`;
  $("addPin").disabled = !canEdit || all === null;
 }
 alist.addEventListener("click", async e => {
  const ed = e.target.closest("[data-edit]"); if (ed) { const r = (all || []).find(x => x.id === ed.dataset.edit); if (r) openForm(r, false); return; }
  const mv = e.target.closest("[data-move]"); if (!mv || mv.disabled || !canEdit || saving) return;
  const list = sorted(), i = list.findIndex(r => r.id === mv.dataset.id), j = i + +mv.dataset.move;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  saving = true;
  // One request swaps the neighbours and rewrites tour_order 1..n in one transaction
  // on the server (§9.5), where the prototype wrote each changed pin on its own.
  try {
   const res = await movePin(mv.dataset.id, +mv.dataset.move);
   for (const p of (res && res.pins) || []) { const r = all.find(x => x.id === String(p.id)); if (r) { r.order = p.order; if (typeof p.updatedAt === "string") r.updatedAt = p.updatedAt; } }
   if (form && editId) { const r = all.find(x => x.id === editId); if (r) form.updatedAt = r.updatedAt; }
   renderAdminList(); placeAdminPins();
   // Keep focus on the moved pin's button so ↑ / ↓ can be pressed again.
   alist.querySelector(`[data-move="${mv.dataset.move}"][data-id="${CSS.escape(mv.dataset.id)}"]:not(:disabled)`)?.focus();
  } catch (err) { failed(err); await reload(); }
  saving = false;
 });

 /* ---------- Feature a project (replaces the prototype's "Add a pin") ---------- */
 $("addPin").addEventListener("click", () => {
  const next = Math.max(0, ...(all || []).map(r => r.order).filter(isFinite)) + 1;
  openForm(Object.assign(clean({status: "draft", order: next, span: 330}), {projectId: null}), true);
 });
 function fillProjects() {
  const opts = candidates.map(p => `<option value="${esc(p.id)}">${esc(p.name + (p.isBusiness ? " (business)" : "") + (p.area ? " · " + p.area : ""))}</option>`).join("");
  // An empty picker says why, and where to go instead (§9.1: every empty state says
  // what to do next).
  F("project").innerHTML = `<option value="">${candidates.length ? "Choose a project or business" : "Every project and business already has a pin"}</option>${opts}`;
  F("project-help").textContent = candidates.length ? "Only projects and businesses without a pin are listed." : "Add a project in Projects & check-ins, or remove a pin, to feature something new.";
 }
 F("project").addEventListener("change", () => {
  if (!form || !isNew) return;
  const p = candidates.find(x => String(x.id) === F("project").value);
  const keep = {id: null, order: form.order, status: form.status};
  form = p ? Object.assign(fromProject(p, form.order), keep) : Object.assign(clean({status: form.status, order: form.order}), {projectId: null});
  fillForm(); preview(); adminCam(); redraw();
  if (p && !placed(form)) $("ahint").textContent = "Click the map to place this project.";
 });

 /* ---------- The form (prototype openForm / closeForm / preview / input) ---------- */
 function openForm(r, fresh) {
  // A pin picked on the map while the panel is closed opens it again.
  if (apanel.hidden) { apanel.hidden = false; showBtn.hidden = true; }
  form = Object.assign({}, r); editId = fresh ? null : r.id; isNew = fresh; edited = false;
  F("h").textContent = fresh ? "Feature a project" : "Edit pin";
  $("f-project-wrap").hidden = !fresh; F("for").hidden = fresh;
  if (fresh) { fillProjects(); F("project").value = ""; }
  else F("for").innerHTML = `${r.kind === "business" ? "Business" : "Project"}: <strong>${esc(r.name || "Untitled")}</strong>`;
  fillForm(); review(fresh ? null : r);
  F("photo-alt").value = ""; F("photo-err").textContent = "";
  F("err").textContent = ""; $("f-confirm").hidden = true; F("del").hidden = fresh || !canEdit;
  F("versions").hidden = fresh; F("versions").open = false; F("vlist").innerHTML = "";
  [...aform.elements].forEach(el => { if (el.id !== "f-cancel" && el.tagName !== "FIELDSET") el.disabled = !canEdit; });
  aform.hidden = false; $("ahint").textContent = canEdit ? "Click the map or drag the selected pin to set its location." : "Select a pin to see it.";
  renderAdminList(); preview(); adminCam(); redraw();
  (fresh ? F("project") : F("title")).focus({preventScroll: true}); aform.scrollIntoView({block: "nearest"});
 }
 function fillForm() {
  F("title").value = form.title; F("title").placeholder = form.name || "The project’s name"; F("desc").value = form.desc;
  F("lat").value = placed(form) ? r2(form.lat) : ""; F("lon").value = placed(form) ? r2(form.lon) : "";
  F("span").value = form.span; F("consent").checked = form.consent;
  // A pin waiting for approval keeps its status visible to someone who may not choose
  // it, rather than the select silently showing another one.
  if (![...F("status").options].some(o => o.value === form.status)) F("status").insertAdjacentHTML("beforeend", `<option value="${form.status}" data-extra>${esc(STATUS_OPTIONS[form.status])}</option>`);
  F("status").value = form.status;
  const art = aform.querySelector(`input[name="f-art"][value="${form.art}"]`); if (art) art.checked = true;
  setSource(form.photo ? "chosen" : "latest");
 }
 /**
  * @param {{focus?: string|null}} [opts] with `focus`, move focus to that pin's row (or
  *   the list's first control): the form's controls are about to be hidden, and focus
  *   left on a hidden control drops back to the top of the page.
  */
 function closeForm(opts) {
  form = null; editId = null; isNew = false; edited = false; aform.hidden = true;
  F("status").querySelectorAll("[data-extra]").forEach(o => o.remove());
  $("ahint").textContent = "Select a pin to edit it, or feature a project.";
  renderAdminList(); placeAdminPins(); adminCam(); redraw();
  if (opts && "focus" in opts) focusRow(opts.focus);
 }
 F("cancel").addEventListener("click", () => closeForm({focus: editId}));

 /* ---------- Review: Live vs. Draft, Approve, Send back with a note (§8.5, §9.3) ---------- */
 // The stop number the card shows: the pin's place in the tour, or the next one.
 function stopOf(r) {
  const list = sorted(), i = r.id ? list.findIndex(x => x.id === r.id) : -1;
  return i >= 0 ? i + 1 : list.length + 1;
 }
 // One card: the figure (chosen photo, else the latest approved photo, else the
 // illustration, the order the public card uses, §7.10) and the tour's card body.
 // `url` empty leaves out "See project", so a card drawn for reading has no link.
 function cardHTML(r, tag, idp, url) {
  const src = r.photo ? (r.photoUrl || `/media/${encodeURIComponent(r.photo)}?size=full`) : r.latestPhotoUrl;
  const alt = (r.photo ? r.photoAlt : r.latestPhotoAlt) || r.title || r.name;
  // The picture's framing, as on the public card (site.css classes).
  const f = r.photo ? r.photoFocus : r.latestPhotoFocus;
  const cls = f ? ` class="cms-framed cms-fx-${f[0]} cms-fy-${f[1]}"` : "";
  const fig = src ? `<img${cls} src="${esc(src)}" alt="${esc(alt)}">` : (ART[r.art] || ART[ART_FOR_FOCUS[r.pillar]]).svg();
  return `<figure>${fig}</figure><div class="cb">${cardBody({...r, id: "preview", title: r.title || r.name, url}, tag, idp, stopOf(r), DATA.words || {})}</div>`;
 }
 // The live version (map_pin_versions behind published_version_id) as a record the
 // card can draw; its photo's description is only known when it is the same photo.
 const liveOf = r => Object.assign({}, r, {title: r.live.title, desc: r.live.desc, art: r.live.art || r.art, photo: r.live.photo, photoUrl: "", photoAlt: r.live.photo && r.live.photo === r.photo ? r.photoAlt : ""});
 const when = v => v ? new Date(v).toLocaleString([], {dateStyle: "medium", timeStyle: "short"}) : "";

 /**
  * The top of the form for a pin someone is waiting on. An admin (canApprove) opening a
  * waiting pin gets the review: the card visitors see now beside the saved copy that
  * was sent (not the form, which they may be changing), Approve and Send back. Anyone
  * else sees whom it waits on, and an admin's send-back note waits here for the editor.
  * @param {object|null} r the pin as saved, or null for a new one
  */
 function review(r) {
  const on = Boolean(r && r.waiting && canApprove);
  $("f-review").hidden = !on; F("note").value = ""; F("review-err").textContent = "";
  const note = !r ? "" : r.waiting && !on ? `Waiting for an admin to approve it${r.approvalRequestedBy ? ` (sent by ${r.approvalRequestedBy})` : ""}.`
   : !r.waiting && r.approvalNote ? `An admin sent this back with a note: “${r.approvalNote}”` : "";
  F("status-note").textContent = note; F("status-note").hidden = !note;
  if (!on) { F("live").innerHTML = ""; F("sent").innerHTML = ""; return; }
  const live = r.status === "published" && r.live;
  F("review-by").textContent = [r.approvalRequestedBy || r.approvalRequestedAt ? `Sent${r.approvalRequestedBy ? " by " + r.approvalRequestedBy : ""}${r.approvalRequestedAt ? " on " + when(r.approvalRequestedAt) : ""}.` : "",
   live ? "Visitors keep seeing the live card until you approve." : "It isn’t on the public map yet."].filter(Boolean).join(" ");
  F("live").innerHTML = live ? cardHTML(liveOf(r), "h4", "lv", "") : `<p class="afor">Not on the public map now. Approving puts it there.</p>`;
  F("sent").innerHTML = cardHTML(r, "h4", "sv", "");
 }
 F("approve").addEventListener("click", async () => {
  if (!form || !editId || saving || !canApprove) return;
  if (edited) { F("review-err").textContent = "You changed this form. Approve publishes the card that was sent, so save your changes first, or press Cancel to drop them."; return; }
  const id = editId; saving = true; F("review-err").textContent = "";
  try {
   const res = await approvePin(id, form.updatedAt), saved = keepSaved(res && res.pin);
   toast(saved.status === "published" && !saved.waiting ? "Approved. The public map will update for visitors within a minute." : (res && res.message) || "Saved.");
   closeForm({focus: id});
  } catch (er) {
   F("review-err").textContent = errMsg(er);
   if (er && er.status === 404) { closeForm({focus: null}); toast(MSG.removed); await reload(); }
  }
  saving = false;
 });
 F("sendback").addEventListener("click", async () => {
  if (!form || !editId || saving || !canApprove) return;
  const note = F("note").value.trim();
  // The server's own sentence (services/pins.js sendBackSchema), said before the trip.
  if (!note) { F("review-err").textContent = "Write a short note so the editor knows what to change."; F("note").focus(); return; }
  const id = editId; saving = true; F("review-err").textContent = "";
  try {
   keepSaved((await sendBack(id, note)).pin);
   toast("Sent back with your note. The editor sees it when they open this pin.");
   closeForm({focus: id});
  } catch (er) {
   F("review-err").textContent = errMsg(er);
   if (er && er.status === 404) { closeForm({focus: null}); toast(MSG.removed); }
   // 404, or 409 "isn't waiting any more": someone else decided first; show their result.
   if (er && (er.status === 404 || er.status === 409)) await reload();
  }
  saving = false;
 });

 // Photo source (§9.5 Photo): the latest approved field photo (no chosen photo), one
 // from the library (usable photos only), or an upload. The consent box only means
 // something for a chosen photo; the latest approved photo carries its field consent.
 let source = "latest";
 function setSource(kind) {
  source = kind === "chosen" ? (form && form.photoSource) || "library" : kind;
  F("src-latest").checked = source === "latest"; F("src-library").checked = source === "library"; F("src-upload").checked = source === "upload";
  F("library-row").hidden = source !== "library" || !canEdit; $("photo-wrap").hidden = source !== "upload" || !canEdit;
  if (source !== "upload") F("photo-err").textContent = "";
  F("consent-wrap").hidden = !form || !form.photo;
  F("photo-note").textContent = !form ? "" : form.photo ? "A photo is chosen for this card." : source === "latest" ? (form.latestPhotoUrl ? "The card shows the project’s newest approved field photo." : "No approved field photo yet, so the card shows the illustration.") : "";
 }
 F("photo-set").addEventListener("change", e => {
  if (!form || e.target.name !== "f-src") return;
  if (e.target.value === "latest") { if (form.photo) edited = true; form.photo = ""; form.photoUrl = ""; form.photoAlt = ""; form.consent = false; F("consent").checked = false; form.photoSource = ""; }
  else form.photoSource = e.target.value;
  setSource(e.target.value); preview();
 });
 function photoChosen(id, url, alt, how, focus = null) {
  edited = true;
  form.photo = id; form.photoUrl = url; form.photoAlt = alt; form.photoSource = how; form.consent = false; F("consent").checked = false;
  form.photoFocus = focusIn(focus);
  setSource("chosen"); preview();
  toast("Photo added. Tick the consent box before publishing.");
 }
 F("library").addEventListener("click", async () => {
  if (!form || !canEdit) return;
  // Loaded on first use: most visits never open the picker.
  const { openMediaPicker } = await import("./media-picker.js");
  const item = await openMediaPicker({title: "Choose a photo for this pin", selectedId: form.photo || null, requireDescription: true});
  if (item && form) photoChosen(item.id, item.url || `/media/${encodeURIComponent(item.id)}`, item.altText || "", "library", item.focalX != null ? [item.focalX, item.focalY] : null);
 });
 // The prototype's upload, kept: 1200 px on the long edge, JPEG quality .82 (§9.5),
 // smaller than the library's 1600 px because a card figure is never wider. The file
 // then goes to the media library (/api/admin/media), so it is listed there too.
 // Its description is the staff member's own words, asked for before the file: it is
 // the photo's alt text on the public card, and text made up from the pin's title
 // would get past the §8.7 "no description" guardrail without describing anything.
 F("photo").addEventListener("change", async () => {
  const file = F("photo").files[0]; if (!file || !form || !canEdit) return;
  const alt = F("photo-alt").value.trim();
  F("photo-err").textContent = "";
  if (!alt) { F("photo").value = ""; F("photo-err").textContent = "Describe this photo first, then choose the file again."; F("photo-alt").focus(); return; }
  F("err").textContent = ""; F("save").disabled = true; toast("Uploading photo…");
  try {
   const bmp = await createImageBitmap(file, {imageOrientation: "from-image"}), sc = Math.min(1, 1200 / Math.max(bmp.width, bmp.height)), c = document.createElement("canvas");
   c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc); c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
   const ts = Math.min(1, 400 / Math.max(c.width, c.height)), t = document.createElement("canvas");
   t.width = Math.round(c.width * ts); t.height = Math.round(c.height * ts); t.getContext("2d").drawImage(c, 0, 0, t.width, t.height);
   const [blob, thumb] = await Promise.all([new Promise(r => c.toBlob(r, "image/jpeg", .82)), new Promise(r => t.toBlob(r, "image/jpeg", .82))]);
   const fd = new FormData(), base = file.name.replace(/\.[^.]+$/, "") || "photo";
   fd.append("file", blob, base + ".jpg"); fd.append("thumb", thumb, base + "-thumb.jpg");
   fd.append("altText", alt); fd.append("peopleInPhoto", "unknown");
   const { send } = await import("./resize.js");
   const res = await send(DATA.mediaApi, fd);
   const item = res && res.item;
   if (item && item.id && form) { photoChosen(item.id, item.url || `/media/${encodeURIComponent(item.id)}`, item.altText || alt, "upload"); F("photo-alt").value = ""; }
  } catch (e) { F("photo-err").textContent = e && e.message && e.status ? e.message : "The photo didn't upload. Try a smaller JPEG or PNG."; }
  F("photo").value = ""; F("save").disabled = !canEdit;
 });

 // §9.5 Live preview: the tour's own card body (art.js cardBody, the one shared with
 // the tour and the Featured list) on a 2/1 figure, numbered as the pin's stop.
 function preview(r = form, version = false) {
  if (!r) return;
  const pv = $("f-prev");
  pv.innerHTML = cardHTML(r, "h2", "pv", r.projectUrl);
  // A picture of the card, not a second set of controls: its link stays out of the
  // tab order and away from screen readers, which have the form itself.
  pv.inert = true; pv.classList.toggle("is-version", version);
  redraw();
 }
 aform.addEventListener("input", e => {
  if (!form) return;
  const id = e.target.id;
  if (id === "f-title") form.title = e.target.value;
  else if (id === "f-desc") form.desc = e.target.value;
  else if (e.target.name === "f-art") form.art = e.target.value;
  else if (id === "f-span") { form.span = +e.target.value; adminCam(); }
  else if (id === "f-consent") form.consent = e.target.checked;
  else if (id === "f-status") form.status = e.target.value;
  else if (id === "f-lat" || id === "f-lon") { const la = parseFloat(F("lat").value), lo = parseFloat(F("lon").value); if (isFinite(la) && isFinite(lo)) setLoc(lo, la, false, true); }
  else return;
  edited = true;
  preview(); placeAdminPins();
 });
 // Typed coordinates re-frame the camera on change (§9.5 "Setting the location"), and
 // the values shown are put back inside the bounds at 2 decimals.
 ["f-lat", "f-lon"].forEach(id => $(id).addEventListener("change", () => { if (form && placed(form)) { setLoc(form.lon, form.lat, true); } adminCam(); }));
 function setLoc(lon, lat, round, fromInput) {
  if (!form) return;
  edited = true;
  lon = clamp(lon, BOUNDS.lonMin, BOUNDS.lonMax); lat = clamp(lat, BOUNDS.latMin, BOUNDS.latMax);
  form.lon = round ? r2(lon) : lon; form.lat = round ? r2(lat) : lat;
  if (!fromInput || round) { F("lon").value = r2(form.lon); F("lat").value = r2(form.lat); }
  placeAdminPins(); redraw();
 }

 // §9.5 validation, in this order; the server checks the same rules again.
 function problem(f) {
  if (!f.projectId) return "Choose the project or business for this pin.";
  if (!f.desc.trim()) return "Add the text shown on the card.";
  if (!placed(f)) return "Set a location inside the Solomon Islands.";
  // Sending for approval asks to publish, so it needs the same two things.
  const publishing = f.status === "published" || f.status === "in_review";
  if (publishing && f.photo && !f.consent) return "Record consent for the photo before publishing it.";
  // §8.7 "can't publish if an image has no description": a library photo (the picker's
  // own upload included) may still have none, and it would be the card's alt text.
  if (publishing && f.photo && !f.photoAlt.trim()) return "Add a description to this photo in Photos & files before publishing it.";
  if (publishing && !f.hasApprovedEntry) return "This project needs at least one approved field entry before it can go on the public map.";
  return "";
 }
 aform.addEventListener("submit", async e => {
  e.preventDefault(); if (!form || saving || !canEdit) return;
  const err = problem(form);
  F("err").textContent = err; if (err) return;
  form.lat = r2(form.lat); form.lon = r2(form.lon);
  saving = true; F("save").disabled = true;
  try {
   const res = await writePin(editId, form), saved = keepSaved(res && res.pin);
   candidates = candidates.filter(p => String(p.id) !== String(saved.projectId));
   // The server words the outcome (§9.5 "Save messages"): it knows whether a Publish
   // went live or was sent for approval.
   toast(res && res.message || (saved.status === "published" ? "Saved. The public map will update for visitors within a minute." : "Saved. Drafts and withdrawn pins stay off the public map."));
   closeForm({focus: saved.id});
  } catch (er) {
   F("err").textContent = errMsg(er);
   if (er && er.status === 404 && !isNew) { closeForm({focus: null}); toast(MSG.removed); await reload(); }
  }
  saving = false; F("save").disabled = !canEdit;
 });
 // A pin the API sent back after a change, into the list. The API's pin may lack the
 // metric line (listPins adds it); the figure doesn't change with the card.
 function keepSaved(pin) {
  const saved = clean(pin);
  if (!saved.metric) saved.metric = ((all || []).find(r => r.id === saved.id) || {}).metric || null;
  all = (all || []).filter(r => r.id !== saved.id).concat(saved);
  return saved;
 }

 /* ---------- Remove (soft delete) ---------- */
 F("del").addEventListener("click", () => { $("f-confirm").hidden = false; F("del-yes").focus(); });
 F("del-no").addEventListener("click", () => { $("f-confirm").hidden = true; F("del").focus(); });
 F("del-yes").addEventListener("click", async () => {
  if (!form || saving || !editId) return; saving = true;
  const id = editId, stamp = form.updatedAt;
  try { const res = await removePin(id, stamp); all = (all || []).filter(r => r.id !== id); closeForm({focus: null}); toast(res && res.message || "Pin removed."); await reload(); }
  catch (er) { failed(er); if (er && er.status === 404) { closeForm({focus: null}); await reload(); } }
  saving = false;
 });

 /* ---------- See earlier versions (§9.5 History, §8.5) ---------- */
 let versions = [];
 F("versions").addEventListener("toggle", async () => {
  if (!F("versions").open || !editId) return;
  F("vnote").textContent = "Loading earlier versions…"; F("vlist").innerHTML = "";
  try {
   const res = await listVersions(editId);
   versions = (res && res.versions) || [];
   F("vnote").textContent = versions.length ? "Preview shows a version in the card above; Restore makes it the draft again." : "No earlier versions yet.";
   // The version the form already shows has nothing to restore.
   const current = versions.find(v => v.isDraft) || versions.find(v => v.isLive);
   F("vlist").innerHTML = versions.map(v => `<li><span>${esc(versionLabel(v))}</span><span class="arow2"><button class="btn" type="button" data-vprev="${esc(v.id)}">Preview</button>${canEdit && v !== current ? `<button class="btn" type="button" data-vrestore="${esc(v.id)}">Restore</button>` : ""}</span></li>`).join("");
  } catch (er) { F("vnote").textContent = er && er.status === 404 ? MSG.removed : "Earlier versions can’t be loaded right now. Check your connection and try again."; }
 });
 function versionLabel(v) {
  const when = v.createdAt ? new Date(v.createdAt).toLocaleString([], {dateStyle: "medium", timeStyle: "short"}) : "";
  const tags = [v.isLive && "the published version", v.isDraft && "current draft"].filter(Boolean).join(", ");
  return `Version ${v.versionNo}${when ? ", " + when : ""}${v.createdByName ? " by " + v.createdByName : ""}${tags ? " (" + tags + ")" : ""}${v.changeNote ? ": " + v.changeNote : ""}`;
 }
 F("vlist").addEventListener("click", async e => {
  const pv = e.target.closest("[data-vprev]"), rs = e.target.closest("[data-vrestore]");
  if (pv && form) {
   const v = versions.find(x => String(x.id) === pv.dataset.vprev); if (!v) return;
   preview(Object.assign({}, form, {title: s(v.cardTitle, 60), desc: s(v.cardText, 280), art: ARTS.includes(v.artKey) ? v.artKey : form.art, photo: typeof v.photoMediaId === "string" ? v.photoMediaId : "", photoUrl: ""}), true);
   toast(`Showing version ${v.versionNo} in the card preview.`);
  } else if (rs && form && canEdit && !saving) {
   saving = true;
   try { const r = clean((await restoreVersion(editId, rs.dataset.vrestore, form.updatedAt)).pin); r.metric = r.metric || form.metric; all = (all || []).map(x => x.id === r.id ? r : x); openForm(r, false); toast("Restored as a draft. Choose a status and save to use it on the map."); }
   catch (er) { failed(er); }
   saving = false;
  }
 });

 /* ---------- Admin camera and the editor's pins (prototype adminCam, placeAdminPins) ---------- */
 // The selected pin centred in the free part of the screen, or the whole country.
 function adminCam() {
  // A closed panel (second Escape) covers nothing, so the free part is the whole stage.
  const open = !apanel.hidden, panel = mobile || !open ? 0 : Math.min(440, W), sheet = mobile && open ? H * .6 : 0;
  if (form && placed(form)) {
   const [x, y] = proj(form.lon, form.lat), c = frameAt({x, y, span: form.span}, panel + (W - panel) / 2, (H - sheet) / 2, mobile ? 1.1 : .8);
   if (useML) ml.easeTo(Object.assign(toML(c), {duration: reduce ? 0 : 900})); else { cam = c; dirty = true; }
  } else {
   const o = overview(), c = [o[0] - panel / 2 / (W / o[2]) * 1.15, o[1] + sheet / 2 / (W / o[2]), o[2] * 1.15];
   if (useML) ml.easeTo(Object.assign(toML(c), {duration: reduce ? 0 : 700})); else { cam = c; dirty = true; }
  }
 }
 function placeAdminPins() {
  const list = (all || []).map(r => r.id === editId && form ? form : r);
  if (form && isNew) list.push(Object.assign({}, form, {id: "new"}));
  const sel = r => form && (isNew ? r.id === "new" : r.id === editId);
  // Only the selected pin is a keyboard and screen-reader control (arrow keys move it,
  // §9.5, WCAG 2.5.7). The others are a pointer shortcut to the same "Edit" buttons in
  // the list beside the map, which is how the keyboard and screen readers open a pin:
  // tabbing through every pin repeated the list, and pins in one area overlap on a
  // phone, too close together to be separate targets (WCAG 2.5.8, its "equivalent"
  // exception: the list's buttons do the same and are full size).
  const html = list.filter(placed).map(r => `<button type="button" class="apin ${r.status}${sel(r) ? " sel" : ""}" data-edit="${esc(r.id)}"${sel(r) ? "" : ` tabindex="-1" aria-hidden="true"`} aria-label="${esc((sel(r) ? (canEdit ? "Selected pin, use arrow keys to move: " : "Selected pin: ") : "Edit ") + (r.title || r.name || "new pin"))}"><span class="tip">${esc(r.title || r.name || "New pin")}</span></button>`).join("");
  if (apins.dataset.html !== html) { const had = apins.contains(document.activeElement); apins.innerHTML = html; apins.dataset.html = html; const s = apins.querySelector(".sel"); if (s && (drag || had)) s.focus(); }
  // A pin the camera has left outside the stage (zoomed in on another one) is hidden,
  // which also takes it out of the Tab order: focus must never land on a button no one
  // can see (WCAG 2.4.7, 2.4.11). The selected pin always stays.
  const w = stage.clientWidth, hgt = stage.clientHeight;
  apins.querySelectorAll(".apin").forEach(el => {
   const r = list.find(x => x.id === el.dataset.edit); const [x, y] = project(r.lon, r.lat);
   const inView = x >= 0 && y >= 0 && x <= w && y <= hgt;
   el.style.visibility = inView || el.classList.contains("sel") ? "visible" : "hidden"; el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
  });
 }
 apins.addEventListener("click", e => { const b = e.target.closest(".apin"); if (!b || b.classList.contains("sel")) return; const r = (all || []).find(x => x.id === b.dataset.edit); if (r) openForm(r, false); });
 apins.addEventListener("pointerdown", e => { const b = e.target.closest(".apin.sel"); if (!b || !canEdit) return; e.preventDefault(); b.setPointerCapture(e.pointerId); drag = true; });
 apins.addEventListener("pointermove", e => { if (!drag) return; const r = stage.getBoundingClientRect(); const [lon, lat] = unproject(e.clientX - r.left, e.clientY - r.top); setLoc(lon, lat, false); });
 apins.addEventListener("pointerup", () => { if (!drag) return; drag = false; if (form) setLoc(form.lon, form.lat, true); preview(); });
 apins.addEventListener("keydown", e => {
  const b = e.target.closest(".apin.sel"); if (!b || !form || !canEdit) return;
  const d = {ArrowUp: [0, .01], ArrowDown: [0, -.01], ArrowLeft: [-.01, 0], ArrowRight: [.01, 0]}[e.key]; if (!d) return;
  e.preventDefault(); setLoc(form.lon + d[0], form.lat + d[1], true);
 });
 $("map").addEventListener("click", e => { if (!form || useML || !canEdit) return; const r = stage.getBoundingClientRect(); const [lon, lat] = unproject(e.clientX - r.left, e.clientY - r.top); setLoc(lon, lat, true); });

 /* ---------- Data ---------- */
 async function reload() {
  try {
   const res = await listPins();
   setData(res.pins, res.projects);
   if (editId && !isNew && !all.some(r => r.id === editId)) { closeForm({focus: null}); toast(MSG.removed); }
  } catch (er) {
   if (all === null) all = [];
   toast(er && er.status ? errMsg(er) : "The pins can’t be loaded right now. Check your connection and reload the page.", {error: true});
  }
  renderAdminList(); placeAdminPins(); redraw();
 }

 // §9.5 Illustration: "Six thumbnails", one radio group.
 $("f-arts").innerHTML = Object.entries(ART).map(([k, v]) => `<label class="art"><input type="radio" name="f-art" value="${k}">${v.svg()}<span>${esc(v.name)}</span></label>`).join("");

 // The page embeds the same payload GET /api/admin/map-pins returns, so the list and
 // pins draw at once; the API is only read again after a change made elsewhere.
 function setData(pins, projects) {
  const metricOf = new Map((all || []).map(r => [r.id, r.metric]));
  all = (pins || []).map(clean);
  for (const r of all) if (!r.metric) r.metric = metricOf.get(r.id) || null;
  candidates = (projects || []).filter(p => p && p.id != null && !p.hasPin);
 }

 /* ---------- Start ---------- */
 setData(DATA.pins, DATA.projects);
 resize(); adminCam(); renderAdminList();
 // Approvals' "Review" link (§9.3) names the pin to open. For an admin with a pin
 // waiting, focus goes to the review's heading, so the first thing read out is that it
 // waits on them, with Live vs. Draft, Approve and Send back right below it.
 const asked = pinFromQuery(location.search);
 if (asked) {
  const r = all.find(x => x.id === asked);
  if (!r) toast(MSG.removed);
  else {
   openForm(r, false);
   if (!$("f-review").hidden) { F("review-h").focus({preventScroll: true}); $("f-review").scrollIntoView({block: "start"}); }
  }
 }
 requestAnimationFrame(frame);
 if (window.maplibregl) initML(); else addEventListener("load", initML, {once: true});
}

if (typeof document !== "undefined" && document.getElementById("pin-editor-data")) start();
