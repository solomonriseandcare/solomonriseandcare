// Admin → University board (§9.10, team request 2026-12-01): post open problems for
// university teams and read what the teams send back.
//
//   GET  /admin/board                          every problem, drafts first
//   GET  /admin/board/problems/new             the form for a new problem (board.manage)
//   POST /admin/board/problems                 save it as a draft, or save and publish
//   GET  /admin/board/problems/:id             a problem: its state, its form, its answers
//   POST /admin/board/problems/:id             save changes (board.manage)
//   POST /admin/board/problems/:id/state       publish, close or take back to a draft
//   POST /admin/board/problems/:id/delete      delete one nobody has answered
//   GET  /admin/board/responses/:id            one team's application or submission
//   POST /admin/board/responses/:id            move it to another status (board.score)
//
// Who: admins and editors may look (board.view) and move answers along (board.score);
// only admins post, change, publish and delete problems (board.manage, §4). Every
// screen is a plain form, so nothing here needs script. Each change is audited in
// services/board.js.

import { Router } from 'express';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import {
  KIND_LABELS,
  RESPONSE_STATUSES,
  RESPONSE_STATUS_LABELS,
  createProblem,
  deleteProblem,
  getProblem,
  getResponse,
  listProblems,
  listResponses,
  problemErrors,
  setProblemState,
  updateProblem,
  updateResponse,
  usdText,
} from '../../services/board.js';
import { formatDay } from '../../services/checkins.js';
import { getSetting } from '../../services/settings.js';
import db from '../../db.js';
import { fileSize } from './media.js';

const router = Router();
const canView = requireCan('board.view');
const canManage = requireCan('board.manage');
const canScore = requireCan('board.score');

const BASE = '/admin/board';
const TIP = 'Problems for university teams to solve, and the applications and submissions they send.';

function render(res, view, locals) {
  return res.renderPage(`admin/board/${view}`, { tip: TIP, ...locals }, { layout: 'admin' });
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

async function formatter() {
  const timeZone = await getSetting('staff_time_zone');
  const fmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone });
  return (d) => (d ? fmt.format(new Date(d)) : '');
}

const pillarsList = () => db('pillars').orderBy(['sort_order', 'id']).select('id', 'name');

/** The problem form's fields from the body. */
function formInput(body = {}) {
  return {
    title: body.title,
    summary: body.summary,
    deliverable: body.deliverable,
    pillarId: body.pillarId,
    skillsWanted: body.skillsWanted,
    fundingUsd: body.fundingUsd,
    closesOn: body.closesOn,
  };
}

/** The form's values for a saved problem. */
function valuesOf(p) {
  return {
    title: p.title,
    summary: p.summary,
    deliverable: p.deliverable,
    pillarId: String(p.pillarId),
    skillsWanted: p.skillsWanted ?? '',
    fundingUsd: p.fundingUsd == null ? '' : String(p.fundingUsd),
    closesOn: p.closesOn ?? '',
  };
}

// ---------------------------------------------------------------------------------
// The list

router.get('/board', canView, async (req, res) => {
  const problems = await listProblems();
  return render(res, 'index', {
    title: 'University board',
    problems,
    canManage: can(req.user, 'board.manage'),
  });
});

// ---------------------------------------------------------------------------------
// Post a problem

router.get('/board/problems/new', canManage, async (req, res) =>
  render(res, 'form', { title: 'Post an open problem', problem: null, values: {}, errors: {}, pillars: await pillarsList() }),
);

router.post('/board/problems', canManage, async (req, res) => {
  const body = req.body ?? {};
  try {
    const problem = await createProblem(formInput(body), { req });
    if (body.publish === '1') {
      try {
        await setProblemState(problem.id, 'publish', { req });
        flash(req, 'success', 'Posted and published. It is on the University project board now.');
      } catch (err) {
        flash(req, 'error', `Saved as a draft, but not published: ${err.message}`);
      }
    } else {
      flash(req, 'success', 'Saved as a draft. Publish it when it is ready.');
    }
    return res.redirect(303, `${BASE}/problems/${problem.id}`);
  } catch (err) {
    const errors = problemErrors(err);
    if (!errors) throw err;
    res.status(422);
    return render(res, 'form', { title: 'Post an open problem', problem: null, values: formInput(body), errors, pillars: await pillarsList() });
  }
});

