// Per-path additions to the §15 content security policy (app.js builds the policy).
//
// The field app and the admin show satellite tiles from the host in MAP_TILES_URL
// (DECISIONS: "Satellite map: Esri World Imagery, online only"). That host is added to
// img-src on /field and /admin responses only; every other page keeps the §15 header
// byte for byte (tests/api/health.test.js and production.test.js pin it). connect-src
// is unchanged: tiles are <img> elements, never fetched by script.
//
// The field shell is served from the service worker's cache, so a phone keeps the CSP
// /field/ had when its shell was cached; a new tile host reaches phones with the next
// field release (any APP_VERSION bump).
//
// Used once, by app.js when it builds helmet's img-src. The whole policy, for reference:
// scripts, styles, fonts and fetches only from this site (no inline code or style, which
// is why views carry no inline script code, only JSON data blocks, and no style=""
// attributes); images from this
// site, data: and blob:; frames and form posts only to this site; no plugins (<object>).

import config from '../config.js';

/** Paths whose pages may show satellite tiles: /field, /field/…, /admin, /admin/…. */
export const STAFF_MAP_PATH = /^\/(?:field|admin)(?:\/|$)/i;

/**
 * img-src's last source. helmet appends a directive function's answer after a space,
 * so the function returns the whole last token, and public pages keep 'blob:' exactly.
 * With no tile host configured this is the plain string (no per-request work).
 * @param {{origin: string}|null} [mapTiles] defaults to config.mapTiles
 * @returns {string | ((req: import('express').Request) => string)}
 */
export function imgSrcTail(mapTiles = config.mapTiles) {
  if (!mapTiles?.origin) return 'blob:';
  const staff = `blob: ${mapTiles.origin}`;
  return (req) => (STAFF_MAP_PATH.test(req.path ?? '') ? staff : 'blob:');
}
