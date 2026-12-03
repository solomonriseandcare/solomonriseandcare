// The small static map on project pages (§6.3): the tour's canvas renderer (§7.6)
// framed on the project's public, rounded location. No MapLibre and no tiles: the
// coastline is the 8 KB file the tour and the field app already share, so the map
// costs one small request on slow connections (§16).
//
// The page sets the canvas's bitmap size (640×360) so it has its shape before this
// runs; these inline sizes then keep that shape while the bitmap is redrawn at the
// screen's pixel ratio (CSSOM styles are allowed under the CSP, §15).
//
// Where it runs: the public project page (views/public/project.ejs), which draws the
// canvas only when the project has a public location. data-lat and data-lon are
// projects.public_lat/public_lon, already rounded to 2 decimals (about 1 km) on the
// server, so the map can never show a more exact point (DECISIONS §69). The canvas is
// aria-hidden: the line under it names the area in words. Without JavaScript the box
// shows only that line.

import { drawStaticMap } from "/js/map/canvas.js";

for (const canvas of document.querySelectorAll("canvas[data-static-map]")) {
  // A non-numeric coordinate leaves the canvas blank. An empty attribute would read as
  // 0 (Number("") is 0), so the guard against a missing location is the server's: the
  // canvas is only printed when the project has one (hasMap in project.ejs).
  const lon = Number(canvas.dataset.lon), lat = Number(canvas.dataset.lat);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
  Object.assign(canvas.style, { display: "block", width: "100%", maxWidth: "640px", height: "auto", aspectRatio: "16 / 9", borderRadius: "18px" });
  drawStaticMap(canvas, { lon, lat });
}
