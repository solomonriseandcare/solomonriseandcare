// Admin → University board (§9.10): open problems with their scoring rubrics and, on
// each problem's page, its applications; one application's page (proposal, files,
// reviews and the weighted score, your own review, the decision, milestones and
// progress reports, the linked project and the public-site toggle), and the
// confirmation pages.
//
// Final polish R28 (call 14): the Applications list (/admin/board, its chips, filters
// and side panel) is gone; its old addresses redirect (src/admin/redirects/board.js).
// R29 (call 15): Open problems gets an Edit button, Select more (Close, Archive; Unarchive
// in the Archived view, ?show=archived), and Archive only on the edit form.
//
// Who may do what is §4 as narrowed by final polish D4 (R23): only admins open the board,
// score, change problems, decide, and handle milestones, progress reports and released
// funds (board.view, board.score, board.manage are admins' alone; a Website editor or a
// View only account gets 403). The screens still read the three capabilities separately,
// and every POST checks its capability again, as does the service behind it.
// The rules themselves (conflict of interest, scoring closes at the decision, the
// milestone order) live in services/board.js; this file is the screens.
//
// Every screen works without JavaScript: forms post here and redirect (303) with a
// flash, or come back with the problem next to the field and what was typed kept.
// Removing a criterion and cancelling a milestone have their own confirmation pages
// (§9.1 "every destructive action asks for confirmation").

// Mounted under /admin by app.js, which loads every router in src/routes/admin (so every
// path below starts /admin/board), behind the staff sign-in, the admin-site role check
// and the CSRF check app.js puts in front of them. Each handler is async: Express 5 sends a
// thrown error (an HttpError from a service, a 404) to the error page, so only form
// problems are caught here.
//
// Tables: none directly. Everything goes through services/board.js (and
// services/projects.js for "Or create one"), which reads and writes the board tables and
// the audit log.
import { Router } from 'express';
import { ZodError } from 'zod';
import config from '../../config.js';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { can } from '../../middleware/roles.js';
import { getSetting } from '../../services/settings.js';
import { referenceLists } from '../../services/projects.js';
import {
  NEW_PROBLEM_STATUSES,
  PROBLEM_STATUSES,
  PROBLEM_STATUS_LABELS,
  RECOMMENDATIONS,
  RECOMMENDATION_LABELS,
  REPORT_DUE_DAYS,
  addCriterion,
  addMilestone,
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
  listPillars,
  listProblemApplications,
  listProblems,
  moveCriterion,
  NO_TEAM_ADDRESS,
  projectChoices,
  releaseFunds,
  removeCriterion,
  reportApplicationId,
  reviewProgressReport,
  saveReview,
  setConflictOfInterest,
  setProblemStatus,
  setPublished,
  unarchiveProblem,
  unarchiveStatuses,
  updateCriterion,
  updateMilestone,
  updateProblem,
} from '../../services/board.js';
import { dateTimeFormat } from '../../admin/format.js';
import { bulkBarLocals, bulkList, bulkRequest, bulkSummary, finishBulk, freshCodeOk, needsFreshCode, runBulk, safeBulkBack } from '../../admin/bulk.js';

// The three gates (middleware/auth.js requireCan): 403 for anyone without the capability.
// All three are admins' alone today (D4), but each route asks for the one it needs.
const router = Router();
const canView = requireCan('board.view');
const canScore = requireCan('board.score');
const canManage = requireCan('board.manage');

// ---------------------------------------------------------------------------------
// Helpers

/**
 * Render a view from src/views/admin/board inside the admin layout (sidebar, header,
 * flash). renderPage adds the shared locals (csrfToken, asset(), the CMS helpers).
 */
function render(res, view, locals) {
  return res.renderPage(`admin/board/${view}`, locals, { layout: 'admin' });
}

/**
 * A one-time message shown at the top of the next page (the session's flash), after a
 * 303 redirect: success, info or error.
 */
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
  const dateTimeFmt = dateTimeFormat(timeZone);
  const dayFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
  return {
    date: (d) => (d ? dateFmt.format(new Date(d)) : ''),
    dateTime: (d) => (d ? dateTimeFmt.format(new Date(d)) : ''),
    // 'YYYY-MM-DD' calendar days are not instants: format them as they are.
    day: (iso) => (iso ? dayFmt.format(new Date(`${iso}T00:00:00Z`)) : ''),
  };
}

// "1 score", "3 scores".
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
// Open problems and their rubrics

