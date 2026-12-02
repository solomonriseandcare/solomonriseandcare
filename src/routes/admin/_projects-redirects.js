// 301s for the removed Projects screens (brief 2.13), from src/admin/redirects/projects.js,
// for as long as the admin shell's central redirect router (src/routes/admin/_redirects.js,
// MASTER_PLAN §3.2) is not in the tree. Once it is, that router serves the same rows
// (it imports the same file) and this one registers nothing, so no address is answered
// twice and the central table's "inactive while a live screen answers" rule holds.
//
// The leading "_" sorts this file before every area router (app.js loads them
// alphabetically), so a row answers before /consent/:id or /projects/:id could claim an
// old address. GET only, behind the /admin role guard like every admin page.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import rows, { projectsLegacyLocation } from '../../admin/redirects/projects.js';

const router = Router();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CENTRAL = existsSync(path.join(HERE, '_redirects.js'));

if (!CENTRAL) {
  for (const row of rows) {
    router.get(row.from.replace(/^\/admin/, ''), (req, res, next) => {
      if (row.when && !row.when(req)) return next();
      return res.redirect(301, projectsLegacyLocation(row, req));
    });
  }
}

export default router;
