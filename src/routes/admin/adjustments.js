// Admin → "Adjust an indicator" (DECISIONS §160; spec docs/specs/admin-adjustments.md
// §4): an admin adds or takes off an amount on one indicator for one project, with a
// reason. The adjustment waits in Projects → To review like any entry and counts once it
// is approved (services/adjustments.js holds every rule).
//
// Routes (under /admin; app.js mounts every file in src/routes/admin):
//   GET  /projects/indicators/:id/adjust[?project=N]   the form (Project prefilled)
//   POST /projects/indicators/:id/adjust               make it; 422 redraws the form
//   GET  /projects/indicators/:id/adjust/preview?…     JSON for the live preview
// Who may: metrics.approve (admins), with a sign-in code in the last 15 minutes
// (requireRecentMfa), like the other screens that change numbers (Data → Tables).
// Linked from Data → Indicators (_indicators.ejs), "Where does this number come from?"
// (metrics/sources.ejs) and the indicator's own page (catalog/indicator.ejs).

import { Router } from 'express';
import { z } from 'zod';
import { requireCan, requireRecentMfa } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { DIRECTIONS, REASON_MAX, REASON_MIN, adjustableIndicator, createAdjustment, previewAdjustment, projectChoices } from '../../services/adjustments.js';
import { staffToday } from '../../services/checkins.js';
import { flash, formErrors } from '../../admin/review-helpers.js';

const router = Router();
const canAdjust = requireCan('metrics.approve');
const recentMfa = requireRecentMfa();

const idParam = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

// The :id in the address as a positive whole number, or a 404 page (never a 500).
function parseId(value) {
  const r = idParam.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', 'That indicator was not found.');
  return r.data;
}

// One text value from the query or body (a repeated parameter keeps its first value).
const one = (v) => (Array.isArray(v) ? v[0] : v);
const text = (v) => (typeof one(v) === 'string' ? one(v) : '');

/**
 * The form, or the indicator's refusal as a page: an indicator that can't be adjusted
 * (Latest, Highest, a percentage, removed, example) shows why instead of a form.
 */
async function renderForm(req, res, metricId, { values, errors = {}, status = 200 } = {}) {
  let indicator;
  try {
    indicator = await adjustableIndicator(metricId);
  } catch (err) {
    if (!(err instanceof HttpError && err.status === 422)) throw err;
    flash(req, 'error', err.message);
    return res.redirect(303, `/admin/projects/indicators/${metricId}`);
  }
  const [projects, today] = await Promise.all([projectChoices(), staffToday()]);
  res.status(status);
  return res.renderPage(
    'admin/adjustments/new',
    {
      title: `Adjust “${indicator.label}”`,
      guideAnchor: 'data-charts-and-downloads',
      indicator,
      projects,
      directions: Object.entries(DIRECTIONS).map(([key, label]) => ({ key, label })),
      today,
      reasonMin: REASON_MIN,
      reasonMax: REASON_MAX,
      values: values ?? { projectId: text(req.query.project), direction: 'take_off', amount: '', appliesTo: today, reason: '' },
      errors,
    },
    { layout: 'admin' },
  );
}

// GET the form. ?project=N prefills the project (from a project row's Adjust button).
router.get('/projects/indicators/:id/adjust', canAdjust, recentMfa, (req, res) => renderForm(req, res, parseId(req.params.id)));

// GET the live preview as JSON: { text, note, error, field }. Reads only.
router.get('/projects/indicators/:id/adjust/preview', canAdjust, recentMfa, async (req, res) => {
  const metricId = parseId(req.params.id);
  const out = await previewAdjustment(
    { metricId, projectId: text(req.query.projectId), direction: text(req.query.direction), amount: text(req.query.amount), appliesTo: text(req.query.appliesTo) },
    { req },
  );
  res.set('Cache-Control', 'no-store');
  return res.json(out);
});

// POST: make the adjustment. Refusals (bad input, below 0, the indicator or project
// not allowed) redraw the form with 422 and the message under its field.
router.post('/projects/indicators/:id/adjust', canAdjust, recentMfa, async (req, res) => {
  const metricId = parseId(req.params.id);
  const values = {
    projectId: text(req.body?.projectId),
    direction: text(req.body?.direction),
    amount: text(req.body?.amount),
    appliesTo: text(req.body?.appliesTo),
    reason: text(req.body?.reason),
  };
  try {
    const out = await createAdjustment({ metricId, ...values }, { req });
    // The note says when it changes no website figure now (DECISIONS §161).
    flash(req, 'success', `Adjustment sent for review. It counts once it is approved.${out.note ? ` ${out.note}` : ''}`);
    return res.redirect(303, `/admin/entries/${out.id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    if (errors.metricId) {
      flash(req, 'error', errors.metricId);
      return res.redirect(303, `/admin/projects/indicators/${metricId}`);
    }
    return renderForm(req, res, metricId, { values, errors, status: 422 });
  }
});

export default router;
