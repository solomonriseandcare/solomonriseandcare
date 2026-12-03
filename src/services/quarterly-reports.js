// The quarterly report (final polish R14, call 22): Inquiries → Quarterly reports.
//
// A report is a plain-text email (subject, preview line, introduction, sections with a
// heading and a body, closing) about one quarter, written from the public-safe facts
// (src/services/public-safe.js) and sent to the people who asked for news. Admins only
// (news.manage); a person edits and approves every send.
//
//   - New report: a template draft built from the period's public facts (one section per
//     live, published, real project with activity: summary, figures with their as-of
//     dates, the number of approved updates, new stories' titles). Never a model.
//   - The example report: while there are no reports at all, the list offers "Make the
//     example report", which makes the Q4 2026 (October to December) template draft,
//     under an advisory lock so two presses still make one, audited as the admin who
//     pressed it. Opening the screen (a GET) writes nothing. Not a seed row: production
//     gets the live figures of the day SRCA asks for it.
//   - Draft with AI (ai-draft.js): the press records ai_requests (queued) and marks the
//     report Drafting under one advisory lock (ten presses make one call; the daily and
//     monthly limits are counted inside it), the page answers at once, and the call runs
//     in-process afterwards. Any failure keeps the earlier draft. The 5-minute job sweeps
//     calls stuck for 10 minutes.
//   - Sending: a test to yourself first (and again after any edit); then Send, behind a
//     confirmation page with a fresh sign-in code, naming the exact count, optionally
//     capped. While the words can still change, Send also waits until they no longer
//     name a project or story that left the website after the draft was made
//     (notOnWebsite). Recipients are the people who ticked "occasional news" (or whose
//     spoken yes staff recorded), at their own address only, deduplicated, minus suppressed
//     addresses, spam-only contacts, example contacts (unless example data is shown) and
//     reserved example domains. One SendEmail per person (category news, so each carries
//     its own unsubscribe link), about one a second, in-process under the report's
//     advisory lock; job quarterly_report.send resumes a report still Sending after a
//     restart, a cap or "mail not ready". email_log is the record: only a 'sent' or
//     'logged' row counts as done, so nothing is sent twice and nobody is lost.
//
// Who calls it: src/routes/admin/inquiries-reports.js (every screen and button) and the
// two 5-minute jobs in src/jobs/quarterly-report.js (quarterly_report.sweep runs
// sweepStuckDrafts, quarterly_report.send runs resumeSending).
//
// Status of a report (quarterly_reports.status):
//   draft → drafting (an AI call is running) → draft
//   draft → sending (Send pressed) → sent (everyone done) or cancelled (Stop pressed)
//   cancelled or sent → sending again (a later Send for the rest or for new readers)
// Words can change only while it is a draft that never started sending (isEditable).
//
// Tables: quarterly_reports (read and written), ai_requests (through ai-draft.js),
// crm_contacts and crm_records (recipients), inquiries (spam-only contacts),
// email_suppressions (who asked to stop news), email_log (who already has a report),
// settings (the switches), users (the test send's address), audit_log. Public facts come
// from services/public-safe.js (projects, metrics, field reports, stories).
//
// Concurrency: three Postgres advisory locks keep this safe across two instances:
// EXAMPLE_LOCK_KEY (one example report), SEND_CLAIM_KEY (one Send decision at a time, so
// the "another report is sending" and "one a week" checks cannot race), and one lock per
// report for the send loop itself (sendLockKey), held for as long as the loop runs.

import { createHash } from 'node:crypto';
import { z } from 'zod';
import config from '../config.js';
import db from '../db.js';
import logger from '../logger.js';
import { HttpError } from '../middleware/errors.js';
import { audit } from './audit.js';
import { collectFacts, forAi, listPublicProjects, listPublicStories } from './public-safe.js';
import { getSetting } from './settings.js';
import { staffToday } from './due-state.js';
import { MADE_BY_ITS_FIRST_INQUIRY } from './crm-model.js';
import { digestParts, isReservedAddress, renderEmail, sendEmail } from './email.js';
import { QUARTERLY_TEST_PREFIX_KEY } from '../content/pages/emails.js';
import {
  AI_MODEL,
  CLAIM_LOCK_KEY,
  DRAFT_TIMEOUT_MS,
  HEADING_MAX,
  PREVIEW_MAX,
  PROMPT_VERSION,
  SECTIONS_MAX,
  SUBJECT_MAX,
  TEXT_MAX,
  aiAvailability,
  draftLimits,
  draftWithClaude,
  getAiClient,
  longDay,
  recordOutcome,
  recordQueued,
  sweepStuckRequests,
} from './ai-draft.js';

const log = logger.child({ component: 'quarterly-reports' });

export const TEMPLATE_KEY = 'quarterly_report';
export const RELATED_TYPE = 'quarterly_report';
export const TEST_RELATED_TYPE = 'quarterly_report_test';
export const EXAMPLE_QUARTER = '2026-Q4';
/** An address that failed this many times for one report is given up on. */
export const MAX_ATTEMPTS = 3;
/** The loop stops after this many failures in a row (the job tries again later). */
export const FAILURES_IN_A_ROW = 5;
/** At most one report a week. */
export const DAYS_BETWEEN_REPORTS = 7;
/** How many recipients one pass of the loop takes before it re-reads the report. */
const BATCH = 25;

/** Three capped answers in a row with no cap kind given mean a cap for everyone: stop. */
export const CAPPED_IN_A_ROW = 3;

// 'cancelled' is a send an admin stopped: a later Send carries on from where it stopped.
export const STATUS_LABELS = Object.freeze({ draft: 'Draft', drafting: 'Drafting', sending: 'Sending', sent: 'Sent', cancelled: 'Stopped' });

// A 64-bit advisory lock key from a name (the first 8 bytes of its SHA-256), the same
// way src/jobs.js names its job locks, so keys are stable across instances and deploys.
const lockKey = (name) => createHash('sha256').update(name).digest().readBigInt64BE(0).toString();
const EXAMPLE_LOCK_KEY = lockKey('srca.quarterly_report.example');
const SEND_CLAIM_KEY = lockKey('srca.quarterly_report.send_claim');
const sendLockKey = (id) => lockKey(`srca.quarterly_report.send:${id}`);

// Conservative until Julian's checklist gives SES's MaxSendRate: one email a second.
let sendIntervalMs = 1000;
/** Tests only: no pause between emails. */
export function setSendIntervalForTests(ms) {
  if (!config.isTest) throw new Error('setSendIntervalForTests is only available in tests');
  sendIntervalMs = ms;
}

// The one place a report email is handed over (src/services/email.js sendEmail). Tests
// may wrap it to answer 'capped' or 'held' the way the caps and "mail not ready" do.
let deliver = sendEmail;
/** Tests only: wrap the delivery (pass nothing to restore it). */
export function setDeliverForTests(fn) {
  if (!config.isTest) throw new Error('setDeliverForTests is only available in tests');
  deliver = fn ? (msg) => fn(msg, sendEmail) : sendEmail;
}

