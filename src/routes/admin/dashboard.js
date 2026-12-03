// /admin: the Dashboard, the first page after sign-in for admins and View only accounts
// (brief §2.2; admin-shell.md §7). The cards and their data: src/services/dashboard.js.
// Final polish D4, R23: someone who may use the admin but not see the Dashboard (a
// Website editor) is sent to the first area they can open (303), not shown a 403.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { adminHomeFor } from '../../admin/nav.js';
import { loadDashboard } from '../../services/dashboard.js';
import { staffTimeZone } from '../../services/activity.js';
import { adminFormat } from '../../admin/format.js';

const router = Router();

router.get('/', requireCan('admin.home'), async (req, res) => {
  if (!can(req.user, 'dashboard.view')) return res.redirect(303, adminHomeFor(req.user));
  const now = new Date();
  const [tz, cards] = await Promise.all([staffTimeZone(), loadDashboard(req.user, { now })]);
  return res.renderPage('admin/dashboard/index', { title: 'Dashboard', cards, fmt: adminFormat({ tz, now }) }, { layout: 'admin' });
});

export default router;
