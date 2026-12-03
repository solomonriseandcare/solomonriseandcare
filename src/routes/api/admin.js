// /api/admin: the admin JSON APIs (§11.3), assembled from one file per area in
// src/routes/api/admin/*.js (content.js, data.js, documents.js, media.js). Each file
// default-exports a Router that declares its full sub-paths (router.get('/media', …)), so
// a later phase adds an API by adding a file, without editing this one or app.js.
//
// Deny by default (§4): nothing here is reachable without an admin-site role, and each
// area router adds its own capability checks (requireCan) on top.
//
// Mounted by app.js at /api/admin, after privateNoStore (no answer here is ever cached)
// and after the app-wide csrf middleware, so every POST, PUT, PATCH and DELETE must carry
// the X-CSRF-Token header (public/js/admin/shell.js adminFetch adds it). Because the
// address starts /api/, the guards answer JSON instead of pages: 401
// {error:{code:'unauthenticated'}} for a visitor, 403 {error:{code:'forbidden'}} for a
// field-only account (middleware/auth.js deny). Callers: the admin's own scripts (the
// Website editor, the picture picker, Data's tables and documents), never the public.
//
// The top-level `await import` runs once at start-up, while app.js imports this file,
// so a broken area file stops the server from starting rather than failing later.

import { readdirSync } from 'node:fs';
import { Router } from 'express';
import { requireRole } from '../../middleware/auth.js';
import { ADMIN_SITE_ROLES } from '../../middleware/roles.js';

const router = Router();
// The outer gate: admin, Website editor or View only. Area routers narrow it further.
router.use(requireRole(...ADMIN_SITE_ROLES));

// The folder next to this file (src/routes/api/admin/), found from this module's URL so
// it works whatever the working directory is.
const dir = new URL('./admin/', import.meta.url);
// Alphabetical, so the order (and therefore which route wins a clash) is stable.
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.js'))
  .sort();
for (const file of files) {
  const mod = await import(new URL(file, dir).href);
  // A file that forgot its default export would otherwise be mounted as nothing and
  // its API would quietly 404; fail loudly at start-up instead.
  if (typeof mod.default !== 'function') {
    throw new Error(`src/routes/api/admin/${file} must default-export an Express Router`);
  }
  router.use(mod.default);
}

export default router;
