// Admin → Projects & check-ins (§9.6): the projects list and form, each project's
// sections (details, public text, check-in plan, field team, progress), the check-in
// plan templates, and the cross-project list of upcoming and overdue check-ins.
//
// Every screen works without JavaScript: forms post here and redirect (303) with a
// flash. Changes that remove or move check-ins go through a confirmation step first,
// as §9.6 asks ("Show a plain-language summary first: 'This changes 4 upcoming
// check-ins. Past check-ins stay as they were.'"). The summary comes from a rolled-back
// run of the real change (services/checkins.js previewRule), so it can't disagree
// with what saving does. public/js/admin/checkins.js shows the same summary live and
// asks in the shared dialog; it then sends the summary's signature, and the server
// skips its own confirmation page only when that signature still matches, so a change
// someone else made in between is never confirmed blind.
//
// Viewers (projects.view) see every screen read-only; editors and admins
// (projects.edit) change them (§4 "Projects, businesses, check-in plans, field-team
// assignments").

import { Router } from 'express';
import { ZodError, z } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { getSetting } from '../../services/settings.js';
import { projectSectionLocals } from './businesses.js';
import {
  ENTRY_TYPES,
  ENTRY_TYPE_LABELS,
  INTERVAL_TEXT,
  SCHEDULES,
  SCHEDULE_LABELS,
  STATE_LABELS,
  applyTemplate,
  createProjectRule,
  createTemplateRule,
  defaultMetricIds,
  deleteProjectRule,
  deleteTemplateRule,
  describeRule,
  formatDay,
  getCheckin,
  getProjectRule,
  getTemplateRule,
  listCheckins,
  listProjectRules,
  listTemplates,
  metricCatalog,
  plannedDueDates,
  previewApplyTemplate,
  previewDeleteProjectRule,
  previewRule,
  skipCheckin,
  staffToday,
  unskipCheckin,
  updateProjectRule,
  updateTemplateRule,
} from '../../services/checkins.js';
import {
  assignFieldStaff,
  coverImageOptions,
  createProject,
  fieldTeamCandidates,
  getProject,
  getProjectText,
  listAssignments,
  listFilterSchema,
  listProjects,
  publishProjectText,
  referenceLists,
  restoreProjectText,
  saveProjectText,
  unassignFieldStaff,
  updateProject,
} from '../../services/projects.js';
import { overallOnSchedule, progressFor, progressLabel, projectProgress } from '../../services/progress.js';
import { filterChips } from '../../admin/filters.js';
import { recentRank } from '../../admin/attention.js';
import { createTag, deleteTag, getTag, listTags, renameTag } from '../../services/projectTags.js';

const router = Router();
const canView = requireCan('projects.view');
const canEdit = requireCan('projects.edit');

// ---------------------------------------------------------------------------------
// Helpers

