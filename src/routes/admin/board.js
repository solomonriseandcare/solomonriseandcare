// Admin → University board (§9.10): the applications list, open problems with their
// scoring rubrics, one application's page (proposal, files, reviews and the weighted
// score, your own review, the decision, milestones and progress reports, the linked
// project and the public-site toggle), and the confirmation pages.
//
// Who may do what is §4: admins and editors open the board and score (board.view,
// board.score); only admins change problems, decide, and handle milestones, progress
// reports and released funds (board.manage). Editors see the same screens without those
// forms, and every POST checks the capability again, as does the service behind it.
// The rules themselves (conflict of interest, scoring closes at the decision, the
// milestone order) live in services/board.js; this file is the screens.
//
// Every screen works without JavaScript: forms post here and redirect (303) with a
// flash, or come back with the problem next to the field and what was typed kept.
// Removing a criterion and cancelling a milestone have their own confirmation pages
// (§9.1 "every destructive action asks for confirmation").

import { Router } from 'express';
import { pageHeaderLocals } from '../../admin/page-header-local.js';
import { ZodError } from 'zod';
import config from '../../config.js';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { can } from '../../middleware/roles.js';
import { getSetting } from '../../services/settings.js';
import { referenceLists } from '../../services/projects.js';
import {
  APPLICATION_STATUSES,
  APPLICATION_STATUS_LABELS,
  PROBLEM_STATUSES,
  PROBLEM_STATUS_LABELS,
  RECOMMENDATIONS,
  RECOMMENDATION_LABELS,
  REPORT_DUE_DAYS,
  STAGES,
  STAGE_LABELS,
  addCriterion,
  addMilestone,
  boardBadgeCount,
  boardTotals,
  waitingCounts,
  cancelMilestone,
  completeApplication,
  createProblem,
  createProjectForApplication,
  criterionRemoval,
  decideApplication,
  getApplication,
  getMilestone,
  getProblem,
  linkProject,
  listApplications,
  listPillars,
  listProblems,
  moveCriterion,
  NO_TEAM_ADDRESS,
  parseApplicationFilters,
  problemChoices,
  projectChoices,
  releaseFunds,
  removeCriterion,
  reportApplicationId,
  reviewProgressReport,
  saveReview,
  setConflictOfInterest,
  setProblemStatus,
  setPublished,
  updateCriterion,
  updateMilestone,
  updateProblem,
} from '../../services/board.js';

const router = Router();
router.use(pageHeaderLocals);
const canView = requireCan('board.view');
const canScore = requireCan('board.score');
const canManage = requireCan('board.manage');

// ---------------------------------------------------------------------------------
// Helpers

function render(res, view, locals) {
  return res.renderPage(`admin/board/${view}`, locals, { layout: 'admin' });
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

/** Only numeric addresses are records; anything else is someone else's route (or a 404). */
const isId = (v) => /^\d{1,15}$/.test(String(v));

/**
 * Field-level messages for a form, or null when the error is not about the input (it
 * is then rethrown for the error page). Service errors name their field in details.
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

/** Dates and times in the staff time zone (§9.13). */
async function formatter() {
  let timeZone = config.staffTz;
  try {
    timeZone = (await getSetting('staff_time_zone')) || timeZone;
  } catch {
    // The configured zone is fine if settings can't be read.
  }
  const dateFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone });
  const dateTimeFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone });
  const dayFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
  return {
    date: (d) => (d ? dateFmt.format(new Date(d)) : ''),
    dateTime: (d) => (d ? dateTimeFmt.format(new Date(d)) : ''),
    // 'YYYY-MM-DD' calendar days are not instants: format them as they are.
    day: (iso) => (iso ? dayFmt.format(new Date(`${iso}T00:00:00Z`)) : ''),
  };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What happened to an email to the team, for the flash after a decision or review. */
function emailSentence(email) {
  if (email?.error === NO_TEAM_ADDRESS) {
    return 'The email to the team was not sent: their lead contact has no email address. Add one under Inquiries → Contacts, then they can ask for a new link from the application page on the website.';
  }
  if (!email || (email.status !== 'sent' && email.status !== 'logged')) {
    return 'The email to the team could not be sent. They can ask for a new link from the application page on the website.';
  }
  return 'The team’s lead contact was emailed a new link to their private page.';
}

// ---------------------------------------------------------------------------------
// The applications list