// The badge colour for each application status in a problem's list, and the words for
// "your review" in its Status column.
const APPLICATION_TONE = { submitted: 'badge--new', under_review: 'badge--waiting', approved: 'badge--ok', completed: 'badge--ok', declined: 'badge--off', withdrawn: 'badge--off' };
const MY_REVIEW_TEXT = { none: 'Not started', draft: 'Draft saved', submitted: 'Submitted', conflict: 'Conflict of interest' };

/** The row's and the bar's Unarchive post this instead of a status (unarchiveProblem picks one). */
const UNARCHIVE = 'unarchive';

/**
 * Which status buttons a problem's row offers (brief §2.7 "draft, publish, close"; final
 * polish R29, call 15): draft → Publish; open → Close; closed → Reopen or Archive;
 * archived (in the Archived view) → Unarchive, which brings it back closed, or a draft
 * when it was not on the website when it was archived (services/board.js
 * unarchiveProblem), and its confirm says which.
 *
 * A closed problem's page is public (portal.js getPublicProblem) and an archived one's is
 * not; funded teams shown on the website keep naming their problem (portal.js
 * listFundedTeams), so Archive's confirm says so.
 */
const PROBLEM_MOVES = {
  draft: [{ status: 'open', label: 'Publish', confirm: 'Publish this problem? It shows on Get involved → Universities until its closing day.' }],
  open: [{ status: 'closed', label: 'Close', confirm: 'Close this problem? Teams can no longer apply to it.' }],
  closed: [
    { status: 'open', label: 'Reopen', confirm: 'Reopen this problem for applications?' },
    {
      status: 'archived',
      label: 'Archive',
      confirm: 'Archive this problem? Its page leaves the website, and it moves from this list to Archived, where you can unarchive it. Funded teams shown on the website still name it.',
    },
  ],
};
const UNARCHIVE_MOVES = {
  closed: { status: UNARCHIVE, label: 'Unarchive', confirm: 'Unarchive this problem? It comes back to the list as closed, and its page shows on the website.' },
  draft: { status: UNARCHIVE, label: 'Unarchive', confirm: 'Unarchive this problem? It was not on the website when it was archived, so it comes back as a draft and stays off the website.' },
};

/**
 * Select more on Open problems (D1, R29): each action, the status it sets, and why an item
 * in any other status is skipped. It takes what the row offers and no more: Close only
 * an open problem, Archive only a closed one (closing or archiving a draft here would
 * let Unarchive or a closed page put it on the website without Publish's checks; a draft
 * is archived from its own page), and Unarchive an archived one, through
 * unarchiveProblem.
 */
const BULK_PROBLEM_MOVES = {
  close: { status: 'closed', skip: { draft: 'still a draft', closed: 'already closed', archived: 'archived (unarchive it first)' } },
  archive: { status: 'archived', skip: { draft: 'still a draft (archive it from its page)', open: 'still open (close it first)', archived: 'already archived' } },
  unarchive: { status: UNARCHIVE, skip: { draft: 'not archived', open: 'not archived', closed: 'not archived' } },
};

/** The flash's words for problems Unarchive brought back as drafts (n of them; 0 for a row's one). */
function unarchivedAsDrafts(n = 0) {
  if (!n) return 'Problem is unarchived as a draft: it was not on the website when it was archived, so it stays off the website.';
  return n === 1
    ? '1 came back as a draft: it was not on the website when it was archived, so it stays off the website.'
    : `${n} came back as drafts: they were not on the website when they were archived, so they stay off the website.`;
}

/** The Open problems list's two views: ?show=archived, or everything else. */
const archivedView = (req) => req.query?.show === 'archived';
const problemsHref = (archived) => (archived ? '/admin/board/problems?show=archived' : '/admin/board/problems');