function render(res, view, locals) {
  return res.renderPage(`admin/projects/${view}`, locals, { layout: 'admin' });
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

/**
 * Field-level messages for a form, or null when the error is not about the input
 * (then it is rethrown and the error handler shows the page). Service errors name
 * their field in details.field; anything else goes in the form's top notice.
 */
function formErrors(err) {
  if (err instanceof ZodError) {
    const out = {};
    for (const issue of err.issues) out[issue.path[0] ?? '_form'] ??= issue.message;
    return out;
  }
  if (err instanceof HttpError && err.status < 500 && err.status !== 404) return { [err.details?.field ?? '_form']: err.message };
  return null;
}

const idParam = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
function parseIdParam(value, message = 'We could not find that page.') {
  const r = idParam.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', message);
  return r.data;
}

// Where to return after skipping: only addresses inside this area, so the parameter
// can never send someone to another site.
function safeBack(value, fallback) {
  return typeof value === 'string' && /^\/admin\/projects(?:[/?#][\w\-/?=&#%.]*)?$/.test(value) && !value.includes('//') ? value : fallback;
}

// The section links (Details … Progress, plus Business profile and Stories) are one
// list in businesses.js, which serves two of the sections, so every section page
// draws the same links (§9.6 tabs).
const projectLocals = projectSectionLocals;

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

const isAre = (n) => (n === 1 ? 'is' : 'are');

// ---------------------------------------------------------------------------------
// The projects list (§9.6 "filters by project type, focus, province, status and published")

/** The list's address for a set of filters (empty ones left out). */
function projectsHref(filters) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v != null && v !== '') params.set(k, String(v));
  const qs = params.toString();
  return qs ? `/admin/projects?${qs}` : '/admin/projects';
}

// The compact toolbar (DECISIONS §60) shows search, status and kind; focus area,
// province and "on the website" are behind "More filters", which opens by itself
// while one of them is on. Every filter that is on is also a removable chip.
const MORE_PROJECT_FILTERS = ['focusAreaId', 'provinceId', 'published'];

router.get('/projects', canView, async (req, res) => {
  const filters = listFilterSchema.parse(req.query);
  const [list, refs, today] = await Promise.all([listProjects(filters), referenceLists(), staffToday()]);
  const rows = list.map((p) => ({
    ...p,
    progressText: p.progress.kind ? progressLabel(p.progress) : 'No check-ins yet',
    nextDueText: p.progress.nextDue ? formatDay(p.progress.nextDue, { today }) : '—',
  }));
  const nameOf = (items, id) => items.find((i) => String(i.id) === String(id))?.name ?? String(id);
  const { chips, clearHref } = filterChips(
    filters,
    [
      { key: 'q', label: 'Name or area', text: (v) => `“${v}”` },
      { key: 'status', label: 'Status', text: (v) => refs.statuses.find((s) => s.key === v)?.label ?? v },
      { key: 'projectTypeId', label: 'Kind', text: (v) => nameOf(refs.types, v) },
      { key: 'focusAreaId', label: 'Focus area', text: (v) => nameOf(refs.focusAreas, v) },
      { key: 'provinceId', label: 'Province', text: (v) => nameOf(refs.provinces, v) },
      { key: 'published', label: 'On the website', text: (v) => (v === 'yes' ? 'Shown' : 'Not shown') },
    ],
    projectsHref,
  );
  return render(res, 'index', {
    title: 'All projects',
    projects: rows,
    refs,
    filters,
    anyFilter: Object.values(filters).some((v) => v != null),
    moreFiltersOn: MORE_PROJECT_FILTERS.filter((k) => filters[k] != null).length,
    chips,
    clearHref,
    canEdit: can(req.user, 'projects.edit'),
  });
});

// ---------------------------------------------------------------------------------
// Overviews across projects (DECISIONS §60): every project's check-in plan, and every
// project's progress, each row opening the project's own Plan or Progress screen,
// where the work is done. Read-only; the numbers are the ones those screens show
// (v_project_progress, the plan's own rules and planned dates).

const OVERVIEW_STATUSES = { current: ['active', 'planned', 'paused'], active: ['active'], all: null };
const overviewQuery = z.object({
  show: z.enum(Object.keys(OVERVIEW_STATUSES)).catch('current'),
  // Progress only (DECISIONS §62): "recent" is admin Home's old "Project progress"
  // order, latest record change or field entry first.
  sort: z.enum(['name', 'recent']).catch('name'),
});

async function projectsFor(show) {
  const statuses = OVERVIEW_STATUSES[show];
  const list = await listProjects({});
  return statuses ? list.filter((p) => statuses.includes(p.status)) : list;
}

router.get('/projects/plans', canView, async (req, res) => {
  const { show } = overviewQuery.parse(req.query);
  const [projects, catalog, today] = await Promise.all([projectsFor(show), metricCatalog(), staffToday()]);
  const rows = [];
  for (const p of projects) {
    const rules = await listProjectRules(p.id);
    const planned = [];
    for (const rule of rules) {
      const dates = await plannedDueDates(rule, { projectStatus: p.status, projectEndDate: p.endDate }, { count: 1 });
      planned.push({ id: rule.id, name: rule.name, sentence: describeRule(rule, catalog).sentence, next: dates[0] ?? null });
    }
    rows.push({
      ...p,
      rules: planned,
      nextDueText: p.progress.nextDue ? formatDay(p.progress.nextDue, { today }) : null,
    });
  }
  return render(res, 'plans', {
    title: 'Check-in plans',
    projects: rows,
    show,
    formatDay: (d) => formatDay(d, { today }),
    canEdit: can(req.user, 'projects.edit'),
  });
});

// DECISIONS §62: admin Home's "Check-ins on schedule" figure and its "Project progress"
// list (the most recently updated projects) live here now: the figure at the top, the
// list as the "Recently updated" order.
router.get('/projects/progress', canView, async (req, res) => {
  const { show, sort } = overviewQuery.parse(req.query);
  const [listed, today, onSchedule, rank] = await Promise.all([projectsFor(show), staffToday(), overallOnSchedule(), sort === 'recent' ? recentRank() : null]);
  const projects = rank ? [...listed].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9)) : listed;
  const progress = await progressFor(projects.map((p) => p.id));
  return render(res, 'progress-all', {
    title: 'Progress',
    show,
    sort,
    onSchedule,
    projects: projects.map((p) => {
      const g = progress.get(p.id) ?? null;
      return {
        ...p,
        full: g,
        progressText: g?.kind ? progressLabel(g) : 'No check-ins yet',
        nextDueText: g?.nextDue ? formatDay(g.nextDue, { today }) : null,
        lastApprovedText: g?.lastApprovedVisitDate ? formatDay(g.lastApprovedVisitDate, { today }) : null,
      };
    }),
  });
});

// ---------------------------------------------------------------------------------
// Adding a project

async function renderNew(req, res, { values, errors = {} } = {}) {
  if (Object.keys(errors).length) res.status(422);
  const [refs, today] = await Promise.all([referenceLists(), staffToday()]);
  return render(res, 'new', {
    title: 'Add a project',
    refs,
    values: values ?? { status: 'active', startDate: today, isPublished: false, isExample: false },
    errors,
    canPublish: can(req.user, 'website.publish'),
  });
}

router.get('/projects/new', canEdit, (req, res) => renderNew(req, res));