// ---------------------------------------------------------------------------------
// One problem

async function problemPage(req, res, { values, errors = {} } = {}) {
  const problem = await getProblem(req.params.id);
  const [responses, fmt, pillars] = await Promise.all([listResponses(problem.id), formatter(), pillarsList()]);
  return render(res, 'problem', {
    title: problem.title,
    problem: { ...problem, publishedText: fmt(problem.publishedAt) },
    responses: responses.map((r) => ({ ...r, submittedText: fmt(r.submittedAt), amountText: usdText(r.amountUsd) })),
    values: values ?? valuesOf(problem),
    errors,
    pillars,
    canManage: can(req.user, 'board.manage'),
    publicHref: `/get-involved/universities/problems/${problem.slug}`,
  });
}

router.get('/board/problems/:id', canView, (req, res) => problemPage(req, res));

router.post('/board/problems/:id', canManage, async (req, res) => {
  try {
    await updateProblem(req.params.id, formInput(req.body), { req });
    flash(req, 'success', 'Saved.');
    return res.redirect(303, `${BASE}/problems/${req.params.id}`);
  } catch (err) {
    const errors = problemErrors(err);
    if (!errors) throw err;
    res.status(422);
    return problemPage(req, res, { values: formInput(req.body), errors });
  }
});

const STATE_MESSAGES = {
  publish: 'Published. It is on the University project board now.',
  close: 'Closed. It is off the website; the teams’ answers are kept here.',
  unpublish: 'Taken back to a draft. It is off the website until you publish it again.',
};

router.post('/board/problems/:id/state', canManage, async (req, res) => {
  const action = String(req.body?.action ?? '');
  try {
    await setProblemState(req.params.id, action, { req });
    flash(req, 'success', STATE_MESSAGES[action]);
  } catch (err) {
    if (!(err?.status >= 400 && err.status < 500) || err.status === 404) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, `${BASE}/problems/${req.params.id}`);
});

router.post('/board/problems/:id/delete', canManage, async (req, res) => {
  try {
    await deleteProblem(req.params.id, { req });
    flash(req, 'success', 'Deleted.');
    return res.redirect(303, BASE);
  } catch (err) {
    if (err?.status !== 409) throw err;
    flash(req, 'error', err.message);
    return res.redirect(303, `${BASE}/problems/${req.params.id}`);
  }
});

// ---------------------------------------------------------------------------------
// One team's answer

router.get('/board/responses/:id', canView, async (req, res) => {
  const [response, fmt] = await Promise.all([getResponse(req.params.id), formatter()]);
  return render(res, 'response', {
    title: `${response.teamName}: ${response.problemTitle}`,
    response: {
      ...response,
      submittedText: fmt(response.submittedAt),
      decidedText: fmt(response.decidedAt),
      amountText: usdText(response.amountUsd),
      startText: response.start ? formatDay(response.start) : null,
      endText: response.end ? formatDay(response.end) : null,
      files: response.files.map((f) => ({ ...f, sizeText: fileSize(f.byteSize), href: `/media/${f.id}` })),
    },
    statuses: RESPONSE_STATUSES.map((key) => ({ key, label: RESPONSE_STATUS_LABELS[key] })),
    kindLabels: KIND_LABELS,
    canScore: can(req.user, 'board.score'),
  });
});

router.post('/board/responses/:id', canScore, async (req, res) => {
  try {
    await updateResponse(req.params.id, { status: req.body?.status, note: req.body?.note }, { req });
    flash(req, 'success', 'Saved.');
  } catch (err) {
    if (err?.name !== 'ZodError') throw err;
    flash(req, 'error', err.issues?.[0]?.message ?? 'Check the form and try again.');
  }
  return res.redirect(303, `${BASE}/responses/${req.params.id}`);
});

export default router;