// GET /admin/board/problems (board.view): the board's home. Lists the problems in use, or
// the Archived ones with ?show=archived, with the waiting line (applications and
// progress reports waiting for this person) and the money totals. Four reads at once;
// for admins in the Archived view, a fifth says what each Unarchive brings back.
router.get('/board/problems', canView, async (req, res) => {
  const archived = archivedView(req);
  const [all, fmt, waiting, totals] = await Promise.all([listProblems(), formatter(), waitingCounts(req.user), boardTotals()]);
  const manage = can(req.user, 'board.manage');
  const archivedCount = all.filter((p) => p.status === 'archived').length;
  const shown = all.filter((p) => (p.status === 'archived') === archived);
  const comesBackAs = archived && manage ? await unarchiveStatuses(shown.map((p) => p.id)) : new Map();
  const movesFor = (p) => {
    if (!manage) return [];
    if (p.status === 'archived') return [UNARCHIVE_MOVES[comesBackAs.get(p.id)] ?? UNARCHIVE_MOVES.closed];
    return PROBLEM_MOVES[p.status] ?? [];
  };
  return render(res, 'problems', {
    title: archived ? 'University board: archived problems' : 'University board: open problems',
    archived,
    views: [
      { key: 'current', label: 'Problems', count: all.length - archivedCount, href: problemsHref(false), current: !archived },
      { key: 'archived', label: 'Archived', count: archivedCount, href: problemsHref(true), current: archived },
    ],
    back: problemsHref(archived),
    problems: shown.map((p) => ({ ...p, closesText: fmt.day(p.closesOn), moves: movesFor(p) })),
    waiting,
    totals,
    canManage: manage,
    bulk: bulkBarLocals(req, 'problems', { post: '/admin/board/problems/bulk', actions: archived ? ['unarchive'] : ['close', 'archive'] }),
  });
});

// Select more (D1): one item at a time through setProblemStatus (Unarchive through
// unarchiveProblem), each audited board.problem_update like a row's own button. No action
// here needs a fresh sign-in code; freshCodeOk is asked anyway, so a later change to
// bulk.js applies here too.
// The capability first (as /projects/bulk at integration): a Website editor gets 403
// before the form is read, never a 422 about it (editor-guards.test.js).
router.post('/board/problems/bulk', canView, bulkRequest('problems'), async (req, res) => {
  const { ids, action, policy } = req.bulk;
  if (!freshCodeOk(req, res, { needed: needsFreshCode(policy, { count: ids.length }) })) return undefined;
  const move = BULK_PROBLEM_MOVES[action];
  const from = PROBLEM_STATUSES.filter((s) => s !== move.status && !move.skip[s]);
  let asDrafts = 0;
  const results = await runBulk(
    ids,
    async (id) => {
      try {
        if (move.status === UNARCHIVE) {
          const out = await unarchiveProblem(id, { req });
          if (out.status === 'draft') asDrafts += 1;
          return undefined;
        }
        const out = await setProblemStatus(id, move.status, { req, from });
        return out.changed ? undefined : { skipped: move.skip[move.status] ?? 'nothing to change' };
      } catch (err) {
        if (err instanceof HttpError && err.code === 'status_not_allowed') return { skipped: move.skip[err.details?.status] ?? 'not allowed' };
        throw err;
      }
    },
    { log: req.log },
  );
  if (!asDrafts) return finishBulk(req, res, results);
  const summary = bulkSummary(results, policy, req.bulk.params);
  flash(req, summary.type, `${summary.message} ${unarchivedAsDrafts(asDrafts)}`);
  return res.redirect(303, req.bulk.back);
});

// POST /admin/board/problems/:id/status (board.manage): a row's Publish, Close, Reopen,
// Archive or Unarchive button. Body: status (or 'unarchive') and back (the view to return
// to). Audited by the service. A refusal (no criterion, no dates, already decided) comes
// back as an error flash on the list; a 404 or a 500 goes to the error page.
router.post('/board/problems/:id/status', canManage, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  // Back to the view the button was pressed in (Open problems or Archived), never elsewhere.
  // Only the list's own addresses are accepted as `back`, so the field can't be used to
  // redirect somewhere else (open redirect).
  const back = safeBulkBack(req.body?.back, bulkList('problems'));
  try {
    if (req.body?.status === UNARCHIVE) {
      const out = await unarchiveProblem(req.params.id, { req });
      flash(req, 'success', out.status === 'draft' ? unarchivedAsDrafts() : 'Problem is unarchived: closed to new applications, with its page on the website.');
      return res.redirect(303, back);
    }
    const out = await setProblemStatus(req.params.id, req.body?.status, { req });
    const where = req.body.status === 'archived' ? ' It is under Archived now.' : '';
    flash(req, out.changed ? 'success' : 'info', out.changed ? `Problem is now ${PROBLEM_STATUS_LABELS[req.body.status].toLowerCase()}.${where}` : 'Nothing changed.');
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500 || err.status === 404) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, back);
});

/**
 * The problem page (or the new-problem form). An existing problem also lists its
 * applications (R28), and its form offers Archived; a new one does not (R29).
 */
