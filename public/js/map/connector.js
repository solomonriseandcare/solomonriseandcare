// The pin–card link (§7.8, an owner requirement added on top of the prototype; porting
// map row "Overlay drawing … add the pin–card link"): a 2 px accent line from the card
// to its pin, ending in a ring 6 px outside the dot, with a 12 px notch on the card's
// side facing the pin. Drawn on the overlay canvas after the labels, every frame, so it
// follows the pin as the camera moves.
//
// Why the canvas and not CSS: the card's shutter (clip-path inset) and overflow clip
// everything outside the card's box, so a notch made with a pseudo-element would be
// cut off; and the line has to reach a point that moves with the map. The canvas sits
// under the cards, so the notch shows only where it sticks out of the card, which is
// exactly the tail it is meant to be.
//
// The connector is decorative (§7.8 rule 7): nothing here is read by screen readers.
//
// Used by tour.js drawOverlay, once per open card per frame, and by the browser tests
// (tests/e2e/helpers/tour.js) to find where a card is drawn. Pure drawing: no DOM writes.

const NOTCH = 12; // §7.8 rule 3
const RING_GAP = 6; // §7.8 rule 2: "a 6 px ring around the dot"
const DOT = 11; // half the 22 px numbered dot (tour.css .pin::before)
const ON_SCALE = 1.4; // the active dot's scale (§7.7 "Active")
const EDGE = 22; // keep the line's start clear of the card's 18 px rounded corners

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/**
 * Where a card is drawn this frame, relative to the stage, from its layout box and the
 * transform tour.js gives it (§7.7 shutter wipe): translate by ((1 − a)·−14 px,
 * --base + (1 − a)·16 px), then scale .95 + .05a about its centre. Reading the layout
 * box (offset*) instead of getBoundingClientRect keeps this to values the browser
 * already has, so drawing the line never forces a second layout in the frame.
 * @param {HTMLElement} el the card
 * @param {number} a its open value, 0–1
 * @param {{mobile: boolean, reduce: boolean}} o
 */
export function cardBox(el, a, {mobile, reduce}) {
 const w = el.offsetWidth, h = el.offsetHeight;
 const base = mobile ? 0 : -.5; // --base: −50% on desktop, 0% for the phone's bottom sheet
 const dx = reduce ? 0 : (1 - a) * -14, dy = reduce ? 0 : (1 - a) * 16, k = reduce ? 1 : .95 + .05 * a;
 const cx = el.offsetLeft + w / 2 + dx, cy = el.offsetTop + h / 2 + base * h + dy;
 return {x0: cx - w * k / 2, x1: cx + w * k / 2, y0: cy - h * k / 2, y1: cy + h * k / 2};
}

/**
 * Draw one card's link to its pin.
 * @param {CanvasRenderingContext2D} ctx with the stage's pixel-ratio transform set
 * @param {object} o
 * @param {{x0: number, x1: number, y0: number, y1: number}} o.box from cardBox()
 * @param {number} o.px pin x on the stage
 * @param {number} o.py pin y on the stage
 * @param {number} o.a the card's open value: the line's drawn length follows it
 * @param {boolean} o.mobile bottom sheet: the line leaves from the sheet's top edge
 * @param {boolean} o.reduce reduced motion: the whole line once a ≥ .5, nothing before
 * @param {boolean} o.active the pin is the active stop (its dot is scaled up)
 * @param {boolean} o.hl hovered or focused (§7.8 rule 5): a heavier line
 * @param {string} o.rgb accent colour "r,g,b"
 */
export function drawConnector(ctx, {box, px, py, a, mobile, reduce, active, hl, rgb}) {
 const len = reduce ? (a >= .5 ? 1 : 0) : a;
 if (len <= 0) return;
 // The notch sits on the side facing the pin, aligned with where the line starts:
 // the right edge at the pin's height on desktop, the top edge under the pin on a
 // phone, kept inside the straight part of the edge.
 let bx, by, sx, sy, n;
 if (mobile) {
  bx = clamp(px, box.x0 + EDGE, box.x1 - EDGE); by = box.y0; sx = bx; sy = by - NOTCH;
  n = [[bx - NOTCH / 2, by], [bx + NOTCH / 2, by], [sx, sy]];
 } else {
  bx = box.x1; by = clamp(py, box.y0 + EDGE, box.y1 - EDGE); sx = bx + NOTCH; sy = by;
  n = [[bx, by - NOTCH / 2], [bx, by + NOTCH / 2], [sx, sy]];
 }
 // r: the ring's radius (the dot, scaled when active, plus the gap); (dx, dy), d: from
 // the notch's tip to the pin.
 const r = DOT * (active ? ON_SCALE : 1) + RING_GAP, dx = px - sx, dy = py - sy, d = Math.hypot(dx, dy);
 ctx.save();
 ctx.setLineDash([]);
 ctx.globalAlpha = reduce ? 1 : Math.min(1, a * 1.8); // the notch fades in with the card's own opacity
 ctx.beginPath(); ctx.moveTo(n[0][0], n[0][1]); ctx.lineTo(n[1][0], n[1][1]); ctx.lineTo(n[2][0], n[2][1]); ctx.closePath();
 ctx.fillStyle = `rgb(${rgb})`; ctx.fill();
 ctx.globalAlpha = 1;
 ctx.lineWidth = hl ? 3 : 2; ctx.strokeStyle = `rgb(${rgb})`; ctx.lineCap = "round";
 if (d > r) {
  // The line stops at the ring, so it never crosses the numbered dot.
  const reach = (d - r) * len;
  ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx + dx / d * reach, sy + dy / d * reach); ctx.stroke();
 }
 // The ring closes as the line arrives, so the two read as one stroke.
 const ring = reduce ? 1 : clamp((len - .75) / .25, 0, 1);
 if (ring > 0) {
  const start = Math.atan2(-dy, -dx);
  ctx.beginPath(); ctx.arc(px, py, r, start, start + ring * Math.PI * 2); ctx.stroke();
 }
 ctx.restore();
}