/** The list address for a filter (and page), optionally with an application's panel open. */
function listHref(f, page = 1, { app } = {}) {
  const params = new URLSearchParams();
  if (f.stage) params.set('stage', f.stage);
  if (f.problem) params.set('problem', String(f.problem));
  if (f.status) params.set('status', f.status);
  if (f.waiting) params.set('waiting', '1');
  if (f.reports) params.set('reports', '1');
  if (page > 1) params.set('page', String(page));
  if (app) params.set('app', String(app));
  const qs = params.toString();
  return `/admin/board${qs ? `?${qs}` : ''}`;
}

/**
 * Where a form in the Applications panel returns to: the list it was posted from
 * (only an /admin/board address, never another site), with the panel open again.
 */
function returnToOf(req) {
  const raw = typeof req.body?.returnTo === 'string' ? req.body.returnTo : '';
  return /^\/admin\/board(\?[^#\s]*)?$/.test(raw) ? raw : null;
}

/** What the Applications panel shows for one application (brief §2.7). */
async function panelModel(id, user, fmt) {
  const app = await getApplication(id, { user });
  const mine = app.mine;
  const firstPara = app.proposalParagraphs[0]?.join(' ') ?? '';
  return {
    ...app,
    submittedText: fmt.date(app.submittedAt),
    decidedText: fmt.date(app.decidedAt),
    proposalExcerpt: firstPara.length > 400 ? `${firstPara.slice(0, 399).trimEnd()}…` : firstPara,
    canScoreHere: can(user, 'board.score') && app.undecided && !mine?.conflict && app.criteria.length > 0,
    canDecideHere: can(user, 'board.manage') && app.undecided && !mine?.conflict,
    scoreValues: Object.fromEntries(app.criteria.map((c) => [c.id, mine?.scores?.[c.id]?.score ?? ''])),
  };
}

const STAGE_TONE = { submitted: 'badge--new', under_review: 'badge--waiting', approved: 'badge--ok', completed: 'badge--ok', declined: 'badge--off', withdrawn: 'badge--off' };
const MY_REVIEW_TEXT = { none: 'Not started', draft: 'Draft saved', submitted: 'Submitted', conflict: 'Conflict of interest' };

/** The two tabs of University board (brief §2.7), with the Applications count. */
function boardTabs(current, count) {
  return [
    { key: 'applications', label: 'Applications', href: '/admin/board', count, countText: `${count} waiting`, current: current === 'applications' },
    { key: 'problems', label: 'Open problems', href: '/admin/board/problems', current: current === 'problems' },
  ];
}

router.get('/board', canView, async (req, res) => {
  const filters = parseApplicationFilters(req.query);
  // DECISIONS §62: admin Home's "University applications to review" card lives here
  // now (services/board.js waitingCounts: the same rule as the waiting list,
  // leaving example applications out while example data is hidden).
  const [list, problems, totals, fmt, waiting, badge] = await Promise.all([
    listApplications(filters, { user: req.user }),
    problemChoices(),
    boardTotals(),
    formatter(),
    waitingCounts(req.user),
    boardBadgeCount(req.user),
  ]);
  const appId = isId(req.query.app) ? Number(req.query.app) : null;
  let panel = null;
  let panelMissing = false;
  if (appId) {
    try {
      panel = await panelModel(appId, req.user, fmt);
    } catch (err) {
      if (!(err instanceof HttpError) || err.status !== 404) throw err;
      panelMissing = true;
    }
  }
  const summary = [];
  if (filters.waiting) summary.push(can(req.user, 'board.manage') ? 'waiting for a decision' : 'waiting for your review');
  if (filters.reports) summary.push('with a progress report waiting for review');
  if (filters.problem) summary.push(`for “${problems.find((p) => p.id === filters.problem)?.title ?? 'a removed problem'}”`);
  if (filters.status) summary.push(`with the status ${APPLICATION_STATUS_LABELS[filters.status]}`);
  const stageFree = { ...filters, stage: undefined };
  return render(res, 'index', {
    title: 'University board',
    tabs: boardTabs('applications', badge),
    filters,
    summary,
    anyFilter: summary.length > 0,
    moreFiltersOpen: Boolean(filters.problem || filters.status || filters.waiting || filters.reports),
    stages: [
      { key: '', label: 'All', href: listHref(stageFree), current: !filters.stage },
      ...STAGES.map((key) => ({ key, label: STAGE_LABELS[key], href: listHref({ ...filters, stage: key }), current: filters.stage === key })),
    ],
    stageLabel: filters.stage ? STAGE_LABELS[filters.stage] : null,
    problems,
    statuses: APPLICATION_STATUSES.map((key) => ({ key, label: APPLICATION_STATUS_LABELS[key] })),
    rows: list.rows.map((r) => ({
      ...r,
      submittedText: fmt.date(r.submittedAt),
      tone: STAGE_TONE[r.status] ?? '',
      myReviewText: r.undecided || r.myReview !== 'none' ? MY_REVIEW_TEXT[r.myReview] : null,
      panelHref: `${listHref(filters, list.page, { app: r.id })}#application`,
      selected: panel?.id === r.id,
    })),
    total: list.total,
    page: list.page,
    pageCount: list.pageCount,
    prevHref: list.page > 1 ? listHref(filters, list.page - 1) : null,
    nextHref: list.page < list.pageCount ? listHref(filters, list.page + 1) : null,
    totals,
    waiting,
    badge,
    panel,
    panelMissing,
    returnTo: listHref(filters, list.page, { app: panel?.id }),
    recommendations: RECOMMENDATIONS.map((key) => ({ key, label: RECOMMENDATION_LABELS[key] })),
    canManage: can(req.user, 'board.manage'),
    canScore: can(req.user, 'board.score'),
    canSeeCrm: can(req.user, 'crm.view'),
  });
});

/** The Applications panel alone, for split-panel.js (no layout). */
router.get('/board/applications/:id/panel', canView, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const fmt = await formatter();
  const panel = await panelModel(req.params.id, req.user, fmt);
  const back = typeof req.query.returnTo === 'string' && /^\/admin\/board(\?[^#\s]*)?$/.test(req.query.returnTo) ? req.query.returnTo : `/admin/board?app=${panel.id}`;
  res.set('Cache-Control', 'private, no-store');
  return res.render('admin/board/_application-panel', {
    panel,
    returnTo: back,
    recommendations: RECOMMENDATIONS.map((key) => ({ key, label: RECOMMENDATION_LABELS[key] })),
    canManage: can(req.user, 'board.manage'),
    canScore: can(req.user, 'board.score'),
    canSeeCrm: can(req.user, 'crm.view'),
  });
});

// ---------------------------------------------------------------------------------
// Open problems and their rubrics

/** Which status buttons a problem's row offers (brief §2.7 "draft, publish, close"). */
const PROBLEM_MOVES = {
  draft: [{ status: 'open', label: 'Publish', confirm: 'Publish this problem? It shows on Get involved → Universities until its closing day.' }],
  open: [{ status: 'closed', label: 'Close', confirm: 'Close this problem? Teams can no longer apply to it.' }],
  closed: [
    { status: 'open', label: 'Reopen', confirm: 'Reopen this problem for applications?' },
    { status: 'archived', label: 'Archive', confirm: 'Archive this problem? It leaves the website and moves to the end of this list.' },
  ],
  archived: [{ status: 'draft', label: 'Back to draft', confirm: 'Move this problem back to draft?' }],
};

router.get('/board/problems', canView, async (req, res) => {
  const [problems, fmt, badge] = await Promise.all([listProblems(), formatter(), boardBadgeCount(req.user)]);
  const manage = can(req.user, 'board.manage');
  return render(res, 'problems', {
    title: 'University board: open problems',
    tabs: boardTabs('problems', badge),
    problems: problems.map((p) => ({ ...p, closesText: fmt.day(p.closesOn), moves: manage ? (PROBLEM_MOVES[p.status] ?? []) : [] })),
    canManage: manage,
  });
});

router.post('/board/problems/:id/status', canManage, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  try {
    const out = await setProblemStatus(req.params.id, req.body?.status, { req });
    flash(req, out.changed ? 'success' : 'info', out.changed ? `Problem is now ${PROBLEM_STATUS_LABELS[req.body.status].toLowerCase()}.` : 'Nothing changed.');
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500 || err.status === 404) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, '/admin/board/problems');
});

async function renderProblemForm(req, res, { problem = null, values, errors = {}, criterionProblem = null }, status = 200) {
  const [pillars, fmt] = await Promise.all([listPillars(), formatter()]);
  res.status(status);
  return render(res, 'problem', {
    title: problem ? problem.title : 'Add an open problem',
    problem: problem ? { ...problem, opensText: fmt.day(problem.opensOn), closesText: fmt.day(problem.closesOn) } : null,
    values,
    errors,
    criterionProblem: criterionProblem ?? { form: null, errors: {}, values: {} },
    pillars,
    statuses: PROBLEM_STATUSES.map((key) => ({ key, label: PROBLEM_STATUS_LABELS[key] })),
    canManage: can(req.user, 'board.manage'),
  });
}

/** The problem form's values from a stored problem (what the boxes start with). */
const problemValues = (p) => ({
  title: p.title,
  summary: p.summary,
  details: p.details,
  pillarId: String(p.pillarId),
  skillsWanted: p.skillsWanted ?? '',
  fundingAvailableUsd: p.fundingAvailableUsd == null ? '' : String(Number(p.fundingAvailableUsd)),
  opensOn: p.opensOn ?? '',
  closesOn: p.closesOn ?? '',
  status: p.status,
});

router.get('/board/problems/new', canManage, (req, res) => renderProblemForm(req, res, { values: { status: 'draft' } }));

router.post('/board/problems', canManage, async (req, res) => {
  try {
    const id = await createProblem(req.body, { req });
    flash(req, 'success', 'Problem saved. Now add the criteria reviewers will score applications on.');
    return res.redirect(303, `/admin/board/problems/${id}#rubric`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderProblemForm(req, res, { values: req.body ?? {}, errors }, 422);
  }
});

router.get('/board/problems/:id', canView, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const problem = await getProblem(req.params.id);
  return renderProblemForm(req, res, { problem, values: problemValues(problem) });
});

router.post('/board/problems/:id', canManage, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  try {
    const out = await updateProblem(req.params.id, req.body, { req });
    flash(req, 'success', out.changed ? 'Problem saved.' : 'Nothing changed.');
    return res.redirect(303, `/admin/board/problems/${req.params.id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    const problem = await getProblem(req.params.id);
    return renderProblemForm(req, res, { problem, values: req.body ?? {}, errors }, err instanceof HttpError ? err.status : 422);
  }
});

/** A rubric form on the problem page: save, flash, back to the rubric; or redraw with the problem. */
function criterionAction(form, action) {
  return async (req, res, next) => {
    if (!isId(req.params.id) || (req.params.cid !== undefined && !isId(req.params.cid))) return next();
    try {
      const message = await action(req);
      if (message) flash(req, 'success', message);
      return res.redirect(303, `/admin/board/problems/${req.params.id}#rubric`);
    } catch (err) {
      const errors = formErrors(err);
      if (!errors) throw err;
      const problem = await getProblem(req.params.id);
      return renderProblemForm(
        req,
        res,
        { problem, values: problemValues(problem), criterionProblem: { form: form(req), errors, values: req.body ?? {} } },
        err instanceof HttpError ? err.status : 422,
      );
    }
  };
}

router.post(
  '/board/problems/:id/criteria',
  canManage,
  criterionAction(
    () => 'new',
    async (req) => {
      await addCriterion(req.params.id, req.body, { req });
      return 'Criterion added.';
    },
  ),
);

router.post(
  '/board/problems/:id/criteria/:cid',
  canManage,
  criterionAction(
    (req) => `criterion-${req.params.cid}`,
    async (req) => {
      const out = await updateCriterion(req.params.id, req.params.cid, req.body, { req });
      return out.changed ? 'Criterion saved.' : 'Nothing changed.';
    },
  ),
);

router.post(
  '/board/problems/:id/criteria/:cid/move',
  canManage,
  criterionAction(
    () => '_order',
    async (req) => {
      const out = await moveCriterion(req.params.id, req.params.cid, req.body?.direction, { req });
      return out.moved ? 'Order changed.' : null;
    },
  ),
);

router.get('/board/problems/:id/criteria/:cid/remove', canManage, async (req, res, next) => {
  if (!isId(req.params.id) || !isId(req.params.cid)) return next();
  const { criterion, blocked } = await criterionRemoval(req.params.id, req.params.cid);
  const back = `/admin/board/problems/${req.params.id}#rubric`;
  if (blocked) {
    return render(res, 'confirm', {
      title: 'This criterion can’t be removed',
      heading: `“${criterion.name}” can’t be removed`,
      lines: [`Reviewers have already given ${plural(criterion.scoreCount, 'score')} on it. Removing it would change reviews that were already submitted. You can lower its weight instead.`],
      action: null,
      cancelHref: back,
      cancelLabel: 'Back to the scoring guide',
    });
  }
  return render(res, 'confirm', {
    title: 'Remove a criterion',
    heading: `Remove “${criterion.name}”?`,
    lines: ['Reviewers will no longer score applications on it. No one has scored it yet, so no review changes.'],
    action: `/admin/board/problems/${req.params.id}/criteria/${req.params.cid}/remove`,
    button: 'Remove the criterion',
    cancelHref: back,
  });
});

router.post(
  '/board/problems/:id/criteria/:cid/remove',
  canManage,
  criterionAction(
    () => '_order',
    async (req) => {
      await removeCriterion(req.params.id, req.params.cid, { req });
      return 'Criterion removed.';
    },
  ),
);

// ---------------------------------------------------------------------------------
// One application

/**
 * Draw the application page. `problem` is a refused form: {form, errors, values}, so
 * that form shows its messages and keeps what was typed while the rest is current.
 */
async function renderApplication(req, res, id, problem = null, status = 200) {
  const user = req.user;
  const [app, fmt] = await Promise.all([getApplication(id, { user }), formatter()]);
  const manage = can(user, 'board.manage');
  const projects = manage && app.funded ? await projectChoices() : [];
  res.status(status);
  return render(res, 'application', {
    title: `${app.teamName}: application`,
    app: {
      ...app,
      submittedText: fmt.dateTime(app.submittedAt),
      decidedText: fmt.dateTime(app.decidedAt),
      reviews: app.reviews.map((r) => ({ ...r, submittedText: fmt.dateTime(r.submittedAt) })),
      milestones: app.milestones.map((m) => ({
        ...m,
        approvedText: fmt.dateTime(m.approvedAt),
        report: m.report ? { ...m.report, submittedText: fmt.dateTime(m.report.submittedAt), reviewedText: fmt.dateTime(m.report.reviewedAt) } : null,
      })),
    },
    recommendations: RECOMMENDATIONS.map((key) => ({ key, label: RECOMMENDATION_LABELS[key] })),
    projects,
    reportDueDays: REPORT_DUE_DAYS,
    canScore: can(user, 'board.score'),
    canManage: manage,
    canCreateProject: manage && can(user, 'projects.edit'),
    canSeeCrm: can(user, 'crm.view'),
    problem: problem ?? { form: null, errors: {}, values: {} },
  });
}

router.get('/board/applications/:id', canView, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  return renderApplication(req, res, req.params.id);
});