// ---------------------------------------------------------------------------------
// Quarters

const QUARTER_MONTHS = Object.freeze(['January to March', 'April to June', 'July to September', 'October to December']);
const pad = (n) => String(n).padStart(2, '0');
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * A quarter from its key.
 * @param {string} key 'YYYY-Qn'
 * @returns {{key: string, year: number, quarter: number, start: string, end: string, label: string, months: string}|null}
 */
export function periodFor(key) {
  const m = /^(\d{4})-Q([1-4])$/.exec(String(key ?? ''));
  if (!m) return null;
  const year = Number(m[1]);
  const quarter = Number(m[2]);
  if (year < 2020 || year > 2100) return null;
  const first = quarter * 3 - 2;
  const last = quarter * 3;
  return {
    key: `${year}-Q${quarter}`,
    year,
    quarter,
    start: `${year}-${pad(first)}-01`,
    end: `${year}-${pad(last)}-${pad(lastDay(year, last))}`,
    label: `Q${quarter} ${year} (${QUARTER_MONTHS[quarter - 1]})`,
    months: `${QUARTER_MONTHS[quarter - 1]} ${year}`,
  };
}

/**
 * The quarter a staff day falls in ('YYYY-MM-DD', already on the staff calendar, so a
 * report's quarter turns over at midnight in Honiara, not on the server's clock).
 */
export function quarterOf(day) {
  const [y, m] = String(day).split('-').map(Number);
  return periodFor(`${y}-Q${Math.ceil(m / 3)}`);
}

/** The period of a stored report. */
export function periodOfReport(report) {
  return quarterOf(report.periodStart) ?? { start: report.periodStart, end: report.periodEnd, label: report.title, months: report.title };
}

/** The quarters New report offers: this one and the four before it, newest first. */
export async function quarterOptions() {
  const { today } = await staffToday();
  let p = quarterOf(today);
  const out = [];
  for (let i = 0; i < 5 && p; i += 1) {
    out.push(p);
    p = periodFor(p.quarter === 1 ? `${p.year - 1}-Q4` : `${p.year}-Q${p.quarter - 1}`);
  }
  return out;
}

// ---------------------------------------------------------------------------------
// The template draft (no AI)

/**
 * A report written from the period's public-safe facts with exact numbers. Never
 * invents anything: every line is a fact the public site already shows.
 * @param {Awaited<ReturnType<typeof collectFacts>>} facts
 * @param {ReturnType<typeof periodFor>} period
 */
export function templateDraft(facts, period) {
  // A section per project with something new this quarter; if none had any, every
  // public project gets one so the report is never empty. The wording here stays in code
  // (DECISIONS §148, 22; §150 item 4); the words around it in the email are CMS blocks.
  const active = facts.projects.filter((p) => p.approvedUpdates > 0 || p.stories.length > 0);
  const shown = active.length ? active : facts.projects;
  const introParts = [
    `Thank you for standing with Solomon Rise & Care Association. Here is what our projects did together with communities in the Solomon Islands from ${period.months}.`,
  ];
  if (facts.organisationFigures.length) {
    introParts.push(['Across all of our projects so far:', ...facts.organisationFigures.map((f) => `• ${f.label}: ${f.display}${f.asOf ? ` (as of ${longDay(f.asOf)})` : ''}`)].join('\n'));
  }
  const sections = shown.map((p) => {
    const parts = [];
    if (p.summary) parts.push(p.summary.trim());
    const lines = p.figures.map((f) => `• ${f.label}: ${f.display}${f.asOf ? ` (as of ${longDay(f.asOf)})` : ''}`);
    if (p.goal) lines.push(`• ${p.goal.label}: ${p.goal.display} of ${p.goal.targetDisplay}${p.goal.goalDate ? ` by ${longDay(p.goal.goalDate)}` : ''}`);
    if (lines.length) parts.push(lines.join('\n'));
    if (p.approvedUpdates > 0) parts.push(`Our field team shared ${p.approvedUpdates} approved ${p.approvedUpdates === 1 ? 'update' : 'updates'} from this project this quarter.`);
    if (p.stories.length) parts.push(`New on our website: ${p.stories.map((s) => `“${s.title}”`).join(', ')}.`);
    parts.push(`Read more: ${p.url}`);
    return { heading: p.name, body: parts.join('\n\n'), project: p.name };
  });
  if (!sections.length) {
    sections.push({ heading: 'Our projects', body: `Our teams kept working alongside communities this quarter. You can see every project on our website: ${config.publicBaseUrl}/projects`, project: null });
  }
  return {
    title: period.label,
    subject: `News from SRCA: ${period.months}`,
    preview: 'What our projects did together with communities in the Solomon Islands this quarter.',
    body: {
      intro: introParts.join('\n\n'),
      sections: sections.slice(0, SECTIONS_MAX),
      closing: 'Thank you for your support. Everything in this email comes from our field teams and the communities they work with, and you can see more on our website at any time.',
    },
  };
}

// ---------------------------------------------------------------------------------
// Reading

/**
 * A quarterly_reports row as the app uses it (camelCase, numbers as numbers). The jsonb
 * body is read defensively: a missing or malformed part reads as empty, never throws.
 * @returns {object|null}
 */
