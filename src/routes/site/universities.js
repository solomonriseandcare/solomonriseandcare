// The public University project board (§6.3, §9.10): the board page's data, the
// application form, and the applicant's private page. Business rules live in
// services/portal.js; this file turns form posts into service calls and answers.
//
//   GET  /get-involved/universities                     the page itself, with the open
//        problems and funded teams, is rendered by routes/public.js (LC-14: no
//        res.locals hand-off between routers)
//   GET  /get-involved/universities/apply/:slug         a problem and its application form
//   POST /get-involved/universities/apply/:slug         multipart: CSRF (token in the
//        action address, middleware/csrf.js) → problem still open → the forms rate
//        limit's per-IP half → multer → its per-email half (it needs the parsed body) →
//        validation → §15 spam rules → portal.submitApplication → 303 to the board with
//        the thank-you
//   GET  /get-involved/universities/my/:token           the applicant's private page
//   POST /get-involved/universities/my/:token/milestones/:id/report   a progress report
//   POST /get-involved/universities/my/:token/new-link  "Email me a new link"
//
// Every form works without JavaScript (post, redirect, flash); answers that need fixing
// come back through the session once, as with the inquiry form (routes/site/
// inquiries.js), except files, which a browser can't be given back.
//
// Uploads are only read once the address is known to accept one (an open problem, a
// working portal link and a milestone that takes a report right now) and once the
// client is under its rate limits, so a stranger can't make the server buffer 30 MB
// for a request that was always going to be refused (harden note F2). At most a few
// public uploads are held in memory at once, per instance; the rest wait their turn.

// Loaded by app.js with the other public site routers (src/routes/site). Visitors are not
// signed in: CSRF uses the visitor token (an HttpOnly cookie plus its HMAC in the form),
// and for the two multipart forms the token rides in the action address
// (?_csrf=…), because the CSRF check runs before multer has read the body.
//
// Rate limits (middleware/rateLimits.js): applicationBeforeUpload and applicationPerEmail
// (the application form), portalPost (20 an hour per IP, 10 per link, for reports) and
// portalLink (3 an hour per IP and per email, for "Email me a new link").
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { HttpError } from '../../middleware/errors.js';
import { createSemaphore } from '../../middleware/concurrency.js';
import { stripNulFrom } from '../../middleware/input.js';
import { applicationBeforeUpload, applicationPerEmail, portalLink, portalPost } from '../../middleware/rateLimits.js';
import { hashIp } from '../../services/audit.js';
import { detectType, validateUpload } from '../../services/media.js';
import {
  APPLICATION_LIMITS,
  APPLY_PATH,
  DATE_RANGE,
  PORTAL_PATH,
  REPORT_LIMITS,
  UNIVERSITIES_PATH,
  findByToken,
  getPublicProblem,
  hashToken,
  inDateRange,
  loadPortal,
  portalPath,
  reportState,
  requestNewLink,
  submitApplication,
  submitProgressReport,
} from '../../services/portal.js';
import { SPAM_RULES, checkRenderTime, signRenderTime, spamCheck } from '../../services/spam.js';
import { COUNTRIES, US_COUNTRY_CODE, US_STATES, isCountryCode, isUsStateCode } from '../../data/countries.js';

const router = Router();

// Answers sent back for fixing are kept this long at most (as on the inquiry form).
const STICKY_MS = 30 * 60 * 1000;

// Wait for the session to be written before redirecting, so the next page finds the
// answers that were sent back.
const saveSession = (req) => new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));

/** Take what a send-back left for this page, once; drop it when stale or for another page. */
function takeSticky(req, name, matches) {
  const kept = req.session?.[name];
  if (!kept) return null;
  if (Date.now() - kept.at >= STICKY_MS) {
    delete req.session[name];
    return null;
  }
  if (!matches(kept)) return null;
  delete req.session[name];
  return kept;
}