/**
 * One POST on the application page: run it, flash its message and return to the part
 * of the page that changed, or redraw the page with the form's problem.
 */
function applicationAction(form, action, { anchor } = {}) {
  return async (req, res, next) => {
    if (!isId(req.params.id) || (req.params.mid !== undefined && !isId(req.params.mid)) || (req.params.rid !== undefined && !isId(req.params.rid))) return next();
    const formName = typeof form === 'function' ? form(req) : form;
    try {
      const message = await action(req);
      if (message) flash(req, 'success', message);
      // A form from the Applications panel goes back to the list it came from.
      const back = returnToOf(req);
      if (back) return res.redirect(303, `${back}#application`);
      const hash = typeof anchor === 'function' ? anchor(req) : anchor;
      return res.redirect(303, `/admin/board/applications/${req.params.id}${hash ? `#${hash}` : ''}`);
    } catch (err) {
      const errors = formErrors(err);
      if (!errors) throw err;
      return renderApplication(req, res, req.params.id, { form: formName, errors, values: req.body ?? {} }, err instanceof HttpError ? err.status : 422);
    }
  };
}

router.post(
  '/board/applications/:id/review',
  canScore,
  applicationAction(
    'review',
    async (req) => {
      // Two buttons, one form: "Submit review" sends intent=submit, "Save as a draft" intent=draft.
      const out = await saveReview(req.params.id, { ...req.body, submit: req.body?.intent === 'submit' }, { req });
      return out.submitted ? 'Review submitted. It now counts toward the weighted score.' : 'Draft saved. Submit it when you are ready; until then it does not count.';
    },
    { anchor: 'your-review' },
  ),
);

router.post(
  '/board/applications/:id/conflict',
  canScore,
  applicationAction(
    'conflict',
    async (req) => {
      const out = await setConflictOfInterest(req.params.id, req.body, { req });
      if (!out.changed) return 'Nothing changed.';
      if (req.body?.conflict) {
        return out.scoresRemoved
          ? `Conflict of interest recorded. Your ${plural(out.scoresRemoved, 'score')} for this application ${out.scoresRemoved === 1 ? 'was' : 'were'} removed.`
          : 'Conflict of interest recorded. You won’t be asked to score this application.';
      }
      return 'Conflict of interest withdrawn. You can score this application now.';
    },
    { anchor: 'your-review' },
  ),
);

router.post(
  '/board/applications/:id/decision',
  canManage,
  applicationAction(
    'decision',
    async (req) => {
      const out = await decideApplication(req.params.id, req.body, { req });
      return `${out.status === 'approved' ? 'Application approved. Add its milestones below.' : 'Application declined.'} ${emailSentence(out.email)}`;
    },
    { anchor: 'decision' },
  ),
);

router.post(
  '/board/applications/:id/publish',
  canManage,
  applicationAction(
    'publish',
    async (req) => {
      const out = await setPublished(req.params.id, req.body, { req });
      if (!out.changed) return 'Nothing changed.';
      return out.published ? 'This team now shows among the funded teams on the public site.' : 'This team no longer shows on the public site.';
    },
    { anchor: 'public-site' },
  ),
);

router.post(
  '/board/applications/:id/project',
  canManage,
  applicationAction(
    'project',
    async (req) => {
      const out = await linkProject(req.params.id, req.body, { req });
      if (!out.changed) return 'Nothing changed.';
      return req.body?.projectId ? 'Project linked. Its check-ins now track this team’s work.' : 'The link to the project was removed.';
    },
    { anchor: 'project' },
  ),
);

router.post(
  '/board/applications/:id/complete',
  canManage,
  applicationAction(
    'complete',
    async (req) => {
      await completeApplication(req.params.id, { req });
      return 'Marked as completed.';
    },
    { anchor: 'decision' },
  ),
);

// --- A new project for the team (§9.10 "or create one")

async function renderNewProject(req, res, app, values, errors = {}, status = 200) {
  const lists = await referenceLists();
  res.status(status);
  return render(res, 'new-project', {
    title: `A project for ${app.teamName}`,
    app,
    values,
    errors,
    types: lists.types,
    provinces: lists.provinces,
  });
}

const projectStarter = (app) => ({
  name: `${app.teamName}: ${app.problem.title}`.slice(0, 120),
  projectTypeId: '',
  provinceId: '',
  areaLabel: '',
  // A submission has no proposed dates: staff fill them in.
  startDate: app.proposedStart ?? '',
  endDate: app.proposedEnd ?? '',
});

const canCreateProject = [canManage, requireCan('projects.edit')];

router.get('/board/applications/:id/new-project', canCreateProject, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const app = await getApplication(req.params.id, { user: req.user });
  if (!app.funded) throw new HttpError(409, 'not_funded', 'Only an approved team can be linked to a project.');
  if (app.projectId) return res.redirect(303, `/admin/board/applications/${app.id}#project`);
  return renderNewProject(req, res, app, projectStarter(app));
});