function toReport(r) {
  if (!r) return null;
  const body = r.body && typeof r.body === 'object' ? r.body : {};
  return {
    id: Number(r.id),
    title: r.title,
    periodStart: String(r.period_start).slice(0, 10),
    periodEnd: String(r.period_end).slice(0, 10),
    subject: r.subject ?? '',
    preview: r.preview ?? '',
    body: {
      intro: typeof body.intro === 'string' ? body.intro : '',
      sections: Array.isArray(body.sections) ? body.sections.map((s) => ({ heading: String(s?.heading ?? ''), body: String(s?.body ?? ''), project: s?.project ?? null })) : [],
      closing: typeof body.closing === 'string' ? body.closing : '',
    },
    status: r.status,
    statusLabel: STATUS_LABELS[r.status] ?? r.status,
    source: r.source,
    model: r.model ?? null,
    testSentAt: r.test_sent_at ?? null,
    testSentToUser: r.test_sent_to_user == null ? null : Number(r.test_sent_to_user),
    editedAfterTest: Boolean(r.edited_after_test),
    recipientCount: r.recipient_count == null ? null : Number(r.recipient_count),
    sentCount: Number(r.sent_count ?? 0),
    failedCount: Number(r.failed_count ?? 0),
    createdBy: r.created_by == null ? null : Number(r.created_by),
    sentBy: r.sent_by == null ? null : Number(r.sent_by),
    startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const COLUMNS = [
  'id', 'title', 'period_start', 'period_end', 'subject', 'preview', 'body', 'status', 'source', 'model', 'test_sent_at', 'test_sent_to_user',
  'edited_after_test', 'recipient_count', 'sent_count', 'failed_count', 'created_by', 'sent_by', 'started_at', 'finished_at', 'created_at', 'updated_at',
];

/** Every report, newest period first. */
export async function listReports() {
  const rows = await db('quarterly_reports').orderBy([{ column: 'period_start', order: 'desc' }, { column: 'id', order: 'desc' }]).select(COLUMNS);
  return rows.map(toReport);
}

/** One report, or a 404. */
export async function getReport(id, conn = db) {
  const row = /^\d{1,15}$/.test(String(id)) ? await conn('quarterly_reports').where({ id: Number(id) }).first(COLUMNS) : null;
  if (!row) throw new HttpError(404, 'not_found', 'That report was not found.');
  return toReport(row);
}

/** The report as the {report} token of the email: plain text, paragraphs by blank lines. */
export function reportText(report) {
  const b = report.body;
  const parts = [b.intro.trim()];
  for (const s of b.sections) {
    const heading = s.heading.trim();
    const body = s.body.trim();
    if (heading || body) parts.push([heading, body].filter(Boolean).join('\n'));
  }
  if (b.closing.trim()) parts.push(b.closing.trim());
  return parts.filter(Boolean).join('\n\n');
}

/** Can this report's words still change? Not while drafting, and not once sending began. */
export const isEditable = (report) => report.status === 'draft' && report.sentCount === 0 && !report.startedAt;

// ---------------------------------------------------------------------------------
// Creating

/**
 * Insert a new draft report (inside the caller's transaction). The facts it was made
 * from are kept whole (facts_snapshot) so a later reader can see what the draft said
 * and why, even after the figures move on.
 * @returns {Promise<number>} the new id
 */
async function insertReport(conn, { period, draft, source, userId, facts = null }) {
  const [row] = await conn('quarterly_reports')
    .insert({
      period_start: period.start,
      period_end: period.end,
      title: draft.title,
      subject: draft.subject,
      preview: draft.preview,
      body: JSON.stringify(draft.body),
      status: 'draft',
      source,
      facts_snapshot: facts ? JSON.stringify(facts) : null,
      created_by: userId ?? null,
      updated_by: userId ?? null,
    })
    .returning('id');
  return Number(row.id);
}

/**
 * The example report (R14, call 22): made once, when an admin presses "Make the example
 * report" while no report exists (POST /admin/inquiries/reports/example; opening the
 * list never makes it: a page view writes nothing). Returns its id, or null when there
 * already was a report.
 * @param {{req?: import('express').Request}} [ctx] who pressed it (audit and created_by);
 *   without one the system is named
 */
export async function ensureExampleReport({ req } = {}) {
  // A cheap check first, then the same check again under the lock: two presses at once
  // make one report.
  if (await db('quarterly_reports').first('id')) return null;
  return db.transaction(async (trx) => {
    await trx.raw('select pg_advisory_xact_lock(?::bigint)', [EXAMPLE_LOCK_KEY]);
    if (await trx('quarterly_reports').first('id')) return null;
    const period = periodFor(EXAMPLE_QUARTER);
    const facts = await collectFacts({ periodStart: period.start, periodEnd: period.end, trx });
    const id = await insertReport(trx, { period, draft: templateDraft(facts, period), source: 'template', userId: req?.user?.id ?? null });
    await audit(req ?? null, { action: 'quarterly_report.create', entityType: 'quarterly_report', entityId: id, after: { period: period.key, source: 'template', example: true } }, trx);
    log.info({ reportId: id }, 'quarterly report: the example Q4 2026 draft was made');
    return id;
  });
}

/**
 * New report for a quarter, as a template draft.
 * @param {{quarter: string}} input
 * @param {{req: import('express').Request}} ctx
 */
export async function createReport(input, { req }) {
  const options = await quarterOptions();
  const period = options.find((p) => p.key === String(input?.quarter ?? ''));
  if (!period) throw new HttpError(422, 'invalid', 'Choose one of the quarters in the list.', { field: 'quarter' });
  return db.transaction(async (trx) => {
    const facts = await collectFacts({ periodStart: period.start, periodEnd: period.end, trx });
    const id = await insertReport(trx, { period, draft: templateDraft(facts, period), source: 'template', userId: req.user.id });
    await audit(req, { action: 'quarterly_report.create', entityType: 'quarterly_report', entityId: id, after: { period: period.key, source: 'template' } }, trx);
    return id;
  });
}

// ---------------------------------------------------------------------------------
// Editing

// Field rules for the edit form. `line`: one line (line breaks become spaces), for the
// title, subject, preview and headings. `block`: several paragraphs (line endings
// normalised), for the introduction, sections and closing. The messages are what the
// form shows beside each box.
const line = (label, max, { required = true } = {}) =>
  z
    .string()
    .transform((s) => s.replace(/\s*[\r\n]+\s*/g, ' ').trim())
    .pipe(required ? z.string().min(1, `Write ${label}.`).max(max, `Keep ${label} under ${max} characters.`) : z.string().max(max, `Keep ${label} under ${max} characters.`));
const block = (label, max, { required = false } = {}) =>
  z
    .string()
    .transform((s) => s.replace(/\r\n?/g, '\n').trim())
    .pipe(required ? z.string().min(1, `Write ${label}.`).max(max, `Keep ${label} under ${max} characters.`) : z.string().max(max, `Keep ${label} under ${max} characters.`));

const EDIT_SCHEMA = z.object({
  title: line('a title', 200),
  subject: line('a subject', SUBJECT_MAX),
  preview: line('the preview line', PREVIEW_MAX, { required: false }),
  intro: block('an introduction', TEXT_MAX, { required: true }),
  sections: z.array(z.object({ heading: line('a heading', HEADING_MAX, { required: false }), body: block('the section', TEXT_MAX), project: z.string().max(200).nullable() })).max(SECTIONS_MAX + 1),
  closing: block('a closing', TEXT_MAX),
});

/**
 * The form's fields as the edit shape: title, subject, preview, intro, closing, and
 * heading_N / body_N / project_N for each section (a section left empty is dropped).
 */
export function editInput(body = {}) {
  const v = (k) => {
    const x = Array.isArray(body[k]) ? body[k].at(-1) : body[k];
    return typeof x === 'string' ? x : '';
  };
  const sections = [];
  for (let i = 0; i <= SECTIONS_MAX; i += 1) {
    if (body[`heading_${i}`] === undefined && body[`body_${i}`] === undefined) continue;
    sections.push({ heading: v(`heading_${i}`), body: v(`body_${i}`), project: v(`project_${i}`) || null });
  }
  return { title: v('title'), subject: v('subject'), preview: v('preview'), intro: v('intro'), closing: v('closing'), sections };
}

/**
 * Save an admin's edits. A change after a test send means a new test is needed.
 * @param {number} id
 * @param {ReturnType<typeof editInput>} input
 * @param {{req: import('express').Request, seen?: string}} ctx seen: the updated_at the form was drawn from
 * @returns {Promise<{changed: boolean}>}
 * @throws {HttpError} 422 with details.fields; 409 when it can't be edited or someone else saved first
 */
export async function saveReport(id, input, { req, seen }) {
  const parsed = EDIT_SCHEMA.safeParse(input);
  const fields = {};
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const [first, index, key] = issue.path;
      const name = first === 'sections' ? `${key}_${index}` : String(first ?? '_form');
      fields[name] ??= issue.message;
    }
  }
  // A section needs both a heading and words (both empty removes it).
  (input?.sections ?? []).forEach((s, i) => {
    const heading = String(s?.heading ?? '').trim();
    const words = String(s?.body ?? '').trim();
    if (heading && !words) fields[`body_${i}`] ??= 'Write this section, or clear its heading to remove it.';
    if (!heading && words) fields[`heading_${i}`] ??= 'Give this section a heading.';
  });
  const data = parsed.success ? parsed.data : null;
  const sections = data ? data.sections.filter((s) => s.heading || s.body) : [];
  if (sections.length > SECTIONS_MAX) fields._form = `A report can have at most ${SECTIONS_MAX} sections.`;
  if (Object.keys(fields).length) throw new HttpError(422, 'invalid', 'Please check the highlighted boxes.', { fields });

  // FOR UPDATE: a save, an AI draft finishing and a Send pressed at the same moment are
  // serialised on the row; `seen` (updated_at, set by the table's trigger) catches an
  // edit someone else saved since this form was drawn.
  return db.transaction(async (trx) => {
    const row = await trx('quarterly_reports').where({ id }).forUpdate().first(COLUMNS);
    const report = toReport(row);
    if (!report) throw new HttpError(404, 'not_found', 'That report was not found.');
    if (report.status === 'drafting') throw new HttpError(409, 'drafting', 'Claude is still writing a draft for this report. Wait for it to finish, then make your changes.');
    if (!isEditable(report)) throw new HttpError(409, 'locked', 'This report has started sending, so its words can’t change any more.');
    if (seen && new Date(seen).getTime() !== new Date(report.updatedAt).getTime()) {
      throw new HttpError(409, 'stale', 'Someone else changed this report while you were editing. Reload the page to see their words, then make your change again.');
    }
    const body = { intro: data.intro, sections, closing: data.closing };
    const changed =
      data.title !== report.title || data.subject !== report.subject || data.preview !== report.preview || JSON.stringify(body) !== JSON.stringify(report.body);
    if (!changed) return { changed: false };
    await trx('quarterly_reports')
      .where({ id })
      .update({
        title: data.title,
        subject: data.subject,
        preview: data.preview,
        body: JSON.stringify(body),
        updated_by: req.user.id,
        edited_after_test: Boolean(report.testSentAt),
      });
    return { changed: true };
  });
}