router.post('/projects', canEdit, async (req, res) => {
  try {
    const out = await createProject(req.body, { req });
    const parts = [`${out.project.name} was added.`];
    parts.push(
      out.copiedRules
        ? `Its check-in plan was copied from the template: ${plural(out.copiedRules, 'check-in')}${out.generatedCheckins ? `, ${plural(out.generatedCheckins, 'date')} so far` : ''}.`
        : 'Its project type has no template yet, so add check-ins to its plan.',
    );
    if (out.businessProfileId) parts.push('A business profile was started for it too.');
    if (out.project.status !== 'active') parts.push('Check-ins are added once the project is active.');
    flash(req, 'success', parts.join(' '));
    return res.redirect(303, `/admin/projects/${out.project.id}/plan`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderNew(req, res, { values: req.body, errors });
  }
});

// ---------------------------------------------------------------------------------
// Check-in plan templates (§9.6: one card per project type)

router.get('/projects/templates', canView, async (req, res) => {
  const [types, catalog] = await Promise.all([listTemplates(), metricCatalog()]);
  return render(res, 'templates', {
    title: 'Check-in plan templates',
    types: types.map((t) => ({ ...t, rules: t.rules.map((r) => ({ ...r, description: describeRule(r, catalog) })) })),
    canEdit: can(req.user, 'projects.edit'),
  });
});

const NEW_RULE = Object.freeze({
  name: '',
  entryType: 'visit',
  schedule: 'monthly',
  intervalCount: 1,
  firstDueOffsetDays: 30,
  dueWindowDays: 7,
  photosRequired: 1,
  reportRequired: false,
  countsTowardCompletion: false,
  weight: 1,
  metricIds: [],
  endDate: '',
});

/** A posted rule form as service input. Empty number boxes fall back to the defaults. */
function ruleInputFromBody(body, { withEndDate }) {
  const num = (v) => (v === '' || v == null ? undefined : v);
  const out = {
    name: body.name,
    entryType: body.entryType,
    schedule: body.schedule,
    intervalCount: num(body.intervalCount),
    firstDueOffsetDays: num(body.firstDueOffsetDays),
    dueWindowDays: num(body.dueWindowDays),
    photosRequired: num(body.photosRequired),
    weight: num(body.weight),
    reportRequired: body.reportRequired ?? false,
    countsTowardCompletion: body.countsTowardCompletion ?? false,
    metricIds: body.metricIds ?? [],
  };
  if (withEndDate) out.endDate = body.endDate ?? '';
  return out;
}

/** Form values for re-display (strings as typed, ids as numbers so boxes stay ticked). */
function ruleValues(input) {
  return {
    ...NEW_RULE,
    ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)),
    metricIds: [input.metricIds ?? []].flat().map(Number),
    reportRequired: input.reportRequired === true || input.reportRequired === 'on',
    countsTowardCompletion: input.countsTowardCompletion === true || input.countsTowardCompletion === 'on',
    endDate: input.endDate ?? '',
  };
}

async function renderRuleForm(req, res, opts) {
  const { errors = {}, values, context } = opts;
  if (Object.keys(errors).length) res.status(422);
  const catalog = await metricCatalog();
  let preview = null;
  try {
    preview = await previewRule({ rule: ruleInputFromBody(values, { withEndDate: opts.mode === 'project' }), ...context });
  } catch {
    // The live preview is a convenience; an incomplete form simply shows none yet.
  }
  return render(res, 'rule-form', {
    title: opts.heading,
    heading: opts.heading,
    lede: opts.lede ?? null,
    mode: opts.mode,
    action: opts.action,
    cancelHref: opts.cancelHref,
    submitLabel: opts.submitLabel,
    expectedUpdatedAt: opts.expectedUpdatedAt ?? null,
    values,
    errors,
    preview,
    metrics: catalog.list,
    // §9.6 "+ New number": defining a number is admin-only (metrics.edit).
    canAddNumber: can(req.user, 'metrics.edit'),
    entryTypes: ENTRY_TYPES.map((key) => ({ key, label: ENTRY_TYPE_LABELS[key] })),
    schedules: SCHEDULES.map((key) => ({ key, label: SCHEDULE_LABELS[key] })),
    intervalText: INTERVAL_TEXT[values.schedule] ?? INTERVAL_TEXT.monthly,
    defaultsByType: Object.fromEntries(ENTRY_TYPES.map((t) => [t, defaultMetricIds(t, catalog)])),
    clientData: {
      previewUrl: '/api/admin/checkin-rules/preview',
      context,
      confirmChanges: Boolean(context.ruleId),
      defaultsByType: Object.fromEntries(ENTRY_TYPES.map((t) => [t, defaultMetricIds(t, catalog)])),
      entryTypeLabels: ENTRY_TYPE_LABELS,
      intervalText: INTERVAL_TEXT,
    },
  });
}

async function findType(typeId) {
  const types = await listTemplates();
  const type = types.find((t) => t.id === typeId);
  if (!type) throw new HttpError(404, 'not_found', 'That project type was not found.');
  return type;
}

const templatesHref = (typeId) => `/admin/projects/templates#type-${typeId}`;

router.get('/projects/templates/:typeId/rules/new', canEdit, async (req, res) => {
  const type = await findType(parseIdParam(req.params.typeId));
  return renderRuleForm(req, res, {
    mode: 'template',
    heading: `Add a check-in to the ${type.name} template`,
    lede: 'New projects of this type start with this check-in. Existing projects keep their own plans.',
    action: `/admin/projects/templates/${type.id}/rules`,
    cancelHref: templatesHref(type.id),
    submitLabel: 'Add to template',
    values: { ...NEW_RULE },
    context: {},
  });
});

router.post('/projects/templates/:typeId/rules', canEdit, async (req, res) => {
  const type = await findType(parseIdParam(req.params.typeId));
  const input = ruleInputFromBody(req.body, { withEndDate: false });
  try {
    const rule = await createTemplateRule(type.id, input, { req });
    flash(req, 'success', `“${rule.name}” was added to the ${type.name} template. New projects of this type will start with it.`);
    return res.redirect(303, templatesHref(type.id));
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderRuleForm(req, res, {
      mode: 'template',
      heading: `Add a check-in to the ${type.name} template`,
      action: `/admin/projects/templates/${type.id}/rules`,
      cancelHref: templatesHref(type.id),
      submitLabel: 'Add to template',
      values: ruleValues(input),
      errors,
      context: {},
    });
  }
});