router.post('/board/applications/:id/new-project', canCreateProject, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  try {
    await createProjectForApplication(req.params.id, req.body, { req });
    flash(req, 'success', 'Project added and linked to this team. Set up its check-ins and field team on its page in Projects.');
    return res.redirect(303, `/admin/board/applications/${req.params.id}#project`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    const app = await getApplication(req.params.id, { user: req.user });
    return renderNewProject(req, res, app, req.body ?? {}, errors, err instanceof HttpError ? err.status : 422);
  }
});

// --- Milestones

router.post(
  '/board/applications/:id/milestones',
  canManage,
  applicationAction(
    'milestone-new',
    async (req) => {
      const out = await addMilestone(req.params.id, req.body, { req });
      return out.reportDue
        ? `Milestone added. It is due within ${REPORT_DUE_DAYS} days, so the team was asked for its progress report now.`
        : 'Milestone added.';
    },
    { anchor: 'milestones' },
  ),
);

async function renderMilestone(req, res, milestone, values, errors = {}, status = 200) {
  res.status(status);
  const app = await getApplication(milestone.applicationId, { user: req.user });
  return render(res, 'milestone', {
    title: `Change milestone ${milestone.seq}`,
    app,
    milestone,
    values,
    errors,
    reportDueDays: REPORT_DUE_DAYS,
  });
}