async function renderProblemForm(req, res, { problem = null, values, errors = {}, criterionProblem = null }, status = 200) {
  const [pillars, fmt, applications] = await Promise.all([listPillars(), formatter(), problem ? listProblemApplications(problem.id, { user: req.user }) : []]);
  res.status(status);
  return render(res, 'problem', {
    title: problem ? problem.title : 'Add an open problem',
    problem: problem ? { ...problem, opensText: fmt.day(problem.opensOn), closesText: fmt.day(problem.closesOn) } : null,
    applications: applications.map((a) => ({
      ...a,
      submittedText: fmt.date(a.submittedAt),
      tone: APPLICATION_TONE[a.status] ?? '',
      myReviewText: a.undecided || a.myReview !== 'none' ? MY_REVIEW_TEXT[a.myReview] : null,
    })),
    values,
    errors,
    criterionProblem: criterionProblem ?? { form: null, errors: {}, values: {} },
    pillars,
    statuses: (problem ? PROBLEM_STATUSES : NEW_PROBLEM_STATUSES).map((key) => ({ key, label: PROBLEM_STATUS_LABELS[key] })),
    canManage: can(req.user, 'board.manage'),
    canScore: can(req.user, 'board.score'),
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

// GET /admin/board/problems/new (board.manage): the empty problem form, Draft ticked.
router.get('/board/problems/new', canManage, (req, res) => renderProblemForm(req, res, { values: { status: 'draft' } }));

// POST /admin/board/problems (board.manage): create a problem, then go to its page's
// scoring guide, since it needs a criterion before it can open. A refused form comes back
// with 422, the messages next to the boxes and what was typed kept.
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

// GET /admin/board/problems/:id (board.view): one problem with its applications, its
// form (admins) and its scoring guide. A non-numeric :id falls through to the next route
// (next()), so /board/problems/new is never read as an id.
router.get('/board/problems/:id', canView, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const problem = await getProblem(req.params.id);
  return renderProblemForm(req, res, { problem, values: problemValues(problem) });
});

// POST /admin/board/problems/:id (board.manage): save the problem form. A refusal keeps
// the typed values and answers with the service's status (409, 422) or 422.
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

// The rubric's four forms (board.manage), each through criterionAction: add a criterion,
// change one, move one up or down, and remove one (after its confirmation page).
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

// GET …/criteria/:cid/remove (board.manage): the confirmation page (§9.1). A criterion
// reviewers already scored can't be removed; the page then explains why and offers only
// Back.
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
  // The project list is only read when the Project form will be drawn (admins, funded team).
  const projects = manage && app.funded ? await projectChoices({ currentId: app.projectId }) : [];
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

// GET /admin/board/applications/:id (board.view): one application's page.
router.get('/board/applications/:id', canView, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  return renderApplication(req, res, req.params.id);
});

/**
 * One POST on the application page: run it, flash its message and return to the part
 * of the page that changed, or redraw the page with the form's problem (a 409, the
 * state having changed, with the reason in the page's error status line instead).
 */
function applicationAction(form, action, { anchor } = {}) {
  return async (req, res, next) => {
    if (!isId(req.params.id) || (req.params.mid !== undefined && !isId(req.params.mid)) || (req.params.rid !== undefined && !isId(req.params.rid))) return next();
    const formName = typeof form === 'function' ? form(req) : form;
    try {
      const message = await action(req);
      if (message) flash(req, 'success', message);
      const hash = typeof anchor === 'function' ? anchor(req) : anchor;
      return res.redirect(303, `/admin/board/applications/${req.params.id}${hash ? `#${hash}` : ''}`);
    } catch (err) {
      const errors = formErrors(err);
      if (!errors) throw err;
      // A 409 means the state changed under the form (another admin decided, released
      // the funds, reviewed the report): the page is redrawn as it is now, and that form
      // is usually no longer drawn, so its own notice would never show. The reason goes
      // in the page's error status line instead (an alert, announced), as an error
      // flash that renderPage shows on this response and clears (sweep F6). Nothing
      // typed is worth keeping after a state change.
      if (err instanceof HttpError && err.status === 409) {
        flash(req, 'error', err.message);
        return renderApplication(req, res, req.params.id, null, 409);
      }
      return renderApplication(req, res, req.params.id, { form: formName, errors, values: req.body ?? {} }, err instanceof HttpError ? err.status : 422);
    }
  };
}

// The application page's forms. Each names its form (so a refusal redraws that form's
// messages) and the part of the page to return to.
// POST …/review (board.score): save or submit this person's review.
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

// POST …/conflict (board.score): tick or untick the conflict-of-interest box. An unticked
// checkbox sends nothing, so a missing `conflict` means "withdraw".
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

// POST …/decision (board.manage): Approve or Decline, once; the team is emailed. The flash
// says what happened to the email (emailSentence).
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

// POST …/publish (board.manage): show or hide the team among the funded teams on the
// public Universities page.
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

// POST …/project (board.manage): link the funded team to a live project, or remove the
// link with an empty choice.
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

// POST …/complete (board.manage): approved → completed, once no milestone is open.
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

/**
 * The "new project for this team" form, with the project types and provinces to choose
 * from (projects.referenceLists).
 */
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

// What the new-project form starts with: a name made from the team and the problem, and
// the team's proposed dates.
const projectStarter = (app) => ({
  name: `${app.teamName}: ${app.problem.title}`.slice(0, 120),
  projectTypeId: '',
  provinceId: '',
  areaLabel: '',
  // A submission has no proposed dates: staff fill them in.
  startDate: app.proposedStart ?? '',
  endDate: app.proposedEnd ?? '',
});

// Adding a project needs both capabilities: the board's own and the Projects one.
const canCreateProject = [canManage, requireCan('projects.edit')];

// GET …/new-project: the form. Only a funded team (409 otherwise); a team already linked
// goes back to its Project section instead.
router.get('/board/applications/:id/new-project', canCreateProject, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  const app = await getApplication(req.params.id, { user: req.user });
  if (!app.funded) throw new HttpError(409, 'not_funded', 'Only an approved team can be linked to a project.');
  if (app.projectId) return res.redirect(303, `/admin/board/applications/${app.id}#project`);
  return renderNewProject(req, res, app, projectStarter(app));
});

// POST …/new-project: create the project (projects.createProject: planned, unpublished,
// with its check-in plan) and link it. A refused form comes back with what was typed.
router.post('/board/applications/:id/new-project', canCreateProject, async (req, res, next) => {
  if (!isId(req.params.id)) return next();
  try {
    await createProjectForApplication(req.params.id, req.body, { req });
    flash(req, 'success', 'Project added and linked to this team. Set up its check-ins and field team on its page in Projects.');
    return res.redirect(303, `/admin/board/applications/${req.params.id}#project`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    // A 409 is a state change, not a typing problem: most often the second post of a
    // double click, which waited for the first and found the team already linked (sweep
    // F2). Back to the Project section, which shows the link, with the reason.
    if (err instanceof HttpError && err.status === 409) {
      flash(req, 'error', err.message);
      return res.redirect(303, `/admin/board/applications/${req.params.id}#project`);
    }
    const app = await getApplication(req.params.id, { user: req.user });
    return renderNewProject(req, res, app, req.body ?? {}, errors, err instanceof HttpError ? err.status : 422);
  }
});

// --- Milestones

// POST …/milestones (board.manage): add a milestone to an approved application. One due
// within 14 days is Report due at once and the team is emailed; the flash says so.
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

/**
 * The milestone's edit form, with the application for its header.
 */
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

// GET …/milestones/:mid/edit (board.manage): the edit form. getMilestone checks the
// milestone belongs to the application in the address (404 otherwise). One the team has
// already reported on goes back with an error flash.
router.get('/board/applications/:id/milestones/:mid/edit', canManage, async (req, res, next) => {
  if (!isId(req.params.id) || !isId(req.params.mid)) return next();
  const m = await getMilestone(req.params.id, req.params.mid);
  if (!m.editable) {
    flash(req, 'error', 'The team has already reported on this milestone, so its details can’t change.');
    return res.redirect(303, `/admin/board/applications/${req.params.id}#milestone-${m.id}`);
  }
  return renderMilestone(req, res, m, { title: m.title, description: m.description ?? '', dueOn: m.dueOn, amountUsd: String(Number(m.amountUsd)) });
});

// POST …/milestones/:mid (board.manage): save the edit form.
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

// GET …/milestones/:mid/cancel (board.manage): the confirmation page, with an optional
// reason that goes into the audit row. A final milestone gets an explanation instead.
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

// POST …/milestones/:mid/cancel (board.manage). getMilestone first, so the milestone must
// belong to the application in the address.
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

// POST …/milestones/:mid/release (board.manage): record the day and reference of a
// payment made outside the app (§2.4: no money moves here).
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

// POST …/reports/:rid/review (board.manage): Accept the progress report or Request
// changes; the team is emailed. The report must belong to the application in the address,
// or 404, so one team's page can't be used to review another team's report.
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