// ---------------------------------------------------------------------------------
// Draft with AI

/**
 * The press: checks the switch, the set-up and the limits, records the queued call and
 * marks the report Drafting, all under one advisory lock.
 * @returns {Promise<{requestId: number|null, already: boolean}>}
 * @throws {HttpError} 409 ai_off / ai_not_set_up / not_draft, 429 limit_daily / limit_monthly
 */
export async function startAiDraft(id, { req }) {
  const avail = await aiAvailability();
  if (!avail.switchOn) throw new HttpError(409, 'ai_off', 'AI drafting is switched off. An admin can turn it on in Settings → Organization.');
  if (!avail.configured) throw new HttpError(409, 'ai_not_set_up', 'AI drafting isn’t set up yet. The draft below works without it: edit it and send it as usual.');
  return db.transaction(async (trx) => {
    await trx.raw('select pg_advisory_xact_lock(?::bigint)', [CLAIM_LOCK_KEY]);
    const report = toReport(await trx('quarterly_reports').where({ id }).forUpdate().first(COLUMNS));
    if (!report) throw new HttpError(404, 'not_found', 'That report was not found.');
    if (report.status === 'drafting') return { requestId: null, already: true };
    if (!isEditable(report)) throw new HttpError(409, 'not_draft', 'This report has started sending, so it can’t be redrafted.');
    const limits = await draftLimits(trx);
    if (limits.reached === 'daily') throw new HttpError(429, 'limit_daily', `AI drafting limit reached: ${limits.daily.max} drafts a day. Try again tomorrow, or edit the draft yourself.`);
    if (limits.reached === 'monthly') throw new HttpError(429, 'limit_monthly', `AI drafting limit reached: ${limits.monthly.max} drafts a month. Edit the draft yourself, or try again next month.`);
    const requestId = await recordQueued(trx, { reportId: id, userId: req.user.id });
    await trx('quarterly_reports').where({ id }).update({ status: 'drafting', updated_by: req.user.id });
    await audit(req, { action: 'quarterly_report.ai_draft', entityType: 'quarterly_report', entityId: id, after: { ai_request: requestId } }, trx);
    return { requestId, already: false };
  });
}

/**
 * The call itself, after the page has answered. Never throws: the outcome is recorded
 * on ai_requests and the report goes back to Draft, with the AI's words only when the
 * draft passed every check.
 * @param {number} requestId
 * @param {{signal?: AbortSignal}} [opts]
 */
export async function finishAiDraft(requestId, { signal } = {}) {
  // The time limit starts now, so a slow read of the facts counts against it too.
  const limit = signal ?? AbortSignal.timeout(DRAFT_TIMEOUT_MS);
  const request = await db('ai_requests').where({ id: requestId }).first('id', 'report_id', 'status');
  if (!request || request.status !== 'queued') return { status: request?.status ?? 'missing' };
  const reportId = Number(request.report_id);
  let out = null;
  let facts = null;
  let report = null;
  try {
    report = await getReport(reportId);
    facts = await forAi({ periodStart: report.periodStart, periodEnd: report.periodEnd });
  } catch (err) {
    log.error({ err, reportId }, 'quarterly report: the facts for the AI draft could not be read');
    out = { status: 'failed', errorClass: 'no_facts' };
  }
  let client = null;
  if (!out) {
    try {
      client = await getAiClient();
      if (!client) out = { status: 'failed', errorClass: 'not_set_up' };
    } catch (err) {
      log.error({ err, reportId }, 'quarterly report: the Claude client could not be made');
      out = { status: 'failed', errorClass: 'client_error' };
    }
  }
  if (!out) {
    try {
      const period = periodOfReport(report);
      out = await draftWithClaude(facts, { client, period: { start: report.periodStart, end: report.periodEnd }, periodLabel: period.label, signal: limit });
    } catch (err) {
      log.error({ err, reportId }, 'quarterly report: the AI draft could not run');
      out = { status: 'failed', errorClass: 'error' };
    }
  }
  await db.transaction(async (trx) => {
    const recorded = await recordOutcome(requestId, out, trx);
    // Not recorded: the sweeper failed this call first, and the report is the sweeper's
    // (back to Draft) or a newer call's (Drafting again). Leave it alone.
    if (!recorded) return;
    if (out.draft) {
      await trx('quarterly_reports')
        .where({ id: reportId, status: 'drafting' })
        .update({
          subject: out.draft.subject,
          preview: out.draft.preview,
          body: JSON.stringify({ intro: out.draft.intro, sections: out.draft.sections, closing: out.draft.closing }),
          source: 'ai',
          model: AI_MODEL,
          prompt_version: PROMPT_VERSION,
          facts_snapshot: JSON.stringify(out.facts ?? facts),
          edited_after_test: trx.raw('test_sent_at is not null'),
          status: 'draft',
        });
    } else {
      await trx('quarterly_reports').where({ id: reportId, status: 'drafting' }).update({ status: 'draft' });
    }
  });
  return { status: out.status, errorClass: out.errorClass ?? null };
}