router.get('/projects/templates/rules/:ruleId', canEdit, async (req, res) => {
  const rule = await getTemplateRule(parseIdParam(req.params.ruleId));
  const type = await findType(rule.projectTypeId);
  return renderRuleForm(req, res, {
    mode: 'template',
    heading: `Change “${rule.name}”`,
    lede: `Part of the ${type.name} template. Changes apply to projects created from now on; existing projects keep their own plans.`,
    action: `/admin/projects/templates/rules/${rule.id}`,
    cancelHref: templatesHref(type.id),
    submitLabel: 'Save changes',
    expectedUpdatedAt: rule.updatedAt.toISOString(),
    values: ruleValues({ ...rule, endDate: '' }),
    context: { templateRuleId: rule.id },
  });
});

router.post('/projects/templates/rules/:ruleId', canEdit, async (req, res) => {
  const rule = await getTemplateRule(parseIdParam(req.params.ruleId));
  const type = await findType(rule.projectTypeId);
  const input = ruleInputFromBody(req.body, { withEndDate: false });
  try {
    const saved = await updateTemplateRule(rule.id, input, { req, expectedUpdatedAt: req.body.expectedUpdatedAt || undefined });
    flash(req, 'success', `“${saved.name}” was saved. Projects created from now on use the new version.`);
    return res.redirect(303, templatesHref(type.id));
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderRuleForm(req, res, {
      mode: 'template',
      heading: `Change “${rule.name}”`,
      action: `/admin/projects/templates/rules/${rule.id}`,
      cancelHref: templatesHref(type.id),
      submitLabel: 'Save changes',
      expectedUpdatedAt: req.body.expectedUpdatedAt,
      values: ruleValues(input),
      errors,
      context: { templateRuleId: rule.id },
    });
  }
});

router.get('/projects/templates/rules/:ruleId/delete', canEdit, async (req, res) => {
  const rule = await getTemplateRule(parseIdParam(req.params.ruleId));
  const type = await findType(rule.projectTypeId);
  return render(res, 'confirm', {
    title: 'Remove from template',
    heading: `Remove “${rule.name}” from the ${type.name} template?`,
    lines: ['New projects of this type will no longer get this check-in.', 'Projects that already have it keep it in their own plans.'],
    action: `/admin/projects/templates/rules/${rule.id}/delete`,
    button: 'Remove from template',
    danger: true,
    cancelHref: templatesHref(type.id),
    fields: [],
  });
});

router.post('/projects/templates/rules/:ruleId/delete', canEdit, async (req, res) => {
  const rule = await getTemplateRule(parseIdParam(req.params.ruleId));
  await deleteTemplateRule(rule.id, { req });
  flash(req, 'success', `“${rule.name}” was removed from the template.`);
  return res.redirect(303, templatesHref(rule.projectTypeId));
});

// ---------------------------------------------------------------------------------
// Upcoming and overdue check-ins across projects, and skipping

const CHECKIN_FILTERS = {
  todo: { label: 'Overdue, due and upcoming', states: ['overdue', 'due', 'upcoming'] },
  overdue: { label: 'Overdue only', states: ['overdue'] },
  waiting: { label: 'Waiting for review', states: ['submitted'] },
  skipped: { label: 'Skipped', states: ['skipped'] },
};

router.get('/projects/checkins', canView, async (req, res) => {
  const q = z
    .object({
      show: z.enum(Object.keys(CHECKIN_FILTERS)).catch('todo'),
      projectId: z.preprocess((v) => (v === '' || v == null ? undefined : v), idParam.optional()).catch(undefined),
    })
    .parse(req.query);
  const filter = CHECKIN_FILTERS[q.show];
  const [rows, list] = await Promise.all([
    listCheckins({ projectId: q.projectId, states: filter.states, withinDays: q.show === 'todo' ? 60 : undefined, activeOnly: q.show !== 'waiting', order: q.show === 'skipped' ? 'recent' : 'due' }),
    listProjects({}),
  ]);
  return render(res, 'checkins', {
    title: 'Upcoming and overdue check-ins',
    checkins: rows,
    show: q.show,
    filters: Object.entries(CHECKIN_FILTERS).map(([key, f]) => ({ key, label: f.label })),
    projectId: q.projectId ?? null,
    projects: list.map((p) => ({ id: p.id, name: p.name })),
    canEdit: can(req.user, 'projects.edit'),
    back: req.originalUrl,
  });
});

async function renderSkip(req, res, checkin, { reason = '', errors = {}, back }) {
  if (Object.keys(errors).length) res.status(422);
  return render(res, 'skip', {
    title: 'Skip a check-in',
    checkin,
    reason,
    errors,
    back,
  });
}

router.get('/projects/checkins/:checkinId/skip', canEdit, async (req, res) => {
  const checkin = await getCheckin(parseIdParam(req.params.checkinId));
  const back = safeBack(req.query.back, `/admin/projects/${checkin.projectId}/plan`);
  if (!['upcoming', 'due', 'overdue'].includes(checkin.state)) {
    flash(req, 'info', checkin.state === 'skipped' ? 'This check-in was already skipped.' : 'Field staff already sent an update for this check-in, so it cannot be skipped.');
    return res.redirect(303, back);
  }
  return renderSkip(req, res, checkin, { back });
});

