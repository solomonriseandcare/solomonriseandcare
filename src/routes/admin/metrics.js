// Admin → Projects & check-ins → Numbers we count (§9.6 "Metric definitions"; §4: admins
// edit and approve, editors and viewers view). Also "Where does this number come
// from?" (§9.7 provenance): the approved entries behind a public figure.
//
// Addressed under /admin/projects/numbers because §9.6 puts metric definitions inside
// Projects & check-ins, beside the check-in plans that ask for them, so the sidebar and
// the "?" tip stay on that area. Admin routers load in name order (app.js), so this
// file's paths are matched before projects.js's /projects/:id; "numbers" is never a
// project id there either way.

import { Router } from 'express';
import { ZodError, z } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import {
  AGGREGATION_LABELS,
  PERIOD_LABELS,
  VALUE_TYPE_LABELS,
  approveMetric,
  createMetric,
  discardMetricText,
  getMetric,
  listMetrics,
  metricSources,
  pillarChoices,
  publishMetricText,
  removeMetricApproval,
  restoreMetricText,
  saveMetricText,
  updateMetricSettings,
} from '../../services/metrics.js';
import config from '../../config.js';
import { getSetting } from '../../services/settings.js';

const router = Router();
const canView = requireCan('metrics.view');
const canEdit = requireCan('metrics.edit');
const canApprove = requireCan('metrics.approve');

const BASE = '/admin/projects/numbers';
const TIP = 'What each number from the field means, and which ones the public website may show.';

function render(res, view, locals) {
  return res.renderPage(`admin/metrics/${view}`, { tip: TIP, guideAnchor: 'setting-up-a-check-in-plan', ...locals }, { layout: 'admin' });
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

/** Field messages for a form, or null when the error is not about the input. */
function formErrors(err) {
  if (err instanceof ZodError) {
    const out = {};
    for (const issue of err.issues) out[issue.path[0] ?? '_form'] ??= issue.message;
    return out;
  }
  if (err instanceof HttpError && [409, 422].includes(err.status)) return { [err.details?.field ?? '_form']: err.message };
  return null;
}

async function staffFormatter() {
  let tz = config.staffTz;
  try {
    tz = (await getSetting('staff_time_zone')) || tz;
  } catch {
    // The configured zone is fine if settings can't be read.
  }
  const fmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz });
  return (d) => (d ? fmt.format(new Date(d)) : '');
}

const CHOICES = {
  valueTypes: Object.entries(VALUE_TYPE_LABELS).map(([key, label]) => ({ key, label })),
  aggregations: Object.entries(AGGREGATION_LABELS).map(([key, label]) => ({ key, label })),
  periods: Object.entries(PERIOD_LABELS).map(([key, label]) => ({ key, label })),
};

// ---------------------------------------------------------------------------------
// The list

router.get('/projects/numbers', canView, async (req, res) => {
  return render(res, 'index', { title: 'Numbers we count', metrics: await listMetrics(), canEdit: can(req.user, 'metrics.edit') });
});

// ---------------------------------------------------------------------------------
// "+ New number"

async function renderNew(req, res, { values, errors = {} } = {}) {
  if (Object.keys(errors).length) res.status(422);
  return render(res, 'new', {
    title: 'Add a number',
    values: values ?? { unit: '', valueType: 'integer', currency: '', aggregation: 'sum', period: 'all_time', pillarId: '', publicOrder: 0, label: '', definitionText: '', dedupeRuleText: '' },
    errors,
    pillars: await pillarChoices(),
    choices: CHOICES,
  });
}

router.get('/projects/numbers/new', canEdit, (req, res) => renderNew(req, res));

