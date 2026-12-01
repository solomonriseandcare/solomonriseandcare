// Each open problem on the University project board has its own page with the team's
// form (§9.10, team request 2026-12-01):
//
//   GET  /get-involved/universities/problems/:slug   the problem and its form
//   POST /get-involved/universities/problems/:slug   multipart (an optional PDF):
//        multer → rate limits → spam rules → validation → services/board.js
//
// A problem with funding takes an application for funding (proposal, amount, team
// size, dates); one without takes a submission of finished work (what the team made,
// a link and an optional PDF). Like the inquiry form, it works without JavaScript and
// follows post/redirect/get: answers that need fixing are kept in the session for the
// page's next render, and a sent form redirects with the CMS thank-you as a flash.
//
// The CSRF token travels in the form's action address, because multer reads the body
// after the app-wide check (middleware/csrf.js). Spam never shows as an error: the
// visitor sees the same thank-you and nothing is stored.

import { Router } from 'express';
import multer from 'multer';
import { forms } from '../../middleware/rateLimits.js';
import { HttpError } from '../../middleware/errors.js';
import { RESPONSE_FIELDS, RESPONSE_LIMITS, checkTeamFile, getPublicProblem, receiveResponse, responseSchema } from '../../services/board.js';
import { LIMITS } from '../../services/media.js';
import { SPAM_RULES, checkRenderTime, signRenderTime, spamCheck } from '../../services/spam.js';
import { COUNTRIES, US_STATES, US_COUNTRY_CODE } from '../../data/countries.js';

const router = Router();

const PATH = '/get-involved/universities/problems/:slug';
const STICKY_MS = 30 * 60 * 1000;
const pathOf = (slug) => `/get-involved/universities/problems/${slug}`;

// One optional PDF. A file over the limit stops the upload at once (LIMIT_FILE_SIZE)
// rather than buffering it; the handler turns that into the form's "file" message.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: LIMITS.pdf, files: 1, fields: 40, fieldSize: 16 * 1024 },
}).single('file');

function readUpload(req, res, next) {
  upload(req, res, (err) => {
    if (!err) return next();
    if (err.name === 'MulterError') {
      req.uploadError = err.code === 'LIMIT_FILE_SIZE' ? 'file' : 'upload';
      return next();
    }
    return next(err);
  });
}

/** What to put back in the form after a failed check: the team's own answers, trimmed to size. */
function stickyValues(body = {}) {
  const one = (v, max) => (typeof v === 'string' ? v.slice(0, max + 1) : '');
  return {
    team_name: one(body.team_name, RESPONSE_LIMITS.team),
    university: one(body.university, RESPONSE_LIMITS.university),
    program: one(body.program, RESPONSE_LIMITS.program),
    advisor: one(body.advisor, RESPONSE_LIMITS.advisor),
    team_size: one(body.team_size, 3),
    name: one(body.name, RESPONSE_LIMITS.name),
    email: one(body.email, RESPONSE_LIMITS.email),
    country: one(body.country, 2),
    state: one(body.state, 2),
    proposal: one(body.proposal, RESPONSE_LIMITS.text),
    work_link: one(body.work_link, RESPONSE_LIMITS.link),
    amount: one(body.amount, 20),
    start: one(body.start, 10),
    end: one(body.end, 10),
    consent: body.consent === '1',
  };
}

/** One message per field: the first problem found, in the form's order. */
function errorsFrom(error) {
  const out = {};
  for (const issue of error.issues) {
    const field = issue.path[0];
    if (RESPONSE_FIELDS.includes(field)) out[field] ??= field;
  }
  return Object.fromEntries(RESPONSE_FIELDS.filter((f) => out[f]).map((f) => [f, out[f]]));
}

const saveSession = (req) => new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));

router.get(PATH, async (req, res) => {
  const problem = await getPublicProblem(req.params.slug);
  if (!problem) throw new HttpError(404, 'not_found');
  let sticky = null;
  const kept = req.session?.problemForm;
  if (kept) {
    if (kept.path === req.path && Date.now() - kept.at < STICKY_MS) sticky = kept;
    if (kept.path === req.path || Date.now() - kept.at >= STICKY_MS) delete req.session.problemForm;
  }
  const { cms } = res.locals;
  return res.renderPage('public/problem', {
    title: problem.title,
    description: cms.value('universities.problem.meta_description', { vars: { name: problem.title } }),
    problem,
    form: {
      action: `${req.path}?_csrf=${encodeURIComponent(String(res.locals.csrfToken))}`,
      values: sticky?.values ?? {},
      errors: sticky?.errors ?? {},
      stamp: sticky?.stamp ?? signRenderTime(),
      honeypotField: SPAM_RULES.honeypotField,
      timestampField: SPAM_RULES.timestampField,
      countries: COUNTRIES,
      states: US_STATES,
      usCode: US_COUNTRY_CODE,
      limits: RESPONSE_LIMITS,
      fileMb: Math.round(LIMITS.pdf / (1024 * 1024)),
    },
  });
});

router.post(PATH, readUpload, forms, async (req, res) => {
  const problem = await getPublicProblem(req.params.slug);
  // Closed or unpublished while the page was open: back to the board, which says
  // what is open now.
  if (!problem) return res.redirect(303, '/get-involved/universities#open-problems');
  const body = req.body ?? {};
  const back = pathOf(problem.slug);
  const { cms } = res.locals;

  const sendBack = async (errors) => {
    const submittedStamp = body[SPAM_RULES.timestampField];
    const stampCheck = checkRenderTime(submittedStamp);
    const stamp = stampCheck === null || stampCheck === 'too_fast' ? submittedStamp : undefined;
    req.session.problemForm = { path: back, values: stickyValues(body), errors, stamp, at: Date.now() };
    await saveSession(req);
    return res.redirect(303, `${back}#team-form-errors`);
  };

  const spam = spamCheck({ honeypot: body[SPAM_RULES.honeypotField], timestamp: body[SPAM_RULES.timestampField], name: body.name });
  // A team that left the page open for over a day gets its answers back to send again,
  // with a fresh time stamp, rather than losing them.
  if (spam === 'expired') return sendBack({ expired: 'expired' });
  if (spam) {
    req.log?.info({ reason: spam, problemId: problem.id }, 'board: answer dropped as spam');
    req.session.flash = { type: 'success', key: 'universities.respond.success', message: cms.value('universities.respond.success') };
    return res.redirect(303, back);
  }

  const parsed = responseSchema(problem.kind).safeParse(body);
  const errors = parsed.success ? {} : errorsFrom(parsed.error);
  // Only a submission takes a PDF; an application's file is ignored.
  const file = problem.kind === 'submission' ? req.file?.buffer ?? null : null;
  let fileInfo = null;
  if (req.uploadError && problem.kind === 'submission') errors.file = 'file';
  else if (file) {
    try {
      fileInfo = checkTeamFile(file);
    } catch {
      errors.file = 'file';
    }
  }
  if (Object.keys(errors).length) return sendBack(Object.fromEntries(RESPONSE_FIELDS.filter((f) => errors[f]).map((f) => [f, errors[f]])));

  await receiveResponse(problem, parsed.data, { file, fileInfo });
  req.session.flash = { type: 'success', key: 'universities.respond.success', message: cms.value('universities.respond.success') };
  return res.redirect(303, back);
});

export default router;