router.post('/projects/checkins/:checkinId/skip', canEdit, async (req, res) => {
  const checkin = await getCheckin(parseIdParam(req.params.checkinId));
  const back = safeBack(req.body.back, `/admin/projects/${checkin.projectId}/plan`);
  try {
    await skipCheckin(checkin.id, req.body.reason, { req });
  } catch (err) {
    if (err instanceof ZodError) return renderSkip(req, res, checkin, { reason: String(req.body.reason ?? '').slice(0, 500), errors: { reason: err.issues[0].message }, back });
    if (err instanceof HttpError && err.status === 409) {
      flash(req, 'info', err.message);
      return res.redirect(303, back);
    }
    throw err;
  }
  flash(req, 'success', `${checkin.name} (${checkin.projectName}, ${checkin.dueLabel}) was skipped. It will not count as overdue.`);
  return res.redirect(303, back);
});

router.post('/projects/checkins/:checkinId/unskip', canEdit, async (req, res) => {
  const checkin = await getCheckin(parseIdParam(req.params.checkinId));
  const back = safeBack(req.body.back, `/admin/projects/${checkin.projectId}/plan`);
  try {
    const out = await unskipCheckin(checkin.id, { req });
    flash(req, 'success', `${checkin.name} (${checkin.dueLabel}) is no longer skipped. It is now ${STATE_LABELS[out.state].toLowerCase()}.`);
  } catch (err) {
    if (!(err instanceof HttpError && err.status === 409)) throw err;
    flash(req, 'info', err.message);
  }
  return res.redirect(303, back);
});

// ---------------------------------------------------------------------------------
// Project tags (Our impact's project list and filter): add, rename, remove

async function renderTags(req, res, { values = {}, errors = {}, editing = null } = {}) {
  if (Object.keys(errors).length) res.status(422);
  const tags = await listTags();
  return render(res, 'tags', {
    title: 'Project tags',
    tags,
    values,
    errors,
    editing,
    canEdit: can(req.user, 'projects.edit'),
  });
}

router.get('/projects/tags', canView, (req, res) => renderTags(req, res));

router.post('/projects/tags', canEdit, async (req, res) => {
  try {
    const tag = await createTag(req.body, { req });
    flash(req, 'success', `The tag “${tag.name}” was added. Tick it on a project’s Details to use it.`);
    return res.redirect(303, '/admin/projects/tags');
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderTags(req, res, { values: { name: req.body.name }, errors });
  }
});

router.post('/projects/tags/:tagId', canEdit, async (req, res) => {
  const tagId = parseIdParam(req.params.tagId, 'That tag was not found.');
  try {
    const tag = await renameTag(tagId, req.body, { req });
    flash(req, 'success', `Tag saved as “${tag.name}”.`);
    return res.redirect(303, '/admin/projects/tags');
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderTags(req, res, { values: { name: req.body.name }, errors, editing: tagId });
  }
});

router.get('/projects/tags/:tagId/delete', canEdit, async (req, res) => {
  const tag = await getTag(parseIdParam(req.params.tagId, 'That tag was not found.'));
  return render(res, 'confirm', {
    title: `Remove the tag “${tag.name}”?`,
    heading: `Remove the tag “${tag.name}”?`,
    lines: [
      tag.projectCount > 0
        ? `It comes off ${plural(tag.projectCount, 'project')}, and the filter on Our impact stops offering it.`
        : 'No project uses it. The filter on Our impact stops offering it.',
      'The projects themselves stay as they are.',
    ],
    action: `/admin/projects/tags/${tag.id}/delete`,
    button: 'Remove tag',
    danger: true,
    cancelHref: '/admin/projects/tags',
    fields: [],
  });
});

router.post('/projects/tags/:tagId/delete', canEdit, async (req, res) => {
  const out = await deleteTag(parseIdParam(req.params.tagId, 'That tag was not found.'), { req });
  flash(req, 'success', out.projects ? `The tag “${out.name}” was removed from ${plural(out.projects, 'project')}.` : `The tag “${out.name}” was removed.`);
  return res.redirect(303, '/admin/projects/tags');
});

// ---------------------------------------------------------------------------------
// A project: details

async function renderDetails(req, res, projectId, { values, errors = {} } = {}) {
  if (Object.keys(errors).length) res.status(422);
  const [locals, refs] = await Promise.all([projectLocals(req, projectId, 'details'), referenceLists()]);
  const p = locals.project;
  return render(res, 'details', {
    ...locals,
    title: p.name,
    refs,
    values: values ?? {
      name: p.name,
      projectTypeId: p.projectTypeId,
      focusAreaId: p.focusAreaId,
      provinceId: p.provinceId,
      areaLabel: p.areaLabel,
      publicLat: p.publicLat ?? '',
      publicLon: p.publicLon ?? '',
      status: p.status,
      startDate: p.startDate,
      endDate: p.endDate ?? '',
      isPublished: p.isPublished,
      isExample: p.isExample,
      tagIds: p.tags.map((t) => t.id),
    },
    expectedUpdatedAt: values?.expectedUpdatedAt ?? p.updatedAt.toISOString(),
    errors,
    canPublish: can(req.user, 'website.publish'),
  });
}

router.get('/projects/:id', canView, (req, res) => renderDetails(req, res, req.params.id));

