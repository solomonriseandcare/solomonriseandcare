// /admin: the Dashboard, the first page after sign-in for every admin-site role
// (brief §2.2; admin-shell.md §7). The cards and their data: src/services/dashboard.js.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { loadDashboard } from '../../services/dashboard.js';
import { staffTimeZone } from '../../services/activity.js';
import { adminFormat } from '../../admin/format.js';

const router = Router();

router.get('/', requireCan('admin.home'), async (req, res) => {
  const now = new Date();
  const [tz, cards] = await Promise.all([staffTimeZone(), loadDashboard(req.user, { now })]);
  return res.renderPage('admin/dashboard/index', { title: 'Dashboard', cards, fmt: adminFormat({ tz, now }) }, { layout: 'admin' });
});

export default router;
