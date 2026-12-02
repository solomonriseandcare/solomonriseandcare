// /api/admin/checkin-rules (§11.3): template plans, project plans, the live preview,
// starting a plan again from its template, and skipping check-ins. The admin's own
// pages (src/routes/admin/projects.js) use the same service calls; the rule editor's
// script calls /preview here on every change.
//
// Already behind an admin-site role (routes/api/admin.js) and the CSRF check (every
// non-GET needs X-CSRF-Token, app.js). Reading needs projects.view (viewers may look,
// §4); every change needs projects.edit.

import { Router } from 'express';
import { z, ZodError } from 'zod';
import { requireCan } from '../../../middleware/auth.js';
import { HttpError } from '../../../middleware/errors.js';
import {
  applyTemplate,
  createProjectRule,
  createTemplateRule,
  deleteProjectRule,
  deleteTemplateRule,
  describeRule,
  formatDay,
  getProjectRule,
  getTemplateRule,
  listCheckins,
  listProjectRules,
  listTemplates,
  metricCatalog,
  plannedDueDates,
  previewRule,
  skipCheckin,
  staffToday,
  unskipCheckin,
  updateProjectRule,
  updateTemplateRule,
} from '../../../services/checkins.js';
import { getProject } from '../../../services/projects.js';

const router = Router();

const canView = requireCan('projects.view');
const canEdit = requireCan('projects.edit');

const id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const optionalId = z.preprocess((v) => (v === '' || v == null ? undefined : v), id.optional());
const rulePayload = z.object({}).catchall(z.unknown());
const expected = z.preprocess((v) => (v === '' ? undefined : v), z.string().max(40).optional());

const STATES = ['upcoming', 'due', 'overdue', 'submitted', 'done', 'skipped'];

/** A rule as the API returns it: its fields plus every plain-language line. */
function withDescription(rule, catalog) {
  return { ...rule, description: describeRule(rule, catalog) };
}

// Unknown routes under /checkin-rules/:id would otherwise reach the :id handlers with
// words like "templates"; ids are numbers, so anything else is a 404 here.
function parseIdParam(value) {
  const r = id.safeParse(value);
  return r.success ? r.data : null;
}

// ---------------------------------------------------------------------------------
// Templates

router.get('/checkin-rules/templates', canView, async (req, res) => {
  const { projectTypeId } = z.object({ projectTypeId: optionalId }).parse(req.query);
  const [types, catalog] = await Promise.all([listTemplates(), metricCatalog()]);
  res.json({
    projectTypes: types
      .filter((t) => !projectTypeId || t.id === projectTypeId)
      .map((t) => ({ ...t, rules: t.rules.map((r) => withDescription(r, catalog)) })),
    metrics: catalog.list,
  });
});

router.post('/checkin-rules/templates', canEdit, async (req, res) => {
  const { projectTypeId } = z.object({ projectTypeId: id }).parse(req.body ?? {});
  const { projectTypeId: _drop, ...fields } = rulePayload.parse(req.body ?? {});
  const rule = await createTemplateRule(projectTypeId, fields, { req });
  res.status(201).json({ rule: withDescription(rule, await metricCatalog()) });
});

router.patch('/checkin-rules/templates/:ruleId', canEdit, async (req, res, next) => {
  const ruleId = parseIdParam(req.params.ruleId);
  if (!ruleId) return next();
  const { expectedUpdatedAt, ...fields } = rulePayload.parse(req.body ?? {});
  const rule = await updateTemplateRule(ruleId, fields, { req, expectedUpdatedAt: expected.parse(expectedUpdatedAt) });
  res.json({ rule: withDescription(rule, await metricCatalog()) });
});

router.delete('/checkin-rules/templates/:ruleId', canEdit, async (req, res, next) => {
  const ruleId = parseIdParam(req.params.ruleId);
  if (!ruleId) return next();
  res.json(await deleteTemplateRule(ruleId, { req }));
});

router.get('/checkin-rules/templates/:ruleId', canView, async (req, res, next) => {
  const ruleId = parseIdParam(req.params.ruleId);
  if (!ruleId) return next();
  res.json({ rule: withDescription(await getTemplateRule(ruleId), await metricCatalog()) });
});

// ---------------------------------------------------------------------------------
// Preview (§9.6: sentence, next 3 due dates, and the effect on upcoming check-ins)

const previewSchema = z.object({
  rule: rulePayload.default({}),
  projectId: optionalId,
  ruleId: optionalId,
  templateRuleId: optionalId,
});

/**
 * What the rule as typed so far is missing, or null when `err` is not about the rule.
 * The editor previews a half-filled form on every change (a new rule starts with an
 * empty name), so "Give this check-in a name." is the normal state of the form, not a
 * failed request: it is answered 200 with the rule's own messages, the same ones a
 * save would give. A 4xx here would also make the browser log a console error on every
 * new-rule form (public/js/admin/checkins.js calls this on load).
 * @param {unknown} err
 * @returns {{message: string, code: string, fields: {path: string, message: string}[]}|null}
 */
