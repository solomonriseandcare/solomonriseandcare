// The University project board, staff half (§9.10): open problems and their scoring
// rubrics, applications with their reviews and the weighted score, the admin's
// decision, milestones and progress reports, and the daily "report due" job (§12).
// The public half (the application form and the applicant portal) is services/portal.js;
// this file only asks it for a fresh portal link when an email must carry one.
//
// Who may do what started as §4 (admins and editors read and score; only admins
// manage). Final polish D4 (R23) narrowed it: board.view, board.score and board.manage
// are all admins' alone now (middleware/roles.js), so a Website editor or a View only
// account never opens the board. The code still reads the three capabilities
// separately (reading, scoring, managing), so widening one later is a one-line change
// in roles.js. Routes check the capability; every write here checks it again, so a
// job, a script or a hand-made request can't skip the rule.
//
// Callers: routes/admin/board.js (every staff screen), jobs/board.js (the daily
// "report due" job, through markReportsDue), and the Dashboard / Approvals / CRM code
// that reads waitingCounts, reportsWaiting and weightedScores.
//
// Tables: open_problems, rubric_criteria, applications, application_reviews,
// review_scores, milestones, progress_reports (read and reviewed here, written by the
// portal), application_files and progress_report_files (read), crm_notes and
// crm_records (a system note per decision), audit_log (every write, and read back by
// Unarchive), projects (Link and "Or create one"), email_log (through sendEmail).
//
// Data-level rules live here, not in the routes:
//   - §4 note 2: someone who declared a conflict of interest can't score that
//     application. Two schema triggers enforce it as well (db/schema.sql), so the Data
//     screen can't slip a score past it either; the friendly refusals below come first.
//   - Scoring is open only while nobody has decided; a decision is made once.
//   - Milestones exist only on approved applications and follow §9.10's order:
//     planned → report_due → report_submitted → approved → funds_released, or cancelled.
//     The portal moves report_due → report_submitted, and again after Request changes
//     (which puts the milestone back to report_due); a planned milestone takes no
//     report. Everything else happens here.
//
// Every write is audited (§15) in the same transaction as the change. Emails go out
// after the commit, so nobody is sent a link to a decision that was rolled back, and a
// failed send never undoes the decision: emailTeam never throws (a lead contact with no
// address, or sendEmail refusing its input, is a 'failed' result), and email_log keeps
// what was sent.

import { z } from 'zod';
import config from '../config.js';
import db from '../db.js';
import logger from '../logger.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { audit } from './audit.js';
import { formatDay } from './checkins.js';
import { helpersFor, isDeclared, loadContent } from './cms.js';
import { greetingName } from './crm.js';
import { sendEmail } from './email.js';
import { dayIn, startOfDayIn } from './holidays.js';
import { createProject, slugify } from './projects.js';
import { LIVE_PROJECT_SQL } from './project-state.js';
import { hashToken, issueToken } from './portal.js';
import { getSetting } from './settings.js';

// Log lines from this file carry component=board, so they can be filtered in the
// server logs. Never log an email address or a portal link here (§15).
const log = logger.child({ component: 'board' });

// ---------------------------------------------------------------------------------
// Words and states

// A problem's life (schema CHECK on open_problems.status): draft (staff only) → open
// (teams can apply between its two days) → closed (its page stays public, no new
// applications) → archived (off the website, kept for its applications). The labels
// are what admins read on the forms and in flash messages.
export const PROBLEM_STATUSES = Object.freeze(['draft', 'open', 'closed', 'archived']);
export const PROBLEM_STATUS_LABELS = Object.freeze({
  draft: 'Draft (not on the website)',
  open: 'Open for applications',
  closed: 'Closed to new applications',
  archived: 'Archived',
});
/**
 * The statuses a new problem may be saved with (final polish R29, call 15: "add a new
 * problem should remove the archived option"). Archive lives on the edit form and the
 * list's buttons; open still needs a scoring criterion, so in practice a new problem
 * is a draft.
 */
export const NEW_PROBLEM_STATUSES = Object.freeze(['draft', 'open', 'closed']);

// An application's life (§5.2): submitted ("New") → under_review (the first review
// saved moves it) → approved or declined (the admin's one decision) → completed (once
// every milestone is final). 'withdrawn' exists in the schema; no screen sets it yet.
export const APPLICATION_STATUSES = Object.freeze(['submitted', 'under_review', 'approved', 'declined', 'withdrawn', 'completed']);
export const APPLICATION_STATUS_LABELS = Object.freeze({
  submitted: 'New',
  under_review: 'Being reviewed',
  approved: 'Approved',
  declined: 'Declined',
  withdrawn: 'Withdrawn by the team',
  completed: 'Completed',
});

// A reviewer's recommendation. It is advice only: the admin's decision is separate, and
// the weighted score never reads it.
export const RECOMMENDATIONS = Object.freeze(['fund', 'fund_with_changes', 'decline']);
export const RECOMMENDATION_LABELS = Object.freeze({ fund: 'Fund', fund_with_changes: 'Fund with changes', decline: 'Decline' });

// A milestone's life (§9.10), strictly in this order: planned → report_due (the daily
// job, 14 days before the due date) → report_submitted (the team's portal) → approved
// (an admin accepts the report) → funds_released (an admin records the payment). Any
// state but the last can be cancelled. Request changes goes report_submitted →
// report_due again.
export const MILESTONE_STATUSES = Object.freeze(['planned', 'report_due', 'report_submitted', 'approved', 'funds_released', 'cancelled']);
export const MILESTONE_STATUS_LABELS = Object.freeze({
  planned: 'Planned',
  report_due: 'Report due',
  report_submitted: 'Report sent, waiting for review',
  approved: 'Approved, funds not released yet',
  funds_released: 'Funds released',
  cancelled: 'Cancelled',
});

// One progress report per milestone (§5.2). Its own status: submitted (waiting for an
// admin), accepted, or changes_requested (the team sends it again).
export const REPORT_STATUS_LABELS = Object.freeze({ submitted: 'Waiting for review', accepted: 'Accepted', changes_requested: 'Changes requested' });

/** §9.10: a milestone's report falls due 14 days before the milestone itself. */
export const REPORT_DUE_DAYS = 14;

// Groups of statuses the rules below test against.
// UNDECIDED: scoring is open and the admin still has to decide.
// FUNDED: the team won the funding, so milestones, the project link and the
// public-site toggle apply.
const UNDECIDED = Object.freeze(['submitted', 'under_review']);
const FUNDED = Object.freeze(['approved', 'completed']);
// A milestone in one of these states still has work ahead of it; the other two are final.
const OPEN_MILESTONE = Object.freeze(['planned', 'report_due', 'report_submitted', 'approved']);
// Details (title, date, amount) may change only before the team has reported against them.
const EDITABLE_MILESTONE = Object.freeze(['planned', 'report_due']);

// The words that fill {decision} and {result} in the applicant emails (§13): CMS blocks
// declared in src/content/pages/emails.js, edited beside their template in Website →
// Emails. The fallbacks repeat those defaults so an email still reads right if a
// block was ever left empty.
const EMAIL_WORDS = Object.freeze({
  approved: { key: 'emails.applicant_decision.word_approved', fallback: 'approved' },
  declined: { key: 'emails.applicant_decision.word_declined', fallback: 'not approved this time' },
  accepted: { key: 'emails.progress_report_reviewed.word_accepted', fallback: 'accepted' },
  changes: { key: 'emails.progress_report_reviewed.word_changes', fallback: 'changes requested' },
});
const GREETING_FALLBACK_KEY = 'forms.inquiry.reply_greeting_fallback';

// ---------------------------------------------------------------------------------
// Small helpers

// Form fields arrive as strings (urlencoded); a missing box is ''.
// Zod building blocks for the staff forms. Everything posted by an HTML form is a
// string, so each helper trims it first and turns an empty box into '' or null.
// formText: a trimmed string under a length cap. optionalText: the same, '' → null.
// requiredText: must not be empty after trimming. ticked: a checkbox ('1', 'on' …).
// positiveId: an id from an address or a hidden field.
const formText = (max) =>
  z.preprocess((v) => (v === undefined || v === null ? '' : typeof v === 'string' ? v.trim() : v), z.string().max(max, `Keep this under ${max} characters.`));
const optionalText = (max) => formText(max).transform((v) => v || null);
const requiredText = (max, message) => formText(max).pipe(z.string().min(1, message));
const ticked = z.preprocess((v) => v === true || v === '1' || v === 'on' || v === 'true' || v === 'yes', z.boolean());
const positiveId = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

// True for a real calendar day in 'YYYY-MM-DD' form. Date accepts "2026-02-31" and
// rolls it to March 3, so the round trip back to the same string catches it.
function isRealDay(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}
// A required day ('YYYY-MM-DD') and an optional one ('' → null), each refused with the
// given sentence when the box holds anything else.
const dayField = (message) => formText(10).pipe(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, message).refine(isRealDay, message));
const optionalDay = (message) => formText(10).pipe(z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, message).refine(isRealDay, message)])).transform((v) => v || null);

// US dollars as typed: "1,500" or "$1500.50". Kept as a string for numeric(12,2), so
// cents never pass through a float.
const MONEY = /^\d{1,10}(\.\d{1,2})?$/;
const moneyText = (v) => (typeof v === 'string' ? v.replace(/[\s$,]/g, '') : v === undefined || v === null ? '' : String(v));
const moneyField = (message) => z.preprocess(moneyText, z.string().regex(MONEY, message));
const optionalMoney = (message) => z.preprocess(moneyText, z.union([z.literal(''), z.string().regex(MONEY, message)])).transform((v) => v || null);

/** 'YYYY-MM-DD' plus n calendar days. */
function shiftDay(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** A numeric id from an address, or a 404 with a plain message. */
function idOf(value, message) {
  const parsed = positiveId.safeParse(value);
  if (!parsed.success) throw new HttpError(404, 'not_found', message);
  return parsed.data;
}

// Who is acting: a service call passes { req } from a route (req.user is the signed-in
// staff member) or { user } from a script or test. nameOf is the name written into a
// CRM note ("Ana approved …").
const actorOf = ({ req, user } = {}) => user ?? req?.user ?? null;
const nameOf = (person) => person?.displayName?.trim() || person?.email || 'A staff member';

/**
 * The capability check every write repeats (defence in depth behind the routes'
 * requireCan). Throws 403 `forbidden` with the given sentence; returns the actor so the
 * caller can record who did it. requireManager is board.manage (problems, decisions,
 * milestones, reports, releases); requireScorer is board.score (reviews and conflicts).
 */
function requireCapability(opts, capability, message) {
  const actor = actorOf(opts);
  if (!can(actor, capability)) throw new HttpError(403, 'forbidden', message);
  return actor;
}
const requireManager = (opts) => requireCapability(opts, 'board.manage', 'Only admins can make this change on the university board.');
const requireScorer = (opts) => requireCapability(opts, 'board.score', 'You do not have permission to score applications.');

/** Money for people: "$1,500" or "$1,500.50". */
export function usd(value) {
  if (value === null || value === undefined || value === '') return '';
  const n = Number(value);
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }).format(n);
}

/**
 * The staff time zone (§9.13): the Settings value when one is saved, else STAFF_TZ from
 * the environment (Pacific/Guadalcanal in production). A settings read that fails falls
 * back too, so a page never breaks over a time zone. Used to turn the problem form's
 * days into instants and back.
 */
async function staffTz() {
  try {
    return (await getSetting('staff_time_zone')) || config.staffTz;
  } catch {
    return config.staffTz;
  }
}

/** Today in the staff time zone, as srca_today() sees it (honours SET srca.today in tests). */
async function today(conn = db) {
  const { rows } = await conn.raw('select srca_today()::text as d');
  return rows[0].d;
}

// Problems open and close on calendar days in the staff time zone (§9.13): the first
// instant of the opening day, and the last second of the closing day, so a problem
// "closing Dec 20" still takes an application sent at 11 pm that evening, office time.
function openingInstant(tz, day) {
  return day ? startOfDayIn(tz, day) : null;
}
function closingInstant(tz, day) {
  return day ? new Date(startOfDayIn(tz, shiftDay(day, 1)).getTime() - 1000) : null;
}

/**
 * A database refusal from the scoring triggers or a CHECK, as a plain 409/422. Our own
 * triggers raise sentences written for people (db/schema.sql), so they are passed on.
 */