router.post('/projects/numbers', canEdit, async (req, res) => {
  try {
    const out = await createMetric(req.body, { req });
    flash(req, 'success', 'Number added. Field staff can be asked for it in check-in plans now. It appears on the website only after you approve it and switch it on.');
    return res.redirect(303, `${BASE}/${out.id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderNew(req, res, { values: req.body, errors });
  }
});

// ---------------------------------------------------------------------------------
// One number: settings, public text, approval, versions

const idParam = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
function parseId(value) {
  const r = idParam.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', 'That number was not found.');
  return r.data;
}

async function renderShow(req, res, id, { settingsValues, settingsErrors = {}, textValues, textErrors = {} } = {}) {
  if (Object.keys(settingsErrors).length || Object.keys(textErrors).length) res.status(422);
  const [metric, pillars, when] = await Promise.all([getMetric(id), pillarChoices(), staffFormatter()]);
  const working = metric.draft ?? metric.live ?? { label: metric.key, definitionText: '', dedupeRuleText: null };
  return render(res, 'show', {
    title: metric.label,
    metric,
    pillars,
    choices: CHOICES,
    canEdit: can(req.user, 'metrics.edit'),
    canApprove: can(req.user, 'metrics.approve'),
    approvedText: metric.approvedAt ? `${when(metric.approvedAt)}${metric.approvedByName ? ` by ${metric.approvedByName}` : ''}` : null,
    settingsValues: settingsValues ?? {
      unit: metric.unit,
      valueType: metric.valueType,
      currency: metric.currency ?? '',
      aggregation: metric.aggregation,
      period: metric.period,
      pillarId: metric.pillarId ?? '',
      isPublic: metric.isPublic,
      publicOrder: metric.publicOrder,
    },
    settingsErrors,
    textValues: textValues ?? { label: working.label, definitionText: working.definitionText ?? '', dedupeRuleText: working.dedupeRuleText ?? '' },
    textErrors,
    versions: metric.versions.map((v) => ({ ...v, savedAt: when(v.createdAt), savedBy: v.createdByName ?? 'Set up by the system' })),
    expectedUpdatedAt: metric.updatedAt.toISOString(),
  });
}

router.get('/projects/numbers/:id', canView, (req, res) => renderShow(req, res, parseId(req.params.id)));

router.post('/projects/numbers/:id/settings', canEdit, async (req, res) => {
  const id = parseId(req.params.id);
  try {
    const out = await updateMetricSettings(id, req.body, { req, expectedUpdatedAt: req.body.expectedUpdatedAt || undefined });
    const parts = [out.changed.length ? 'Saved.' : 'No changes to save.'];
    if (out.approvalCleared) parts.push('The way this number is counted changed, so its approval was removed. Check it and approve it again to show it on the website.');
    flash(req, out.changed.length ? 'success' : 'info', parts.join(' '));
    return res.redirect(303, `${BASE}/${id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderShow(req, res, id, { settingsValues: { ...req.body, isPublic: Boolean(req.body.isPublic) }, settingsErrors: errors });
  }
});

router.post('/projects/numbers/:id/text', canEdit, async (req, res) => {
  const id = parseId(req.params.id);
  const fields = { label: req.body.label ?? '', definitionText: req.body.definitionText ?? '', dedupeRuleText: req.body.dedupeRuleText ?? '' };
  const action = ['publish', 'discard'].includes(req.body.action) ? req.body.action : 'save';
  try {
    if (action === 'discard') {
      const out = await discardMetricText(id, { req, expectedUpdatedAt: req.body.expectedUpdatedAt || undefined });
      flash(req, out.changed ? 'success' : 'info', out.changed ? 'Draft discarded. The published text is back in the form; the draft stays in the list of versions.' : 'There was no draft to discard.');
      return res.redirect(303, `${BASE}/${id}`);
    }
    const saved = await saveMetricText(id, fields, { req, changeNote: req.body.changeNote || undefined, expectedUpdatedAt: req.body.expectedUpdatedAt || undefined });
    if (action === 'publish') {
      const out = await publishMetricText(id, { req });
      flash(req, out.changed ? 'success' : 'info', out.changed ? 'Published. Field staff and, once approved, the website show this text.' : 'Nothing new to publish: this text is already published.');
    } else {
      flash(req, saved.created ? 'success' : 'info', saved.created ? 'Draft saved. The published text stays until you publish.' : 'No changes to save.');
    }
    return res.redirect(303, `${BASE}/${id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderShow(req, res, id, { textValues: fields, textErrors: errors });
  }
});

router.post('/projects/numbers/:id/text/restore/:versionId', canEdit, async (req, res) => {
  const id = parseId(req.params.id);
  const out = await restoreMetricText(id, req.params.versionId, { req });
  flash(req, 'success', `Version ${out.restoredFrom} was copied into a new draft. Publish it to use it.`);
  return res.redirect(303, `${BASE}/${id}`);
});

router.post('/projects/numbers/:id/approve', canApprove, async (req, res) => {
  const id = parseId(req.params.id);
  try {
    const out = await approveMetric(id, { req });
    if (!out.changed) flash(req, 'info', 'This number was already approved.');
    else flash(req, 'success', out.isPublic ? 'Approved. The website now shows this number, worked out from approved field entries.' : 'Approved. Switch on “Show on the website” to show it publicly.');
  } catch (err) {
    if (!(err instanceof HttpError && err.status === 422)) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, `${BASE}/${id}`);
});

router.post('/projects/numbers/:id/unapprove', canApprove, async (req, res) => {
  const id = parseId(req.params.id);
  const out = await removeMetricApproval(id, { req });
  flash(req, out.changed ? 'success' : 'info', out.changed ? 'Approval removed. The website no longer shows this number.' : 'This number was not approved.');
  return res.redirect(303, `${BASE}/${id}`);
});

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
