// Admin → "Where does this number come from?" (§9.7 provenance): the approved entries
// behind a public figure, linked from the public site's numbers. Numbers we count
// itself is now Projects → Tags & indicators (brief 2.13; routes/admin/projects-tags.js),
// and its old addresses answer 301 through the redirect table
// (src/admin/redirects/projects.js); /projects/numbers/:id/sources stays.
//
// Today this file holds one route: GET /admin/projects/numbers/:id/sources. Who may
// open it: metrics.view, which admins
// and View only accounts hold (not Website editors). The page names the field workers
// who sent each entry, so it never appears on the public site; the public figures
// carry a "Where does this number come from?" link here only when the person viewing
// the page holds metrics.view (routes/public.js sets res.locals.showSources), and
// visitors never see it.

import { Router } from 'express';
import { z } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { metricSources } from '../../services/metrics.js';

const router = Router();
const canView = requireCan('metrics.view');

// Draw a view under admin/metrics in the admin layout; the help link opens the guide's
// Tags & indicators section.
function render(res, view, locals) {
  return res.renderPage(`admin/metrics/${view}`, { guideAnchor: 'tags-and-indicators', ...locals }, { layout: 'admin' });
}

const idParam = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

// The :id in the address as a positive whole number, or a 404 page (never a 500).
function parseId(value) {
  const r = idParam.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', 'That number was not found.');
  return r.data;
}

// ---------------------------------------------------------------------------------
// "Where does this number come from?" (§9.7): staff with metrics.view (admins and View
// only), linked from public figures.
//
// GET /admin/projects/numbers/:id/sources[?projectId=N | ?pillarId=N]
// Answers the sources page, or 404 for an unknown indicator. Read-only.

router.get('/projects/numbers/:id/sources', canView, async (req, res) => {
  const id = parseId(req.params.id);
  // Both optional; a bad value falls back to the Our impact figure rather than an
  // error, since the link may be an old bookmark.
  const optionalId = z.preprocess((v) => (v === '' || v == null ? undefined : v), idParam.optional()).catch(undefined);
  const projectId = optionalId.parse(req.query.projectId);
  const pillarId = optionalId.parse(req.query.pillarId);
  const out = await metricSources(id, { projectId, pillarId });
  // The Adjust button (DECISIONS §159): admins only, on an indicator that can take one.
  const canAdjust = can(req.user, 'metrics.approve') && out.metric.canAdjust;
  return render(res, 'sources', { title: `Where “${out.metric.label}” comes from`, ...out, canAdjust });
});

export default router;