/**
 * Calls stuck for 10 minutes are failed, and any report left Drafting without a queued
 * call goes back to Draft (a restart mid-call).
 * @returns {Promise<number>} reports put back
 */
export async function sweepStuckDrafts() {
  await sweepStuckRequests();
  return db('quarterly_reports as q')
    .where('q.status', 'drafting')
    .whereNotExists(db('ai_requests as a').whereRaw('a.report_id = q.id').andWhere('a.status', 'queued').select(db.raw('1')))
    .update({ status: 'draft' });
}

/** The latest AI call for a report, for the page's message. */
export async function latestAiRequest(reportId) {
  return db('ai_requests').where({ report_id: reportId }).orderBy('id', 'desc').first('id', 'status', 'error_class', 'refusal_category', 'created_at', 'finished_at');
}

// ---------------------------------------------------------------------------------
// Recipients

// The address check sendEmail makes (email.js sendSchema). crm_contacts.email's own
// check is looser ("a@b", older or imported rows): such an address would make sendEmail
// throw, so it is never counted or tried.
const SENDABLE = z.email().max(254);
const sendable = (email) => SENDABLE.safeParse(email).success;

/**
 * The name in "Hello {name},". Only a name staff recorded with a spoken yes: anyone can
 * type any name and any address into the website's form (single opt-in), and a name
 * like "Pat (your password expires, reply with it)" must not greet a stranger every
 * quarter from SRCA. Everyone else, and any name that looks like more than a name, is
 * greeted "Hello there,".
 */
export function greetingName(contact) {
  const name = String(contact?.name ?? '').normalize('NFKC').trim();
  const plain = name.length > 0 && name.length <= 60 && /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u.test(name);
  return contact?.newsletter_opt_in_source === 'staff' && plain ? name : 'there';
}
// SQL on `crm_records as r`: a record that exists only because of inquiries that are
// all marked spam. Its people never get news, even if the spam form ticked the box.
const SPAM_ONLY = `(coalesce(${MADE_BY_ITS_FIRST_INQUIRY}, false) and not exists (select 1 from inquiries g where g.record_id = r.id and not g.is_spam))`;
const EMAIL_HASH_SQL = "encode(sha256(convert_to(lower(btrim(c.email::text)), 'UTF8')), 'hex')";

/**
 * Everyone who asked for news, one row per address (R15): the person's own
 * crm_contacts.email only, never the other addresses on their record.
 * @returns {Promise<Array<{contactId: number, email: string, name: string}>>} name: the greeting's (greetingName)
 */
export async function listRecipients(conn = db) {
  // On the caller's connection inside a transaction (see sendBlockers).
  const showExamples = Boolean(await getSetting('show_example_data', conn === db ? undefined : { trx: conn }).catch(() => false));
  const rows = await conn('crm_contacts as c')
    .join('crm_records as r', 'r.id', 'c.record_id')
    .where('c.newsletter_opt_in', true)
    .whereNotNull('c.email')
    .modify((q) => {
      if (!showExamples) q.where('r.is_example', false);
    })
    .whereRaw(`not ${SPAM_ONLY}`)
    .whereNotExists(
      conn('email_suppressions as s')
        .whereRaw(`s.email_hash = ${EMAIL_HASH_SQL}`)
        .whereIn('s.category', ['all', 'news'])
        .select(conn.raw('1')),
    )
    // DISTINCT ON the lower-cased address, ordered by contact id: one email per address
    // even when the same person is on several records, using the oldest contact's name.
    .orderByRaw('lower(c.email::text), c.id')
    .select(conn.raw('distinct on (lower(c.email::text)) c.id, c.email::text as email, c.name, c.newsletter_opt_in_source'));
  // Reserved example domains and addresses sendEmail would refuse are dropped here, so
  // the counts on the page are the people who can really be sent to.
  return rows.filter((r) => !isReservedAddress(r.email) && sendable(r.email)).map((r) => ({ contactId: Number(r.id), email: r.email, name: greetingName(r) }));
}

/**
 * Who already has this report (a 'sent' or 'logged' row), who was suppressed at send
 * time, and who has failed MAX_ATTEMPTS times.
 */
export async function sendProgress(reportId, conn = db) {
  const rows = await conn('email_log')
    .where({ related_type: RELATED_TYPE, related_id: String(reportId), template_key: TEMPLATE_KEY })
    .groupByRaw('lower(to_email::text)')
    .select(
      conn.raw('lower(to_email::text) as email'),
      conn.raw("bool_or(status in ('sent', 'logged')) as done"),
      conn.raw("bool_or(status = 'suppressed') as suppressed"),
      conn.raw("(count(*) filter (where status = 'failed'))::int as failures"),
    );
  const done = new Set();
  const skip = new Set();
  let failed = 0;
  for (const r of rows) {
    if (r.done) done.add(r.email);
    else if (r.suppressed) skip.add(r.email);
    else if (r.failures >= MAX_ATTEMPTS) {
      skip.add(r.email);
      failed += 1;
    } else if (r.failures > 0) failed += 1;
  }
  return { done, skip, failed };
}

/**
 * The numbers the page and the confirmation show: total (asked for news and sendable),
 * done (already have this report), remaining (still to send, not skipped), failed.
 */
export async function recipientNumbers(reportId) {
  const [all, progress] = await Promise.all([listRecipients(), sendProgress(reportId)]);
  const remaining = all.filter((r) => !progress.done.has(r.email.toLowerCase()) && !progress.skip.has(r.email.toLowerCase())).length;
  return { total: all.length, done: progress.done.size, remaining, failed: progress.failed };
}

// ---------------------------------------------------------------------------------
// The test send and the checks before Send

/** The mark in front of a test's subject, from the CMS. */
async function testPrefix() {
  try {
    return (await digestParts.liveTexts([QUARTERLY_TEST_PREFIX_KEY], TEMPLATE_KEY)).get(QUARTERLY_TEST_PREFIX_KEY) || '[Test]';
  } catch {
    return '[Test]';
  }
}

