// Admin → Administration → Activity history (§9.12, DECISIONS §50): the audit log,
// read-only, filtered by person, action, item and date. There are no write routes here;
// the database refuses changes to audit_log anyway (db/schema.sql).
//
// Admins only (audit.view): entries can carry before-and-after snapshots, which the
// Data screen already shows the same people.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { COVERAGE, activityChoices, listActivity } from '../../services/activity.js';

const router = Router();

router.get('/activity', requireCan('audit.view'), async (req, res) => {
  const [list, choices] = await Promise.all([listActivity(req.query), activityChoices()]);
  const { filters } = list;
  const params = new URLSearchParams();
  for (const k of ['who', 'action', 'itemType', 'itemId', 'from', 'to']) if (filters[k] != null) params.set(k, String(filters[k]));
  const pageHref = (n) => {
    const q = new URLSearchParams(params);
    if (n > 1) q.set('page', String(n));
    const s = q.toString();
    return `/admin/activity${s ? `?${s}` : ''}`;
  };
  return res.renderPage(
    'admin/activity/index',
    {
      title: 'Activity history',
      ...list,
      choices,
      coverage: COVERAGE,
      anyFilter: params.toString() !== '',
      prevHref: list.page > 1 ? pageHref(list.page - 1) : null,
      nextHref: list.page < list.pages ? pageHref(list.page + 1) : null,
    },
    { layout: 'admin' },
  );
});

export default router;
