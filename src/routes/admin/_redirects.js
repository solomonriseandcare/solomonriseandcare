// 301s for every old admin address (brief §2.13), from the table in src/admin/redirects.js.
// The leading "_" sorts this file before every other admin router (app.js loads them
// alphabetically), so a row answers before an area's `/:id` route could claim the old
// address; it is still behind the /admin role guard, so a visitor is sent to sign in and
// a field-only account gets 403, as for every admin page. GET only: a form posted to an
// old address is not redirected (it gets the admin's not-found page).
//
// A row whose old address some live screen still answers steps aside (next()): see
// activeRedirects() in src/admin/redirects.js.

import { Router } from 'express';
import { LEGACY_REDIRECTS, LEGACY_HANDLER, activeRedirects, legacyLocation } from '../../admin/redirects.js';

const router = Router();

for (const row of LEGACY_REDIRECTS) {
  const handler = (req, res, next) => {
    if (!activeRedirects(req.app).has(row)) return next();
    if (row.when && !row.when(req)) return next();
    return res.redirect(301, legacyLocation(row, req));
  };
  handler[LEGACY_HANDLER] = true;
  router.get(row.from.slice('/admin'.length), handler);
}

export default router;