// preheader: the report's preview line, for the email layout's hidden first line (the
// text inboxes show after the subject). See layoutShowsPreheader.
const emailData = (report, name) => ({ name, subject: report.subject, report: reportText(report), website_link: config.publicBaseUrl, preheader: report.preview || null });

const PREHEADER_PROBE = 'srca-preheader-probe-7f3a';
let preheaderShown = null;
/**
 * Does the email layout put the preheader into the email? Asked by rendering once with
 * a probe value and looking for it in the HTML (and not in the text copy); the answer is
 * kept for the life of the process. views/email/layout.ejs does draw it (a hidden first
 * line), so this is true today; the probe keeps the page honest if the layout changes.
 */
export async function layoutShowsPreheader() {
  if (preheaderShown === null) {
    try {
      const out = await renderEmail(TEMPLATE_KEY, { name: 'x', subject: 'x', report: 'x', website_link: config.publicBaseUrl, preheader: PREHEADER_PROBE });
      preheaderShown = out.html.includes(PREHEADER_PROBE) && !out.text.includes(PREHEADER_PROBE);
    } catch {
      return false;
    }
  }
  return preheaderShown;
}

/**
 * The email as it will look, for the report page (subject, preview line when the
 * email carries it, paragraphs, signature).
 * @param {object} report
 * @param {string} name the recipient's name to show
 */
export async function previewEmail(report, name) {
  const [out, withPreheader] = await Promise.all([renderEmail(TEMPLATE_KEY, emailData(report, name)), layoutShowsPreheader()]);
  const [message, footer = ''] = out.text.split(/\n\n--\n/);
  const sig = out.signatureLines.join('\n');
  const body = sig && message.endsWith(sig) ? message.slice(0, -sig.length).trimEnd() : message;
  return {
    subject: out.subject,
    preheader: withPreheader && report.preview ? report.preview : null,
    preheaderSupported: withPreheader,
    paragraphs: body.split(/\n[ \t]*\n+/).map((p) => p.split('\n')),
    signatureLines: out.signatureLines,
    footer: footer.trim().split('\n'),
  };
}

/**
 * Send the report to the signed-in admin's own address, its subject marked as a test.
 * A test that went out (sent or logged) records test_sent_at and clears
 * edited_after_test, the two things sendBlockers asks for, but only if the words did not
 * change while it was on its way (the updated_at guard). Audited quarterly_report.test_send.
 * A test counts toward the quarterly_report per-address cap (2 a day). The suppression
 * list does not apply to it: a news stop on the admin's own address keeps the real
 * report from them, not their own test.
 * @returns {Promise<{status: string, cap: string|null}>}
 */
export async function sendTest(id, { req }) {
  const report = await getReport(id);
  if (report.status === 'drafting') throw new HttpError(409, 'drafting', 'Claude is still writing a draft for this report. Wait for it to finish first.');
  const me = await db('users').where({ id: req.user.id }).first('email', 'display_name');
  if (!me?.email) throw new HttpError(409, 'no_address', 'Your account has no email address to send a test to.');
  const data = { ...emailData(report, me.display_name || 'there'), subject: `${await testPrefix()} ${report.subject}` };
  // ignoreSuppression: the admin's own explicit test goes out even when their address
  // once stopped news (pressing Stop on an earlier test's link, to check it works);
  // otherwise every later test would come back 'suppressed' and Send would stay blocked.
  const out = await deliver({ to: me.email, templateKey: TEMPLATE_KEY, data, related: { type: TEST_RELATED_TYPE, id: report.id }, ignoreSuppression: true });
  // cap (email-mail request): 'per_address' | 'overall' | 'daily' when sendEmail says which.
  if (out.status === 'sent' || out.status === 'logged') {
    await db.transaction(async (trx) => {
      // Only when nobody changed the words while the test was on its way.
      await trx('quarterly_reports')
        .where({ id: report.id })
        .where('updated_at', report.updatedAt)
        .update({ test_sent_at: trx.fn.now(), test_sent_to_user: req.user.id, edited_after_test: false });
      await audit(req, { action: 'quarterly_report.test_send', entityType: 'quarterly_report', entityId: report.id, after: { status: out.status } }, trx);
    });
  }
  return { status: out.status, cap: out.cap ?? null };
}

