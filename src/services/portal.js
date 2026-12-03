// The public side of the University project board (§9.10): what visitors see on
// /get-involved/universities, the application form's intake, and the applicant's
// private page ("portal") at /get-involved/universities/my/:token. The staff side
// (problems, scoring, decisions, milestones, reviewing reports) is services/board.js.
//
// Applicants are not users (§4). The only thing that lets someone into an application
// is its portal link: 32 random bytes (base64url), of which only the SHA-256 is stored
// (applications.access_token_hash), valid for 90 days (§9.10). One link per
// application: issuing a new one replaces the old, so a link that leaked can be
// revoked by asking for a new one, and the database never holds a usable link. Staff
// code that emails a link (the decision, "report due" and "report reviewed" emails,
// §13) calls issueToken() and puts the returned `url` in the email; the previous link
// then stops working, which the email's own link makes up for.
//
// Files: a proposal PDF is a `document`; a progress report's photos are `site_image`s.
// Both are stored with keep_internal and the 'pending' review status, so the
// public-usability view (§5.3) can never show them whatever else changes. That pair is
// also what marks them as board files for good (services/media.js BOARD_FILE_SQL: kept
// out of the media library and away from viewers, even after the application or report
// they belong to is deleted), so keep both whenever a board file is stored.

// Callers: routes/public.js (publicBoard, for the /get-involved/universities page) and
// routes/site/universities.js (the form, the private page, reports and "Email me a new
// link"); services/board.js calls issueToken for every staff email to a team.
//
// Tables: open_problems and pillars (read), applications (created here; the token
// columns rotate here), crm_records, crm_contacts and crm_contact_emails (matched or
// created for an applicant), media with application_files and progress_report_files
// (the uploaded files), milestones and progress_reports (the team's reports),
// crm_notes (a board-only line per application and report), audit_log, and
// email_log (through sendEmail). Spam goes to inquiries through crm.receiveInquiry.
//
// Privacy (§15): no audit row, log line or CRM note here holds a portal token, and
// the private page never shows who sent the application (whoever holds the link sees
// the application, not the lead contact's name or address).
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import config from '../config.js';
import db from '../db.js';
import logger from '../logger.js';
import { HttpError } from '../middleware/errors.js';
import { audit } from './audit.js';
import { helpersFor, loadContent } from './cms.js';
import { alertStaff, greetingName, receiveInquiry } from './crm.js';
import { findContactByEmail, personForIntake } from './crm-contacts.js';
import { sendEmail } from './email.js';
import { TEMPLATES_BY_KEY } from '../content/pages/emails.js';
import { LIMITS, insertMedia, validateUpload } from './media.js';
import { getSetting } from './settings.js';
import { SPAM_RULES } from './spam.js';
import { normalizeEmail } from './users.js';

// ---------------------------------------------------------------------------------
// Addresses and limits

// The public addresses, in one place so routes, emails and redirects agree.
export const UNIVERSITIES_PATH = '/get-involved/universities';
export const APPLY_PATH = `${UNIVERSITIES_PATH}/apply`;
export const PORTAL_PATH = `${UNIVERSITIES_PATH}/my`;

export const TOKEN_BYTES = 32;
export const TOKEN_DAYS = 90;
// base64url of 32 bytes is always 43 characters; anything else is not one of ours and
// is answered without a database lookup.
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** Per-field limits of the application form, inside the §5.2 CHECKs. */
export const APPLICATION_LIMITS = Object.freeze({
  name: 200,
  email: 254,
  teamName: 120,
  university: 200,
  program: 200,
  facultyAdvisor: 200,
  teamSize: 100,
  proposalSummary: 3000,
  workLink: 500,
  // numeric(12,2)
  amount: 9_999_999_999.99,
  proposalBytes: LIMITS.pdf,
});

/** Progress reports (§9.10): text plus up to 3 files, PDF, JPEG or PNG, 10 MB each. */
export const REPORT_LIMITS = Object.freeze({
  body: 10_000,
  files: 3,
  fileBytes: LIMITS.pdf,
  types: Object.freeze(['application/pdf', 'image/jpeg', 'image/png']),
});

/**
 * Proposed dates from 2020 to 2040 are plausible; anything else is a typo (a date
 * picker's "0202"). Exported so the form's own check (routes/site/universities.js)
 * uses the same range and answers a typo with a message under the date box, never with
 * this schema's error page.
 */
export const DATE_RANGE = Object.freeze({ min: '2020-01-01', max: '2040-12-31' });
/** A 'YYYY-MM-DD' string inside DATE_RANGE (ISO dates compare as strings). */
export const inDateRange = (iso) => typeof iso === 'string' && iso >= DATE_RANGE.min && iso <= DATE_RANGE.max;

/** How many of one person's applications "Email me a new link" re-sends at most. */
const NEW_LINK_MAX_APPLICATIONS = 5;

/**
 * A request that does not carry an application's current link leaves a link issued in
 * the last day alone. Without it, anyone who knows a student's email could keep
 * replacing their working link (each new link revokes the last) from any bad-link
 * page; with it, a lost link can still be replaced after a day, and the newest email
 * SRCA sent is the one that works (the "link no longer works" page says so).
 */
const NEW_LINK_COOLDOWN_HOURS = 24;

// The §15 "identical message within 10 minutes" rule, for proposals.
const REPEAT_WINDOW_MINUTES = SPAM_RULES.duplicateWindowMinutes;

// Example rows are visible only while "show example data" is on (§2.3); the same SQL
// function every public view uses.
const SHOWN = (alias) => `(srca_show_example_data() or not ${alias}.is_example)`;
// A problem takes applications while it is open and today is inside its dates. The
// status alone isn't enough: nobody has to remember to close a problem on its date.
const ACCEPTING = (alias) =>
  `(${alias}.status = 'open' and ${alias}.applications_open_at <= now() and ${alias}.applications_close_at > now())`;

// ---------------------------------------------------------------------------------
// Portal links

