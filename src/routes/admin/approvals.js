// Admin → Approvals (§9.3): one inbox of everything waiting on a decision. The sections
// come from the source registry in services/approvals.js, so later phases add website
// changes, map pins and university applications there without touching this screen.
// Each row opens its own review screen; nothing is decided here.
//
// The area needs entries.review (areas.js: admins and editors, the people who can
// empty it); each section also checks its own capability, so a section only admins
// may act on is shown only to admins.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { approvalsFor } from '../../services/approvals.js';
import config from '../../config.js';
import { getSetting } from '../../services/settings.js';

const router = Router();

/** How long something has waited, in the words a busy person scans for. */
function waitingText(since, now = Date.now()) {
  if (!since) return '';
  const days = Math.floor((now - new Date(since).getTime()) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return '1 day';
  return `${days} days`;
}

router.get('/approvals', requireCan('entries.review'), async (req, res) => {
  let tz = config.staffTz;
  try {
    tz = (await getSetting('staff_time_zone')) || tz;
  } catch {
    // The configured zone is fine if settings can't be read.
  }
  const fmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz });
  const sections = (await approvalsFor(req.user, { limit: 20 })).map((s) => ({
    ...s,
    items: s.items.map((i) => ({ ...i, waitingText: waitingText(i.waitingSince), sinceText: i.waitingSince ? fmt.format(new Date(i.waitingSince)) : '' })),
  }));
  return res.renderPage(
    'admin/approvals/index',
    { title: 'Approvals', sections, total: sections.reduce((a, s) => a + s.count, 0) },
    { layout: 'admin' },
  );
});

export default router;
