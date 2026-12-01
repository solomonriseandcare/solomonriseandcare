// /api/admin: the admin JSON APIs (§11.3), assembled from one file per area in
// src/routes/api/admin/*.js (content.js, media.js, map-pins.js, …). Each file default-
// exports a Router that declares its full sub-paths (router.get('/map-pins', …)), so
// a later phase adds an API by adding a file, without editing this one or app.js.
//
// Deny by default (§4): nothing here is reachable without an admin-site role, and each
// area router adds its own capability checks (requireCan) on top.

import { readdirSync } from 'node:fs';
import { Router } from 'express';
import { requireRole } from '../../middleware/auth.js';
import { ADMIN_SITE_ROLES } from '../../middleware/roles.js';

const router = Router();
router.use(requireRole(...ADMIN_SITE_ROLES));

const dir = new URL('./admin/', import.meta.url);
// Alphabetical, so the order (and therefore which route wins a clash) is stable.
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.js'))
  .sort();
for (const file of files) {
  const mod = await import(new URL(file, dir).href);
  if (typeof mod.default !== 'function') {
    throw new Error(`src/routes/api/admin/${file} must default-export an Express Router`);
  }
  router.use(mod.default);
}

/** Area files loaded, for diagnostics and tests. */
export const loadedAreas = Object.freeze(files);

export default router;