function fromCheckViolation(err) {
  if (err?.code !== '23514') return err;
  // Knex prefixes the statement ("insert into … - "); the trigger's sentence follows it.
  const text = String(err.message ?? '').replace(/^\s*(?:select|insert|update|delete|with)\b[\s\S]*? - (?=[A-Z])/i, '');
  if (/conflict of interest/i.test(text)) {
    return new HttpError(403, 'conflict_of_interest', 'You declared a conflict of interest for this application, so you can’t score it.');
  }
  // A trigger's refusal has no constraint name; a named CHECK's message is for developers.
  return new HttpError(422, 'invalid_input', err.constraint ? 'That change breaks one of the board’s rules. Check the values and try again.' : text);
}

// ---------------------------------------------------------------------------------
// Open problems

// The problem form (admin). Money is kept as a string so numeric(12,2) never passes
// through a float. superRefine adds the two cross-field rules: the closing day can't be
// before the opening day, and an open problem needs both days (the schema's
// open_problems_open_needs_dates CHECK says the same).
const problemSchema = z
  .object({
    title: requiredText(160, 'Give the problem a title.'),
    summary: requiredText(1000, 'Write a short summary: one or two sentences.'),
    details: requiredText(10000, 'Describe the problem for the teams who will read it.'),
    pillarId: z.coerce.number({ error: 'Choose the area of work.' }).int('Choose the area of work.').positive('Choose the area of work.'),
    skillsWanted: optionalText(1000),
    fundingAvailableUsd: optionalMoney('Enter an amount in US dollars, such as 2500, or leave it empty.'),
    opensOn: optionalDay('Enter the day applications open.'),
    closesOn: optionalDay('Enter the day applications close.'),
    status: z.enum(PROBLEM_STATUSES, { error: 'Choose a status.' }),
  })
  .superRefine((v, ctx) => {
    if (v.opensOn && v.closesOn && v.closesOn < v.opensOn) {
      ctx.addIssue({ code: 'custom', path: ['closesOn'], message: 'Applications must close on or after the day they open.' });
    }
    if (v.status === 'open') {
      if (!v.opensOn) ctx.addIssue({ code: 'custom', path: ['opensOn'], message: 'An open problem needs the day applications open.' });
      if (!v.closesOn) ctx.addIssue({ code: 'custom', path: ['closesOn'], message: 'An open problem needs the day applications close.' });
    }
  });

const NO_PROBLEM = 'That problem was not found.';

/**
 * The web address for a new problem, made from its title: "clean-water-for-auki", or
 * "clean-water-for-auki-2" when that is taken. Reads every taken slug that starts with
 * the base in one query. Two admins adding the same title at the same instant could
 * still pick the same slug; the UNIQUE constraint then refuses the second insert (a
 * 500 for that admin, who can save again).
 */
async function uniqueProblemSlug(trx, title) {
  // Same rule as project addresses (projects.slugify), and the schema's own CHECK caps
  // a slug at 80 characters, so the base leaves room for a "-12" suffix.
  const base = (slugify(title) || 'problem').slice(0, 70).replace(/-+$/g, '') || 'problem';
  const taken = new Set(await trx('open_problems').where('slug', base).orWhere('slug', 'like', `${base}-%`).pluck('slug'));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i += 1) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/**
 * A problem row (with its pillar name and counts, when the query added them) as the
 * screens use it. The two instants come back as days in the staff time zone, so the
 * form shows the same days the admin typed.
 */
function toProblem(row, tz) {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    details: row.details,
    pillarId: row.pillar_id,
    pillarName: row.pillar_name ?? null,
    skillsWanted: row.skills_wanted,
    fundingAvailableUsd: row.funding_available_usd,
    fundingText: usd(row.funding_available_usd),
    opensOn: row.applications_open_at ? dayIn(tz, row.applications_open_at) : null,
    closesOn: row.applications_close_at ? dayIn(tz, row.applications_close_at) : null,
    status: row.status,
    statusLabel: PROBLEM_STATUS_LABELS[row.status] ?? row.status,
    isExample: row.is_example,
    updatedAt: row.updated_at,
    applicationCount: row.application_count ?? 0,
    waitingCount: row.waiting_count ?? 0,
    reportsWaitingCount: row.reports_waiting_count ?? 0,
  };
}

/** The pillars a problem can belong to, in the site's order. */
export function listPillars() {
  return db('pillars').orderBy(['sort_order', 'id']).select('id', 'name');
}

/**
 * Every problem with its application counts (and, for each, the progress reports waiting
 * for an admin's review); open ones first, then drafts, closed and archived. The Open
 * problems screen splits off the archived ones (R29's Archived view).
 */
export async function listProblems() {
  const tz = await staffTz();
  const rows = await db('open_problems as p')
    .join('pillars as pl', 'pl.id', 'p.pillar_id')
    // Open first (the ones teams can see), then drafts (work in progress), closed and
    // archived; within a status, closing soonest first. The three counts are correlated
    // subqueries: all applications, the undecided ones, and progress reports that wait
    // for an admin (a report on a cancelled or paid milestone no longer waits). Example
    // problems and applications are listed and counted here (the staff side shows
    // examples, marked with a badge).
    .orderByRaw("array_position(array['open','draft','closed','archived']::text[], p.status), p.applications_close_at nulls last, p.title, p.id")
    .select(
      'p.*',
      'pl.name as pillar_name',
      db.raw('(select count(*)::int from applications a where a.problem_id = p.id) as application_count'),
      db.raw("(select count(*)::int from applications a where a.problem_id = p.id and a.status in ('submitted','under_review')) as waiting_count"),
      db.raw(`(select count(*)::int from progress_reports pr join milestones m on m.id = pr.milestone_id join applications a on a.id = m.application_id
        where a.problem_id = p.id and pr.status = 'submitted' and m.status not in ('cancelled','funds_released')) as reports_waiting_count`),
    );
  return rows.map((r) => toProblem(r, tz));
}

/**
 * A problem's rubric in display order, with how many scores each criterion already has
 * and the highest one given. Those two numbers drive the rules "a scored criterion can't
 * be removed" and "the maximum can't go below a score given".
 */
function criteriaFor(conn, problemId) {
  return conn('rubric_criteria as rc')
    .where('rc.problem_id', problemId)
    .orderBy(['rc.sort_order', 'rc.id'])
    .select(
      'rc.*',
      // The highest score anyone gave, so the form can say how low the maximum may go.
      conn.raw('(select max(rs.score) from review_scores rs where rs.criterion_id = rc.id) as highest_score'),
      conn.raw('(select count(*)::int from review_scores rs where rs.criterion_id = rc.id) as score_count'),
    );
}

function toCriterion(r) {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    weight: r.weight,
    weightText: String(Number(r.weight)),
    maxScore: r.max_score,
    sortOrder: r.sort_order,
    highestScore: r.highest_score ?? null,
    scoreCount: r.score_count ?? 0,
  };
}

/** One problem with its rubric, or a 404. */
export async function getProblem(id) {
  const pid = idOf(id, NO_PROBLEM);
  const tz = await staffTz();
  const row = await db('open_problems as p')
    .join('pillars as pl', 'pl.id', 'p.pillar_id')
    .where('p.id', pid)
    .first(
      'p.*',
      'pl.name as pillar_name',
      db.raw('(select count(*)::int from applications a where a.problem_id = p.id) as application_count'),
      db.raw("(select count(*)::int from applications a where a.problem_id = p.id and a.status in ('submitted','under_review')) as waiting_count"),
    );
  if (!row) throw new HttpError(404, 'not_found', NO_PROBLEM);
  const criteria = (await criteriaFor(db, pid)).map(toCriterion);
  return { ...toProblem(row, tz), criteria };
}

/**
 * 422 on the pillar box when the chosen area of work does not exist (a hand-made post, or
 * a pillar removed while the form was open). The foreign key would refuse it too, but as
 * a 500.
 */
async function assertPillar(trx, pillarId) {
  if (!(await trx('pillars').where({ id: pillarId }).first('id'))) {
    throw new HttpError(422, 'invalid_input', 'Choose the area of work.', { field: 'pillarId' });
  }
}

// An open problem is one teams can apply to, and every application is scored against
// the rubric (§9.10), so a problem opens only once it has something to score against.
async function assertCanOpen(trx, problemId, status) {
  if (status !== 'open') return;
  const n = problemId ? Number((await trx('rubric_criteria').where({ problem_id: problemId }).count({ n: '*' }).first()).n) : 0;
  if (!n) {
    throw new HttpError(
      422,
      'needs_criteria',
      'Add at least one scoring criterion before opening the problem for applications. Save it as a draft first, then add the criteria below.',
      { field: 'status' },
    );
  }
}

/**
 * 422 `closing_day_passed` when a problem is being opened whose applications have
 * already closed (the last second of its closing day is past). A new problem can't be
 * created open at all (assertCanOpen: it has no criteria yet), so only a change to
 * open asks this. `field` is the box the message goes next to: 'status' for the list's
 * buttons (the message then says where the day is set), 'closesOn' on the edit form.
 */
function assertClosesLater(closesAt, field) {
  if (closesAt && new Date(closesAt).getTime() <= Date.now()) {
    const message =
      field === 'closesOn'
        ? 'This closing day has passed. Set a later one to open the problem for applications.'
        : 'Its closing day has passed: open the problem and set a later closing day first.';
    throw new HttpError(422, 'closing_day_passed', message, { field });
  }
}

/**
 * The parsed form as open_problems columns. The two days become instants here: the first
 * second of the opening day and the last second of the closing day, both in staff time.
 */
function problemColumns(data, tz) {
  return {
    title: data.title,
    summary: data.summary,
    details: data.details,
    pillar_id: data.pillarId,
    skills_wanted: data.skillsWanted,
    funding_available_usd: data.fundingAvailableUsd,
    applications_open_at: openingInstant(tz, data.opensOn),
    applications_close_at: closingInstant(tz, data.closesOn),
    status: data.status,
  };
}

/**
 * Add a problem (admin). Its web address is made from the title once and kept, so a
 * later change of title never breaks a link someone already shared.
 * @returns {Promise<number>} the new problem's id
 */
export async function createProblem(input, opts = {}) {
  requireManager(opts);
  const data = problemSchema.parse(input ?? {});
  // The form only offers Draft, Open and Closed for a new problem; this stops a hand-made
  // post from creating one already archived. Note that Closed is allowed (R29) and a
  // closed problem's page is public, so the form's help text steers admins to Draft.
  if (!NEW_PROBLEM_STATUSES.includes(data.status)) {
    throw new HttpError(422, 'invalid_input', 'A new problem can’t be archived. Save it as a draft; you can archive it later from its page.', { field: 'status' });
  }
  const tz = await staffTz();
  return db.transaction(async (trx) => {
    await assertPillar(trx, data.pillarId);
    await assertCanOpen(trx, null, data.status);
    const slug = await uniqueProblemSlug(trx, data.title);
    const [row] = await trx('open_problems')
      .insert({ slug, ...problemColumns(data, tz) })
      .returning('*');
    await audit(opts.req ?? null, { action: 'board.problem_create', entityType: 'open_problem', entityId: row.id, after: { ...data, slug }, actorUserId: opts.user?.id }, trx);
    return row.id;
  });
}

/** Change a problem (admin). @returns {Promise<{changed: boolean}>} */
export async function updateProblem(id, input, opts = {}) {
  requireManager(opts);
  const pid = idOf(id, NO_PROBLEM);
  const data = problemSchema.parse(input ?? {});
  const tz = await staffTz();
  try {
    return await db.transaction(async (trx) => {
      // Lock the row, so two admins saving at once apply one after the other and each audit
      // row's "before" is what the change really replaced.
      const before = await trx('open_problems').where({ id: pid }).forUpdate().first();
      if (!before) throw new HttpError(404, 'not_found', NO_PROBLEM);
      await assertPillar(trx, data.pillarId);
      await assertCanOpen(trx, pid, data.status);
      const cols = problemColumns(data, tz);
      // Changing to Open needs a closing day still ahead (as Publish and Reopen do). A
      // problem that is already open may be past its day (it closes on its own, DECISIONS
      // §36), so editing one is never refused for it.
      if (data.status === 'open' && before.status !== 'open') assertClosesLater(cols.applications_close_at, 'closesOn');
      // Only the columns that really changed are written and audited. Dates compare as
      // instants, money as numbers ("2500" and "2500.00" are the same amount), the rest as
      // plain values. Nothing changed: no write, no audit row, and the flash says so.
      const changed = Object.fromEntries(
        Object.entries(cols).filter(([k, v]) => {
          const old = before[k];
          if (v instanceof Date || old instanceof Date) return (v ? new Date(v).getTime() : null) !== (old ? new Date(old).getTime() : null);
          if (k === 'funding_available_usd') return (v == null ? null : Number(v)) !== (old == null ? null : Number(old));
          return (v ?? null) !== (old ?? null);
        }),
      );
      if (!Object.keys(changed).length) return { changed: false };
      await trx('open_problems').where({ id: pid }).update({ ...changed, updated_at: trx.fn.now() });
      await audit(
        opts.req ?? null,
        {
          action: 'board.problem_update',
          entityType: 'open_problem',
          entityId: pid,
          before: Object.fromEntries(Object.keys(changed).map((k) => [k, before[k]])),
          after: changed,
          actorUserId: opts.user?.id,
        },
        trx,
      );
      return { changed: true };
    });
  } catch (err) {
    throw fromCheckViolation(err);
  }
}