/** SHA-256 of a portal token, as stored in applications.access_token_hash. */
export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

/** A fresh portal token and its hash. The token itself is never stored. */
export function newToken() {
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  return { token, hash: hashToken(token) };
}

// A token's page path and its absolute address for emails (PUBLIC_BASE_URL in front).
export const portalPath = (token) => `${PORTAL_PATH}/${token}`;
export const portalUrl = (token) => `${config.publicBaseUrl}${portalPath(token)}`;

/** SQL for "90 days from now", in the database's clock so every instance agrees. */
const expiryFromNow = (conn) => conn.raw('now() + make_interval(days => ?)', [TOKEN_DAYS]);

/**
 * Give an application a new portal link, replacing the previous one.
 * @param {number} applicationId
 * @param {{ trx?: import('knex').Knex.Transaction }} [opts]
 * @returns {Promise<{ token: string, url: string, path: string, expiresAt: Date }>}
 */
export async function issueToken(applicationId, { trx } = {}) {
  const conn = trx ?? db;
  const { token, hash } = newToken();
  const [row] = await conn('applications')
    .where({ id: applicationId })
    .update({ access_token_hash: hash, access_token_expires_at: expiryFromNow(conn), updated_at: conn.fn.now() })
    .returning(['access_token_expires_at']);
  if (!row) throw new HttpError(404, 'not_found', 'That application does not exist.');
  return { token, url: portalUrl(token), path: portalPath(token), expiresAt: row.access_token_expires_at };
}

/**
 * Which application a portal token opens.
 *   valid    the link works
 *   expired  the link is the application's current one but older than 90 days
 *   unknown  malformed, never issued, or replaced by a newer link
 * @param {unknown} token
 * @param {{ conn?: import('knex').Knex }} [opts]
 * @returns {Promise<{ state: 'valid'|'expired'|'unknown', applicationId: number|null }>}
 */
export async function findByToken(token, { conn = db } = {}) {
  if (typeof token !== 'string' || !TOKEN_SHAPE.test(token)) return { state: 'unknown', applicationId: null };
  const row = await conn('applications')
    .where({ access_token_hash: hashToken(token) })
    .first('id', conn.raw('access_token_expires_at > now() as live'));
  if (!row) return { state: 'unknown', applicationId: null };
  return { state: row.live ? 'valid' : 'expired', applicationId: row.id };
}

// ---------------------------------------------------------------------------------
// Formatting (display strings are made here so templates only place them)

// Whole dollars without ".00", cents always as two digits: the staff screens'
// services/board.js usd() rule, so a milestone reads the same amount on both sides.
const WHOLE_DOLLARS = new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
const WITH_CENTS = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MONTH_FMT = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const DAY_FMT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/**
 * "2,500" or "1,500.50" from a numeric column (Knex returns numeric as a string). No
 * currency sign: the CMS sentence around it carries one ("Amount: US${count}").
 */
export function formatUsd(value) {
  if (value == null) return null;
  const n = Number(value);
  return (Number.isInteger(n) ? WHOLE_DOLLARS : WITH_CENTS).format(n);
}

/** "Dec 1, 2026" from a 'YYYY-MM-DD' date column. */
const formatDate = (iso) => (iso ? DAY_FMT.format(new Date(`${iso}T00:00:00Z`)) : null);
/** "December 2026" from a 'YYYY-MM-DD' date column. */
const formatMonth = (iso) => (iso ? MONTH_FMT.format(new Date(`${iso}T00:00:00Z`)) : null);

/**
 * "Dec 1, 2026" for an instant, on the calendar of SRCA's staff time zone (§9.13):
 * staff set a problem's closing day in that zone (services/board.js closes it at the
 * day's last second there), so the page shows the day they typed, wherever the
 * visitor is.
 */
function formatInstant(instant, timeZone) {
  if (!instant) return null;
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone }).format(instant);
}

/**
 * The staff time zone, as services/board.js staffTz(): the Settings value, else STAFF_TZ.
 * A failed settings read falls back, so the public page never breaks over it.
 */
async function staffZone() {
  try {
    return (await getSetting('staff_time_zone')) || config.staffTz;
  } catch {
    return config.staffTz;
  }
}

// ---------------------------------------------------------------------------------
// The public board page (§6.3 University project board)

/**
 * What a problem takes (team request, 2026-12-01): one with funding takes applications
 * for it, before the work; one without funding (none set, or 0) takes submissions of
 * finished work.
 * @param {string|number|null} funding open_problems.funding_available_usd
 * @returns {'application'|'submission'}
 */
export const problemKind = (funding) => (funding != null && Number(funding) > 0 ? 'application' : 'submission');

/**
 * A problem as the public pages use it. `accepting` is the SQL ACCEPTING test, worked out
 * in the query. Drafts never reach this (problemQuery's callers filter by status); the
 * funding amount is shown, since teams apply for it.
 */
function toProblem(row, tz) {
  return {
    kind: problemKind(row.funding_available_usd),
    id: row.id,
    slug: row.slug,
    title: row.title,
    summary: row.summary,
    details: row.details ?? null,
    skillsWanted: row.skills_wanted || null,
    fundingText: row.funding_available_usd == null ? null : formatUsd(row.funding_available_usd),
    closesText: formatInstant(row.applications_close_at, tz),
    accepting: Boolean(row.accepting),
    isExample: row.is_example,
    pillar: { id: row.pillar_id, key: row.pillar_key, name: row.pillar_name },
    applyHref: `${APPLY_PATH}/${row.slug}`,
  };
}

/**
 * The base query for public problems: example problems only while example data is
 * shown, the pillar's key and name, and whether the problem accepts applications right
 * now. Each caller adds its own status or ACCEPTING filter.
 */
