// Field entry review page (§9.7): draws the staff-only location mini-map.
//
// It reuses the field app's mini-map (the §7.6 canvas renderer over the precached
// coastline) rather than a second copy: same projection, same look, no map library and
// no tiles, so the review page loads nothing from outside SRCA. The blue dot is the
// exact fix with its accuracy circle; the star is the project's public location. The
// coordinates in words sit under the map, so the canvas is never the only way to read
// them.

import { drawMiniMap } from '/field/minimap.js';

const canvas = document.getElementById('entry-map');
const dataEl = document.getElementById('entry-map-data');

if (canvas && dataEl) {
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
  let pending = 0;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(draw);
  });
}