/**
 * Publish, Close, Reopen or Archive from the Open problems list (admin, brief §2.7
 * "draft, publish, close"; final polish R29), one at a time or through Select more
 * (Unarchive is unarchiveProblem, below, which picks closed or draft).
 * Same rules and audit row as updateProblem: opening needs a scoring criterion, both
 * application dates, and a closing day that has not passed.
 *
 * `opts.from` (Select more) lists the statuses the change may start from, checked under
 * the row lock: from any other status it changes nothing and throws a 409
 * `status_not_allowed` whose details carry the problem's status, so the caller can say
 * why that item was skipped ("still a draft", "still open").
 * @param {number|string} id
 * @param {string} status
 * @param {{req?: object, user?: object, from?: readonly string[]}} [opts]
 * @returns {Promise<{changed: boolean}>}
 */
export async function setProblemStatus(id, status, opts = {}) {
  requireManager(opts);
  const pid = idOf(id, NO_PROBLEM);
  const parsed = z.enum(PROBLEM_STATUSES).safeParse(status);
  if (!parsed.success) throw new HttpError(422, 'invalid_input', 'Choose a status from the list.', { field: 'status' });
  const next = parsed.data;
  try {
    return await db.transaction(async (trx) => {
      const before = await lockProblem(trx, pid);
      if (before.status === next) return { changed: false };
      // Select more passes `from`: the statuses its action may start from. Checked under the
      // row lock, so a problem another admin moved a moment ago is skipped, not changed.
      if (opts.from && !opts.from.includes(before.status)) {
        throw new HttpError(409, 'status_not_allowed', 'That change can’t be made from the problem’s status.', { field: 'status', status: before.status });
      }
      await assertCanOpen(trx, pid, next);
      // Publish and Reopen come from list buttons that carry no dates, so the stored dates
      // must already be there, and the closing day must still be ahead: a problem opened
      // after it would say "open" while the website lists it nowhere and refuses every
      // application (portal.js ACCEPTING), so the button is refused instead (sweep F3).
      if (next === 'open' && (!before.applications_open_at || !before.applications_close_at)) {
        throw new HttpError(422, 'needs_dates', 'Set the days applications open and close first: open the problem and fill them in.', { field: 'status' });
      }
      if (next === 'open') assertClosesLater(before.applications_close_at, 'status');
      await trx('open_problems').where({ id: pid }).update({ status: next, updated_at: trx.fn.now() });
      await audit(
        opts.req ?? null,
        { action: 'board.problem_update', entityType: 'open_problem', entityId: pid, before: { status: before.status }, after: { status: next }, actorUserId: opts.user?.id },
        trx,
      );
      return { changed: true };
    });
  } catch (err) {
    throw fromCheckViolation(err);
  }
}

/**
 * What Unarchive brings each archived problem back as. R29 says "to closed", and a
 * closed problem has a page on the website (portal.js getPublicProblem), so closed is
 * only for a problem that was published before it was archived; one archived as a
 * draft comes back a draft, and Archive then Unarchive never puts a draft on the
 * website past Publish's checks. The status it was archived from is read from the
 * board.problem_update audit row that archived it (both the edit form and the list's
 * buttons write one); with no such row (seeded or older data), a problem counts as
 * published once teams applied to it or its applications opened.
 * @param {import('knex').Knex} conn  db or a transaction
 * @param {Array<{id: number, applications_open_at: Date|string|null}>} rows
 * @returns {Promise<Map<number, 'closed'|'draft'>>}
 */
async function unarchiveTargets(conn, rows) {
  const out = new Map();
  if (!rows.length) return out;
  const ids = rows.map((r) => Number(r.id));
  // The newest "archived" audit row per problem says what status it was archived from
  // (before->>'status'). DISTINCT ON keeps one row per problem, the newest by id.
  const archives = await conn('audit_log')
    .distinctOn('entity_id')
    .where({ action: 'board.problem_update', entity_type: 'open_problem' })
    .whereIn('entity_id', ids.map(String))
    .whereRaw("after->>'status' = 'archived'")
    .orderBy([{ column: 'entity_id' }, { column: 'id', order: 'desc' }])
    .select('entity_id', conn.raw("before->>'status' as from_status"));
  const applied = await conn('applications').whereIn('problem_id', ids).distinct('problem_id');
  const archivedFrom = new Map(archives.map((r) => [Number(r.entity_id), r.from_status]));
  const hasApplications = new Set(applied.map((r) => Number(r.problem_id)));
  for (const r of rows) {
    const id = Number(r.id);
    // No audit row (seeded or older data): treat the problem as published once teams
    // applied to it or its applications ever opened.
    const opened = Boolean(r.applications_open_at) && new Date(r.applications_open_at).getTime() <= Date.now();
    const published = archivedFrom.has(id) ? archivedFrom.get(id) !== 'draft' : hasApplications.has(id) || opened;
    out.set(id, published ? 'closed' : 'draft');
  }
  return out;
}

/**
 * For the Archived view's Unarchive buttons: what each archived problem would come back
 * as ('closed' or 'draft'), so the confirm says whether its page returns to the website.
 * @param {number[]} ids
 * @returns {Promise<Map<number, 'closed'|'draft'>>}
 */
export async function unarchiveStatuses(ids) {
  if (!ids.length) return new Map();
  const rows = await db('open_problems').whereIn('id', ids).where({ status: 'archived' }).select('id', 'applications_open_at');
  return unarchiveTargets(db, rows);
}

/**
 * Unarchive (R29), from the Archived view's row or Select more: back to closed when the
 * problem was published before it was archived, else back to a draft (unarchiveTargets).
 * Audited board.problem_update like any status change. A problem that is not archived
 * changes nothing: 409 `status_not_allowed` with its status (Select more skips it).
 * @returns {Promise<{changed: true, status: 'closed'|'draft'}>}
 */
export async function unarchiveProblem(id, opts = {}) {
  requireManager(opts);
  const pid = idOf(id, NO_PROBLEM);
  return db.transaction(async (trx) => {
    const before = await lockProblem(trx, pid);
    if (before.status !== 'archived') {
      throw new HttpError(409, 'status_not_allowed', 'Only an archived problem can be unarchived.', { field: 'status', status: before.status });
    }
    const next = (await unarchiveTargets(trx, [before])).get(pid);
    await trx('open_problems').where({ id: pid }).update({ status: next, updated_at: trx.fn.now() });
    await audit(
      opts.req ?? null,
      { action: 'board.problem_update', entityType: 'open_problem', entityId: pid, before: { status: 'archived' }, after: { status: next }, actorUserId: opts.user?.id },
      trx,
    );
    return { changed: true, status: next };
  });
}

// ---------------------------------------------------------------------------------
// Rubric criteria

// One rubric criterion (admin). The weight is kept as a string for numeric(4,2): 0.01
// to 99.99. The maximum is a whole number from 1 to 100 (the schema CHECK's range).
const criterionSchema = z.object({
  name: requiredText(120, 'Give the criterion a name, such as “Fit with the problem”.'),
  description: optionalText(1000),
  weight: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : String(v)),
    z
      .string()
      .regex(/^\d{1,2}(\.\d{1,2})?$/, 'Use a weight from 0.01 to 99.99, such as 1, 2 or 1.5.')
      .refine((v) => Number(v) > 0, 'Use a weight from 0.01 to 99.99, such as 1, 2 or 1.5.'),
  ),
  maxScore: z.coerce.number({ error: 'Use a whole number from 1 to 100.' }).int('Use a whole number from 1 to 100.').min(1, 'Use a whole number from 1 to 100.').max(100, 'Use a whole number from 1 to 100.'),
});

const NO_CRITERION = 'That scoring criterion was not found. It may have been removed.';

/**
 * Row locks (SELECT … FOR UPDATE) for the rubric's writes. Locking the problem first
 * serialises every change to one rubric (add, remove, reorder), so two admins can't both
 * remove "the last criterion" of an open problem or number two criteria the same.
 * lockCriterion also checks the criterion belongs to the problem in the address, so a
 * criterion can't be changed through another problem's page.
 */
async function lockCriterion(trx, problemId, criterionId) {
  const row = await trx('rubric_criteria').where({ id: criterionId, problem_id: problemId }).forUpdate().first();
  if (!row) throw new HttpError(404, 'not_found', NO_CRITERION);
  return row;
}

async function lockProblem(trx, problemId) {
  const row = await trx('open_problems').where({ id: problemId }).forUpdate().first();
  if (!row) throw new HttpError(404, 'not_found', NO_PROBLEM);
  return row;
}

/** Add a criterion at the end of the problem's rubric (admin). @returns {Promise<number>} */
export async function addCriterion(problemId, input, opts = {}) {
  requireManager(opts);
  const pid = idOf(problemId, NO_PROBLEM);
  const data = criterionSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    await lockProblem(trx, pid);
    // New criteria go to the end of the list. The problem row lock above makes this
    // max + 1 safe against a second admin adding one at the same moment.
    const { max } = await trx('rubric_criteria').where({ problem_id: pid }).max('sort_order as max').first();
    const [row] = await trx('rubric_criteria')
      .insert({ problem_id: pid, name: data.name, description: data.description, weight: data.weight, max_score: data.maxScore, sort_order: (max ?? 0) + 1 })
      .returning('id');
    await audit(opts.req ?? null, { action: 'board.criterion_create', entityType: 'rubric_criterion', entityId: row.id, after: { problemId: pid, ...data }, actorUserId: opts.user?.id }, trx);
    return row.id;
  });
}

/**
 * Change a criterion (admin). A new weight simply re-weighs every score already given
 * (the average is worked out when it is read). The maximum can't drop below a score
 * someone already gave, or that score would stop meaning anything.
 */
export async function updateCriterion(problemId, criterionId, input, opts = {}) {
  requireManager(opts);
  const pid = idOf(problemId, NO_PROBLEM);
  const cid = idOf(criterionId, NO_CRITERION);
  const data = criterionSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    const before = await lockCriterion(trx, pid, cid);
    // Draft scores count here too: a reviewer's saved draft must stay valid when they
    // come back to submit it. The review_scores_guard trigger refuses scores above the
    // maximum, but only when a score is written, so this is the check for old ones.
    const { highest } = await trx('review_scores').where({ criterion_id: cid }).max('score as highest').first();
    if (highest != null && data.maxScore < highest) {
      throw new HttpError(
        409,
        'max_below_scores',
        `A reviewer already gave this criterion a score of ${highest}, so its maximum can’t be lower than ${highest}.`,
        { field: 'maxScore' },
      );
    }
    const after = { name: data.name, description: data.description, weight: data.weight, max_score: data.maxScore };
    const same = before.name === after.name && (before.description ?? null) === after.description && Number(before.weight) === Number(after.weight) && before.max_score === after.max_score;
    if (same) return { changed: false };
    await trx('rubric_criteria').where({ id: cid }).update({ ...after, updated_at: trx.fn.now() });
    await audit(
      opts.req ?? null,
      {
        action: 'board.criterion_update',
        entityType: 'rubric_criterion',
        entityId: cid,
        before: { name: before.name, description: before.description, weight: before.weight, max_score: before.max_score },
        after,
        actorUserId: opts.user?.id,
      },
      trx,
    );
    return { changed: true };
  });
}

/** What removing a criterion would do, for the confirmation page. */
export async function criterionRemoval(problemId, criterionId) {
  const pid = idOf(problemId, NO_PROBLEM);
  const cid = idOf(criterionId, NO_CRITERION);
  const row = await db('rubric_criteria').where({ id: cid, problem_id: pid }).first();
  if (!row) throw new HttpError(404, 'not_found', NO_CRITERION);
  const { n } = await db('review_scores').where({ criterion_id: cid }).count({ n: '*' }).first();
  return { criterion: toCriterion({ ...row, score_count: Number(n) }), blocked: Number(n) > 0 };
}

/**
 * Remove a criterion (admin). One that reviewers already scored stays: deleting it
 * would quietly change submitted reviews and every weighted score built on them.
 */