function problemQuery(conn = db) {
  return conn('open_problems as p')
    .join('pillars as pl', 'pl.id', 'p.pillar_id')
    .whereRaw(SHOWN('p'))
    .select(
      'p.id',
      'p.slug',
      'p.title',
      'p.summary',
      'p.skills_wanted',
      'p.funding_available_usd',
      'p.applications_close_at',
      'p.is_example',
      'pl.id as pillar_id',
      'pl.key as pillar_key',
      'pl.name as pillar_name',
      conn.raw(`${ACCEPTING('p')} as accepting`),
    );
}

/**
 * Problems taking applications now, closing soonest first.
 * @returns {Promise<ReturnType<typeof toProblem>[]>}
 */
export async function listOpenProblems() {
  const [rows, tz] = await Promise.all([problemQuery().whereRaw(ACCEPTING('p')).orderBy([{ column: 'p.applications_close_at' }, { column: 'p.id' }]), staffZone()]);
  return rows.map((r) => toProblem(r, tz));
}

// A slug has the schema CHECK's shape; anything else is answered "not found" without
// a database lookup.
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/**
 * One problem for its application page. Open and closed problems have a page (a link
 * kept from last month must not 404); drafts and archived ones don't.
 * @param {string} slug
 */
export async function getPublicProblem(slug) {
  if (typeof slug !== 'string' || slug.length > 80 || !SLUG.test(slug)) return null;
  const [row, tz] = await Promise.all([
    problemQuery().select('p.details').where('p.slug', slug).whereIn('p.status', ['open', 'closed']).first(),
    staffZone(),
  ]);
  return row ? toProblem(row, tz) : null;
}

/** A milestone as the public sees it: done once its report is accepted (§9.10). */
const MILESTONE_DONE = new Set(['approved', 'funds_released']);

/**
 * Funded teams the board chose to show (§6.3 "published only") with their milestone
 * progress. Amounts are left out: the page shows what teams are doing and how far they
 * are, and grant sizes are SRCA's to publish elsewhere if it chooses (§2.1, money
 * allocation).
 */
export async function listFundedTeams() {
  // Only published, funded teams (approved or completed), and no example team or example
  // problem unless example data is shown. Selected columns stop at names and titles: no
  // contact, no amount, no review.
  const rows = await db('applications as a')
    .join('open_problems as p', 'p.id', 'a.problem_id')
    .leftJoin('projects as pr', 'pr.id', 'a.project_id')
    .where('a.is_published', true)
    .whereIn('a.status', ['approved', 'completed'])
    .whereRaw('(srca_show_example_data() or not (a.is_example or p.is_example))')
    .orderBy([{ column: 'a.decided_at', order: 'desc', nulls: 'last' }, { column: 'a.id', order: 'desc' }])
    .select(
      'a.id',
      'a.team_name',
      'a.university_name',
      'a.is_example',
      'p.id as problem_id',
      'p.title as problem_title',
      'p.is_example as problem_is_example',
      // Only a project the public can open (§2.3 for examples).
      // A published project is always live (the schema keeps drafts and deleted projects
      // unpublished), so is_published is the only test the project link needs.
      db.raw('case when pr.is_published and (srca_show_example_data() or not pr.is_example) then pr.slug end as project_slug'),
    );
  if (rows.length === 0) return [];
  // Cancelled milestones are left out; the rest show as done (approved or funds
  // released) or in progress, with the due month only.
  const milestones = await db('milestones')
    .whereIn(
      'application_id',
      rows.map((r) => r.id),
    )
    .whereNot('status', 'cancelled')
    .orderBy([{ column: 'application_id' }, { column: 'seq' }])
    .select('id', 'application_id', 'seq', 'title', 'due_date', 'status');
  return rows.map((r) => {
    const own = milestones
      .filter((m) => m.application_id === r.id)
      .map((m) => ({ id: m.id, title: m.title, dueText: formatMonth(m.due_date), done: MILESTONE_DONE.has(m.status) }));
    const done = own.filter((m) => m.done).length;
    return {
      id: r.id,
      teamName: r.team_name,
      universityName: r.university_name,
      isExample: r.is_example || r.problem_is_example,
      problem: { id: r.problem_id, title: r.problem_title },
      projectHref: r.project_slug ? `/projects/${r.project_slug}` : null,
      milestones: own,
      done,
      total: own.length,
      pct: own.length ? Math.round((done / own.length) * 100) : null,
    };
  });
}

/**
 * Everything the board page shows besides its CMS text.
 * @returns {Promise<{ problems: ReturnType<typeof toProblem>[], funded: Awaited<ReturnType<typeof listFundedTeams>> }>}
 */
export async function publicBoard() {
  const [problems, funded] = await Promise.all([listOpenProblems(), listFundedTeams()]);
  return { problems, funded };
}

// ---------------------------------------------------------------------------------
// Applications (§9.10 "Public application form")

// The service's own check of an application, run again after the route's form check:
// a caller other than the form (a test, a script) gets the same rules. strict() refuses
// unknown keys. superRefine holds the kind rules: an application needs the four funding
// answers and carries no link; a submission carries no funding answers.
const isoDate = z.iso.date().refine(inDateRange);