// Public multipart requests parsed (and held in memory) at once, per instance. Each is
// at most 10 MB (application) or 30 MB (report), so this bounds the memory strangers
// can claim at about 120 MB however many arrive together; a handful of real applicants
// at the same moment just wait a moment.
const publicUploads = createSemaphore(4, { maxQueue: 40, timeoutMs: 30_000 });

/**
 * Wraps multer so a refused upload (too large, too many files) reaches the handler as
 * req.uploadError instead of an error page: the form goes back with the CMS message
 * under the file box, and the rate limit after it still counts the attempt. NUL
 * characters are stripped from the fields as from every other form (middleware/input.js).
 */
function uploads(handler) {
  return (req, res, next) => {
    publicUploads
      .run(() => new Promise((resolve) => handler(req, res, resolve)))
      .then((err) => {
        if (req.body && typeof req.body === 'object') stripNulFrom(req.body);
        if (err?.name === 'MulterError') {
          req.uploadError = err.code;
          return next();
        }
        // A body busboy cannot read (cut off before its closing boundary, a broken part
        // header) is the sender's fault: 400, never a 500 (team-requests 15).
        if (err && !err.status && /Unexpected end of form|Malformed part header|Boundary not found|Multipart/i.test(String(err.message))) {
          return next(new HttpError(400, 'bad_request', 'That form could not be read. Please go back and send it again.'));
        }
        return next(err);
      }, next);
  };
}

// Memory storage (§3): files go to Postgres, never to disk. The field and part counts
// are capped because multer holds every part in memory before the route runs.
const applyUpload = uploads(
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: APPLICATION_LIMITS.proposalBytes, files: 1, fields: 30, fieldSize: 16 * 1024, parts: 31 },
  }).single('proposal'),
);
const reportUpload = uploads(
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: REPORT_LIMITS.fileBytes, files: REPORT_LIMITS.files, fields: 5, fieldSize: 48 * 1024, parts: REPORT_LIMITS.files + 5 },
  }).array('files', REPORT_LIMITS.files),
);
// The same form for a milestone that takes no report right now: the text fields are
// read (a double-clicked Send is still answered "received"), every file is skipped
// unread instead of held in memory.
const reportFieldsOnly = uploads(
  multer({
    storage: multer.memoryStorage(),
    fileFilter: (req, file, cb) => cb(null, false),
    limits: { fileSize: 1, files: REPORT_LIMITS.files, fields: 5, fieldSize: 48 * 1024, parts: REPORT_LIMITS.files + 5 },
  }).array('files', REPORT_LIMITS.files),
);