export async function removeCriterion(problemId, criterionId, opts = {}) {
  requireManager(opts);
  const pid = idOf(problemId, NO_PROBLEM);
  const cid = idOf(criterionId, NO_CRITERION);
  return db.transaction(async (trx) => {
    const problem = await lockProblem(trx, pid);
    const before = await lockCriterion(trx, pid, cid);
    const { n } = await trx('review_scores').where({ criterion_id: cid }).count({ n: '*' }).first();
    if (Number(n) > 0) {
      throw new HttpError(
        409,
        'criterion_in_use',
        'Reviewers have already scored this criterion, so it can’t be removed. You can lower its weight instead.',
      );
    }
    // An open problem must keep at least one criterion (the same reason it needed one to
    // open). A draft or closed problem may be left with none.
    const { left } = await trx('rubric_criteria').where({ problem_id: pid }).whereNot({ id: cid }).count({ left: '*' }).first();
    if (problem.status === 'open' && Number(left) === 0) {
      throw new HttpError(409, 'last_criterion', 'An open problem needs at least one scoring criterion. Add another one first, or close the problem.');
    }
    await trx('rubric_criteria').where({ id: cid }).delete();
    await audit(opts.req ?? null, { action: 'board.criterion_remove', entityType: 'rubric_criterion', entityId: cid, before: { problemId: pid, name: before.name, weight: before.weight, max_score: before.max_score }, actorUserId: opts.user?.id }, trx);
    return { removed: true };
  });
}

/**
 * Move a criterion one place up or down (admin). Buttons rather than drag and drop, so
 * the order can be changed by keyboard (WCAG 2.5.7). The order is renumbered 1…n each
 * time, so gaps or ties left by the Data screen sort themselves out.
 */
export async function moveCriterion(problemId, criterionId, direction, opts = {}) {
  requireManager(opts);
  const pid = idOf(problemId, NO_PROBLEM);
  const cid = idOf(criterionId, NO_CRITERION);
  const dir = z.enum(['up', 'down'], { error: 'Choose up or down.' }).parse(direction);
  return db.transaction(async (trx) => {
    await lockProblem(trx, pid);
    const ids = await trx('rubric_criteria').where({ problem_id: pid }).orderBy(['sort_order', 'id']).pluck('id');
    const i = ids.indexOf(cid);
    if (i < 0) throw new HttpError(404, 'not_found', NO_CRITERION);
    const j = dir === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= ids.length) return { moved: false };
    [ids[i], ids[j]] = [ids[j], ids[i]];
    // One UPDATE per criterion: a rubric has a handful, and this keeps the code plain.
    for (const [n, id] of ids.entries()) await trx('rubric_criteria').where({ id }).update({ sort_order: n + 1, updated_at: trx.fn.now() });
    await audit(opts.req ?? null, { action: 'board.criterion_move', entityType: 'rubric_criterion', entityId: cid, after: { problemId: pid, direction: dir, order: ids }, actorUserId: opts.user?.id }, trx);
    return { moved: true };
  });
}

// ---------------------------------------------------------------------------------
// The weighted score (§9.10)

/**
 * Each submitted review's weighted score, then their average, per application:
 *   review = Σ(weight × score ÷ max score) ÷ Σ weight   over the criteria it scored
 *   application = the mean of its reviews, as a percentage with one decimal
 * Dividing by each criterion's own maximum puts a 0–5 and a 0–10 criterion on the same
 * footing before the weights apply. Only submitted reviews count (a draft can still
 * change), and never one with a declared conflict of interest. Worked out on every
 * read, never stored (§5.1 "don't store derived values"), so a new weight applies at once.
 * The list, the application page, Home and the tests all read this one query.
 * @param {import('knex').Knex} [conn]
 */
export function weightedScores(conn = db) {
  return conn
    .from(
      conn
        .from('application_reviews as ar')
        .join('review_scores as rs', 'rs.review_id', 'ar.id')
        .join('rubric_criteria as rc', 'rc.id', 'rs.criterion_id')
        .whereNotNull('ar.submitted_at')
        .where('ar.conflict_of_interest', false)
        .groupBy('ar.id', 'ar.application_id')
        .select(
          'ar.id as review_id',
          'ar.application_id',
          conn.raw('sum(rc.weight * rs.score::numeric / rc.max_score) / nullif(sum(rc.weight), 0) as share'),
        )
        .as('r'),
    )
    .groupBy('r.application_id')
    .select('r.application_id', conn.raw('round(avg(r.share) * 100, 1)::float8 as weighted_pct'), conn.raw('count(*)::int as review_count'));
}

/** Weighted score per application id: Map<id, {pct, reviewCount}>. */
export async function weightedScoresFor(applicationIds) {
  if (!applicationIds.length) return new Map();
  const rows = await weightedScores().whereIn('r.application_id', applicationIds);
  return new Map(rows.map((r) => [r.application_id, { pct: r.weighted_pct, reviewCount: r.review_count }]));
}

// ---------------------------------------------------------------------------------
// Applications: what waits on whom

/**
 * The one rule for "waiting for you" (the list's filter, the waiting count above it and
 * the Dashboard's card): an application nobody has decided yet, and
 *   - for an admin, every one of them, because each needs their decision;
 *   - for an editor, the ones they have neither submitted a review for nor declared a
 *     conflict on, so the list empties as they do their part.
 * Raw SQL on `applications as a`, with its one parameter.
 */
export function waitingCondition(user) {
  // Since D4 (R23) only admins hold board.view and board.score, so the editor branch
  // below is not reached today; it stays so the rule still holds if scoring is ever
  // given back to editors. A call with no user (a job) counts as an admin's view.
  if (can(user, 'board.manage') || user?.id == null) {
    return { sql: "a.status in ('submitted','under_review')", bindings: [] };
  }
  return {
    sql: `a.status in ('submitted','under_review') and not exists (
      select 1 from application_reviews mine
      where mine.application_id = a.id and mine.reviewer_id = ?
        and (mine.submitted_at is not null or mine.conflict_of_interest))`,
    bindings: [user.id],
  };
}

/**
 * The waiting line at the top of University board → Open problems (DECISIONS §62; it was
 * on the Applications list until final polish R28): applications waiting for this
 * person. Example applications drop out of the count once example data is hidden (§2.3,
 * the staff-side rule in docs/CONVENTIONS.md); the problems' own lists still show them,
 * and `examplesLeftOut` says how many.
 * Admins also get the progress reports waiting for their review.
 */
export async function waitingCounts(user) {
  const w = waitingCondition(user);
  // `listed` counts every waiting application; `counted` leaves out example ones
  // while example data is hidden (srca_show_example_data(), the same SQL function every
  // view uses). The difference is shown as "not counted here" on the problems page.
  const row = await db('applications as a')
    .whereRaw(w.sql, w.bindings)
    .first(db.raw('count(*)::int as listed'), db.raw('(count(*) filter (where srca_show_example_data() or not a.is_example))::int as counted'));
  const out = { applications: row.counted, examplesLeftOut: row.listed - row.counted, progressReports: null };
  if (can(user, 'board.manage')) {
    // Only admins review progress reports, so only they see this count.
    const r = await reportsWaiting().first(db.raw('(count(*) filter (where srca_show_example_data() or not a.is_example))::int as n'));
    out.progressReports = r.n;
  }
  return out;
}

/** Progress reports waiting for an admin's Accept or Request changes. */
export function reportsWaiting(conn = db) {
  return conn('progress_reports as pr')
    .join('milestones as m', 'm.id', 'pr.milestone_id')
    .join('applications as a', 'a.id', 'm.application_id')
    .where('pr.status', 'submitted')
    .whereNotIn('m.status', ['cancelled', 'funds_released']);
}

// ---------------------------------------------------------------------------------
// Applications: one problem's list, and the detail

/**
 * Every application to one problem (final polish R28: the problem's page lists its
 * applications where the Applications list used to). Waiting ones first, oldest first (a
 * queue); decided ones after, newest first. With each: the weighted score, this
 * person's own review, whether it waits on them (waitingCondition's rule, read from
 * the row) and whether a progress report waits for an admin's review.
 * @param {number|string} problemId
 * @param {{user?: object}} [opts]
 * @returns {Promise<object[]>}
 */
export async function listProblemApplications(problemId, { user } = {}) {
  const pid = idOf(problemId, NO_PROBLEM);
  const manage = can(user, 'board.manage');
  const rows = await db('applications as a')
    .where('a.problem_id', pid)
    .join('crm_contacts as c', 'c.id', 'a.contact_id')
    // The weighted score subquery is joined per application (left join: one with no
    // submitted review gets nulls), and this person's own review row ("mine") is joined
    // on their user id, so one query says what the list needs about them too. user?.id ?? 0
    // matches no reviewer when there is no user (ids start at 1).
    .leftJoin(weightedScores().as('w'), 'w.application_id', 'a.id')
    .leftJoin('application_reviews as mine', (j) => j.on('mine.application_id', 'a.id').andOnVal('mine.reviewer_id', user?.id ?? 0))
    // Waiting applications first, oldest first (they are a queue); decided ones after,
    // newest first.
    .orderByRaw(
      "case when a.status in ('submitted','under_review') then 0 else 1 end, case when a.status in ('submitted','under_review') then a.submitted_at end asc, a.submitted_at desc, a.id desc",
    )
    .select(
      'a.id',
      'a.team_name',
      'a.university_name',
      'a.status',
      'a.submitted_at',
      'a.decided_at',
      'a.requested_amount_usd',
      'a.kind',
      'a.is_published',
      'a.is_example',
      'c.name as contact_name',
      'w.weighted_pct',
      'w.review_count',
      'mine.submitted_at as my_submitted_at',
      'mine.conflict_of_interest as my_conflict',
      'mine.id as my_review_id',
      db.raw(
        `exists (select 1 from progress_reports pr join milestones m on m.id = pr.milestone_id
          where m.application_id = a.id and pr.status = 'submitted' and m.status not in ('cancelled','funds_released')) as report_waiting`,
      ),
    );
  return rows.map((r) => {
    // Where this person's own review stands: none, draft, submitted, or a declared conflict.
    const myReview = r.my_conflict ? 'conflict' : r.my_submitted_at ? 'submitted' : r.my_review_id ? 'draft' : 'none';
    const undecided = UNDECIDED.includes(r.status);
    return {
      id: r.id,
      teamName: r.team_name,
      universityName: r.university_name,
      status: r.status,
      statusLabel: APPLICATION_STATUS_LABELS[r.status] ?? r.status,
      submittedAt: r.submitted_at,
      decidedAt: r.decided_at,
      requestedText: usd(r.requested_amount_usd),
      isSubmission: r.kind === 'submission',
      isPublished: r.is_published,
      isExample: r.is_example,
      contactName: r.contact_name,
      weightedPct: r.weighted_pct ?? null,
      reviewCount: r.review_count ?? 0,
      myReview,
      undecided,
      // waitingCondition's rule: an admin decides every undecided one; an editor is
      // waited on until they submit a review or declare a conflict.
      waitingForYou: undecided && (manage || (myReview !== 'submitted' && myReview !== 'conflict')),
      reportWaiting: manage && Boolean(r.report_waiting),
    };
  });
}

const NO_APPLICATION = 'That application was not found.';

/**
 * Lock one application row (FOR UPDATE) for a write, or 404. Every state change on an
 * application (review, conflict, decision, publish, link, complete, new milestone) takes
 * this lock first, so the "already decided" and "only an approved team" checks read the
 * status no other transaction is about to change.
 */
async function lockApplication(trx, id) {
  const row = await trx('applications').where({ id }).forUpdate().first();
  if (!row) throw new HttpError(404, 'not_found', NO_APPLICATION);
  return row;
}

