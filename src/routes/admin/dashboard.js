// /admin: the Dashboard, the first page after sign-in for admins and View only accounts
// (brief §2.2; admin-shell.md §7). The cards and their data: src/services/dashboard.js.
// Final polish D4, R23: someone who may use the admin but not see the Dashboard (a
// Website editor) is sent to the first area they can open (303), not shown a 403.
//
// src/app.js loads every file in src/routes/admin and mounts it under /admin, after
// requireRole(admin, editor, viewer): field-only accounts and visitors never reach this
// handler, so req.user is always admin-site staff here. GET only: the Dashboard changes
// nothing.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { adminHomeFor } from '../../admin/nav.js';
import { loadDashboard } from '../../services/dashboard.js';
import { staffTimeZone } from '../../services/activity.js';
import { adminFormat } from '../../admin/format.js';

const router = Router();

/**
 * GET /admin. admin.home (every admin-site role) may arrive; dashboard.view (admins and
 * View only) sees the cards, anyone else is redirected to their own first area. The
 * staff time zone and the cards load in parallel; `fmt` formats dates and money in that
 * zone for the views. Each card's failure is handled inside loadDashboard, and
 * staffTimeZone falls back to STAFF_TZ if the setting can't be read, so the page opens
 * even when parts of the data don't.
 */
router.get('/', requireCan('admin.home'), async (req, res) => {
  if (!can(req.user, 'dashboard.view')) return res.redirect(303, adminHomeFor(req.user));
  const now = new Date();
  const [tz, cards] = await Promise.all([staffTimeZone(), loadDashboard(req.user, { now })]);
  return res.renderPage('admin/dashboard/index', { title: 'Dashboard', cards, fmt: adminFormat({ tz, now }) }, { layout: 'admin' });
});

export default router;
