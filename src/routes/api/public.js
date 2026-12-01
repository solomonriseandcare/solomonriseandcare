// Public JSON APIs (§11.1), mounted by src/app.js at /api/public. No sign-in, no
// cookies needed; nothing here may reveal staff-only data (exact GPS, names, unapproved
// entries).
//   GET /api/public/results   the public, approved metrics (phase 3, below)
//   GET /api/public/map-pins  the tour's pins (phase 5, the map engineer)

import { Router } from 'express';
import { publicResults } from '../public.js';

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

export default router;