router.post('/projects/:id', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  try {
    const out = await updateProject(projectId, req.body, { req, expectedUpdatedAt: req.body.expectedUpdatedAt });
    const parts = [out.changed.length ? 'Project saved.' : 'No changes: everything was already saved.'];
    if (out.plan && (out.plan.removed || out.plan.added)) {
      parts.push(`Upcoming check-ins were updated (${out.plan.removed} removed, ${out.plan.added} added).`);
    }
    // An open one-time check-in follows its rule's date even when that date had passed
    // (services/checkins.js header), so this one is not "past stays as it was".
    if (out.plan?.moved) parts.push(`${plural(out.plan.moved, 'one-time check-in')} not sent yet moved to ${out.plan.moved === 1 ? 'its' : 'their'} new date.`);
    if (out.plan && (out.plan.removed || out.plan.added || out.plan.moved)) parts.push('Other past check-ins stay as they were.');
    if (out.changed.includes('project_type_id')) parts.push('The check-in plan was kept. To use the new type’s template, open Check-in plan and choose “Start again from the template”.');
    if (out.businessProfileId) parts.push('A business profile was started for it.');
    flash(req, 'success', parts.join(' '));
    return res.redirect(303, `/admin/projects/${projectId}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderDetails(req, res, projectId, { values: { ...req.body, isPublished: Boolean(req.body.isPublished), isExample: Boolean(req.body.isExample) }, errors });
  }
});

// ---------------------------------------------------------------------------------
// A project: public text (§5.1 versions: Save draft / Publish / See earlier versions)

async function renderText(req, res, projectId, { values, errors = {} } = {}) {
  if (Object.keys(errors).length) res.status(422);
  const [locals, text, covers, approvalSetting] = await Promise.all([
    projectLocals(req, projectId, 'text'),
    getProjectText(projectId),
    coverImageOptions(),
    getSetting('require_publish_approval'),
  ]);
  const staffTz = await getSetting('staff_time_zone');
  const fmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: staffTz });
  const canPublish = can(req.user, 'website.publish');
  return render(res, 'text', {
    ...locals,
    title: `${locals.project.name}: public text`,
    values: values ?? { summary: text.working.summary ?? '', goals: text.working.goals ?? '', coverMediaId: text.working.coverMediaId ?? '' },
    errors,
    hasLive: Boolean(text.live),
    hasDraft: Boolean(text.draft),
    versions: text.versions.map((v) => ({ ...v, savedAt: fmt.format(v.createdAt), savedBy: v.createdByName ?? 'The system' })),
    covers,
    canPublish,
    sendsForApproval: canPublish && Boolean(approvalSetting) && !can(req.user, 'website.approve'),
    approvalRequested: Boolean(locals.project.approvalRequestedAt),
    expectedUpdatedAt: locals.project.updatedAt.toISOString(),
  });
}

router.get('/projects/:id/text', canView, (req, res) => renderText(req, res, parseIdParam(req.params.id, 'That project was not found.')));

router.post('/projects/:id/text', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const fields = { summary: req.body.summary ?? '', goals: req.body.goals ?? '', coverMediaId: req.body.coverMediaId ?? '' };
  const action = req.body.action === 'publish' ? 'publish' : 'save';
  try {
    const saved = await saveProjectText(projectId, fields, { req, changeNote: req.body.changeNote || undefined, expectedUpdatedAt: req.body.expectedUpdatedAt || undefined });
    if (action === 'publish') {
      // The save above already checked the form was not stale; it moved updated_at.
      const out = await publishProjectText(projectId, { req });
      if (out.sentForApproval) flash(req, 'success', 'Sent for approval. An admin will publish it; until then the website keeps the published text.');
      else if (out.published) flash(req, 'success', 'Published. The project page now shows the summary and cover image.');
      else flash(req, 'info', 'Nothing new to publish: the website already shows this text.');
    } else {
      flash(req, saved.created ? 'success' : 'info', saved.created ? 'Draft saved. The website keeps showing the published text until you publish.' : 'No changes to save.');
    }
    return res.redirect(303, `/admin/projects/${projectId}/text`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderText(req, res, projectId, { values: fields, errors });
  }
});

router.post('/projects/:id/text/restore/:versionId', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const out = await restoreProjectText(projectId, parseIdParam(req.params.versionId, 'That version no longer exists.'), { req });
  flash(req, 'success', `Version ${out.restoredFrom} was copied into a new draft. Publish it to show it on the website.`);
  return res.redirect(303, `/admin/projects/${projectId}/text`);
});

// ---------------------------------------------------------------------------------
// A project: check-in plan

router.get('/projects/:id/plan', canView, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const locals = await projectLocals(req, projectId, 'plan');
  const p = locals.project;
  const [rules, catalog, today, todo, recent] = await Promise.all([
    listProjectRules(projectId),
    metricCatalog(),
    staffToday(),
    listCheckins({ projectId, states: ['overdue', 'due', 'upcoming'], activeOnly: false }),
    listCheckins({ projectId, states: ['done', 'submitted', 'skipped'], activeOnly: false, order: 'recent', limit: 20 }),
  ]);
  const cards = [];
  for (const rule of rules) {
    const dates = await plannedDueDates(rule, { projectStatus: p.status, projectEndDate: p.endDate });
    cards.push({ ...rule, description: describeRule(rule, catalog), nextDueText: dates.map((d) => formatDay(d, { today })).join(' · ') });
  }
  return render(res, 'plan', {
    ...locals,
    title: `${p.name}: check-in plan`,
    rules: cards,
    todo,
    recent,
    back: `/admin/projects/${projectId}/plan`,
  });
});

const ruleHeading = (rule) => `Change “${rule.name}”`;

// services/checkins.js header: a repeating check-in's past occurrences keep what they
// asked for; a one-time check-in is one milestone, which an edit reaches until it is sent.
const ruleLede = (rule) =>
  rule.schedule === 'once'
    ? 'This check-in happens once. Until field staff send it, changes apply to it, even if its date has passed. After that only its name can change.'
    : 'Changes apply to upcoming check-ins only. Past check-ins stay as they were.';

router.get('/projects/:id/plan/rules/new', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const project = await getProject(projectId);
  return renderRuleForm(req, res, {
    mode: 'project',
    heading: `Add a check-in to ${project.name}`,
    lede: 'Days count from the project’s start date. Its first check-in is due today at the earliest: dates that have already passed are not added.',
    action: `/admin/projects/${projectId}/plan/rules`,
    cancelHref: `/admin/projects/${projectId}/plan`,
    submitLabel: 'Add check-in',
    values: { ...NEW_RULE },
    context: { projectId },
  });
});

router.post('/projects/:id/plan/rules', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const input = ruleInputFromBody(req.body, { withEndDate: true });
  try {
    const { rule, impact } = await createProjectRule(projectId, input, { req });
    flash(req, 'success', `“${rule.name}” was added to the plan. ${impact.summary}`);
    return res.redirect(303, `/admin/projects/${projectId}/plan`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    const project = await getProject(projectId);
    return renderRuleForm(req, res, {
      mode: 'project',
      heading: `Add a check-in to ${project.name}`,
      action: `/admin/projects/${projectId}/plan/rules`,
      cancelHref: `/admin/projects/${projectId}/plan`,
      submitLabel: 'Add check-in',
      values: ruleValues(input),
      errors,
      context: { projectId },
    });
  }
});

/** A project's rule, checked to belong to the project in the address. */
async function projectRuleOr404(projectId, ruleId) {
  const rule = await getProjectRule(parseIdParam(ruleId, 'That check-in was not found.'));
  if (rule.projectId !== projectId) throw new HttpError(404, 'not_found', 'That check-in was not found.');
  return rule;
}

router.get('/projects/:id/plan/rules/:ruleId', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const rule = await projectRuleOr404(projectId, req.params.ruleId);
  return renderRuleForm(req, res, {
    mode: 'project',
    heading: ruleHeading(rule),
    lede: ruleLede(rule),
    action: `/admin/projects/${projectId}/plan/rules/${rule.id}`,
    cancelHref: `/admin/projects/${projectId}/plan`,
    submitLabel: 'Save changes',
    expectedUpdatedAt: rule.updatedAt.toISOString(),
    values: ruleValues({ ...rule, endDate: rule.endDate ?? '' }),
    context: { projectId, ruleId: rule.id },
  });
});

const RULE_FORM_FIELDS = ['name', 'entryType', 'schedule', 'intervalCount', 'firstDueOffsetDays', 'endDate', 'photosRequired', 'metricIds', 'reportRequired', 'dueWindowDays', 'countsTowardCompletion', 'weight', 'expectedUpdatedAt'];

router.post('/projects/:id/plan/rules/:ruleId', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const rule = await projectRuleOr404(projectId, req.params.ruleId);
  const input = ruleInputFromBody(req.body, { withEndDate: true });
  const formOpts = {
    mode: 'project',
    heading: ruleHeading(rule),
    action: `/admin/projects/${projectId}/plan/rules/${rule.id}`,
    cancelHref: `/admin/projects/${projectId}/plan`,
    submitLabel: 'Save changes',
    expectedUpdatedAt: req.body.expectedUpdatedAt,
    values: ruleValues(input),
    context: { projectId, ruleId: rule.id },
  };
  try {
    const preview = await previewRule({ rule: input, ruleId: rule.id });
    if (preview.impact?.error) return renderRuleForm(req, res, { ...formOpts, errors: { _form: preview.impact.error } });
    // §9.6: say what changes before changing it, unless the person already confirmed
    // exactly this effect (the signature) in the editor's dialog or on this page.
    if (preview.impact && preview.impact.changed > 0 && req.body.confirmImpact !== preview.impact.signature) {
      const fields = [];
      for (const name of RULE_FORM_FIELDS) for (const v of [req.body[name] ?? []].flat()) fields.push([name, String(v)]);
      fields.push(['confirmImpact', preview.impact.signature]);
      return render(res, 'confirm', {
        title: 'Save these changes?',
        heading: `Save the changes to “${rule.name}”?`,
        lines: [preview.impact.summary, ...preview.impact.details],
        action: formOpts.action,
        button: 'Save changes',
        danger: false,
        cancelHref: `/admin/projects/${projectId}/plan/rules/${rule.id}`,
        fields,
      });
    }
    const out = await updateProjectRule(rule.id, input, { req, expectedUpdatedAt: req.body.expectedUpdatedAt || undefined });
    flash(req, 'success', `“${out.rule.name}” was saved. ${out.impact.summary}`);
    return res.redirect(303, `/admin/projects/${projectId}/plan`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderRuleForm(req, res, { ...formOpts, errors });
  }
});

// Past check-ins stay when a rule is removed or the plan starts again (services/
// checkins.js header). Removing those nobody sent is offered separately, to admins
// only, for a plan set up by mistake.
function removePastOption(req, pastWithoutUpdate, what) {
  if (!pastWithoutUpdate || !can(req.user, 'data.manage')) return null;
  return {
    name: 'removePast',
    label: `Also remove the ${plural(pastWithoutUpdate, 'past check-in')} field staff never sent`,
    help: `Only if ${what} was set up by mistake: missed check-ins then stop counting as overdue, and the project’s on-schedule figure changes. Check-ins with an update are always kept.`,
  };
}

const wantsRemovePast = (req) => req.body.removePast === 'on' && can(req.user, 'data.manage');

router.get('/projects/:id/plan/rules/:ruleId/delete', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const rule = await projectRuleOr404(projectId, req.params.ruleId);
  const effect = await previewDeleteProjectRule(rule.id);
  return render(res, 'confirm', {
    title: 'Remove from plan',
    heading: `Remove “${rule.name}” from the plan?`,
    lines: [effect.impact.summary, 'Field staff stop getting new check-ins for it. This cannot be undone, but you can add the check-in again.'],
    option: removePastOption(req, effect.pastWithoutUpdate, 'this check-in'),
    action: `/admin/projects/${projectId}/plan/rules/${rule.id}/delete`,
    button: 'Remove from plan',
    danger: true,
    cancelHref: `/admin/projects/${projectId}/plan`,
    fields: [],
  });
});

router.post('/projects/:id/plan/rules/:ruleId/delete', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const rule = await projectRuleOr404(projectId, req.params.ruleId);
  const removePast = wantsRemovePast(req);
  const out = await deleteProjectRule(rule.id, { req, removePast });
  let message = `“${rule.name}” was removed from the plan.`;
  if (out.removedCheckins) message += ` ${plural(out.removedCheckins, 'check-in')} without an update ${isAre(out.removedCheckins)} gone.`;
  message += removePast ? ' Check-ins with an update are kept.' : ' Past check-ins stay as they were.';
  flash(req, 'success', message);
  return res.redirect(303, `/admin/projects/${projectId}/plan`);
});

router.get('/projects/:id/plan/apply-template', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const project = await getProject(projectId);
  const effect = await previewApplyTemplate(projectId);
  return render(res, 'confirm', {
    title: 'Start again from the template',
    heading: `Start ${project.name}’s plan again from the ${project.typeName} template?`,
    lines: [effect.impact.summary, ...effect.impact.details],
    option: removePastOption(req, effect.pastWithoutUpdate, 'the current plan'),
    action: `/admin/projects/${projectId}/plan/apply-template`,
    button: 'Start again from the template',
    danger: true,
    cancelHref: `/admin/projects/${projectId}/plan`,
    fields: [],
  });
});

router.post('/projects/:id/plan/apply-template', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const out = await applyTemplate(projectId, { req, removePast: wantsRemovePast(req) });
  flash(req, 'success', `The plan now follows the template: ${plural(out.copied, 'check-in')}.`);
  return res.redirect(303, `/admin/projects/${projectId}/plan`);
});

// ---------------------------------------------------------------------------------
// A project: field team

router.get('/projects/:id/team', canView, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const [locals, team, candidates] = await Promise.all([projectLocals(req, projectId, 'team'), listAssignments(projectId), fieldTeamCandidates()]);
  const onTeam = new Set(team.map((t) => t.id));
  return render(res, 'team', {
    ...locals,
    title: `${locals.project.name}: field team`,
    team,
    candidates: candidates.filter((c) => !onTeam.has(c.id)),
    anyCandidates: candidates.length > 0,
    canManageTeam: can(req.user, 'team.manage'),
    errors: {},
  });
});

router.post('/projects/:id/team', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  try {
    const out = await assignFieldStaff(projectId, req.body.userId, { req });
    flash(req, out.added ? 'success' : 'info', out.added ? `${out.person.name} was added to the field team. The project appears in their field app the next time it syncs.` : `${out.person.name} is already on the field team.`);
  } catch (err) {
    if (!(err instanceof HttpError && err.status === 422)) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, `/admin/projects/${projectId}/team`);
});

router.post('/projects/:id/team/:userId/remove', canEdit, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const out = await unassignFieldStaff(projectId, req.params.userId, { req });
  flash(req, out.removed ? 'success' : 'info', out.removed ? 'Removed from the field team. Updates they already sent are kept.' : 'They were not on this field team.');
  return res.redirect(303, `/admin/projects/${projectId}/team`);
});

// ---------------------------------------------------------------------------------
// A project: progress (§9.6 "completion or on-schedule bars, recent check-ins and overdue ones")

router.get('/projects/:id/progress', canView, async (req, res) => {
  const projectId = parseIdParam(req.params.id, 'That project was not found.');
  const [locals, progress, overdue, recent, today] = await Promise.all([
    projectLocals(req, projectId, 'progress'),
    projectProgress(projectId),
    listCheckins({ projectId, states: ['overdue'], activeOnly: false }),
    listCheckins({ projectId, states: ['done', 'submitted', 'skipped'], activeOnly: false, order: 'recent', limit: 10 }),
    staffToday(),
  ]);
  return render(res, 'progress', {
    ...locals,
    title: `${locals.project.name}: progress`,
    progress,
    nextDueText: progress?.nextDue ? formatDay(progress.nextDue, { today, long: true }) : null,
    lastApprovedText: progress?.lastApprovedVisitDate ? formatDay(progress.lastApprovedVisitDate, { today, long: true }) : null,
    overdue,
    recent,
    back: `/admin/projects/${projectId}/progress`,
  });
});

export default router;