const applicationSchema = z
  .object({
    problemId: z.number().int().positive(),
    name: z.string().trim().min(1).max(APPLICATION_LIMITS.name),
    email: z.string().max(APPLICATION_LIMITS.email).pipe(z.email()),
    teamName: z.string().trim().min(1).max(APPLICATION_LIMITS.teamName),
    university: z.string().trim().min(1).max(APPLICATION_LIMITS.university),
    program: z.string().trim().min(1).max(APPLICATION_LIMITS.program),
    facultyAdvisor: z.string().trim().max(APPLICATION_LIMITS.facultyAdvisor).nullable().default(null),
    // 'submission' leaves the four funding answers out (null) and may carry a link.
    kind: z.enum(['application', 'submission']).default('application'),
    teamSize: z.number().int().min(1).max(APPLICATION_LIMITS.teamSize).nullable().default(null),
    proposalSummary: z.string().trim().min(1).max(APPLICATION_LIMITS.proposalSummary),
    workLink: z.string().trim().max(APPLICATION_LIMITS.workLink).regex(/^https?:\/\/\S+$/i).nullable().default(null),
    requestedAmountUsd: z.number().min(0).max(APPLICATION_LIMITS.amount).nullable().default(null),
    proposedStart: isoDate.nullable().default(null),
    proposedEnd: isoDate.nullable().default(null),
    countryCode: z.string().length(2),
    region: z.string().max(100).nullable().default(null),
    consent: z.literal(true),
    sourcePage: z.string().min(1).max(500),
    isExample: z.boolean().default(false),
  })
  .strict()
  .superRefine((v, ctx) => {
    const issue = (path, message) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (v.kind === 'application') {
      for (const f of ['teamSize', 'requestedAmountUsd', 'proposedStart', 'proposedEnd']) if (v[f] == null) issue(f, 'An application needs this answer.');
      if (v.proposedStart && v.proposedEnd && v.proposedEnd < v.proposedStart) issue('proposedEnd', 'The end date is before the start date.');
      if (v.workLink != null) issue('workLink', 'Only a submission carries a link.');
    } else {
      for (const f of ['requestedAmountUsd', 'proposedStart', 'proposedEnd']) if (v[f] != null) issue(f, 'A submission asks for no funding.');
    }
  });

/** A file name as the applicant's computer called it, for staff and the portal's list. */
function cleanFileName(name) {
  const base = String(name ?? '')
    .split(/[\\/]/)
    .pop()
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim();
  return base ? base.slice(0, 200) : null;
}

/**
 * The contact and person for an applicant (§9.10 "creates or matches a CRM record and
 * contact (type university)"), by the intake's rules (services/crm.js receiveInquiry):
 * the address finds the contact it belongs to by ANY of the contact's emails
 * (crm-contacts.js findContactByEmail); a new address makes a contact named after the
 * university with that address as its main email. Nothing detects duplicates.
 * Call inside the transaction holding the email's intake lock.
 */
async function matchApplicant(trx, { name, email, university, countryCode, region, isExample }) {
  const match = await findContactByEmail(trx, email);
  if (match) {
    await trx('crm_records').where({ id: match.recordId }).update({ last_activity_at: trx.fn.now(), updated_at: trx.fn.now() });
    const { contactId, newPerson } = await personForIntake(trx, match.recordId, { name, email });
    return { recordId: match.recordId, contactId, newRecord: false, newContact: newPerson, suggestion: null };
  }
  const [record] = await trx('crm_records')
    .insert({
      display_name: university,
      record_kind: 'organization',
      relationship_type: 'university',
      status: 'new',
      owner_id: null,
      country_code: countryCode,
      region,
      is_example: isExample,
    })
    .returning(['id']);
  await trx('crm_contact_emails').insert({ record_id: record.id, email, is_primary: true });
  const { contactId } = await personForIntake(trx, record.id, { name, email });
  return { recordId: record.id, contactId, newRecord: true, newContact: true, suggestion: null };
}

/** What staff read in the CRM's Spam filter for an application that looked like spam. */
function spamInquiryMessage(data, problemTitle) {
  const lines = [
    `University ${data.kind === 'submission' ? 'submission' : 'application'} for "${problemTitle}". It looked like spam, so it was not added to the University board and no file was kept.`,
    data.teamSize ? `Team: ${data.teamName} (${data.teamSize})` : `Team: ${data.teamName}`,
    `University and program: ${data.university}, ${data.program}`,
    data.facultyAdvisor ? `Faculty advisor: ${data.facultyAdvisor}` : null,
    data.requestedAmountUsd != null ? `Amount asked for: US$${formatUsd(data.requestedAmountUsd)}` : null,
    data.proposedStart ? `Proposed dates: ${data.proposedStart} to ${data.proposedEnd}` : null,
    data.workLink ? `Link to their work: ${data.workLink}` : null,
    '',
    data.proposalSummary,
  ];
  return lines
    .filter((l) => l !== null)
    .join('\n')
    .slice(0, 4000);
}

/**
 * Record a suspected-spam application the way inquiries are (§15: stored, flagged,
 * never deleted, nobody emailed): applications have no spam flag, so it becomes a
 * flagged university inquiry in the CRM's Spam filter, where staff can mark it "not
 * spam" and write back. Its PDF is not kept: an unknown file from a likely bot is the
 * "malicious upload" risk in the threat model, and the person can send it again.
 */
async function recordSpamApplication(data, problem, { ipHash, reason }) {
  const support = await db('support_types').where({ key: 'student_projects' }).first('key');
  const fallbackSupport = support ?? (await db('support_types').orderBy('id').first('key'));
  const inquiry = await receiveInquiry(
    {
      type: 'university',
      name: data.name,
      email: data.email,
      // The inquiry intake's own, shorter limits.
      university: data.university.slice(0, 120),
      program: data.program.slice(0, 75),
      countryCode: data.countryCode,
      region: data.region,
      pillarKeys: [problem.pillar_key],
      supportKeys: fallbackSupport ? [fallbackSupport.key] : [],
      message: spamInquiryMessage(data, problem.title),
      newsletter: false,
      consent: true,
      sourcePage: data.sourcePage,
    },
    { ipHash, spamReason: reason },
  );
  return { status: inquiry.status === 'ignored' ? 'ignored' : 'spam', inquiryId: inquiry.inquiryId };
}