/** Portal pages hold an application's details: never cached, never indexed. */
function privatePage(res) {
  res.set({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
}

// ---------------------------------------------------------------------------------
// Application form

/**
 * The form's fields in page order: the error list follows it (forms.inquiry does the same).
 *
 * Country (and the state, for US universities) are asked although §9.10's field list
 * doesn't name them: every application creates or matches a CRM record (§9.10), and a
 * record's country_code is required (§5.2, crm_records), as on the inquiry form whose
 * country and state lists these reuse. Nothing else beyond §9.10's list is collected
 * (§2.6), and the state is stored only for US universities.
 */
export const APPLY_FIELDS = Object.freeze([
  // 'closed' and 'changed' are not boxes: they are the form-level messages for a problem
  // that stopped taking applications, or changed kind, while the team was filling it in.
  'closed',
  'changed',
  'name',
  'email',
  'team_name',
  'university',
  'program',
  'faculty_advisor',
  'team_size',
  'country',
  'state',
  'proposal_summary',
  'requested_amount',
  'proposed_start',
  'proposed_end',
  'work_link',
  'proposal',
  'work',
  'consent',
]);

// Zod helpers for the posted form (every value is a string). text: trimmed, capped.
// ticked: a checkbox. longText: a textarea, CRLF turned into one newline first.
const text = (max) => z.preprocess((v) => (v == null ? '' : typeof v === 'string' ? v.trim() : v), z.string().max(max));
const ticked = z.preprocess((v) => v === '1' || v === 'on' || v === 'yes' || v === 'true', z.boolean());
// A textarea posts line breaks as CRLF while the browser counts each as one character.
const longText = (max) => z.preprocess((v) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : v ?? ''), z.string().max(max));

// A dollar amount with up to two decimals (numeric(12,2)), and a 'YYYY-MM-DD' day that
// really exists on the calendar.
const AMOUNT = /^\d{1,10}(\.\d{1,2})?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isRealDay = (s) => DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
// The service's own range (portal.DATE_RANGE), checked here too so a mistyped year
// comes back under its date box with the answers kept, not as the error page.
const isProposedDay = (s) => isRealDay(s) && inDateRange(s);

// A link to a team's work: a plain web address.
const WORK_LINK = /^https?:\/\/[^\s<>"]+\.[^\s<>"]+$/i;

/**
 * The form's check for a problem of this kind (services/portal.js problemKind): an
 * application asks for the team size, the amount and the dates; a submission of
 * finished work asks for none of them and may carry a link instead.
 * @param {'application'|'submission'} kind
 */
const applySchema = (kind) => z
  .object({
    name: text(APPLICATION_LIMITS.name),
    email: text(APPLICATION_LIMITS.email),
    team_name: text(APPLICATION_LIMITS.teamName),
    university: text(APPLICATION_LIMITS.university),
    program: text(APPLICATION_LIMITS.program),
    faculty_advisor: text(APPLICATION_LIMITS.facultyAdvisor),
    team_size: text(3),
    country: text(2),
    state: text(2),
    proposal_summary: longText(APPLICATION_LIMITS.proposalSummary),
    // People write amounts with separators and a currency sign; both are dropped.
    requested_amount: text(24).transform((v) => v.replace(/[\s,]/g, '').replace(/^(US)?\$/i, '')),
    proposed_start: text(10),
    proposed_end: text(10),
    work_link: text(APPLICATION_LIMITS.workLink),
    consent: ticked,
  })
  .superRefine((v, ctx) => {
    const apply = kind === 'application';
    // Each problem is recorded by field name only; applyErrorsFrom turns it into the name of
    // a CMS message (Website → Forms), so every word the applicant reads is the owner's.
    const issue = (field) => ctx.addIssue({ code: 'custom', path: [field], message: field });
    for (const field of ['name', 'team_name', 'university', 'program', 'proposal_summary']) if (!v[field]) issue(field);
    if (!z.email().safeParse(v.email).success) issue('email');
    const size = Number(v.team_size);
    if (apply && (!/^\d{1,3}$/.test(v.team_size) || size < 1 || size > APPLICATION_LIMITS.teamSize)) issue('team_size');
    if (!isCountryCode(v.country)) issue('country');
    else if (v.country === US_COUNTRY_CODE && !isUsStateCode(v.state)) issue('state');
    if (apply) {
      if (!AMOUNT.test(v.requested_amount) || Number(v.requested_amount) > APPLICATION_LIMITS.amount) issue('requested_amount');
      if (!isProposedDay(v.proposed_start)) issue('proposed_start');
      if (!isProposedDay(v.proposed_end) || (isProposedDay(v.proposed_start) && v.proposed_end < v.proposed_start)) issue('proposed_end');
    } else if (v.work_link && !WORK_LINK.test(v.work_link)) issue('work_link');
    if (!v.consent) issue('consent');
  });

/** field → CMS message name ('universities.apply.errors.<name>'), first problem per field. */
function applyErrorsFrom(error) {
  const out = {};
  for (const issue of error.issues) {
    const field = issue.path[0];
    if (!APPLY_FIELDS.includes(field) || out[field]) continue;
    if (issue.code === 'too_big') out[field] = field === 'proposal_summary' ? 'proposal_summary_long' : 'too_long';
    else out[field] = field;
  }
  return out;
}

// The messages in page order, so the error list at the top follows the form.
const inOrder = (errors) => Object.fromEntries(APPLY_FIELDS.filter((f) => errors[f]).map((f) => [f, errors[f]]));

/** The applicant's own answers to put back, trimmed to size (never the file). */
function applyValues(body) {
  const one = (v, max) => (typeof v === 'string' ? v.slice(0, max + 1) : '');
  return {
    name: one(body.name, APPLICATION_LIMITS.name),
    email: one(body.email, APPLICATION_LIMITS.email),
    team_name: one(body.team_name, APPLICATION_LIMITS.teamName),
    university: one(body.university, APPLICATION_LIMITS.university),
    program: one(body.program, APPLICATION_LIMITS.program),
    faculty_advisor: one(body.faculty_advisor, APPLICATION_LIMITS.facultyAdvisor),
    team_size: one(body.team_size, 3),
    country: one(body.country, 2),
    state: one(body.state, 2),
    proposal_summary: one(body.proposal_summary, APPLICATION_LIMITS.proposalSummary),
    requested_amount: one(body.requested_amount, 24),
    proposed_start: one(body.proposed_start, 10),
    proposed_end: one(body.proposed_end, 10),
    work_link: one(body.work_link, APPLICATION_LIMITS.workLink),
    consent: body.consent === '1',
  };
}

/** The problem in the address, or the 404 page; drafts and archived problems have none. */
async function problemOf(req) {
  const problem = await getPublicProblem(req.params.slug);
  if (!problem) throw new HttpError(404, 'not_found', 'There is no such open problem.');
  return problem;
}

// GET /get-involved/universities/apply/:slug: one problem's page with its form. Open and
// closed problems have a page (a closed one says it is not taking applications and loads
// no script); drafts, archived and unknown slugs are a 404. A form that was sent back
// shows its messages and answers once (takeSticky).
router.get(`${APPLY_PATH}/:slug`, async (req, res) => {
  const problem = await problemOf(req);
  const sticky = takeSticky(req, 'applyForm', (k) => k.slug === problem.slug);
  const { cms } = res.locals;
  return res.renderPage('public/universities-apply', {
    // The tab reads "{problem title} · SRCA": the record's own name, as on project pages.
    title: problem.title,
    description: cms.value('universities.apply.meta.description'),
    problem,
    form: {
      action: req.path,
      // A genuine stamp is kept across a send-back, so time spent fixing counts toward
      // §15's 3-second rule; otherwise a fresh one.
      stamp: sticky?.stamp ?? signRenderTime(),
      honeypotField: SPAM_RULES.honeypotField,
      timestampField: SPAM_RULES.timestampField,
      values: sticky?.values ?? {},
      errors: sticky?.errors ?? {},
      countries: COUNTRIES,
      states: US_STATES,
      usCode: US_COUNTRY_CODE,
      limits: APPLICATION_LIMITS,
      dateRange: DATE_RANGE,
    },
    scripts: problem.accepting ? ['/js/site/apply.js'] : [],
  });
});

/** Refuse a post for a problem that is not taking applications before reading the upload. */
async function acceptingProblem(req, res, next) {
  const problem = await problemOf(req);
  if (!problem.accepting) return res.redirect(303, `${APPLY_PATH}/${problem.slug}`);
  res.locals.problem = problem;
  return next();
}

// POST /get-involved/universities/apply/:slug (multipart): the application itself.
// Order matters: the problem must accept applications, then the per-IP limits, then
// multer reads the upload (at most 10 MB, in memory), then the per-email limit, then the
// checks below. Every refusal is a 303 back to the form with the answers kept (never
// the file); success is a 303 to the Universities page with the CMS thank-you.
router.post(`${APPLY_PATH}/:slug`, acceptingProblem, applicationBeforeUpload, applyUpload, applicationPerEmail, async (req, res) => {
  const { problem } = res.locals;
  const body = req.body ?? {};
  const here = `${APPLY_PATH}/${problem.slug}`;
  const submission = problem.kind === 'submission';
  const parsed = applySchema(problem.kind).safeParse(body);
  const errors = parsed.success ? {} : applyErrorsFrom(parsed.error);

  // An application's PDF is required; a submission's is optional, but its work must be
  // shown somehow (a link, a PDF or both).
  const file = req.file;
  let fileOk = false;
  if (req.uploadError === 'LIMIT_FILE_SIZE') errors.proposal = 'proposal_size';
  else if (req.uploadError) errors.proposal = 'proposal';
  else if (!file?.size) {
    if (!submission) errors.proposal = 'proposal';
    else if (!String(body.work_link ?? '').trim()) errors.work = 'work';
  } else if (file.size > APPLICATION_LIMITS.proposalBytes) errors.proposal = 'proposal_size';
  else if (detectType(file.buffer) !== 'application/pdf') errors.proposal = 'proposal_type';
  else fileOk = true;
  // multer stops reading at a refused file, so the boxes after it (the consent tick)
  // never arrived: asking about them as well would blame the applicant for our cut-off.
  if (req.uploadError) delete errors.consent;

  const sendBack = async (errs) => {
    // Only a genuine stamp is carried over (a too-fast one included); an altered or
    // expired one is not, so a send-back can never launder a stamp.
    const submittedStamp = body[SPAM_RULES.timestampField];
    const check = checkRenderTime(submittedStamp);
    const stamp = check === null || check === 'too_fast' ? submittedStamp : undefined;
    req.session.applyForm = { slug: problem.slug, values: applyValues(body), errors: inOrder(errs), stamp, at: Date.now() };
    await saveSession(req);
    // Stored nothing: the 5-an-hour and 3-an-hour form limits hand this post back.
    res.locals.formSentBack = true;
    return res.redirect(303, `${here}#apply-errors`);
  };

  if (Object.keys(errors).length > 0) {
    // A browser can't be handed a file back: say so when it was the one answer that was fine.
    if (fileOk) errors.proposal = submission ? 'work_again' : 'proposal_again';
    return sendBack(errors);
  }

  const v = parsed.data;
  // §15's spam rules that need only this post (services/spam.js spamCheck): the hidden
  // honeypot box filled in, a missing, altered, expired or too-fast render stamp (sent
  // within 3 seconds of the page being drawn), a link in the name, or too many links in
  // the proposal. A spam reason does not refuse the post: the service records it as a
  // flagged inquiry and the visitor sees the same thank-you, so a script learns nothing.
  const spamReason = spamCheck({
    honeypot: body[SPAM_RULES.honeypotField],
    timestamp: body[SPAM_RULES.timestampField],
    text: v.proposal_summary,
    name: v.name,
  });

  try {
    await submitApplication(
      {
        problemId: problem.id,
        name: v.name,
        email: v.email,
        kind: problem.kind,
        teamName: v.team_name,
        university: v.university,
        program: v.program,
        facultyAdvisor: v.faculty_advisor || null,
        // A submission asks for none of the funding answers; a stray one is not stored.
        teamSize: submission ? null : Number(v.team_size),
        proposalSummary: v.proposal_summary,
        workLink: submission ? v.work_link || null : null,
        requestedAmountUsd: submission ? null : Number(v.requested_amount),
        proposedStart: submission ? null : v.proposed_start,
        proposedEnd: submission ? null : v.proposed_end,
        countryCode: v.country,
        // The state is asked for US universities only; a stray answer is not stored.
        region: v.country === US_COUNTRY_CODE ? v.state : null,
        consent: true,
        sourcePage: here,
      },
      { proposal: fileOk ? file.buffer : null, proposalName: fileOk ? file.originalname : null, ipHash: hashIp(req.ip), spamReason, req },
    );
  } catch (err) {
    if (err instanceof HttpError && err.code === 'problem_closed') return sendBack({ closed: 'closed' });
    if (err instanceof HttpError && err.code === 'problem_changed') return sendBack({ changed: 'changed' });
    throw err;
  }

  // Spam and a repeated send get the same thank-you (§15): a script learns nothing.
  const successKey = submission ? 'universities.apply.submission_success' : 'universities.apply.success';
  req.session.flash = { type: 'success', key: successKey, message: res.locals.cms.value(successKey) };
  return res.redirect(303, UNIVERSITIES_PATH);
});

// ---------------------------------------------------------------------------------
// The applicant's private page

const REPORT_FIELDS = Object.freeze(['not_open', 'body', 'files']);

// GET /get-involved/universities/my/:token: the applicant's private page. Never cached
// or indexed (privatePage). A link that is unknown, replaced or expired gets one 410 page
// with "Email me a new link"; a working one shows the application, its decision note,
// milestones and report forms.
router.get(`${PORTAL_PATH}/:token`, async (req, res) => {
  privatePage(res);
  const { cms } = res.locals;
  const tokenHash = hashToken(req.params.token);
  // Keyed by the token's hash, so the session table never holds a usable link.
  const linkSticky = takeSticky(req, 'portalLinkForm', (k) => k.tokenHash === tokenHash);
  const linkForm = {
    action: `${req.path}/new-link`,
    errors: linkSticky?.errors ?? {},
    email: linkSticky?.email ?? '',
  };
  // One lookup by the token's hash. 'valid' draws the page; 'expired' and 'unknown' share
  // the 410 page below.
  const found = await findByToken(req.params.token);
  if (found.state !== 'valid') {
    // Unknown, replaced and expired links get one answer: telling them apart helps
    // nobody holding the link, and says something about links that were never ours.
    res.status(410);
    return res.renderPage('public/portal/invalid', {
      title: cms.value('universities.portal.meta.title'),
      description: cms.value('universities.portal.meta.description'),
      linkForm,
    });
  }
  const application = await loadPortal(found.applicationId);
  const sticky = takeSticky(req, 'portalForm', (k) => k.tokenHash === tokenHash);
  return res.renderPage('public/portal/index', {
    title: cms.value('universities.portal.meta.title'),
    description: cms.value('universities.portal.meta.description'),
    application,
    reportForm: {
      actionFor: (milestoneId) => `${req.path}/milestones/${milestoneId}/report`,
      milestoneId: sticky?.milestoneId ?? null,
      body: sticky?.body ?? '',
      errors: sticky?.errors ?? {},
      limits: REPORT_LIMITS,
    },
    linkForm,
    scripts: application.milestones.some((m) => m.canReport) ? ['/js/site/apply.js'] : [],
  });
});

/** A portal post needs a working link; anything else goes back to the page, which says why. */
async function workingLink(req, res, next) {
  privatePage(res);
  const found = await findByToken(req.params.token);
  if (found.state !== 'valid') return res.redirect(303, portalPath(req.params.token));
  req.applicationId = found.applicationId;
  return next();
}

// The milestone id from the address: a positive whole number, or 404.
const milestoneParam = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/**
 * Before the upload is read (harden note F2): a milestone of another application (or
 * none) is a 404, and the files are only taken in when the milestone takes a report
 * right now. Otherwise only the text is read and the handler answers as before (an
 * unchanged resend is "received", anything else "can't be sent right now").
 */
async function reportUploadIfOpen(req, res, next) {
  const milestoneId = milestoneParam.safeParse(req.params.milestoneId);
  if (!milestoneId.success) throw new HttpError(404, 'not_found', 'That milestone is not part of this application.');
  const state = await reportState(req.applicationId, milestoneId.data);
  if (!state) throw new HttpError(404, 'not_found', 'That milestone is not part of this application.');
  return (state.open ? reportUpload : reportFieldsOnly)(req, res, next);
}

// POST …/my/:token/milestones/:milestoneId/report (multipart): a progress report. Order:
// the rate limits, a working link, the milestone belongs to this application and takes
// a report now (else the files are skipped unread), then the checks below and
// portal.submitProgressReport. Every answer is a 303 back to the milestone on the
// private page.
router.post(`${PORTAL_PATH}/:token/milestones/:milestoneId/report`, portalPost, workingLink, reportUploadIfOpen, async (req, res) => {
  const milestoneId = milestoneParam.safeParse(req.params.milestoneId);
  if (!milestoneId.success) throw new HttpError(404, 'not_found', 'That milestone is not part of this application.');
  const page = portalPath(req.params.token);
  const body = typeof req.body?.body === 'string' ? req.body.body.replace(/\r\n?/g, '\n').trim() : '';
  const files = req.files ?? [];
  const errors = {};
  if (!body) errors.body = 'body';
  else if (body.length > REPORT_LIMITS.body) errors.body = 'body_long';
  // multer's refusals first (a file over 10 MB, or more than 3 files), then each file's own
  // checks. Every message is a CMS key under universities.portal.report.errors.
  if (req.uploadError === 'LIMIT_FILE_SIZE') errors.files = 'file_size';
  else if (req.uploadError) errors.files = 'files_count';
  else {
    // The same upload checks the service repeats (type by magic bytes, size, no EXIF or other
    // hidden metadata), done here first so the answer is a message under the file box.
    for (const f of files) {
      try {
        validateUpload(f.buffer, { allowed: REPORT_LIMITS.types, maxBytes: REPORT_LIMITS.fileBytes, label: 'file' });
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        errors.files = err.code === 'too_large' ? 'file_size' : err.code === 'exif_present' ? 'file_metadata' : 'file_type';
        break;
      }
    }
  }

  // Send the report back for fixing: the text (never the files, which a browser can't be
  // given back) and the messages, in the session under the token's hash, for one showing.
  const sendBack = async (errs) => {
    req.session.portalForm = {
      tokenHash: hashToken(req.params.token),
      milestoneId: milestoneId.data,
      body: body.slice(0, REPORT_LIMITS.body + 1),
      errors: Object.fromEntries(REPORT_FIELDS.filter((f) => errs[f]).map((f) => [f, errs[f]])),
      at: Date.now(),
    };
    await saveSession(req);
    return res.redirect(303, `${page}#milestone-${milestoneId.data}`);
  };
  if (Object.keys(errors).length > 0) return sendBack(errors);

  try {
    await submitProgressReport(req.applicationId, milestoneId.data, { body, files }, { req });
  } catch (err) {
    if (err instanceof HttpError && err.code === 'report_not_open') return sendBack({ not_open: 'not_open' });
    throw err;
  }
  req.session.flash = { type: 'success', key: 'universities.portal.report.success', message: res.locals.cms.value('universities.portal.report.success') };
  return res.redirect(303, `${page}#milestone-${milestoneId.data}`);
});

// The address typed into "Email me a new link": trimmed, at most 254 characters, an
// email's shape.
const emailSchema = z.preprocess((v) => (typeof v === 'string' ? v.trim() : ''), z.string().max(254).pipe(z.email()));

// POST …/my/:token/new-link: "Email me a new link". Rate limited (portalLink). A badly
// typed address comes back to the form; otherwise the answer is always the same flash
// and the same redirect, whatever matched (see requestNewLink).
router.post(`${PORTAL_PATH}/:token/new-link`, portalLink, async (req, res) => {
  privatePage(res);
  const email = emailSchema.safeParse(req.body?.email);
  if (!email.success) {
    // A badly typed address: back to the form on the same page, keyed by the token's hash.
    req.session.portalLinkForm = {
      tokenHash: hashToken(req.params.token),
      email: typeof req.body?.email === 'string' ? req.body.email.slice(0, 255) : '',
      errors: { email: 'email' },
      at: Date.now(),
    };
    await saveSession(req);
    return res.redirect(303, `${portalPath(req.params.token)}#new-link`);
  }
  const { deliver } = await requestNewLink({ token: req.params.token, email: email.data }, { req });
  // After the answer, so a matching address takes no longer to answer than any other.
  // sendEmail records every attempt in email_log and never throws for delivery.
  setImmediate(() => {
    deliver().catch((err) => req.log?.error({ err }, 'portal: could not send a new link'));
  });
  // The same words and the same destination whatever happened: not back to this
  // address, whose page would change from working to "no longer works" exactly when
  // the email matched.
  req.session.flash = { type: 'success', key: 'universities.portal.new_link.sent', message: res.locals.cms.value('universities.portal.new_link.sent') };
  return res.redirect(303, UNIVERSITIES_PATH);
});

export default router;