const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The projects and stories this report's words still name that are not on the website
 * any more: a project deleted, hidden or made a draft after the draft was written, or a
 * story withdrawn (its consent withdrawn, say) or whose project went. A project counts
 * when a section was written about it (its `project`) and its name is still in the
 * words, or when the words hold its page address; a story of the report's period when
 * its title is still in them. Names shared with a project still on the website are not
 * counted. An AI draft that retells a withdrawn story without its title is not caught.
 * All reads go through `conn` (startSend's transaction).
 * @returns {Promise<string[]>} their names and titles
 */
async function notOnWebsite(report, conn) {
  const text = [report.subject, report.preview, reportText(report)].join('\n');
  const gone = new Set();

  const live = await listPublicProjects({ trx: conn });
  const liveIds = new Set(live.map((p) => p.id));
  const liveNames = new Set(live.map((p) => p.name));
  const pageOf = (slug) => `${config.publicBaseUrl}/projects/${slug}`;
  const sectionNames = [...new Set(report.body.sections.map((s) => s.project).filter(Boolean))];
  const slugs = [...text.matchAll(new RegExp(`${escapeRe(config.publicBaseUrl)}/projects/([a-z0-9]+(?:-[a-z0-9]+)*)`, 'g'))].map((m) => m[1]);
  if (sectionNames.length || slugs.length) {
    const named = await conn('projects')
      .where({ is_example: false })
      .where((w) => w.whereIn('name', sectionNames).orWhereIn('slug', slugs))
      .select('id', 'name', 'slug');
    for (const p of named) {
      if (liveIds.has(Number(p.id))) continue;
      const byName = sectionNames.includes(p.name) && !liveNames.has(p.name) && text.includes(p.name);
      if (byName || text.includes(pageOf(p.slug))) gone.add(p.name);
    }
  }

  // Stories published in the report's period (staff calendar days, as collectFacts reads them).
  const from = conn.raw('(?::date)::timestamp at time zone ?', [report.periodStart, config.staffTz]);
  const to = conn.raw('(?::date + 1)::timestamp at time zone ?', [report.periodEnd, config.staffTz]);
  const stories = await conn('stories as s')
    .join('story_versions as v', 'v.id', 's.published_version_id')
    .where('s.is_example', false)
    .where('s.published_at', '>=', from)
    .where('s.published_at', '<', to)
    .select('s.id', 's.project_id', 'v.title');
  const named = stories.filter((st) => st.title && text.includes(st.title));
  if (named.length) {
    const shown = await listPublicStories({ projectIds: [...new Set(named.map((st) => Number(st.project_id)))], publishedFrom: from, publishedTo: to, limit: 200, trx: conn });
    const shownIds = new Set(shown.map((st) => st.id));
    for (const st of named) if (!shownIds.has(st.id)) gone.add(st.title);
  }
  return [...gone];
}

/**
 * Why this report can't be sent right now (empty when it can).
 * @param {object} report
 * @param {{numbers?: {remaining: number}}} [opts]
 * @returns {Promise<Array<{code: string, text: string}>>}
 */
export async function sendBlockers(report, { numbers, conn = db } = {}) {
  const out = [];
  if (report.status === 'drafting') out.push({ code: 'drafting', text: 'Claude is still writing a draft. Wait for it to finish.' });
  if (report.status === 'sending') out.push({ code: 'sending', text: 'This report is sending now.' });
  // Inside startSend's transaction the setting is read on that connection: taking a
  // second pooled connection while other sends wait on the claim lock could deadlock.
  if (!(await getSetting('news_sending_enabled', conn === db ? undefined : { trx: conn }).catch(() => false))) {
    out.push({
      code: 'news_off',
      text: 'Sending news is switched off. An admin turns on “Send news (quarterly reports)” in Settings → Organization once SRCA’s email checks are done. Test sends to yourself still work.',
    });
  }
  if (!report.testSentAt) out.push({ code: 'no_test', text: 'Send a test to yourself first, and read it in your inbox.' });
  else if (report.editedAfterTest) out.push({ code: 'edited_after_test', text: 'You changed the report after the last test. Send a new test to yourself first.' });
  // Only while the words can change: once sending began they are fixed (§124), and a
  // blocker nobody could clear would stop the rest of the send for good.
  if (isEditable(report)) {
    for (const name of await notOnWebsite(report, conn)) {
      out.push({ code: 'not_public', text: `“${name}” is no longer on the website. Take it out of the report, then send a new test to yourself.` });
    }
  }
  const other = await conn('quarterly_reports').whereNot({ id: report.id }).where('status', 'sending').first('id', 'title');
  if (other) out.push({ code: 'other_sending', text: `“${other.title}” is sending now. Wait for it to finish.` });
  // A week from another report's latest email, not only from its first start: an older
  // report continued to new readers today counts as today's report.
  const recent = await conn('quarterly_reports as q')
    .whereNot('q.id', report.id)
    .where((w) =>
      w
        .where('q.started_at', '>', conn.raw(`now() - interval '${DAYS_BETWEEN_REPORTS} days'`))
        .orWhereExists(
          conn('email_log as e')
            .where('e.related_type', RELATED_TYPE)
            .whereRaw('e.related_id = q.id::text')
            .whereIn('e.status', ['sent', 'logged'])
            .where('e.created_at', '>', conn.raw(`now() - interval '${DAYS_BETWEEN_REPORTS} days'`))
            .select(conn.raw('1')),
        ),
    )
    .first('q.title');
  if (recent) out.push({ code: 'too_soon', text: `SRCA sends at most one report a week, and “${recent.title}” was sent less than ${DAYS_BETWEEN_REPORTS} days ago.` });
  const n = numbers ?? (await recipientNumbers(report.id));
  if (n.remaining === 0) out.push({ code: 'no_one', text: report.sentCount > 0 || n.done > 0 ? 'Everyone who asked for news already has this report.' : 'No one has asked for news yet, so there is no one to send it to.' });
  return out;
}

// ---------------------------------------------------------------------------------
// Send

/**
 * Start (or continue) sending: checks everything again under a lock, fixes how many
 * this send covers, and marks the report Sending. The loop runs afterwards.
 * @param {number} id
 * @param {{req: import('express').Request, cap?: number|null, expected?: number|null}} ctx
 *   cap: send to at most this many now (the rest with a later Send); expected: the
 *   count the confirmation page showed
 * @returns {Promise<{planned: number}>}
 */
export async function startSend(id, { req, cap = null, expected = null }) {
  // One Send decision at a time across the whole app (SEND_CLAIM_KEY, released with the
  // transaction): every check below is made again here, on this connection, so two
  // admins (or two reports) cannot both pass "nothing else is sending".
  return db.transaction(async (trx) => {
    await trx.raw('select pg_advisory_xact_lock(?::bigint)', [SEND_CLAIM_KEY]);
    const report = toReport(await trx('quarterly_reports').where({ id }).forUpdate().first(COLUMNS));
    if (!report) throw new HttpError(404, 'not_found', 'That report was not found.');
    // One after the other: both run on this transaction's single connection, where pg
    // must not be sent a query while another is still running on it.
    const all = await listRecipients(trx);
    const progress = await sendProgress(id, trx);
    const remaining = all.filter((r) => !progress.done.has(r.email.toLowerCase()) && !progress.skip.has(r.email.toLowerCase())).length;
    const blockers = await sendBlockers(report, { numbers: { remaining, done: progress.done.size }, conn: trx });
    if (blockers.length) throw new HttpError(409, 'blocked', blockers[0].text, { blockers });
    if (expected !== null && expected !== remaining) {
      throw new HttpError(409, 'count_changed', `The number of people changed while you were deciding: ${remaining} still to send. Check it and press Send again.`, { remaining });
    }
    // recipient_count is the target for this send: those who already have it plus the
    // planned number. The loop stops when sent_count reaches it.
    const planned = cap ? Math.min(cap, remaining) : remaining;
    await trx('quarterly_reports')
      .where({ id })
      .update({
        status: 'sending',
        recipient_count: progress.done.size + planned,
        sent_count: progress.done.size,
        started_at: trx.raw('coalesce(started_at, now())'),
        finished_at: null,
        sent_by: req.user.id,
      });
    await audit(req, { action: 'quarterly_report.send', entityType: 'quarterly_report', entityId: id, after: { recipients: planned, cap: cap ?? null, already_sent: progress.done.size } }, trx);
    return { planned };
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Copy the counts from email_log onto the report (the page reads them), and mark it Sent
 * when `finish`. Only while it is still Sending: a Stop that landed meanwhile wins.
 */
async function writeCounts(reportId, { finish = false } = {}) {
  const progress = await sendProgress(reportId);
  await db('quarterly_reports')
    .where({ id: reportId, status: 'sending' })
    .update({ sent_count: progress.done.size, failed_count: progress.failed, ...(finish ? { status: 'sent', finished_at: db.fn.now() } : {}) });
  return progress;
}

/**
 * Is "Send news (quarterly reports)" on? Read from the table, not the 10-second cache:
 * the loop asks before every email, so switching it off stops a send within one email.
 */
export async function newsSendingOn() {
  return Boolean(await getSetting('news_sending_enabled', { trx: db }).catch(() => false));
}

/** Still this report's turn to send? (Not stopped, not finished, news still on.) */
async function mayCarryOn(reportId) {
  const [row, on] = await Promise.all([db('quarterly_reports').where({ id: reportId }).first('status'), newsSendingOn()]);
  if (!row || row.status !== 'sending') return 'not_sending';
  return on ? null : 'switched_off';
}

/**
 * The send loop: up to BATCH people at a time, re-reading the report and the recipient
 * list before each batch (someone may unsubscribe, opt in, or press Stop), one email per
 * person, sendIntervalMs apart. `tried` holds everyone this run has already tried, so a
 * person who failed or was capped is not tried twice in one run; the next run (the
 * 5-minute job) tries them again until MAX_ATTEMPTS failures skip them for good.
 * Returns why it stopped: finished, retry_later, held, capped, failures, not_sending or
 * switched_off. Anything but finished leaves the report Sending (or as Stop left it).
 */
async function sendBatches(reportId) {
  let failuresInRow = 0;
  let cappedInRow = 0;
  const tried = new Set();
  for (;;) {
    const report = toReport(await db('quarterly_reports').where({ id: reportId }).first(COLUMNS));
    if (!report || report.status !== 'sending') return { stopped: 'not_sending' };
    const [all, progress] = await Promise.all([listRecipients(), sendProgress(reportId)]);
    const target = report.recipientCount ?? 0;
    const left = target - progress.done.size;
    const todo = all
      .filter((r) => !progress.done.has(r.email.toLowerCase()) && !progress.skip.has(r.email.toLowerCase()) && !tried.has(r.email.toLowerCase()))
      .slice(0, Math.max(0, Math.min(BATCH, left)));
    if (left <= 0 || !todo.length) {
      // Finished, unless someone failed or was capped in this run and may be retried later.
      const unfinished = all.some((r) => tried.has(r.email.toLowerCase()) && !progress.done.has(r.email.toLowerCase()) && !progress.skip.has(r.email.toLowerCase()));
      if (left > 0 && unfinished) {
        await writeCounts(reportId);
        return { stopped: 'retry_later' };
      }
      await writeCounts(reportId, { finish: true });
      return { stopped: 'finished' };
    }
    for (const r of todo) {
      // Before every email: an admin may have pressed Stop or switched news off.
      const halt = await mayCarryOn(reportId);
      if (halt) {
        await writeCounts(reportId);
        return { stopped: halt };
      }
      tried.add(r.email.toLowerCase());
      let out;
      try {
        out = await deliver({ to: r.email, templateKey: TEMPLATE_KEY, data: emailData(report, r.name), related: { type: RELATED_TYPE, id: reportId } });
      } catch (err) {
        // sendEmail refused the message outright (no email_log row): a failure like any other.
        log.error({ err: { name: err?.name, message: err?.message }, reportId }, 'quarterly report: an email could not be handed over');
        out = { status: 'failed' };
      }
      if (out.status === 'sent' || out.status === 'logged' || out.status === 'suppressed') {
        failuresInRow = 0;
        cappedInRow = 0;
      } else if (out.status === 'held') {
        await writeCounts(reportId);
        return { stopped: 'held' };
      } else if (out.status === 'capped') {
        // One address over its own cap (its two tests today, say) waits for a later run;
        // a cap for everyone (overall, daily) stops the loop until the job's next run.
        // Without the kind, three in a row are taken for a cap for everyone.
        cappedInRow += 1;
        const forEveryone = out.cap ? out.cap !== 'per_address' && out.cap !== 'per_related' : cappedInRow >= CAPPED_IN_A_ROW;
        if (forEveryone) {
          await writeCounts(reportId);
          return { stopped: 'capped' };
        }
      } else {
        cappedInRow = 0;
        failuresInRow += 1;
        if (failuresInRow >= FAILURES_IN_A_ROW) {
          await writeCounts(reportId);
          return { stopped: 'failures' };
        }
      }
      if (sendIntervalMs > 0) await sleep(sendIntervalMs);
    }
    await writeCounts(reportId);
  }
}

/**
 * The batch loop, under the report's own advisory lock (session level, on a dedicated
 * connection, like src/jobs.js): a second loop for the same report returns at once.
 * @returns {Promise<{ran: boolean, stopped?: string}>}
 */
export async function runSendLoop(reportId) {
  const key = sendLockKey(reportId);
  // A pooled connection kept for the whole loop: a session-level advisory lock belongs
  // to one connection, and the lock must be released on that same connection.
  const conn = await db.client.acquireConnection();
  try {
    const { rows } = await conn.query('SELECT pg_try_advisory_lock($1::bigint) AS ok', [key]);
    if (!rows[0].ok) return { ran: false };
    try {
      const out = await sendBatches(reportId);
      log.info({ reportId, stopped: out.stopped }, 'quarterly report: send loop ended');
      return { ran: true, ...out };
    } finally {
      await conn.query('SELECT pg_advisory_unlock($1::bigint)', [key]).catch(() => {});
    }
  } finally {
    await db.client.releaseConnection(conn);
  }
}

/**
 * Job quarterly_report.send: continue every report still Sending whose loop is not
 * running. Nothing while "Send news" is switched off: the reports stay Sending (shown as
 * paused) and carry on once it is back on.
 */
export async function resumeSending() {
  if (!(await newsSendingOn())) return [];
  const ids = await db('quarterly_reports').where('status', 'sending').orderBy('id').pluck('id');
  const results = [];
  for (const id of ids) results.push({ id: Number(id), ...(await runSendLoop(Number(id))) });
  return results;
}

/**
 * Stop a send now: the loop checks before every email, so at most the email already on
 * its way still goes. The report keeps who already has it; a later Send carries on
 * with the rest (status 'cancelled', shown as Stopped).
 * @returns {Promise<{stopped: boolean, sent: number, target: number|null}>}
 */
export async function stopSend(id, { req }) {
  return db.transaction(async (trx) => {
    const report = toReport(await trx('quarterly_reports').where({ id }).forUpdate().first(COLUMNS));
    if (!report) throw new HttpError(404, 'not_found', 'That report was not found.');
    if (report.status !== 'sending') return { stopped: false, sent: report.sentCount, target: report.recipientCount };
    const progress = await sendProgress(id, trx);
    await trx('quarterly_reports').where({ id }).update({ status: 'cancelled', sent_count: progress.done.size, failed_count: progress.failed });
    await audit(req, { action: 'quarterly_report.stop', entityType: 'quarterly_report', entityId: id, after: { sent: progress.done.size, target: report.recipientCount } }, trx);
    return { stopped: true, sent: progress.done.size, target: report.recipientCount };
  });
}

// ---------------------------------------------------------------------------------
// Work that runs after the page has answered

// Work started by a request but finished after the response (an AI draft, a send loop).
// It lives in this process only: a restart loses it, which is why the 5-minute job
// sweeps stuck drafts and resumes sends.
const background = new Set();

/** Run `fn` after the response, logging (never throwing) a failure. */
export function inBackground(label, fn) {
  const p = new Promise((resolve) => setImmediate(resolve))
    .then(fn)
    .catch((err) => log.error({ err, label }, 'quarterly report: background work failed'))
    .finally(() => background.delete(p));
  background.add(p);
  return p;
}

/** Tests only: wait for everything started with inBackground. */
export async function settleBackgroundForTests() {
  while (background.size) await Promise.all([...background]);
}