/**
 * Receive one application from the public form.
 *
 * The route has applied the form's rules and the §15 spam checks that need only the
 * submission (spamReason); this re-checks the shape, adds the "identical proposal
 * within 10 minutes" rule, and then, in one transaction: matches or creates the CRM
 * record and contact, stores the PDF, creates the application with its portal link,
 * leaves a note on the CRM record and audits. The confirmation email with the portal
 * link goes after commit, so nobody is emailed a link to something that rolled back.
 *
 * @param {z.input<typeof applicationSchema>} input
 * @param {{ proposal: Buffer, proposalName?: string, ipHash?: string|null, spamReason?: string|null, req?: import('express').Request|null }} opts
 * @returns {Promise<{ status: 'created'|'ignored'|'spam', applicationId: number|null, recordId?: number,
 *   contactId?: number, newRecord?: boolean, newContact?: boolean, suggestion?: { recordId: number, recordName: string }|null,
 *   token?: string, email?: string|null, inquiryId?: number }>}
 *   `token` is the only copy of the new portal link's token; callers must not log it.
 * @throws {HttpError} 409 problem_closed when the problem stopped taking applications;
 *   the media.js upload errors (400 file_missing, 413 too_large, 422 unsupported_file)
 */
export async function submitApplication(input, { proposal = null, proposalName = null, ipHash = null, spamReason = null, req = null }) {
  const data = applicationSchema.parse({ ...input, email: normalizeEmail(input.email) });
  // An application's PDF proposal is required; a submission's PDF is optional, but a
  // submission must show the work somehow: a link, a PDF or both.
  // validateUpload (services/media.js) checks the PDF's magic bytes and size before any
  // database work, so a bad file never opens a transaction.
  const hasFile = Buffer.isBuffer(proposal) && proposal.length > 0;
  if (data.kind === 'submission' && !hasFile && !data.workLink) throw new HttpError(422, 'work_missing', 'Add a link to your work or attach a PDF.');
  const file = data.kind === 'application' || hasFile ? validateUpload(proposal, { allowed: ['application/pdf'], maxBytes: APPLICATION_LIMITS.proposalBytes, label: 'proposal' }) : null;

  const result = await db.transaction(async (trx) => {
    // Step 1: the problem must still accept applications now (status open and inside its
    // two instants) and be visible (examples only while shown).
    // Locked for share so a problem closed by staff while this runs is either seen as
    // closed or closes after the application is in, never half way.
    const problem = await trx('open_problems as p')
      .join('pillars as pl', 'pl.id', 'p.pillar_id')
      .where('p.id', data.problemId)
      .whereRaw(ACCEPTING('p'))
      .whereRaw(SHOWN('p'))
      .forShare('p')
      .first('p.id', 'p.title', 'p.is_example', 'p.funding_available_usd', 'pl.key as pillar_key');
    if (!problem) throw new HttpError(409, 'problem_closed', 'This problem is no longer taking applications.');
    // Staff changed the problem's funding while the team filled in the form, so it now
    // takes the other kind of answer: the team looks again rather than sending the wrong one.
    if (problemKind(problem.funding_available_usd) !== data.kind) throw new HttpError(409, 'problem_changed', 'This problem changed while you were filling in the form.');

    // The same lock the inquiry intake takes, so an inquiry and an application from one
    // new address at the same moment can't create two contacts for it.
    await trx.raw('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`srca.crm.intake:${data.email}`]);

    // Step 2: the §15 repeat rule. The same proposal text within 10 minutes is either a
    // double submit by the same person (ignored: the first application stands, no second
    // email) or, from another address, spam ("repeated_message").
    let reason = spamReason;
    const repeats = await trx('applications as a')
      .join('crm_contacts as c', 'c.id', 'a.contact_id')
      .where('a.proposal_summary', data.proposalSummary)
      .andWhereRaw('a.submitted_at > now() - make_interval(mins => ?)', [REPEAT_WINDOW_MINUTES])
      .orderBy('a.submitted_at', 'desc')
      .select('a.id', 'a.problem_id', 'c.email');
    // A double click or a reload that re-posts: the same person, problem and proposal.
    // Addresses compare as citext does: staff may have typed a contact's in any case.
    const sameSender = (r) => r.email != null && normalizeEmail(r.email) === data.email;
    const own = repeats.find((r) => sameSender(r) && r.problem_id === problem.id);
    if (own) return { status: 'ignored', applicationId: own.id };
    if (!reason && repeats.some((r) => !sameSender(r))) reason = 'repeated_message';
    if (reason) return { status: 'spam', reason, problem };

    // Step 3: the CRM record and the lead contact (created or matched by email).
    const match = await matchApplicant(trx, {
      name: data.name,
      email: data.email,
      university: data.university,
      countryCode: data.countryCode,
      region: data.region,
      isExample: data.isExample,
    });

    // Step 4: the proposal PDF, stored in Postgres (media bytes), private for good
    // (keep_internal + pending: never public, never in the media library).
    let mediaId = null;
    if (file) {
      const stored = await insertMedia(
        trx,
        {
          kind: 'document',
          mime_type: file.mimeType,
          byte_size: file.byteSize,
          sha256: file.sha256,
          caption: cleanFileName(proposalName),
          keep_internal: true,
          review_status: 'pending',
          is_example: data.isExample || problem.is_example,
        },
        { data: proposal },
      );
      if (!stored.inserted) throw new Error('portal: the proposal file could not be stored');
      mediaId = stored.id;
    }

    // Step 5: the application with its first portal link. Only the hash is stored; the
    // token goes back to the caller once, for the confirmation email.
    const { token, hash } = newToken();
    const [application] = await trx('applications')
      .insert({
        problem_id: problem.id,
        kind: data.kind,
        record_id: match.recordId,
        contact_id: match.contactId,
        team_name: data.teamName,
        university_name: data.university,
        program: data.program,
        faculty_advisor: data.facultyAdvisor || null,
        team_size: data.teamSize,
        proposal_summary: data.proposalSummary,
        work_link: data.workLink,
        requested_amount_usd: data.requestedAmountUsd,
        proposed_start: data.proposedStart,
        proposed_end: data.proposedEnd,
        status: 'submitted',
        access_token_hash: hash,
        access_token_expires_at: expiryFromNow(trx),
        is_example: data.isExample || problem.is_example,
      })
      .returning(['id']);
    if (mediaId) await trx('application_files').insert({ application_id: application.id, media_id: mediaId });

    // board_only (final polish R55): the line names the team and the problem, which are
    // for people who may open the board; the contact timeline leaves it out for others.
    await trx('crm_notes').insert({
      record_id: match.recordId,
      kind: 'system',
      board_only: true,
      body:
        data.kind === 'submission'
          ? `${data.name} submitted the team "${data.teamName}"'s work on the open problem "${problem.title}" (submission #${application.id}).`
          : `${data.name} applied to the open problem "${problem.title}" for the team "${data.teamName}" (application #${application.id}).`,
    });

    // No personal details in the audit row (the application holds them); who and what.
    // Step 6: the audit row, actor "applicant #id" (applicants are not users).
    await audit(
      req,
      {
        action: 'application.submit',
        entityType: 'application',
        entityId: application.id,
        after: {
          kind: data.kind,
          problemId: problem.id,
          recordId: match.recordId,
          contactId: match.contactId,
          newRecord: match.newRecord,
          suggestedRecordId: match.suggestion?.recordId ?? null,
          fileId: mediaId,
        },
        actorLabel: `applicant #${application.id}`,
      },
      trx,
    );

    return { status: 'created', applicationId: application.id, token, problemTitle: problem.title, ...match };
  });

  // After the commit. Spam is recorded as a flagged inquiry (its own transaction) and
  // nobody is emailed. Otherwise the applicant gets the confirmation with the portal link
  // and staff who chose "applications" alerts get a short notice with the admin link
  // (no personal details in it).
  if (result.status === 'spam') {
    const spam = await recordSpamApplication(data, result.problem, { ipHash, reason: result.reason });
    return { status: spam.status, applicationId: null, inquiryId: spam.inquiryId };
  }
  if (result.status !== 'created') return result;

  const { problemTitle, ...out } = result;
  out.email = await sendApplicantEmail({
    to: data.email,
    name: data.name,
    templateKey: data.kind === 'submission' ? 'submission_confirmation' : 'applicant_confirmation',
    data: { problem: problemTitle, link: portalUrl(result.token) },
    applicationId: result.applicationId,
  });
  // The team inbox and staff who get university board emails (no personal details).
  if (TEMPLATES_BY_KEY.has('application_notification')) {
    await alertStaff('applications', {
      templateKey: 'application_notification',
      data: { problem: problemTitle, kind_label: data.kind === 'submission' ? 'submission' : 'application', link: `${config.publicBaseUrl}/admin/board/applications/${result.applicationId}` },
      related: { type: 'application', id: result.applicationId },
    });
  }
  return out;
}

/**
 * One email to an applicant. Like the inquiry auto-reply, the greeting uses the name
 * only when it reads like one (crm.greetingName): the name box is the one piece of
 * typed text SRCA would email to whatever address was entered.
 * @returns {Promise<string|null>} the email_log status, or null when it couldn't be prepared
 */
async function sendApplicantEmail({ to, name, templateKey, data, applicationId }) {
  try {
    const greeting = greetingName(name) ?? helpersFor({ cmsContent: await loadContent() }).value('forms.inquiry.reply_greeting_fallback');
    const sent = await sendEmail({ to, templateKey, data: { name: greeting, ...data }, related: { type: 'application', id: applicationId } });
    return sent.status;
  } catch (err) {
    // The application is stored; a problem preparing the email must not turn the
    // applicant's "thank you" into an error page. The missing email_log row is how
    // staff can tell; the applicant can still ask for a link from the private page's
    // "Email me a new link" (any stale or mistyped link address finds it by email,
    // once the link issued with the application is a day old: requestNewLink).
    logger.error({ err, applicationId, templateKey }, 'portal: could not send the applicant email');
    return null;
  }
}

// ---------------------------------------------------------------------------------
// The applicant's private page (§9.10 "Applicant portal")

/**
 * Whether the team may send (or send again) a milestone's progress report: the
 * application is approved, the milestone is report_due, and either no report exists
 * yet or staff asked for changes (which puts the milestone back to report_due).
 * §9.10's order is planned → report_due → report_submitted, so a planned milestone
 * takes no report: the daily job opens it 14 days before the due date and emails the
 * team, and a team that finishes early asks SRCA, whose staff move the due date
 * (board.js marks it due at once when the new date is within 14 days).
 * One rule for the page and for the POST.
 */
export function canReport(applicationStatus, milestoneStatus, reportStatus) {
  if (applicationStatus !== 'approved' || milestoneStatus !== 'report_due') return false;
  return !reportStatus || reportStatus === 'changes_requested';
}

/**
 * Whether a report may be sent for this milestone, read before the route reads the
 * upload (harden note F2): files are only taken in when they could be stored. The
 * same canReport rule is checked again inside submitProgressReport's transaction.
 * @param {number} applicationId from a valid portal link
 * @param {number} milestoneId
 * @returns {Promise<{open: boolean}|null>} null when the milestone isn't this application's
 */
export async function reportState(applicationId, milestoneId) {
  const row = await db('milestones as m')
    .join('applications as a', 'a.id', 'm.application_id')
    .leftJoin('progress_reports as r', 'r.milestone_id', 'm.id')
    .where({ 'm.id': milestoneId, 'm.application_id': applicationId })
    .first('a.status as application_status', 'm.status as milestone_status', 'r.status as report_status');
  if (!row) return null;
  return { open: canReport(row.application_status, row.milestone_status, row.report_status ?? null) };
}

/**
 * Everything the private page shows. The lead contact's details are left out: whoever
 * holds the link sees the application, not who sent it.
 * @param {number} applicationId
 */
export async function loadPortal(applicationId) {
  const a = await db('applications as a')
    .join('open_problems as p', 'p.id', 'a.problem_id')
    .where('a.id', applicationId)
    .first(
      'a.id',
      'a.team_name',
      'a.university_name',
      'a.status',
      'a.decision_note',
      'a.is_example',
      'a.access_token_expires_at',
      'a.submitted_at',
      'p.id as problem_id',
      'p.title as problem_title',
    );
  if (!a) return null;
  const rows = await db('milestones as m')
    .leftJoin('progress_reports as r', 'r.milestone_id', 'm.id')
    .where('m.application_id', applicationId)
    .orderBy('m.seq')
    .select(
      'm.id',
      'm.seq',
      'm.title',
      'm.description',
      'm.due_date',
      'm.amount_usd',
      'm.status',
      'r.id as report_id',
      'r.body as report_body',
      'r.status as report_status',
      'r.reviewer_comment',
      'r.submitted_at as report_submitted_at',
    );
  const reportIds = rows.map((r) => r.report_id).filter(Boolean);
  // Files a re-sent report replaced keep their link row (see submitProgressReport) but
  // are soft-deleted; the team sees only what staff are reviewing now.
  const files = reportIds.length
    ? await db('progress_report_files as f')
        .join('media as md', 'md.id', 'f.media_id')
        .whereIn('f.progress_report_id', reportIds)
        .whereNull('md.deleted_at')
        .orderBy('f.created_at')
        .select('f.progress_report_id', 'md.id', 'md.caption', 'md.mime_type')
    : [];
  const tz = await staffZone();
  return {
    id: a.id,
    teamName: a.team_name,
    universityName: a.university_name,
    status: a.status,
    decisionNote: ['approved', 'declined', 'completed'].includes(a.status) ? a.decision_note || null : null,
    isExample: a.is_example,
    submittedText: formatInstant(a.submitted_at, tz),
    expiresText: formatInstant(a.access_token_expires_at, tz),
    problem: { id: a.problem_id, title: a.problem_title },
    milestones: rows.map((m) => ({
      id: m.id,
      seq: m.seq,
      title: m.title,
      description: m.description || null,
      dueText: formatDate(m.due_date),
      amountText: formatUsd(m.amount_usd),
      status: m.status,
      report: m.report_id
        ? {
            id: m.report_id,
            body: m.report_body,
            status: m.report_status,
            comment: m.reviewer_comment || null,
            sentText: formatInstant(m.report_submitted_at, tz),
            files: files.filter((f) => f.progress_report_id === m.report_id).map((f) => ({ id: f.id, name: f.caption, mimeType: f.mime_type })),
          }
        : null,
      canReport: canReport(a.status, m.status, m.report_status),
    })),
  };
}

// A report's text: required, at most 10,000 characters after trimming.
const reportSchema = z
  .object({
    body: z.string().trim().min(1).max(REPORT_LIMITS.body),
  })
  .strict();

/**
 * Send (or, after "Request changes", send again) a milestone's progress report.
 * One report per milestone (§5.2), so sending again updates it: new text, status back
 * to submitted, and any files chosen replace the earlier ones (none chosen keeps
 * them; replaced ones are soft-deleted, not unlinked). The reviewer's last comment
 * stays until their next review overwrites it, so staff see what they asked for next
 * to the answer. The milestone moves from report_due to report_submitted (§9.10).
 *
 * @param {number} applicationId from a valid portal token
 * @param {number} milestoneId
 * @param {{ body: string, files?: Array<{ buffer: Buffer, originalname?: string }> }} input
 * @param {{ req?: import('express').Request|null }} [opts]
 * @returns {Promise<{ status: 'created'|'resent'|'unchanged', reportId: number }>}
 * @throws {HttpError} 404 not_found (not this application's milestone), 409 report_not_open,
 *   400 too_many_files, and the media.js upload errors (413 too_large, 422 unsupported_file,
 *   422 unreadable_image, 422 exif_present)
 */
export async function submitProgressReport(applicationId, milestoneId, input, { req = null } = {}) {
  const { body } = reportSchema.parse({ body: typeof input.body === 'string' ? input.body.replace(/\r\n?/g, '\n') : input.body });
  const uploads = input.files ?? [];
  if (uploads.length > REPORT_LIMITS.files) throw new HttpError(400, 'too_many_files', `Choose at most ${REPORT_LIMITS.files} files.`);
  // Same checks as every upload (magic bytes, size, and §15's metadata rule: a JPEG with
  // EXIF is refused, and so is the same location data hidden in other blocks).
  const checked = uploads.map((f) => ({ ...validateUpload(f.buffer, { allowed: REPORT_LIMITS.types, maxBytes: REPORT_LIMITS.fileBytes, label: 'file' }), buffer: f.buffer, name: cleanFileName(f.originalname) }));

  return db.transaction(async (trx) => {
    // Locks: the milestone (FOR UPDATE, so an admin's cancel or edit waits), the application
    // (FOR SHARE, its status is only read), then the report. The milestone must belong to
    // this application: a token for one team can never reach another team's milestone.
    const milestone = await trx('milestones').where({ id: milestoneId, application_id: applicationId }).forUpdate().first('id', 'status', 'title');
    if (!milestone) throw new HttpError(404, 'not_found', 'That milestone is not part of this application.');
    const application = await trx('applications').where({ id: applicationId }).forShare().first('id', 'status', 'record_id', 'is_example');
    const report = await trx('progress_reports').where({ milestone_id: milestoneId }).forUpdate().first('id', 'body', 'status');

    // A second click on Send, or a reload that re-posts: already received.
    if (report && report.status === 'submitted' && report.body === body && checked.length === 0) return { status: 'unchanged', reportId: report.id };
    if (!canReport(application.status, milestone.status, report?.status ?? null)) {
      throw new HttpError(409, 'report_not_open', 'A progress report can’t be sent for this milestone right now.');
    }

    // Each file is stored private (keep_internal + pending) inside the transaction, so a
    // refused report leaves no stray file.
    const mediaIds = [];
    for (const f of checked) {
      const { inserted, id } = await insertMedia(
        trx,
        {
          kind: f.mimeType === 'application/pdf' ? 'document' : 'site_image',
          mime_type: f.mimeType,
          width: f.width,
          height: f.height,
          byte_size: f.byteSize,
          sha256: f.sha256,
          caption: f.name,
          keep_internal: true,
          review_status: 'pending',
          is_example: application.is_example,
        },
        { data: f.buffer },
      );
      if (!inserted) throw new Error('portal: a report file could not be stored');
      mediaIds.push(id);
    }

    let reportId;
    let replacedFiles = [];
    if (report) {
      reportId = report.id;
      await trx('progress_reports').where({ id: report.id }).update({ body, status: 'submitted', submitted_at: trx.fn.now(), updated_at: trx.fn.now() });
      if (mediaIds.length) {
        replacedFiles = (
          await trx('progress_report_files as f')
            .join('media as md', 'md.id', 'f.media_id')
            .where('f.progress_report_id', report.id)
            .whereNull('md.deleted_at')
            .select('f.media_id')
        ).map((r) => r.media_id);
        // Soft-deleted rather than removed (§8.4's pattern): the bytes stay for staff
        // and the audit row below names them. The link rows stay too: they are what
        // marks these as board files (routes/media.js serves board files to board.view
        // only, services/media.js keeps them out of the library), so a replaced report
        // file never becomes an ordinary file a viewer can download, and staff still
        // see it listed as removed.
        if (replacedFiles.length) await trx('media').whereIn('id', replacedFiles).update({ deleted_at: trx.fn.now(), updated_at: trx.fn.now() });
      }
    } else {
      [{ id: reportId }] = await trx('progress_reports').insert({ milestone_id: milestoneId, body, status: 'submitted' }).returning(['id']);
    }
    if (mediaIds.length) await trx('progress_report_files').insert(mediaIds.map((mediaId) => ({ progress_report_id: reportId, media_id: mediaId })));
    // report_due → report_submitted: the admin's Accept or Request changes comes next.
    if (milestone.status !== 'report_submitted') {
      await trx('milestones').where({ id: milestoneId }).update({ status: 'report_submitted', updated_at: trx.fn.now() });
    }

    await trx('crm_notes').insert({
      record_id: application.record_id,
      kind: 'system',
      board_only: true,
      body: `${report ? 'An updated progress report' : 'A progress report'} arrived for the milestone "${milestone.title}" (application #${applicationId}).`,
    });
    await trx('crm_records').where({ id: application.record_id }).update({ last_activity_at: trx.fn.now(), updated_at: trx.fn.now() });

    await audit(
      req,
      {
        action: report ? 'progress_report.resubmit' : 'progress_report.submit',
        entityType: 'progress_report',
        entityId: reportId,
        before: report ? { status: report.status, body: report.body, fileIds: replacedFiles } : null,
        after: { milestoneId, status: 'submitted', fileIds: mediaIds, keptFiles: report && !mediaIds.length },
        actorLabel: `applicant #${applicationId}`,
      },
      trx,
    );
    return { status: report ? 'resent' : 'created', reportId };
  });
}

/**
 * "Email me a new link" (§9.10). Sends only to the lead contact of a matching
 * application, and the caller answers the same way whether anything matched, so the
 * form can't be used to learn who applied.
 *
 * Which applications: the one the token names when it still names one (expired or
 * not), and only if the email is its lead contact's; otherwise (a link replaced by a
 * newer one, or mistyped) every application whose lead contact has that email, most
 * recent first, except those whose link was issued in the last NEW_LINK_COOLDOWN_HOURS.
 * Each gets a new link, so a link that leaked stops working. The cooldown is why only
 * the holder of an application's current link can replace a fresh one: knowing the
 * lead contact's email is not enough to keep revoking their working link (and having
 * SRCA email them about it). The answer is the same whether a cooldown applied.
 *
 * The tokens change before this returns; the emails go out when `deliver()` is
 * called, which the route does after answering, so a matching address doesn't make
 * the response measurably slower than a non-matching one.
 *
 * @param {{ token: string, email: string }} input
 * @param {{ req?: import('express').Request|null }} [opts]
 * @returns {Promise<{ count: number, deliver: () => Promise<Array<string|null>> }>}
 */
export async function requestNewLink({ token, email }, { req = null } = {}) {
  // The same normalised form the application stored, so case and spaces don't matter.
  const address = normalizeEmail(email);
  const found = await findByToken(token);
  const outgoing = await db.transaction(async (trx) => {
    const q = trx('applications as a')
      .join('crm_contacts as c', 'c.id', 'a.contact_id')
      .join('open_problems as p', 'p.id', 'a.problem_id')
      .where('c.email', address)
      .orderBy('a.submitted_at', 'desc')
      .limit(NEW_LINK_MAX_APPLICATIONS)
      .select('a.id', 'c.email', 'c.name', 'p.title as problem_title')
      // Row locks re-check the cooldown after a concurrent request's rotation commits,
      // so two link-less requests at once still replace a link only once.
      .forUpdate('a');
    if (found.applicationId) q.where('a.id', found.applicationId);
    // A link expires TOKEN_DAYS after it was issued, so "issued before the cooldown"
    // reads from the expiry column; the schema needs no issue time of its own.
    else q.whereRaw('a.access_token_expires_at <= now() + make_interval(days => ?) - make_interval(hours => ?)', [TOKEN_DAYS, NEW_LINK_COOLDOWN_HOURS]);
    const apps = await q;
    // Each matching application gets a new link (the old one stops working) and an audit
    // row, in the same transaction; the emails are prepared here and sent by deliver().
    const out = [];
    for (const app of apps) {
      const link = await issueToken(app.id, { trx });
      await audit(req, { action: 'application.portal_link', entityType: 'application', entityId: app.id, actorLabel: `applicant #${app.id}` }, trx);
      out.push({ to: app.email, name: app.name, applicationId: app.id, url: link.url });
    }
    return out;
  });
  return {
    count: outgoing.length,
    deliver: () =>
      Promise.all(outgoing.map((m) => sendApplicantEmail({ to: m.to, name: m.name, templateKey: 'portal_link', data: { link: m.url }, applicationId: m.applicationId }))),
  };
}