function ruleProblem(err) {
  if (err instanceof ZodError) {
    const fields = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    return { code: 'invalid_input', message: fields[0]?.message ?? 'Some of the information is not valid.', fields };
  }
  if (err instanceof HttpError && (err.status === 400 || err.status === 422)) {
    const field = typeof err.details?.field === 'string' ? err.details.field : null;
    return { code: err.code, message: err.message, fields: field ? [{ path: field, message: err.message }] : [] };
  }
  return null;
}

// 200 { valid: true, sentence, … } for a rule that could be saved as it stands;
// 200 { valid: false, code, message, fields } for one that is still missing something
// (ruleProblem). A project or rule that doesn't exist is still a 404, and a malformed
// request (a projectId that is not a number) still a 400: those are not half-filled forms.
router.post('/checkin-rules/preview', canEdit, async (req, res) => {
  const input = previewSchema.parse(req.body ?? {});
  try {
    res.json({ valid: true, ...(await previewRule(input)) });
  } catch (err) {
    const problem = ruleProblem(err);
    if (!problem) throw err;
    res.json({ valid: false, ...problem });
  }
});

// ---------------------------------------------------------------------------------
// Check-ins: list and skip

router.get('/checkin-rules/checkins', canView, async (req, res) => {
  const q = z
    .object({
      projectId: optionalId,
      state: z.preprocess((v) => (v === '' || v == null ? undefined : [v].flat()), z.array(z.enum(STATES)).max(6).optional()),
      withinDays: z.preprocess((v) => (v === '' || v == null ? undefined : v), z.coerce.number().int().min(0).max(366).optional()),
    })
    .parse(req.query);
  const checkins = await listCheckins({
    projectId: q.projectId,
    states: q.state ?? ['overdue', 'due', 'upcoming'],
    withinDays: q.withinDays,
    activeOnly: !q.state?.some((s) => s === 'done' || s === 'submitted'),
  });
  res.json({ checkins });
});

router.post('/checkin-rules/checkins/:checkinId/skip', canEdit, async (req, res, next) => {
  const checkinId = parseIdParam(req.params.checkinId);
  if (!checkinId) return next();
  const { reason } = z.object({ reason: z.unknown() }).parse(req.body ?? {});
  res.json(await skipCheckin(checkinId, reason, { req }));
});

router.post('/checkin-rules/checkins/:checkinId/unskip', canEdit, async (req, res, next) => {
  const checkinId = parseIdParam(req.params.checkinId);
  if (!checkinId) return next();
  res.json(await unskipCheckin(checkinId, { req }));
});

// ---------------------------------------------------------------------------------
// Starting a plan again from its type's template

router.post('/checkin-rules/projects/:projectId/apply-template', canEdit, async (req, res, next) => {
  const projectId = parseIdParam(req.params.projectId);
  if (!projectId) return next();
  res.json(await applyTemplate(projectId, { req }));
});

// ---------------------------------------------------------------------------------
// A project's own plan

router.get('/checkin-rules', canView, async (req, res) => {
  const { projectId } = z.object({ projectId: id }).parse(req.query);
  const project = await getProject(projectId);
  const [rules, catalog, today] = await Promise.all([listProjectRules(projectId), metricCatalog(), staffToday()]);
  const out = [];
  for (const rule of rules) {
    const dates = await plannedDueDates(rule, { projectStatus: project.status, projectEndDate: project.endDate });
    out.push({ ...withDescription(rule, catalog), nextDueDates: dates, nextDueText: dates.map((d) => formatDay(d, { today })).join(' · ') });
  }
  res.json({ projectId, rules: out, metrics: catalog.list });
});

router.post('/checkin-rules', canEdit, async (req, res) => {
  const { projectId } = z.object({ projectId: id }).parse(req.body ?? {});
  const { projectId: _drop, ...fields } = rulePayload.parse(req.body ?? {});
  const { rule, impact } = await createProjectRule(projectId, fields, { req });
  res.status(201).json({ rule: withDescription(rule, await metricCatalog()), impact });
});

router.get('/checkin-rules/:ruleId', canView, async (req, res, next) => {
  const ruleId = parseIdParam(req.params.ruleId);
  if (!ruleId) return next();
  res.json({ rule: withDescription(await getProjectRule(ruleId), await metricCatalog()) });
});

router.patch('/checkin-rules/:ruleId', canEdit, async (req, res, next) => {
  const ruleId = parseIdParam(req.params.ruleId);
  if (!ruleId) return next();
  const { expectedUpdatedAt, ...fields } = rulePayload.parse(req.body ?? {});
  const { rule, impact } = await updateProjectRule(ruleId, fields, { req, expectedUpdatedAt: expected.parse(expectedUpdatedAt) });
  res.json({ rule: withDescription(rule, await metricCatalog()), impact });
});

router.delete('/checkin-rules/:ruleId', canEdit, async (req, res, next) => {
  const ruleId = parseIdParam(req.params.ruleId);
  if (!ruleId) return next();
  res.json(await deleteProjectRule(ruleId, { req }));
});

export default router;
