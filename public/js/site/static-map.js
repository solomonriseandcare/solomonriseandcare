// The small static map on project pages (§6.3): the tour's canvas renderer (§7.6)
// framed on the project's public, rounded location. No MapLibre and no tiles: the
// coastline is the 8 KB file the tour and the field app already share, so the map
// costs one small request on slow connections (§16).
//
// The page sets the canvas's bitmap size (640×360) so it has its shape before this
// runs; these inline sizes then keep that shape while the bitmap is redrawn at the
// screen's pixel ratio (CSSOM styles are allowed under the CSP, §15).

import { drawStaticMap } from "/js/map/canvas.js";

for (const canvas of document.querySelectorAll("canvas[data-static-map]")) {
  const lon = Number(canvas.dataset.lon), lat = Number(canvas.dataset.lat);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
  Object.assign(canvas.style, { display: "block", width: "100%", maxWidth: "640px", height: "auto", aspectRatio: "16 / 9", borderRadius: "18px" });
  drawStaticMap(canvas, { lon, lat });
}
