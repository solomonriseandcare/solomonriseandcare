// 301s for every old admin address (brief §2.13), from the table in src/admin/redirects.js.
// The leading "_" sorts this file before every other admin router (app.js loads them
// alphabetically), so a row answers before an area's `/:id` route could claim the old
// address; it is still behind the /admin role guard, so a visitor is sent to sign in and
// a field-only account gets 403, as for every admin page. GET only: a form posted to an
// old address is not redirected (it gets the admin's not-found page).
//
// A row whose old address some live screen still answers steps aside (next()): see
// activeRedirects() in src/admin/redirects.js.
//
// Flow of one request, say GET /admin/crm/42 from an old alert email:
//   app.js: privateNoStore → adminShellLocals → requireRole(admin-site roles) →
//   adminDisplayLocals → this router (first, by its name) → the '/crm/:id{/*rest}' row:
//   active? its `when` (a numeric id)? → 301 Location: /admin/inquiries/contacts/42.
// No database, no audit row, no session change. 301 (permanent) so browsers and
// bookmarks learn the new address; the response carries no body (app.js plainRedirects).

import { Router } from 'express';
import { LEGACY_REDIRECTS, LEGACY_HANDLER, activeRedirects, legacyLocation } from '../../admin/redirects.js';

const router = Router();

// One GET route per row. The router is mounted at /admin, so '/admin' is cut from each
// row's `from` ('/admin/crm/:id' → '/crm/:id').
for (const row of LEGACY_REDIRECTS) {
  /**
   * The row's handler: next() when the row is inactive (a live screen still answers
   * this address) or its `when` refuses this request (e.g. '/admin/crm/abc' is not a
   * contact id), so the request carries on to the area routers and, if nothing
   * answers, the admin's 404 page. Otherwise a 301 to the row's target.
   */
  const handler = (req, res, next) => {
    if (!activeRedirects(req.app).has(row)) return next();
    if (row.when && !row.when(req)) return next();
    return res.redirect(301, legacyLocation(row, req));
  };
  // Tagged so liveGetRoutes does not count these routes as live screens.
  handler[LEGACY_HANDLER] = true;
  router.get(row.from.slice('/admin'.length), handler);
}

export default router;
