// Field entry review page (§9.7): draws the staff-only location mini-map.
//
// It reuses the field app's mini-map (the §7.6 canvas renderer over the precached
// coastline) rather than a second copy: same projection, same look, no map library and
// no tiles, so the review page loads nothing from outside SRCA. The blue dot is the
// exact fix with its accuracy circle; the star is the project's public location. The
// coordinates in words sit under the map, so the canvas is never the only way to read
// them.
//
// Loaded as a module by src/views/admin/entries/show.ejs, and only when the entry has
// a GPS fix. It finds the <canvas id="entry-map"> and the JSON in
// <script type="application/json" id="entry-map-data"> (the route's mapData: {area:
// the project's public point, me: {lat, lon, accuracy} or null}), written by the
// server with jsonForScript so no inline script runs (strict CSP). It sends nothing to
// the server. Without JavaScript the canvas stays blank and the text below it says
// where the entry was sent from. Setting element.style from a script is allowed by the
// CSP (only inline style attributes and <style> blocks are not).

import { drawMiniMap } from '/field/minimap.js';

const canvas = document.getElementById('entry-map');
const dataEl = document.getElementById('entry-map-data');

if (canvas && dataEl) {
  // textContent of a JSON data block: parsed, never evaluated.
  const where = JSON.parse(dataEl.textContent);
  // The renderer sizes its bitmap from the element's CSS size; without a CSS size the
  // bitmap would become the displayed size and grow on every redraw on a 2x screen.
  canvas.style.width = '100%';
  canvas.style.maxWidth = `${canvas.width}px`;
  canvas.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
  canvas.style.height = 'auto';
  canvas.style.borderRadius = '12px';
  const draw = () => drawMiniMap(canvas, where);
  draw();
  // Redraw at most once per frame while the window is resized (the canvas bitmap
  // follows its CSS width).
  let pending = 0;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(draw);
  });
}