router.get('/board/applications/:id/milestones/:mid/edit', canManage, async (req, res, next) => {
  if (!isId(req.params.id) || !isId(req.params.mid)) return next();
  const m = await getMilestone(req.params.id, req.params.mid);
  if (!m.editable) {
    flash(req, 'error', 'The team has already reported on this milestone, so its details can’t change.');
    return res.redirect(303, `/admin/board/applications/${req.params.id}#milestone-${m.id}`);
  }
  return renderMilestone(req, res, m, { title: m.title, description: m.description ?? '', dueOn: m.dueOn, amountUsd: String(Number(m.amountUsd)) });
});

router.post('/board/applications/:id/milestones/:mid', canManage, async (req, res, next) => {
  if (!isId(req.params.id) || !isId(req.params.mid)) return next();
  const m = await getMilestone(req.params.id, req.params.mid);
  try {
    const out = await updateMilestone(m.id, req.body, { req });
    flash(req, 'success', out.changed ? 'Milestone saved.' : 'Nothing changed.');
    return res.redirect(303, `/admin/board/applications/${req.params.id}#milestone-${m.id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderMilestone(req, res, m, req.body ?? {}, errors, err instanceof HttpError ? err.status : 422);
  }
});

router.get('/board/applications/:id/milestones/:mid/cancel', canManage, async (req, res, next) => {
  if (!isId(req.params.id) || !isId(req.params.mid)) return next();
  const m = await getMilestone(req.params.id, req.params.mid);
  const back = `/admin/board/applications/${req.params.id}#milestone-${m.id}`;
  if (!m.open) {
    return render(res, 'confirm', {
      title: 'This milestone can’t be cancelled',
      heading: `“${m.title}” can’t be cancelled`,
      lines: [m.status === 'cancelled' ? 'It is already cancelled.' : 'Its funds were released, so it stays as a record of that payment.'],
      action: null,
      cancelHref: back,
      cancelLabel: 'Back to the application',
    });
  }
  return render(res, 'confirm', {
    title: 'Cancel a milestone',
    heading: `Cancel “${m.title}”?`,
    lines: ['The team will no longer be asked for a progress report on it, and its amount stops counting toward the money committed. This can’t be undone; add a new milestone if the plan changes again.'],
    action: `/admin/board/applications/${req.params.id}/milestones/${m.id}/cancel`,
    button: 'Cancel the milestone',
    cancelLabel: 'Keep it',
    reasonField: true,
    cancelHref: back,
  });
});

router.post(
  '/board/applications/:id/milestones/:mid/cancel',
  canManage,
  applicationAction(
    (req) => `milestone-${req.params.mid}`,
    async (req) => {
      const m = await getMilestone(req.params.id, req.params.mid);
      await cancelMilestone(m.id, req.body, { req });
      return 'Milestone cancelled.';
    },
    { anchor: 'milestones' },
  ),
);

router.post(
  '/board/applications/:id/milestones/:mid/release',
  canManage,
  applicationAction(
    (req) => `release-${req.params.mid}`,
    async (req) => {
      const m = await getMilestone(req.params.id, req.params.mid);
      await releaseFunds(m.id, req.body, { req });
      return 'Release recorded. No money moves in this system: this is the record of a payment made elsewhere.';
    },
    { anchor: (req) => `milestone-${req.params.mid}` },
  ),
);

// --- Progress reports

router.post(
  '/board/applications/:id/reports/:rid/review',
  canManage,
  applicationAction(
    (req) => `report-${req.params.rid}`,
    async (req) => {
      if (String(await reportApplicationId(req.params.rid)) !== String(req.params.id)) {
        throw new HttpError(404, 'not_found', 'That progress report was not found.');
      }
      const out = await reviewProgressReport(req.params.rid, req.body, { req });
      const what = out.decision === 'accept' ? 'Report accepted and the milestone approved. Record the release of its funds when they are paid.' : 'Changes requested. The milestone is back to “Report due”.';
      return `${what} ${emailSentence(out.email)}`;
    },
    { anchor: (req) => `report-${req.params.rid}` },
  ),
);

export default router;
