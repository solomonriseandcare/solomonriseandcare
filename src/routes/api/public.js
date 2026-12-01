// Public JSON APIs (§11.1), mounted by src/app.js at /api/public. No sign-in, no
// cookies needed; nothing here may reveal staff-only data (exact GPS, names, unapproved
// entries).
//   GET /api/public/results   the public, approved metrics (phase 3, below)
//   GET /api/public/map-pins  the tour's pins (phase 5, below)

import { Router } from 'express';
import { z } from 'zod';
import { publicResults } from '../public.js';
import { can } from '../../middleware/roles.js';
import { etagMatches, pinFeatureCollection, strongEtag } from '../../services/pins.js';

const router = Router();

/**
 * GET /api/public/results → [{label, value, unit, asOf, sourceCount, pillar,
 * definition, countingRule, key, isExample}] (§11.1).
 *
 * The same rows Our impact shows (publicResults in src/routes/public.js reads
 * v_public_results), so the API and the page can never disagree. Each value comes only
 * from approved, non-withdrawn entries; example data is included only while the
 * show_example_data setting allows, and then flagged isExample so a consumer can badge
 * it (§2.3). asOf is the latest visit date among the entries counted (§5.3); a metric
 * with no counted entry yet has no value or date and is left out.
 *
 * Beyond §11.1's seven fields: `key` (a stable identifier, since labels are editable),
 * `isExample` (§2.3) and `countingRule` (the "how we avoid counting twice" text that
 * "How we count this" shows next to the definition). `pillar` is the pillar's key
 * (education, basic_needs, jobs) or null for a metric about all of SRCA's work.
 *
 * Caching matches the pins API (§11.1): 30 s, then revalidate against Express's ETag,
 * so an approval shows within half a minute while repeat requests stay cheap.
 */
router.get('/results', async (req, res) => {
  const results = await publicResults();
  res.set('Cache-Control', 'public, max-age=30, must-revalidate');
  res.json(
    results.map((r) => ({
      label: r.label,
      value: r.value,
      unit: r.unit,
      asOf: r.asOf,
      sourceCount: r.sourceCount,
      pillar: r.pillarKey,
      definition: r.definition,
      countingRule: r.countingRule,
      key: r.key,
      isExample: r.isExample,
    })),
  );
});

/**
 * GET /api/public/map-pins → a GeoJSON FeatureCollection of the public pins in tour
 * order (§11.1): geometry Point [lon, lat] at the project's public location (2
 * decimals), properties {id, title, area, desc, focus, focusName, span, art, photo,
 * photoAlt, photoWidth, photoHeight, metric, order, projectUrl, projectSlug, updatedAt,
 * isExample} (services/pins.js toFeature documents the extras). Home embeds the same
 * payload as #pins-data, built by the same function, with this route's ETag for it, so
 * the first paint and the first poll can't disagree and that poll can be a 304.
 *
 * The tour polls every 30 s with If-None-Match (§7.10), so the ETag is a strong hash of
 * the exact body and an unchanged map costs a 304 with no body. max-age=30 with
 * must-revalidate matches the poll: a newly published pin reaches every visitor within
 * a minute (§9.5's save message), and no cache may serve a stale map past that.
 *
 * ?preview=1 from signed-in staff (website.view) includes drafts for "Preview tour"
 * (§9.5). That answer is private and never stored, and anyone else asking for it gets
 * the public map, so a shared cache can never hand drafts to a visitor.
 */
// Unknown or malformed query values mean "the public map", never an error: the URL is
// public and cached, and a stray parameter mustn't break the tour.
const mapPinsQuery = z.object({ preview: z.literal('1').optional() }).catch({});

router.get('/map-pins', async (req, res) => {
  const preview = mapPinsQuery.parse(req.query).preview === '1' && can(req.user, 'website.view');
  const body = JSON.stringify(await pinFeatureCollection({ preview }));
  const etag = strongEtag(body);
  res.set('ETag', etag);
  res.set('Cache-Control', preview ? 'private, no-store' : 'public, max-age=30, must-revalidate');
  if (etagMatches(req.get('If-None-Match'), etag)) return res.status(304).end();
  return res.type('application/geo+json').send(body);
});

export default router;