// Free text as paragraphs of lines: a blank line starts a paragraph, a single line
// break stays a <br>. The views print each line escaped, so no HTML from a team or a
// reviewer is ever trusted.
const paragraphs = (text) =>
  String(text ?? '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => p.split('\n'));

/**
 * A proposal or report file (media row joined to its link row) as the application page
 * lists it. The link goes to /media/:id, which serves board files only to board.view
 * holders (routes/media.js). `removed` marks a file soft-deleted (a report file replaced
 * by a re-sent report, or a file deleted on the Data screen): staff still see its name.
 */
function fileOf(r) {
  return {
    mediaId: r.media_id,
    href: `/media/${r.media_id}`,
    label: r.caption || r.alt_text || (r.mime_type === 'application/pdf' ? 'PDF file' : 'Image file'),
    typeLabel: r.mime_type === 'application/pdf' ? 'PDF' : r.mime_type === 'image/png' ? 'PNG image' : 'JPEG image',
    sizeText: r.byte_size >= 1_048_576 ? `${(r.byte_size / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(r.byte_size / 1024))} KB`,
    removed: Boolean(r.deleted_at),
  };
}

/** Committed (every milestone not cancelled) and released (funds released), §9.10. */
function totalsOf(milestones) {
  let committed = 0;
  let released = 0;
  for (const m of milestones) {
    // Cents as integers: the amounts are numeric(12,2) strings, never floats added up.
    const cents = Math.round(Number(m.amountUsd) * 100);
    if (m.status !== 'cancelled') committed += cents;
    if (m.status === 'funds_released') released += cents;
  }
  return { committed: committed / 100, released: released / 100, committedText: usd(committed / 100), releasedText: usd(released / 100) };
}

/**
 * Everything the application page shows: the team, their proposal and files, the CRM
 * record and lead contact, the rubric, every review, the weighted score, the decision,
 * milestones with their progress reports, and the linked project.
 * @param {number|string} id
 * @param {{user?: object}} [opts]
 */
export async function getApplication(id, { user } = {}) {
  const aid = idOf(id, NO_APPLICATION);
  const tz = await staffTz();
  const row = await db('applications as a')
    .join('open_problems as p', 'p.id', 'a.problem_id')
    .join('pillars as pl', 'pl.id', 'p.pillar_id')
    .join('crm_contacts as c', 'c.id', 'a.contact_id')
    .join('crm_records as r', 'r.id', 'a.record_id')
    .leftJoin('projects as pj', 'pj.id', 'a.project_id')
    .leftJoin('users as d', 'd.id', 'a.decided_by')
    .where('a.id', aid)
    .first(
      'a.*',
      'p.title as problem_title',
      'p.status as problem_status',
      'pl.name as pillar_name',
      'c.name as contact_name',
      'c.email as contact_email',
      'c.role_title as contact_role',
      'r.display_name as record_name',
      'r.relationship_type as record_type',
      'pj.name as project_name',
      'pj.is_example as project_is_example',
      db.raw("case when pj.deleted_at is not null then 'deleted' when pj.is_draft then 'draft' end as project_not_live"),
      db.raw("coalesce(nullif(d.display_name, ''), d.email::text) as decided_by_name"),
    );
  if (!row) throw new HttpError(404, 'not_found', NO_APPLICATION);

  // Six independent reads at once: the rubric, the proposal files, every review with its
  // reviewer's name, every score, the weighted score, and the milestones each joined to
  // its (at most one) progress report and the names of who approved and who reviewed.
  const [criteriaRows, files, reviewRows, scoreRows, weighted, milestoneRows] = await Promise.all([
    criteriaFor(db, row.problem_id),
    db('application_files as af')
      .join('media as m', 'm.id', 'af.media_id')
      .where('af.application_id', aid)
      .orderBy(['af.created_at', 'm.id'])
      .select('af.media_id', 'm.mime_type', 'm.byte_size', 'm.caption', 'm.alt_text', 'm.deleted_at'),
    db('application_reviews as ar')
      .join('users as u', 'u.id', 'ar.reviewer_id')
      .where('ar.application_id', aid)
      .orderByRaw('ar.submitted_at nulls last, ar.id')
      .select('ar.*', db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as reviewer_name")),
    db('review_scores as rs')
      .join('application_reviews as ar', 'ar.id', 'rs.review_id')
      .where('ar.application_id', aid)
      .select('rs.review_id', 'rs.criterion_id', 'rs.score', 'rs.comment'),
    weightedScoresFor([aid]),
    db('milestones as m')
      .leftJoin('progress_reports as pr', 'pr.milestone_id', 'm.id')
      .leftJoin('users as ap', 'ap.id', 'm.approved_by')
      .leftJoin('users as rv', 'rv.id', 'pr.reviewer_id')
      .where('m.application_id', aid)
      .orderBy(['m.seq', 'm.id'])
      .select(
        'm.*',
        'pr.id as report_id',
        'pr.body as report_body',
        'pr.status as report_status',
        'pr.submitted_at as report_submitted_at',
        'pr.reviewed_at as report_reviewed_at',
        'pr.reviewer_comment as report_comment',
        db.raw("coalesce(nullif(ap.display_name, ''), ap.email::text) as approved_by_name"),
        db.raw("coalesce(nullif(rv.display_name, ''), rv.email::text) as reviewer_name"),
      ),
  ]);

  const reportIds = milestoneRows.map((m) => m.report_id).filter(Boolean);
  // The report files for every milestone in one query, then shared out below.
  const reportFiles = reportIds.length
    ? await db('progress_report_files as pf')
        .join('media as m', 'm.id', 'pf.media_id')
        .whereIn('pf.progress_report_id', reportIds)
        .orderBy(['pf.created_at', 'm.id'])
        .select('pf.progress_report_id', 'pf.media_id', 'm.mime_type', 'm.byte_size', 'm.caption', 'm.alt_text', 'm.deleted_at')
    : [];

  const criteria = criteriaRows.map(toCriterion);
  // Scores grouped by review, then by criterion, so the view can look one up as
  // review.scores[criterionId].
  const scoresByReview = new Map();
  for (const s of scoreRows) {
    if (!scoresByReview.has(s.review_id)) scoresByReview.set(s.review_id, new Map());
    scoresByReview.get(s.review_id).set(s.criterion_id, { score: s.score, comment: s.comment });
  }
  const reviews = reviewRows.map((r) => ({
    id: r.id,
    reviewerId: r.reviewer_id,
    reviewerName: r.reviewer_name,
    isMine: user?.id != null && r.reviewer_id === user.id,
    conflict: r.conflict_of_interest,
    submitted: Boolean(r.submitted_at),
    submittedAt: r.submitted_at,
    recommendation: r.recommendation,
    recommendationLabel: r.recommendation ? RECOMMENDATION_LABELS[r.recommendation] : null,
    overallComment: r.overall_comment,
    scores: Object.fromEntries([...(scoresByReview.get(r.id) ?? new Map())].map(([cid, v]) => [cid, v])),
  }));
  const mine = reviews.find((r) => r.isMine) ?? null;

  const milestones = milestoneRows.map((m) => ({
    id: m.id,
    seq: m.seq,
    title: m.title,
    description: m.description,
    dueOn: m.due_date,
    dueText: formatDay(m.due_date, { long: true }),
    amountUsd: m.amount_usd,
    amountText: usd(m.amount_usd),
    status: m.status,
    statusLabel: MILESTONE_STATUS_LABELS[m.status] ?? m.status,
    editable: EDITABLE_MILESTONE.includes(m.status),
    open: OPEN_MILESTONE.includes(m.status),
    approvedByName: m.approved_by_name,
    approvedAt: m.approved_at,
    releasedOn: m.released_at ? dayIn(tz, m.released_at) : null,
    releasedText: m.released_at ? formatDay(dayIn(tz, m.released_at), { long: true }) : null,
    releaseReference: m.release_reference,
    report: m.report_id
      ? {
          id: m.report_id,
          body: m.report_body,
          paragraphs: paragraphs(m.report_body),
          status: m.report_status,
          statusLabel: REPORT_STATUS_LABELS[m.report_status] ?? m.report_status,
          submittedAt: m.report_submitted_at,
          reviewedAt: m.report_reviewed_at,
          reviewerName: m.reviewer_name,
          comment: m.report_comment,
          files: reportFiles.filter((f) => f.progress_report_id === m.report_id).map(fileOf),
        }
      : null,
  }));

  return {
    id: row.id,
    problem: { id: row.problem_id, title: row.problem_title, status: row.problem_status, pillarName: row.pillar_name },
    recordId: row.record_id,
    recordName: row.record_name,
    contact: { id: row.contact_id, name: row.contact_name, email: row.contact_email, role: row.contact_role },
    // 'submission': finished work on a problem with no funding, so no team size, amount
    // or dates, and possibly a link (team request, 2026-12-01).
    kind: row.kind,
    isSubmission: row.kind === 'submission',
    teamName: row.team_name,
    universityName: row.university_name,
    program: row.program,
    facultyAdvisor: row.faculty_advisor,
    teamSize: row.team_size,
    proposalSummary: row.proposal_summary,
    proposalParagraphs: paragraphs(row.proposal_summary),
    workLink: row.work_link ?? null,
    requestedAmountUsd: row.requested_amount_usd,
    requestedText: usd(row.requested_amount_usd),
    proposedStart: row.proposed_start,
    proposedEnd: row.proposed_end,
    proposedText: row.proposed_start ? `${formatDay(row.proposed_start, { long: true })} to ${formatDay(row.proposed_end, { long: true })}` : '',
    status: row.status,
    statusLabel: APPLICATION_STATUS_LABELS[row.status] ?? row.status,
    undecided: UNDECIDED.includes(row.status),
    funded: FUNDED.includes(row.status),
    submittedAt: row.submitted_at,
    decidedAt: row.decided_at,
    decidedByName: row.decided_by_name,
    decisionNote: row.decision_note,
    decisionParagraphs: paragraphs(row.decision_note),
    projectId: row.project_id,
    projectName: row.project_name,
    projectIsExample: row.project_is_example ?? false,
    // D8: a link kept to a project that later became a draft or went to Recently deleted.
    projectNotLive: row.project_not_live ?? null,
    isPublished: row.is_published,
    isExample: row.is_example,
    updatedAt: row.updated_at,
    files: files.map(fileOf),
    criteria,
    reviews,
    mine,
    weighted: weighted.get(row.id) ?? null,
    milestones,
    totals: totalsOf(milestones),
    // Mark as completed is offered once no milestone still has work ahead of it
    // (completeApplication checks the same under a lock).
    canComplete: row.status === 'approved' && milestones.every((m) => !m.open),
  };
}

// ---------------------------------------------------------------------------------
// Scoring (editors and admins)

/**
 * Lock an application that is still waiting for its decision, or refuse: 409
 * `already_decided` once it is approved or declined, because scoring closes at the
 * decision (DECISIONS §36).
 */
async function lockUndecided(trx, applicationId) {
  const app = await lockApplication(trx, applicationId);
  if (!UNDECIDED.includes(app.status)) {
    throw new HttpError(409, 'already_decided', 'A decision has already been made on this application, so reviews are closed.');
  }
  return app;
}

/**
 * The scoring form's schema for this rubric. Boxes are named score_<criterion id> and
 * comment_<criterion id> (the form posts flat fields). A blank score is "not scored
 * yet", which a draft may have and a submitted review may not.
 */
function reviewSchema(criteria, submit) {
  const shape = {
    recommendation: z.preprocess((v) => (v === '' || v === undefined || v === null ? null : v), z.enum(RECOMMENDATIONS, { error: 'Choose a recommendation.' }).nullable()),
    overallComment: optionalText(4000),
  };
  for (const c of criteria) {
    const message = `Give a whole number from 0 to ${c.max_score}.`;
    shape[`score_${c.id}`] = z.preprocess(
      (v) => (v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ? null : typeof v === 'string' ? v.trim() : v),
      z.coerce.number({ error: message }).int(message).min(0, message).max(c.max_score, message).nullable(),
    );
    shape[`comment_${c.id}`] = optionalText(2000);
  }
  return z.object(shape).superRefine((v, ctx) => {
    if (!submit) return;
    if (!criteria.length) {
      ctx.addIssue({ code: 'custom', path: ['_form'], message: 'This problem has no scoring criteria yet, so the review can’t be submitted. Ask an admin to add them.' });
    }
    for (const c of criteria) {
      if (v[`score_${c.id}`] == null) ctx.addIssue({ code: 'custom', path: [`score_${c.id}`], message: 'Score this criterion before you submit, or save the review as a draft.' });
    }
    if (!v.recommendation) ctx.addIssue({ code: 'custom', path: ['recommendation'], message: 'Choose a recommendation before you submit.' });
  });
}

/**
 * Save the signed-in person's review (editors and admins, §9.10). `submit` makes it
 * count toward the weighted score; saving without it keeps (or turns) it into a draft
 * that counts for nothing yet. The first review saved moves a new application to
 * "Being reviewed".
 * @param {number|string} applicationId
 * @param {object} input form fields (see reviewSchema), plus submit ('1' or true)
 * @returns {Promise<{reviewId: number, submitted: boolean}>}
 */
export async function saveReview(applicationId, input = {}, opts = {}) {
  const actor = requireScorer(opts);
  const aid = idOf(applicationId, NO_APPLICATION);
  const submit = ticked.parse(input.submit);
  try {
    return await db.transaction(async (trx) => {
      const app = await lockUndecided(trx, aid);
      // The rubric is read FOR KEY SHARE (sweep F4). updateCriterion holds its criterion
      // FOR UPDATE from its check of the highest score to its commit, so a score saved
      // meanwhile waits here and is then checked against the new maximum (reviewSchema
      // refuses one above it); an updateCriterion that comes second waits for this
      // review and sees its scores (409 max_below_scores). The review_scores_guard
      // trigger reads max_score without a lock, so without this a score could be kept
      // above a maximum lowered at the same moment. KEY SHARE does not block the
      // reorder's plain UPDATEs (moveCriterion).
      const criteria = await trx('rubric_criteria').where({ problem_id: app.problem_id }).orderBy(['sort_order', 'id']).forKeyShare().select('id', 'max_score', 'name');
      // One review per person per application (UNIQUE in the schema): an existing one is
      // updated, otherwise one is inserted. Locked so a double click can't race itself.
      const existing = await trx('application_reviews').where({ application_id: aid, reviewer_id: actor.id }).forUpdate().first();
      if (existing?.conflict_of_interest) {
        throw new HttpError(403, 'conflict_of_interest', 'You declared a conflict of interest for this application, so you can’t score it.');
      }
      const data = reviewSchema(criteria, submit).parse(input);
      const fields = {
        recommendation: data.recommendation,
        overall_comment: data.overallComment,
        submitted_at: submit ? trx.fn.now() : null,
        updated_at: trx.fn.now(),
      };
      // submitted_at set means "counts toward the score"; null means a draft. Saving a
      // submitted review as a draft clears it, which takes it out of the score again.
      const [review] = existing
        ? await trx('application_reviews').where({ id: existing.id }).update(fields).returning('id')
        : await trx('application_reviews').insert({ application_id: aid, reviewer_id: actor.id, ...fields }).returning('id');

      const scores = {};
      // Each criterion: a blank box removes any earlier score (a draft may be partial); a
      // number is inserted, or replaces the earlier one (ON CONFLICT … MERGE). The
      // review_scores_guard trigger checks the maximum and the conflict flag again.
      for (const c of criteria) {
        const score = data[`score_${c.id}`];
        if (score == null) {
          await trx('review_scores').where({ review_id: review.id, criterion_id: c.id }).delete();
          continue;
        }
        scores[c.id] = score;
        await trx('review_scores')
          .insert({ review_id: review.id, criterion_id: c.id, score, comment: data[`comment_${c.id}`] })
          .onConflict(['review_id', 'criterion_id'])
          .merge({ score, comment: data[`comment_${c.id}`], updated_at: trx.fn.now() });
      }
      // The first review saved, draft or submitted, moves a New application to Being reviewed.
      if (app.status === 'submitted') await trx('applications').where({ id: aid }).update({ status: 'under_review', updated_at: trx.fn.now() });
      await audit(
        opts.req ?? null,
        {
          action: submit ? 'board.review_submit' : 'board.review_save',
          entityType: 'application',
          entityId: aid,
          before: existing ? { submitted: Boolean(existing.submitted_at), recommendation: existing.recommendation } : null,
          after: { reviewId: review.id, submitted: submit, recommendation: data.recommendation, scores },
          actorUserId: opts.user?.id,
        },
        trx,
      );
      return { reviewId: review.id, submitted: submit };
    });
  } catch (err) {
    throw fromCheckViolation(err);
  }
}

/**
 * Tick or untick "I have a conflict of interest" (§4 note 2, §9.10). Ticking it removes
 * the person's scores, recommendation and comment in the same transaction (audited, with
 * how many scores went), because a declared conflict must not keep feeding the weighted
 * score; the schema refuses the tick while scores remain. Unticking is allowed until the
 * decision, for a box ticked by mistake; both are in the audit log.
 * @returns {Promise<{changed: boolean, scoresRemoved: number}>}
 */
export async function setConflictOfInterest(applicationId, input = {}, opts = {}) {
  const actor = requireScorer(opts);
  const aid = idOf(applicationId, NO_APPLICATION);
  const conflict = ticked.parse(input.conflict);
  return db.transaction(async (trx) => {
    await lockUndecided(trx, aid);
    const existing = await trx('application_reviews').where({ application_id: aid, reviewer_id: actor.id }).forUpdate().first();
    // Already in the state asked for: nothing to do and nothing audited.
    if ((existing?.conflict_of_interest ?? false) === conflict) return { changed: false, scoresRemoved: 0 };
    let scoresRemoved = 0;
    if (conflict) {
      // Order matters: the scores go first, because the application_reviews_conflict_guard
      // trigger refuses the tick while any score remains. The recommendation and comment go
      // too (the schema's CHECK refuses a recommendation with a conflict).
      if (existing) scoresRemoved = await trx('review_scores').where({ review_id: existing.id }).delete();
      const fields = { conflict_of_interest: true, recommendation: null, overall_comment: null, submitted_at: null, updated_at: trx.fn.now() };
      if (existing) await trx('application_reviews').where({ id: existing.id }).update(fields);
      else await trx('application_reviews').insert({ application_id: aid, reviewer_id: actor.id, ...fields });
    } else {
      await trx('application_reviews').where({ id: existing.id }).update({ conflict_of_interest: false, updated_at: trx.fn.now() });
    }
    await audit(
      opts.req ?? null,
      {
        action: conflict ? 'board.review_conflict' : 'board.review_conflict_withdraw',
        entityType: 'application',
        entityId: aid,
        before: existing ? { conflict: existing.conflict_of_interest, submitted: Boolean(existing.submitted_at), recommendation: existing.recommendation } : null,
        after: { conflict, scoresRemoved },
        actorUserId: opts.user?.id,
      },
      trx,
    );
    return { changed: true, scoresRemoved };
  });
}

// ---------------------------------------------------------------------------------
// Emails to the team (§13), each with a fresh portal link

/** The owner's word for a token value when emails.js declares it, else the default. */
function emailWord(helpers, { key, fallback }) {
  if (!isDeclared(key)) return fallback;
  return helpers.value(key) || fallback;
}

/**
 * Email the team's lead contact one or more messages that share one fresh link (each
 * new link replaces the last, so two emails sent together must carry the same one).
 * Never throws: a decision or review that was saved stays saved, and each result
 * (email_log status) is reported back. Data is minimal (§15): the greeting name only
 * when it reads like one, the problem's title, the outcome and the link; notes and
 * comments are read on the private page, not in the inbox.
 *
 * The link is replaced only when an email carries it: with no address on file nothing
 * is issued, and when no message went out (failed, held or capped) the team's previous
 * link is put back, so it keeps working and "Email me a new link" from it still sends
 * one (sweep F1).
 * @param {number} applicationId
 * @param {Array<{templateKey: string, data: object|((helpers) => object), related: {type: string, id: number}}>} messages
 * @returns {Promise<Array<{status: 'logged'|'sent'|'failed'|'capped'|'held'|'suppressed', error?: string}>>}
 */
async function emailTeam(applicationId, messages) {
  let prepared;
  // The link this call issued and the one it replaced, so a batch that sent nothing
  // can put the old one back (restoreLink below).
  let rotation;
  try {
    // The lead contact's name and email, the problem's title (all an email needs), and
    // the team's current link (its hash and expiry), kept in case nothing is sent.
    const row = await db('applications as a')
      .join('crm_contacts as c', 'c.id', 'a.contact_id')
      .join('open_problems as p', 'p.id', 'a.problem_id')
      .where('a.id', applicationId)
      .first('c.name', 'c.email', 'p.title', 'a.access_token_hash as oldHash', 'a.access_token_expires_at as oldExpiresAt');
    // A lead contact whose address was removed in Contacts has none: say so for each
    // message rather than let sendEmail's input check throw after the commit (FA-5).
    // Checked before a link is issued, so the team's current link keeps working.
    // (`row` is undefined for an application that does not exist: the TypeError is
    // caught below as "could not be prepared".)
    if (!row.email) {
      // Logged without any address (there is none, and none may be logged anyway).
      log.warn({ applicationId }, 'board: the team has no email address on file');
      return messages.map(() => ({ status: 'failed', error: NO_TEAM_ADDRESS }));
    }
    const helpers = helpersFor({ cmsContent: await loadContent() });
    const name = greetingName(row.name) ?? helpers.value(GREETING_FALLBACK_KEY);
    // Only a hash of each link is stored (§9.10), so an email can't repeat the link the
    // team already has: the portal service, which owns the token rules, issues a new
    // one and the previous link stops working.
    //
    // The cost, accepted on purpose: only the newest email's link works, even when
    // emails follow each other closely (Approve, then a milestone already within 14
    // days of its due date, sends the "report due" email seconds after the decision
    // and replaces its link). Holding an email back to spare the earlier link would
    // delay the team's news, and an email can't skip the link, because each applicant
    // template in Website → Emails is built around one. Keeping several links alive
    // would need a table of link hashes, where §5.2 decides one
    // applications.access_token_hash. A replaced link opens the portal's "This link no
    // longer works" page, which says why and emails a fresh link to the lead contact.
    //
    // Issued last, after everything that could fail before a send, so a "could not be
    // prepared" result never leaves the team without a working link.
    const { token, url: link } = await issueToken(applicationId);
    rotation = { hash: hashToken(token), oldHash: row.oldHash, oldExpiresAt: row.oldExpiresAt };
    prepared = { to: row.email, base: { name, problem: row.title, link }, helpers };
  } catch (err) {
    // Message text only: the error may quote the address, which never goes to the log.
    log.error({ error: { message: String(err?.message ?? '').slice(0, 200), code: err?.code }, applicationId }, 'board: could not prepare the email to the team');
    return messages.map(() => ({ status: 'failed', error: 'The email could not be prepared.' }));
  }
  const results = [];
  for (const m of messages) {
    try {
      // A message's data may need the CMS helpers (the decision word), so it can be a
      // function of them. sendEmail renders the CMS template, writes the email_log row and
      // sends through SES (or only logs, with EMAIL_MODE=log).
      const words = typeof m.data === 'function' ? m.data(prepared.helpers) : m.data;
      results.push(await sendEmail({ to: prepared.to, templateKey: m.templateKey, data: { ...prepared.base, ...words }, related: m.related }));
    } catch (err) {
      // The decision or report is already saved: a send can never undo it or abort the
      // daily job's loop over the other teams.
      log.error({ error: { message: String(err?.message ?? '').slice(0, 200), code: err?.code }, applicationId }, 'board: could not send the email to the team');
      results.push({ status: 'failed', error: 'The email could not be sent.' });
    }
  }
  // Only 'sent' and 'logged' mean an email went out (sendEmail's contract). When none
  // did, no email carries the new link, so the team's previous one is put back.
  // Nothing retries a held board email later, so the new link is never needed again.
  if (!results.some((r) => r.status === 'sent' || r.status === 'logged')) await restoreLink(applicationId, rotation);
  return results;
}

/**
 * Put an application's previous portal link back after an emailTeam batch that sent
 * nothing. Guarded by the hash emailTeam issued: if another email or "Email me a new
 * link" has replaced the link since, that newer link stays. Never throws (the decision
 * is saved either way); a failure is logged without the link.
 */
async function restoreLink(applicationId, rotation) {
  try {
    await db('applications')
      .where({ id: applicationId, access_token_hash: rotation.hash })
      .update({ access_token_hash: rotation.oldHash, access_token_expires_at: rotation.oldExpiresAt });
  } catch (err) {
    log.error({ error: { message: String(err?.message ?? '').slice(0, 200), code: err?.code }, applicationId }, 'board: could not put the team’s previous link back');
  }
}

/** The emailTeam result's words when the lead contact has no address (FA-5). */
export const NO_TEAM_ADDRESS = 'The team has no email address on file.';

// ---------------------------------------------------------------------------------
// Decisions (admin)

// The decision form: Approve or Decline, and a note for the team. Declining needs the
// note (the team reads it on their private page); approving may leave it empty.
const decisionSchema = z
  .object({
    decision: z.enum(['approve', 'decline'], { error: 'Choose Approve or Decline.' }),
    note: optionalText(4000),
  })
  .superRefine((v, ctx) => {
    if (v.decision === 'decline' && !v.note) {
      ctx.addIssue({ code: 'custom', path: ['note'], message: 'Write a short note for the team explaining the decision. They read it on their private page.' });
    }
  });

/**
 * A CRM timeline line on the team's record, so the conversation shows there too (§9.10).
 * It names the team, the problem and the decision, which are for people who may open the
 * board: `board_only` keeps it from anyone without board.view, such as a View only
 * account (final polish R55; the contact timeline leaves these out for them).
 */
async function crmNote(trx, recordId, authorId, body) {
  await trx('crm_notes').insert({ record_id: recordId, author_id: authorId ?? null, kind: 'system', body, board_only: true });
  await trx('crm_records').where({ id: recordId }).update({ last_activity_at: trx.fn.now() });
}

/**
 * Approve or decline (admin, §9.10), once. Either way the team is emailed with a fresh
 * link to their page, where they read the note. An admin who declared a conflict of
 * interest on this application leaves the decision to another admin: the same reason
 * that keeps them from scoring it.
 * @returns {Promise<{status: string, email: {status: string}}>}
 */
export async function decideApplication(applicationId, input = {}, opts = {}) {
  const actor = requireManager(opts);
  const aid = idOf(applicationId, NO_APPLICATION);
  const data = decisionSchema.parse(input ?? {});
  const status = data.decision === 'approve' ? 'approved' : 'declined';
  const app = await db.transaction(async (trx) => {
    const before = await lockUndecided(trx, aid);
    // §4 note 2 applies to deciding as well as scoring.
    const conflict = await trx('application_reviews').where({ application_id: aid, reviewer_id: actor.id, conflict_of_interest: true }).first('id');
    if (conflict) {
      throw new HttpError(403, 'conflict_of_interest', 'You declared a conflict of interest for this application, so another admin needs to make the decision.');
    }
    await trx('applications').where({ id: aid }).update({ status, decided_by: actor.id, decided_at: trx.fn.now(), decision_note: data.note, updated_at: trx.fn.now() });
    const problem = await trx('open_problems').where({ id: before.problem_id }).first('title');
    await crmNote(
      trx,
      before.record_id,
      actor.id,
      `University board: ${nameOf(actor)} ${status === 'approved' ? 'approved' : 'declined'} the application from “${before.team_name}” for “${problem.title}”. The lead contact was emailed a new link to the team’s page.`,
    );
    await audit(
      opts.req ?? null,
      {
        action: status === 'approved' ? 'board.application_approve' : 'board.application_decline',
        entityType: 'application',
        entityId: aid,
        before: { status: before.status },
        after: { status, note: data.note },
        actorUserId: opts.user?.id,
      },
      trx,
    );
    return before;
  });
  // After the commit: the decision is final before anyone is told, and a failed email
  // can't undo it. The route turns the result into the flash's last sentence.
  const [email] = await emailTeam(app.id, [
    {
      templateKey: 'applicant_decision',
      data: (h) => ({ decision: emailWord(h, status === 'approved' ? EMAIL_WORDS.approved : EMAIL_WORDS.declined) }),
      related: { type: 'application', id: app.id },
    },
  ]);
  return { status, email };
}

/**
 * "Show on the public site" (§9.10): only a funded team can appear among the funded
 * teams on Get involved → Universities; taking one off is always allowed.
 */
export async function setPublished(applicationId, input = {}, opts = {}) {
  requireManager(opts);
  const aid = idOf(applicationId, NO_APPLICATION);
  const published = ticked.parse(input.published);
  return db.transaction(async (trx) => {
    const app = await lockApplication(trx, aid);
    // No change, no audit row.
    if (app.is_published === published) return { changed: false, published };
    if (published && !FUNDED.includes(app.status)) {
      throw new HttpError(409, 'not_funded', 'Only an approved team can be shown on the public site.');
    }
    await trx('applications').where({ id: aid }).update({ is_published: published, updated_at: trx.fn.now() });
    await audit(
      opts.req ?? null,
      { action: published ? 'board.application_publish' : 'board.application_unpublish', entityType: 'application', entityId: aid, before: { isPublished: app.is_published }, after: { isPublished: published }, actorUserId: opts.user?.id },
      trx,
    );
    return { changed: true, published };
  });
}

/**
 * The projects a funded team can be linked to: live ones only (D8: not a draft, not in
 * Recently deleted), plus the project the team is linked to now (`currentId`) whatever
 * its state, so the form shows that link as chosen and saving it again keeps it
 * (linkProject changes nothing for the same id). `notLive` is 'draft' or 'deleted' for
 * that one, else null.
 * @param {{currentId?: number|null}} [opts]
 */
export function projectChoices({ currentId = null } = {}) {
  return db('projects as p')
    // Live projects (LIVE_PROJECT_SQL: not a draft, not in Recently deleted), OR the one
    // already linked, so the select shows the current link even when that project has
    // since become a draft or been deleted.
    .where((q) => {
      q.whereRaw(LIVE_PROJECT_SQL);
      if (currentId) q.orWhere('p.id', currentId);
    })
    .orderBy(['p.name', 'p.id'])
    .select('p.id', 'p.name', 'p.status', 'p.is_example as isExample', db.raw("case when p.deleted_at is not null then 'deleted' when p.is_draft then 'draft' end as \"notLive\""));
}

/**
 * Link a funded team to a project (§9.10 "so check-ins and the Project board track it"),
 * or remove the link with an empty choice.
 */
export async function linkProject(applicationId, input = {}, opts = {}) {
  requireManager(opts);
  const aid = idOf(applicationId, NO_APPLICATION);
  // An empty choice ("No project") removes the link; anything else must be a positive id.
  const projectId = z.preprocess((v) => (v === '' || v === undefined || v === null ? null : v), positiveId.nullable()).parse(input.projectId);
  return db.transaction(async (trx) => {
    const app = await lockApplication(trx, aid);
    if (!FUNDED.includes(app.status)) throw new HttpError(409, 'not_funded', 'Only an approved team can be linked to a project.');
    // Saving the current link again (even to a project that is no longer live) changes
    // nothing, so it is never refused.
    if ((app.project_id ?? null) === projectId) return { changed: false };
    // Only a live project (D8): a draft or a deleted project is not offered, nor taken.
    if (projectId && !(await trx('projects as p').where('p.id', projectId).whereRaw(LIVE_PROJECT_SQL).first('p.id'))) {
      throw new HttpError(422, 'invalid_input', 'Choose a project from the list.', { field: 'projectId' });
    }
    await trx('applications').where({ id: aid }).update({ project_id: projectId, updated_at: trx.fn.now() });
    await audit(opts.req ?? null, { action: 'board.application_link_project', entityType: 'application', entityId: aid, before: { projectId: app.project_id }, after: { projectId }, actorUserId: opts.user?.id }, trx);
    return { changed: true };
  });
}

/**
 * "Or create one" (§9.10): a new project for the team, through the projects service so
 * it gets its type's check-in plan like any other (§9.6), then linked. It starts as
 * Planned and off the website; staff make it public from Projects when there is
 * something to show. An example application makes an example project (§2.3).
 * @returns {Promise<{projectId: number}>}
 */
export async function createProjectForApplication(applicationId, input = {}, opts = {}) {
  requireManager(opts);
  requireCapability(opts, 'projects.edit', 'You do not have permission to add projects.');
  const aid = idOf(applicationId, NO_APPLICATION);
  // The check, the new project and the link are one transaction under the application's
  // row lock (createProject runs inside it as a savepoint). Two posts of this form at
  // the same moment (a double click) then run one after the other: the second waits,
  // sees the link the first made and gets 409 already_linked, so no second project is
  // left live, planned and unlinked with its own check-ins (sweep F2). A refusal after
  // the project was made (a link that can't be written) rolls the project back too.
  return db.transaction(async (trx) => {
    const app = await lockApplication(trx, aid);
    if (!FUNDED.includes(app.status)) throw new HttpError(409, 'not_funded', 'Only an approved team can be linked to a project.');
    if (app.project_id) throw new HttpError(409, 'already_linked', 'This team is already linked to a project. Remove that link first.');
    const { project } = await createProject({ ...input, status: 'planned', isPublished: false, isExample: app.is_example }, { ...opts, trx });
    // linkProject's write and audit row, on this transaction (the project is new and
    // live, and the application was unlinked, so its checks have nothing left to refuse).
    await trx('applications').where({ id: aid }).update({ project_id: project.id, updated_at: trx.fn.now() });
    await audit(opts.req ?? null, { action: 'board.application_link_project', entityType: 'application', entityId: aid, before: { projectId: null }, after: { projectId: project.id }, actorUserId: opts.user?.id }, trx);
    return { projectId: project.id };
  });
}

/** Approved → Completed, once no milestone is still open (§5.2 application statuses). */
export async function completeApplication(applicationId, opts = {}) {
  requireManager(opts);
  const aid = idOf(applicationId, NO_APPLICATION);
  return db.transaction(async (trx) => {
    const app = await lockApplication(trx, aid);
    if (app.status !== 'approved') throw new HttpError(409, 'not_approved', 'Only an approved application can be marked as completed.');
    // Every milestone must be final (funds released or cancelled). An approved team with
    // no milestones at all may be completed.
    const { open } = await trx('milestones').where({ application_id: aid }).whereIn('status', OPEN_MILESTONE).count({ open: '*' }).first();
    if (Number(open) > 0) {
      throw new HttpError(409, 'milestones_open', 'Some milestones are still open. Release their funds or cancel them first.');
    }
    await trx('applications').where({ id: aid }).update({ status: 'completed', updated_at: trx.fn.now() });
    await audit(opts.req ?? null, { action: 'board.application_complete', entityType: 'application', entityId: aid, before: { status: 'approved' }, after: { status: 'completed' }, actorUserId: opts.user?.id }, trx);
    return { changed: true };
  });
}

// ---------------------------------------------------------------------------------
// Milestones (admin)

// The milestone form (§9.10: title, due date, amount). The amount accepts "1,500" or
// "$1500.50" and is kept as a string for numeric(12,2).
const milestoneSchema = z.object({
  title: requiredText(160, 'Give the milestone a title, such as “First prototype tested”.'),
  description: optionalText(2000),
  dueOn: dayField('Enter the day the milestone is due.'),
  amountUsd: moneyField('Enter the amount in US dollars, such as 1500.'),
});

const NO_MILESTONE = 'That milestone was not found.';

/**
 * Lock one milestone row (FOR UPDATE) for a write, or 404. Every milestone change takes
 * it, so an admin's edit, cancel or release and the team's report can't interleave.
 */
async function lockMilestone(trx, milestoneId) {
  const m = await trx('milestones').where({ id: milestoneId }).forUpdate().first();
  if (!m) throw new HttpError(404, 'not_found', NO_MILESTONE);
  return m;
}

/**
 * One milestone of one application (the address names both), or a 404, so a milestone
 * can't be changed through another team's page.
 */
export async function getMilestone(applicationId, milestoneId) {
  const aid = idOf(applicationId, NO_APPLICATION);
  const mid = idOf(milestoneId, NO_MILESTONE);
  const m = await db('milestones').where({ id: mid, application_id: aid }).first();
  if (!m) throw new HttpError(404, 'not_found', NO_MILESTONE);
  return {
    id: m.id,
    applicationId: m.application_id,
    seq: m.seq,
    title: m.title,
    description: m.description,
    dueOn: m.due_date,
    amountUsd: m.amount_usd,
    status: m.status,
    statusLabel: MILESTONE_STATUS_LABELS[m.status] ?? m.status,
    editable: EDITABLE_MILESTONE.includes(m.status),
    open: OPEN_MILESTONE.includes(m.status),
  };
}

/** The progress report's application, for the same address check as getMilestone. */
export async function reportApplicationId(reportId) {
  const rid = idOf(reportId, 'That progress report was not found.');
  const row = await db('progress_reports as pr').join('milestones as m', 'm.id', 'pr.milestone_id').where('pr.id', rid).first('m.application_id');
  if (!row) throw new HttpError(404, 'not_found', 'That progress report was not found.');
  return row.application_id;
}

/**
 * Add a milestone to an approved application (§9.10: title, due date, amount). It
 * starts Planned; one already within 14 days of its due date moves to Report due at
 * once, through the daily job's own function, so the team is told the same way.
 * @returns {Promise<{milestoneId: number, reportDue: boolean}>}
 */
export async function addMilestone(applicationId, input = {}, opts = {}) {
  requireManager(opts);
  const aid = idOf(applicationId, NO_APPLICATION);
  const data = milestoneSchema.parse(input ?? {});
  const id = await db.transaction(async (trx) => {
    const app = await lockApplication(trx, aid);
    if (app.status !== 'approved') throw new HttpError(409, 'not_approved', 'Milestones can be added once the application is approved.');
    // seq numbers the team's milestones 1, 2, 3 (UNIQUE per application). The application
    // lock above makes max + 1 safe.
    const { max } = await trx('milestones').where({ application_id: aid }).max('seq as max').first();
    const [row] = await trx('milestones')
      .insert({ application_id: aid, seq: (max ?? 0) + 1, title: data.title, description: data.description, due_date: data.dueOn, amount_usd: data.amountUsd })
      .returning('id');
    await audit(opts.req ?? null, { action: 'board.milestone_create', entityType: 'milestone', entityId: row.id, after: { applicationId: aid, ...data }, actorUserId: opts.user?.id }, trx);
    return row.id;
  });
  // After the commit, the daily job's own function for just this milestone: one due
  // within 14 days moves to Report due and the team is emailed now, not tomorrow.
  const due = await markReportsDue({ milestoneIds: [id] });
  return { milestoneId: id, reportDue: due.moved > 0 };
}

/**
 * Change a milestone's title, description, due date or amount, until the team has sent
 * its report (after that the report answers to these details). A due date moved more
 * than 14 days out takes a Report due milestone back to Planned; one moved closer is
 * picked up at once, as when it was added.
 */
export async function updateMilestone(milestoneId, input = {}, opts = {}) {
  requireManager(opts);
  const mid = idOf(milestoneId, NO_MILESTONE);
  const data = milestoneSchema.parse(input ?? {});
  const changed = await db.transaction(async (trx) => {
    const before = await lockMilestone(trx, mid);
    if (!EDITABLE_MILESTONE.includes(before.status)) {
      throw new HttpError(409, 'milestone_locked', 'The team has already reported on this milestone, so its details can’t change. Cancel it and add a new one if the plan changed.');
    }
    const after = { title: data.title, description: data.description, due_date: data.dueOn, amount_usd: data.amountUsd };
    // A due date moved more than 14 days out takes a Report due milestone back to Planned;
    // the daily job moves it forward again when the time comes. srca_today() is the staff
    // day, the same day the job counts from.
    if (before.status === 'report_due' && data.dueOn > shiftDay(await today(trx), REPORT_DUE_DAYS)) after.status = 'planned';
    const diff = Object.fromEntries(
      Object.entries(after).filter(([k, v]) => (k === 'amount_usd' ? Number(v) !== Number(before[k]) : (v ?? null) !== (before[k] ?? null))),
    );
    if (!Object.keys(diff).length) return false;
    await trx('milestones').where({ id: mid }).update({ ...diff, updated_at: trx.fn.now() });
    await audit(
      opts.req ?? null,
      { action: 'board.milestone_update', entityType: 'milestone', entityId: mid, before: Object.fromEntries(Object.keys(diff).map((k) => [k, before[k]])), after: diff, actorUserId: opts.user?.id },
      trx,
    );
    return true;
  });
  // A due date moved closer may now be within 14 days: moved and emailed at once.
  if (changed) await markReportsDue({ milestoneIds: [mid] });
  return { changed };
}

/** Cancel a milestone that has not had its funds released (§9.10 "Or cancelled"). */
export async function cancelMilestone(milestoneId, input = {}, opts = {}) {
  requireManager(opts);
  const mid = idOf(milestoneId, NO_MILESTONE);
  const reason = optionalText(1000).parse(input.reason);
  return db.transaction(async (trx) => {
    const before = await lockMilestone(trx, mid);
    if (!OPEN_MILESTONE.includes(before.status)) {
      throw new HttpError(409, 'milestone_final', before.status === 'cancelled' ? 'This milestone is already cancelled.' : 'The funds for this milestone were released, so it can’t be cancelled.');
    }
    await trx('milestones').where({ id: mid }).update({ status: 'cancelled', updated_at: trx.fn.now() });
    await audit(opts.req ?? null, { action: 'board.milestone_cancel', entityType: 'milestone', entityId: mid, before: { status: before.status }, after: { status: 'cancelled' }, reason, actorUserId: opts.user?.id }, trx);
    return { changed: true };
  });
}

// The release form: the day the money went out and a reference to find the payment by
// (bank transfer, cheque or receipt number).
const releaseSchema = z.object({
  releasedOn: dayField('Enter the day the funds were released.'),
  reference: requiredText(200, 'Enter a reference, such as the bank transfer or cheque number.'),
});

/**
 * Record that the funds for an approved milestone were released (§9.10): the day and a
 * reference. No payment happens in the app (§2.4); this is the record of one made
 * elsewhere.
 */
export async function releaseFunds(milestoneId, input = {}, opts = {}) {
  requireManager(opts);
  const mid = idOf(milestoneId, NO_MILESTONE);
  const data = releaseSchema.parse(input ?? {});
  const tz = await staffTz();
  return db.transaction(async (trx) => {
    const before = await lockMilestone(trx, mid);
    if (before.status !== 'approved') {
      throw new HttpError(409, 'not_approved', 'Funds can be recorded as released once the milestone is approved: accept its progress report first.');
    }
    // "Today" is the staff day (srca_today()), so an admin in the office can always record
    // a payment made today, whatever the server's clock zone.
    if (data.releasedOn > (await today(trx))) {
      throw new HttpError(422, 'invalid_input', 'The release day can’t be in the future.', { field: 'releasedOn' });
    }
    await trx('milestones')
      .where({ id: mid })
      // Stored as the first instant of that day in staff time; getApplication reads it back
      // as the same day. The schema's CHECK refuses funds_released without both values.
      .update({ status: 'funds_released', released_at: startOfDayIn(tz, data.releasedOn), release_reference: data.reference, updated_at: trx.fn.now() });
    await audit(opts.req ?? null, { action: 'board.milestone_funds_release', entityType: 'milestone', entityId: mid, before: { status: before.status }, after: { status: 'funds_released', ...data }, actorUserId: opts.user?.id }, trx);
    return { changed: true };
  });
}

/**
 * The daily job (§12, "Move milestones to report_due") and its save-time twin: every
 * Planned milestone of an approved application whose due date is 14 days away or less
 * becomes Report due, and the team is emailed (§13 "milestone report due"). One UPDATE
 * … WHERE status = 'planned' decides which rows move, so two instances or a rerun can
 * never move (or email about) the same milestone twice. One link per team per run:
 * each new link replaces the last, so two milestones falling due together share one.
 * @param {{milestoneIds?: number[]|null}} [opts] only these milestones (save time)
 * @returns {Promise<{moved: number, emailed: number}>}
 */
export async function markReportsDue({ milestoneIds = null } = {}) {
  // Step 1, in one transaction: move the milestones and audit each move as the system.
  // The UPDATE … RETURNING both decides and reports which rows moved, so a second run (or
  // a second instance) finds none of them still 'planned'. Only approved applications
  // count: a cancelled milestone or a completed team is never asked for a report.
  // srca_today() is the staff day (Pacific/Guadalcanal in production).
  const moved = await db.transaction(async (trx) => {
    const { rows } = await trx.raw(
      `update milestones m
          set status = 'report_due', updated_at = now()
         from applications a
        where a.id = m.application_id
          and a.status = 'approved'
          and m.status = 'planned'
          and m.due_date <= srca_today() + ?::int
          and (?::bigint[] is null or m.id = any(?::bigint[]))
      returning m.id, m.application_id, m.title, m.due_date`,
      [REPORT_DUE_DAYS, milestoneIds, milestoneIds],
    );
    for (const r of rows) {
      await audit(
        null,
        { action: 'board.milestone_report_due', entityType: 'milestone', entityId: r.id, before: { status: 'planned' }, after: { status: 'report_due', dueDate: r.due_date }, actorLabel: 'system' },
        trx,
      );
    }
    return rows;
  });
  // Step 2, after the commit: one email per moved milestone, grouped by team so the
  // emails sent together share one new portal link. A failed email is counted out, not
  // retried: the milestone already says Report due on the team's page, and the team can
  // ask for a new link there.
  let emailed = 0;
  for (const [applicationId, milestones] of Map.groupBy(moved, (r) => r.application_id)) {
    const results = await emailTeam(
      applicationId,
      milestones.map((m) => ({
        templateKey: 'milestone_report_due',
        data: { milestone: m.title, due_date: formatDay(m.due_date, { long: true }) },
        related: { type: 'milestone', id: m.id },
      })),
    );
    emailed += results.filter((r) => r.status === 'sent' || r.status === 'logged').length;
  }
  return { moved: moved.length, emailed };
}

// ---------------------------------------------------------------------------------
// Progress reports (admin)

// The report review form: Accept, or Request changes with a comment saying what to
// change (the team reads it on their private page).
const reportReviewSchema = z
  .object({
    decision: z.enum(['accept', 'changes'], { error: 'Choose Accept or Request changes.' }),
    comment: optionalText(4000),
  })
  .superRefine((v, ctx) => {
    if (v.decision === 'changes' && !v.comment) {
      ctx.addIssue({ code: 'custom', path: ['comment'], message: 'Say what the team should change. They read your comment on their private page.' });
    }
  });

const NO_REPORT = 'That progress report was not found.';

/**
 * Accept a progress report, which approves its milestone, or ask for changes with a
 * comment, which puts the milestone back to Report due for the team to send it again
 * (§9.10, one report per milestone). The team is emailed either way (§13).
 * @returns {Promise<{decision: string, milestoneId: number, applicationId: number, email: object}>}
 */
export async function reviewProgressReport(reportId, input = {}, opts = {}) {
  const actor = requireManager(opts);
  const rid = idOf(reportId, NO_REPORT);
  const data = reportReviewSchema.parse(input ?? {});
  const out = await db.transaction(async (trx) => {
    // Locks in the portal's order (submitProgressReport): the milestone, then the report.
    // Taken the other way round, a team re-posting at the very moment an admin reviews
    // could deadlock, and Postgres would cancel one of the two (error 40P01, an error
    // page for whichever side it picked; sweep F5). The report's milestone is read
    // first without a lock (a report never moves to another milestone), then checked
    // again under both locks.
    const ref = await trx('progress_reports').where({ id: rid }).first('milestone_id');
    if (!ref) throw new HttpError(404, 'not_found', NO_REPORT);
    const milestone = await lockMilestone(trx, ref.milestone_id);
    const report = await trx('progress_reports').where({ id: rid }).forUpdate().first();
    if (!report || report.milestone_id !== milestone.id) throw new HttpError(404, 'not_found', NO_REPORT);
    if (report.status !== 'submitted') throw new HttpError(409, 'already_reviewed', 'This progress report has already been reviewed. The team can send it again from their page.');
    // A report can be reviewed only while its milestone waits on it: not once cancelled,
    // paid or already approved.
    if (!OPEN_MILESTONE.includes(milestone.status) || milestone.status === 'approved') {
      throw new HttpError(409, 'milestone_final', `This milestone is ${MILESTONE_STATUS_LABELS[milestone.status].toLowerCase()}, so its report can’t be reviewed now.`);
    }
    const accept = data.decision === 'accept';
    await trx('progress_reports')
      .where({ id: rid })
      .update({ status: accept ? 'accepted' : 'changes_requested', reviewer_id: actor.id, reviewed_at: trx.fn.now(), reviewer_comment: data.comment, updated_at: trx.fn.now() });
    // Accept approves the milestone (who and when are kept for the page); Request changes
    // sends it back to Report due, which reopens the portal's report form (canReport).
    const milestoneAfter = accept ? { status: 'approved', approved_by: actor.id, approved_at: trx.fn.now() } : { status: 'report_due' };
    await trx('milestones').where({ id: milestone.id }).update({ ...milestoneAfter, updated_at: trx.fn.now() });
    await audit(
      opts.req ?? null,
      {
        action: accept ? 'board.progress_report_accept' : 'board.progress_report_changes',
        entityType: 'progress_report',
        entityId: rid,
        before: { reportStatus: report.status, milestoneStatus: milestone.status },
        after: { reportStatus: accept ? 'accepted' : 'changes_requested', milestoneId: milestone.id, milestoneStatus: milestoneAfter.status, comment: data.comment },
        actorUserId: opts.user?.id,
      },
      trx,
    );
    return { milestone, accept };
  });
  // After the commit, as with decisions: the team is emailed either way, with a new link.
  const [email] = await emailTeam(out.milestone.application_id, [
    {
      templateKey: 'progress_report_reviewed',
      data: (h) => ({ milestone: out.milestone.title, result: emailWord(h, out.accept ? EMAIL_WORDS.accepted : EMAIL_WORDS.changes) }),
      related: { type: 'progress_report', id: rid },
    },
  ]);
  return { decision: data.decision, milestoneId: out.milestone.id, applicationId: out.milestone.application_id, email };
}

/** Committed and released across every funded team (the board's own totals line). */
export async function boardTotals() {
  const row = await db('milestones as m')
    .join('applications as a', 'a.id', 'm.application_id')
    .whereIn('a.status', FUNDED)
    // A figure, not a list: example teams count only while example data is shown (§2.3).
    .whereRaw('(srca_show_example_data() or not a.is_example)')
    .first(
      db.raw("coalesce(sum(m.amount_usd) filter (where m.status <> 'cancelled'), 0)::text as committed"),
      db.raw("coalesce(sum(m.amount_usd) filter (where m.status = 'funds_released'), 0)::text as released"),
    );
  return { committedText: usd(row.committed), releasedText: usd(row.released) };
}
