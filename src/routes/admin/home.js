// /admin: the address the top bar's logo, sign-in and old bookmarks open (DECISIONS §62).
//
// Home is no longer a screen of its own: the admin opens on the work waiting for this
// person. /admin redirects to landingFor(user) (routes/admin/areas.js): Needs review for
// admins and editors, the people who can reply to or decide what waits there; for a
// viewer, who can't act on that queue, the first top bar section they may open (People
// → CRM records).
//
// Everything Home showed kept a working place, each where the work is done:
//   Needs review summary, "Do these first" and "Also waiting" cards
//     → Needs review (its own counts and sections; the "Also needs attention" line
//       below it carries overdue check-ins, unpublished website drafts and sections
//       that still need SRCA content, the three cards that are not a reply or a decision)
//   Inquiry replies overdue, Inquiries waiting for a reply, How fast we answer inquiries
//     → People → CRM records ("Replies" panel, services/crm.js, the same numbers)
//   Field entries to review → Projects → Field entries (its default list) and Needs review
//   Check-ins overdue → Projects → Check-ins due and overdue (?show=overdue) and Needs review
//   Website changes waiting → Needs review and Website → Changes to approve
//   University applications to review, progress reports → Needs review and University board
//   Check-ins on schedule, Project progress (recently updated) → Projects → Progress
//   Sections that need content → Website → Live pages (#needs-content)
//   Recent activity (phase 9, for audit.view) → Administration → Advanced tools →
//     Activity history, whose list is the same newest-first rows with the same item
//     links (DECISIONS §63)
// The helpers those screens share are in src/admin/attention.js.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { landingFor } from './areas.js';

const router = Router();

router.get('/', requireCan('admin.home'), (req, res) => {
  // admin.home is held by every admin-site role, and each has at least one section, so
  // landingFor answers; the fallback is the user menu's own screen, never a loop.
  return res.redirect(302, landingFor(req.user) ?? '/admin/settings');
});

export default router;
