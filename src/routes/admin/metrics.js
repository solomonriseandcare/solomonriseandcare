// Admin → "Where does this number come from?" (§9.7 provenance): the approved entries
// behind a public figure, linked from the public site's numbers. Numbers we count
// itself is now Projects → Tags & indicators (brief 2.13; routes/admin/projects-tags.js),
// and its old addresses answer 301 from here (before /projects/numbers/:id/sources,
// which stays).

import { Router } from 'express';
import { z } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { metricSources } from '../../services/metrics.js';
import LEGACY from '../../admin/redirects/projects-review.js';
import { registerLegacyRows } from '../../admin/review-helpers.js';

const router = Router();
const canView = requireCan('metrics.view');

registerLegacyRows(router, LEGACY.filter((r) => r.from.startsWith('/admin/projects/numbers')));

function render(res, view, locals) {
  return res.renderPage(`admin/metrics/${view}`, { guideAnchor: 'tags-and-indicators', ...locals }, { layout: 'admin' });
}

const idParam = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

function parseId(value) {
  const r = idParam.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', 'That number was not found.');
  return r.data;
}

// ---------------------------------------------------------------------------------
// "Where does this number come from?" (§9.7): admin-only, linked from public figures.

router.get('/projects/numbers/:id/sources', canView, async (req, res) => {
  const id = parseId(req.params.id);
  // Both optional; a bad value falls back to the Our impact figure rather than an
  // error, since the link may be an old bookmark.
  const optionalId = z.preprocess((v) => (v === '' || v == null ? undefined : v), idParam.optional()).catch(undefined);
  const projectId = optionalId.parse(req.query.projectId);
  const pillarId = optionalId.parse(req.query.pillarId);
  const out = await metricSources(id, { projectId, pillarId });
  return render(res, 'sources', { title: `Where “${out.metric.label}” comes from`, ...out });
});

export default router;
