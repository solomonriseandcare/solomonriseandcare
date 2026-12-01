// The University project board (§9.10), as the team asked for it on 2026-12-01:
//
//   * Staff post open problems in Admin → University board: a title, a summary, what
//     SRCA is looking for (the deliverable), the area of work, the skills wanted, any
//     funding and a last day to respond. A problem starts as a draft and appears on
//     /get-involved/universities once published; staff can close it or take it back to
//     a draft, and it leaves the board by itself after its last day.
//   * University teams answer a problem on its own page. A problem with funding takes
//     an application (proposal, amount, team size, dates) before the work starts; one
//     without funding takes a submission of the finished work (what the team made, a
//     link and an optional PDF). Both are rows of `applications` (kind), matched to a
//     CRM record and contact by email like inquiries, so the team is in the CRM too.
//   * Staff read the answers under each problem and move them through their statuses.
//
// Scoring against rubrics and the teams' private portal (the rest of §9.10) are not
// built yet; their tables stay as they are.

import { z } from 'zod';
import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { audit } from './audit.js';
import { formatDay } from './checkins.js';
import { LIMITS, checkLibraryFile, insertMedia } from './media.js';
import { normalizeEmail } from './users.js';
import { auditRequest } from './versions.js';
import { isCountryCode, US_COUNTRY_CODE, isUsStateCode } from '../data/countries.js';

export const PROBLEM_STATUS_LABELS = Object.freeze({ draft: 'Draft', open: 'On the website', closed: 'Closed', archived: 'Archived' });
export const RESPONSE_STATUSES = Object.freeze(['submitted', 'under_review', 'approved', 'declined', 'withdrawn', 'completed']);
export const RESPONSE_STATUS_LABELS = Object.freeze({
  submitted: 'New',
  under_review: 'Under review',
  approved: 'Approved',
  declined: 'Declined',
  withdrawn: 'Withdrawn',
  completed: 'Completed',
});
export const KIND_LABELS = Object.freeze({ application: 'Application for funding', submission: 'Submission of finished work' });

const MAX_USD = 9_999_999_999.99; // numeric(12,2)

const USD_FMT = [0, 2].map((d) => new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: 2 }));
/** "US$5,000" or "US$2,500.50", as the board shows funding and amounts asked for. */
export const usdText = (n) => (n == null ? null : `US$${USD_FMT[Number.isInteger(n) ? 0 : 1].format(n)}`);

function actorOf(user, req) {
  const actor = user ?? req?.user;
  if (!actor) throw new HttpError(401, 'unauthenticated', 'Please sign in.');
  return actor;
}

const blankToNull = (v) => (typeof v === 'string' && v.trim() === '' ? null : v);
const trimmed = (max, message) => z.string({ error: message }).trim().min(1, message).max(max, `Use at most ${max} characters.`);
const optionalTrimmed = (max) => z.preprocess(blankToNull, z.string().trim().max(max, `Use at most ${max} characters.`).nullable().default(null));
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s));
// A US-dollar amount as people type it: "5000", "5,000", "$5,000.50".
const usd = (message) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? v.replace(/[$,\s]/g, '') : v),
    z.coerce.number({ error: message }).min(0, message).max(MAX_USD, message).refine((n) => Math.round(n * 100) === n * 100, message),
  );

// ---------------------------------------------------------------------------------
// Problems (staff)

const problemSchema = z.object({
  title: trimmed(160, 'Give the problem a title.'),
  summary: trimmed(1000, 'Write a short summary.'),
  deliverable: trimmed(4000, 'Say what you are looking for: what a team should hand over.'),
  pillarId: z.coerce.number({ error: 'Choose the area of work.' }).int('Choose the area of work.').positive('Choose the area of work.'),
  skillsWanted: optionalTrimmed(1000),
  fundingUsd: z.preprocess(blankToNull, usd('Write the funding as an amount in US dollars, for example 5000, or leave it empty.').nullable().default(null)),
  // Messages for this one come from problemErrors (a date's own message would be "Invalid string").
  closesOn: z.preprocess(blankToNull, isoDay.nullable().default(null)),
});

/** Field messages for the problem form from a refused save. */
export function problemErrors(err) {
  if (err instanceof z.ZodError) {
    const out = {};
    for (const issue of err.issues) {
      const field = issue.path[0] ?? '_form';
      out[field] ??= field === 'closesOn' ? 'Use a date like 2027-03-31, or leave it empty.' : issue.message;
    }
    return out;
  }
  if (err instanceof HttpError && err.status < 500 && err.status !== 404) return { [err.details?.field ?? '_form']: err.message };
  return null;
}

const SLUG_MAX = 80;
function slugify(title) {
  const base = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX - 4)
    .replace(/-+$/g, '');
  return base || 'problem';
}

/** A web address for a new problem, unique among problems ("water-tanks", "water-tanks-2"). */
async function freeSlug(trx, title) {
  const base = slugify(title);
  const taken = new Set(await trx('open_problems').where('slug', base).orWhere('slug', 'like', `${base}-%`).pluck('slug'));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

const PROBLEM_COLUMNS = [
  'op.*',
  'pl.name as pillar_name',
  'pl.key as pillar_key',
  db.raw('(op.closes_on is not null and op.closes_on < srca_today()) as is_past_closing'),
  db.raw("(select count(*) from applications a where a.problem_id = op.id)::int as response_count"),
  db.raw("(select count(*) from applications a where a.problem_id = op.id and a.status = 'submitted')::int as new_count"),
];

const problemQuery = (conn = db) => conn('open_problems as op').join('pillars as pl', 'pl.id', 'op.pillar_id');

function toProblem(r) {
  const funding = r.funding_available_usd == null ? null : Number(r.funding_available_usd);
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    summary: r.summary,
    deliverable: r.deliverable,
    pillarId: r.pillar_id,
    pillarName: r.pillar_name,
    pillarKey: r.pillar_key,
    skillsWanted: r.skills_wanted ?? null,
    fundingUsd: funding,
    // A problem with money behind it takes applications; one without takes submissions.
    kind: funding && funding > 0 ? 'application' : 'submission',
    closesOn: r.closes_on ?? null,
    closesText: r.closes_on ? formatDay(r.closes_on) : null,
    fundingText: funding && funding > 0 ? usdText(funding) : null,
    status: r.status,
    statusLabel: r.status === 'open' && r.is_past_closing ? 'Past its last day' : PROBLEM_STATUS_LABELS[r.status] ?? r.status,
    isPastClosing: Boolean(r.is_past_closing),
    publishedAt: r.published_at ?? null,
    isExample: Boolean(r.is_example),
    responseCount: r.response_count ?? 0,
    newCount: r.new_count ?? 0,
    updatedAt: r.updated_at,
  };
}

/** Every problem for the admin list: drafts and open ones first, newest first. */
export async function listProblems() {
  const rows = await problemQuery()
    .select(PROBLEM_COLUMNS)
    .orderByRaw("case op.status when 'draft' then 0 when 'open' then 1 when 'closed' then 2 else 3 end, op.created_at desc, op.id desc");
  return rows.map(toProblem);
}

export async function getProblem(id) {
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(404, 'not_found', 'That problem was not found.');
  const row = await problemQuery().where('op.id', n).first(PROBLEM_COLUMNS);
  if (!row) throw new HttpError(404, 'not_found', 'That problem was not found.');
  return toProblem(row);
}

async function checkPillar(trx, pillarId) {
  if (!(await trx('pillars').where({ id: pillarId }).first('id'))) {
    throw new HttpError(422, 'unknown_pillar', 'Choose one of the areas of work.', { field: 'pillarId' });
  }
}

const columnsOf = (p) => ({
  title: p.title,
  summary: p.summary,
  deliverable: p.deliverable,
  pillar_id: p.pillarId,
  skills_wanted: p.skillsWanted,
  funding_available_usd: p.fundingUsd,
  closes_on: p.closesOn,
});

/** Save a new problem as a draft. */
export async function createProblem(input, { user = null, req = null } = {}) {
  const actor = actorOf(user, req);
  const p = problemSchema.parse(input ?? {});
  const id = await db.transaction(async (trx) => {
    await checkPillar(trx, p.pillarId);
    const slug = await freeSlug(trx, p.title);
    const [row] = await trx('open_problems').insert({ slug, ...columnsOf(p), status: 'draft' }).returning('id');
    await audit(auditRequest(req, actor), { action: 'board.problem_create', entityType: 'open_problem', entityId: row.id, after: { slug, ...columnsOf(p) } }, trx);
    return row.id;
  });
  return getProblem(id);
}

/** Change a problem's wording or details. A published one changes on the website at once. */
export async function updateProblem(id, input, { user = null, req = null } = {}) {
  const actor = actorOf(user, req);
  const before = await getProblem(id);
  const p = problemSchema.parse(input ?? {});
  await db.transaction(async (trx) => {
    await checkPillar(trx, p.pillarId);
    await trx('open_problems').where({ id: before.id }).update({ ...columnsOf(p), updated_at: trx.fn.now() });
    await audit(auditRequest(req, actor), { action: 'board.problem_update', entityType: 'open_problem', entityId: before.id, after: columnsOf(p) }, trx);
  });
  return getProblem(before.id);
}

/**
 * Publish, close or take back a problem.
 *   publish    → open: on the website (until its last day passes)
 *   close      → closed: off the website, its answers kept
 *   unpublish  → draft: off the website, to change it before publishing again
 */
export async function setProblemState(id, action, { user = null, req = null } = {}) {
  const actor = actorOf(user, req);
  const problem = await getProblem(id);
  const patch =
    action === 'publish' ? { status: 'open', published_at: db.fn.now(), published_by: actor.id }
    : action === 'close' ? { status: 'closed' }
    : action === 'unpublish' ? { status: 'draft' }
    : null;
  if (!patch) throw new HttpError(400, 'bad_action', 'That action is not available.');
  if (action === 'publish' && problem.isPastClosing) {
    throw new HttpError(422, 'past_closing', 'Its last day to respond has passed. Change or clear the date, then publish it.', { field: 'closesOn' });
  }
  await db.transaction(async (trx) => {
    await trx('open_problems').where({ id: problem.id }).update({ ...patch, updated_at: trx.fn.now() });
    await audit(
      auditRequest(req, actor),
      { action: `board.problem_${action}`, entityType: 'open_problem', entityId: problem.id, before: { status: problem.status }, after: { status: patch.status } },
      trx,
    );
  });
  return getProblem(problem.id);
}

/** Delete a problem nobody has answered yet; one with answers can only be closed. */
export async function deleteProblem(id, { user = null, req = null } = {}) {
  const actor = actorOf(user, req);
  const problem = await getProblem(id);
  if (problem.responseCount > 0) {
    throw new HttpError(409, 'has_responses', 'Teams have already answered this problem, so it can’t be deleted. Close it instead.');
  }
  await db.transaction(async (trx) => {
    await trx('open_problems').where({ id: problem.id }).del();
    await audit(auditRequest(req, actor), { action: 'board.problem_delete', entityType: 'open_problem', entityId: problem.id, before: { slug: problem.slug, title: problem.title } }, trx);
  });
}

// ---------------------------------------------------------------------------------
// Problems (public)

/** Problems the public may see: open, not past their last day, examples by the setting. */
const publicProblems = () =>
  problemQuery()
    .where('op.status', 'open')
    .andWhereRaw('(op.closes_on is null or op.closes_on >= srca_today())')
    .andWhereRaw('(srca_show_example_data() or not op.is_example)');

/** The board on /get-involved/universities: soonest last day first, then newest. */
export async function listPublicProblems() {
  const rows = await publicProblems().select(PROBLEM_COLUMNS).orderByRaw('op.closes_on nulls last, op.published_at desc, op.id desc');
  return rows.map(toProblem);
}

/** One public problem by its web address, or null. */
export async function getPublicProblem(slug) {
  if (typeof slug !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > SLUG_MAX) return null;
  const row = await publicProblems().where('op.slug', slug).first(PROBLEM_COLUMNS);
  return row ? toProblem(row) : null;
}

// ---------------------------------------------------------------------------------
// Teams' answers

export const RESPONSE_LIMITS = Object.freeze({ name: 200, email: 254, team: 120, university: 200, program: 200, advisor: 200, text: 3000, link: 500 });

/** The answer form's fields in page order; each has a CMS message 'universities.respond.errors.<name>'. */
export const RESPONSE_FIELDS = Object.freeze([
  'team_name',
  'university',
  'program',
  'advisor',
  'team_size',
  'name',
  'email',
  'country',
  'state',
  'proposal',
  'work_link',
  'file',
  'amount',
  'start',
  'end',
  'consent',
]);

const formText = (max) => z.preprocess((v) => (typeof v === 'string' ? v.trim() : v ?? ''), z.string().max(max));
const required = (max) => formText(max).pipe(z.string().min(1));
const optional = (max) => formText(max).transform((v) => v || null);
// A field the other kind of answer asks for: whatever arrives (nothing, without script) is dropped.
const notAsked = z.unknown().optional().transform(() => null);

/**
 * The answer form's schema for a problem of this kind. Field names are the form's own;
 * messages are field names, mapped to CMS words by the route.
 * @param {'application'|'submission'} kind
 */
export function responseSchema(kind) {
  const apply = kind === 'application';
  return z
    .object({
      team_name: required(RESPONSE_LIMITS.team),
      university: required(RESPONSE_LIMITS.university),
      program: required(RESPONSE_LIMITS.program),
      advisor: optional(RESPONSE_LIMITS.advisor),
      team_size: apply ? z.preprocess((v) => (typeof v === 'string' ? v.trim() : v), z.coerce.number().int().min(1).max(100)) : notAsked,
      name: required(RESPONSE_LIMITS.name),
      email: formText(RESPONSE_LIMITS.email).pipe(z.email()),
      country: formText(2).refine(isCountryCode),
      state: optional(2),
      proposal: required(RESPONSE_LIMITS.text),
      work_link: apply ? notAsked : optional(RESPONSE_LIMITS.link).refine((v) => v === null || /^https?:\/\/[^\s<>"]+\.[^\s<>"]+$/i.test(v)),
      amount: apply ? z.preprocess((v) => (typeof v === 'string' ? v.replace(/[$,\s]/g, '') : v), z.coerce.number().min(0).max(MAX_USD)) : notAsked,
      start: apply ? formText(10).pipe(isoDay) : notAsked,
      end: apply ? formText(10).pipe(isoDay) : notAsked,
      consent: z.preprocess((v) => v === '1' || v === 'on', z.literal(true)),
    })
    .superRefine((v, ctx) => {
      if (v.country === US_COUNTRY_CODE && !isUsStateCode(v.state)) ctx.addIssue({ code: 'custom', path: ['state'], message: 'state' });
      if (apply && v.start && v.end && v.end < v.start) ctx.addIssue({ code: 'custom', path: ['end'], message: 'end' });
    });
}

/**
 * The PDF a team attached to a submission, checked by its bytes and size like the
 * library's PDFs. Throws an HttpError the route turns into the 'file' message.
 * @param {Buffer|null} file
 */
export function checkTeamFile(file) {
  if (!file?.length) return null;
  try {
    return checkLibraryFile(file, { allowed: ['application/pdf'], maxBytes: LIMITS.pdf, label: 'PDF' });
  } catch (err) {
    throw new HttpError(422, 'bad_file', err.message, { field: 'file' });
  }
}

/**
 * Store a team's answer to a public problem: match or create the CRM record and contact
 * by email (a university's record is named after the university), add the answer, and
 * keep an attached PDF as a private board file (never public: review_status pending,
 * and the library leaves board files out).
 * @param {ReturnType<typeof toProblem>} problem
 * @param {z.output<ReturnType<typeof responseSchema>>} v
 * @param {{ file?: Buffer|null, fileInfo?: object|null }} [opts]
 * @returns {Promise<{id: number, recordId: number, contactId: number}>}
 */
export async function receiveResponse(problem, v, { file = null, fileInfo = null } = {}) {
  const email = normalizeEmail(v.email);
  return db.transaction(async (trx) => {
    // The same lock as inquiries: one submission per address at a time.
    await trx.raw('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`srca.crm.intake:${email}`]);
    let contact = await trx('crm_contacts').where({ email }).forUpdate().first('id', 'record_id');
    if (contact) {
      await trx('crm_records').where({ id: contact.record_id }).update({ last_activity_at: trx.fn.now(), updated_at: trx.fn.now() });
    } else {
      const [record] = await trx('crm_records')
        .insert({
          display_name: v.university,
          record_kind: 'organization',
          relationship_type: 'university',
          status: 'new',
          country_code: v.country,
          region: v.country === US_COUNTRY_CODE ? v.state : null,
          is_example: false,
        })
        .returning('id');
      [contact] = await trx('crm_contacts')
        .insert({ record_id: record.id, name: v.name, email, role_title: 'Student team lead', is_primary: true })
        .returning(['id', 'record_id']);
    }

    const [row] = await trx('applications')
      .insert({
        problem_id: problem.id,
        kind: problem.kind,
        record_id: contact.record_id,
        contact_id: contact.id,
        team_name: v.team_name,
        university_name: v.university,
        program: v.program,
        faculty_advisor: v.advisor,
        team_size: v.team_size,
        proposal_summary: v.proposal,
        work_link: v.work_link,
        requested_amount_usd: v.amount,
        proposed_start: v.start,
        proposed_end: v.end,
        status: 'submitted',
      })
      .returning('id');

    if (file?.length && fileInfo) {
      const { id: mediaId } = await insertMedia(
        trx,
        {
          kind: 'document',
          mime_type: fileInfo.mimeType,
          byte_size: fileInfo.byteSize,
          sha256: fileInfo.sha256,
          people_in_photo: 'none',
          review_status: 'pending',
          caption: `${v.team_name}: ${problem.title}`.slice(0, 500),
          is_example: false,
        },
        { data: file },
      );
      await trx('application_files').insert({ application_id: row.id, media_id: mediaId });
    }

    await trx('crm_notes').insert({
      record_id: contact.record_id,
      kind: 'system',
      body: `${v.team_name} (${v.university}) sent ${problem.kind === 'application' ? 'an application for funding' : 'a submission'} for the open problem “${problem.title}”. Read it in University board.`,
    });
    await audit(null, { action: 'board.response_receive', entityType: 'application', entityId: row.id, actorLabel: 'public form', after: { problemId: problem.id, kind: problem.kind } }, trx);
    return { id: row.id, recordId: contact.record_id, contactId: contact.id };
  });
}

function toResponse(r) {
  return {
    id: r.id,
    kind: r.kind,
    kindLabel: KIND_LABELS[r.kind] ?? r.kind,
    problemId: r.problem_id,
    problemTitle: r.problem_title,
    recordId: r.record_id,
    contactId: r.contact_id,
    contactName: r.contact_name,
    contactEmail: r.contact_email,
    teamName: r.team_name,
    university: r.university_name,
    program: r.program,
    advisor: r.faculty_advisor ?? null,
    teamSize: r.team_size ?? null,
    proposal: r.proposal_summary,
    workLink: r.work_link ?? null,
    amountUsd: r.requested_amount_usd == null ? null : Number(r.requested_amount_usd),
    start: r.proposed_start ?? null,
    end: r.proposed_end ?? null,
    status: r.status,
    statusLabel: RESPONSE_STATUS_LABELS[r.status] ?? r.status,
    submittedAt: r.submitted_at,
    decidedAt: r.decided_at ?? null,
    decidedByName: r.decided_by_name ?? null,
    decisionNote: r.decision_note ?? null,
    isExample: Boolean(r.is_example),
    updatedAt: r.updated_at,
  };
}

const responseQuery = () =>
  db('applications as a')
    .join('open_problems as op', 'op.id', 'a.problem_id')
    .join('crm_contacts as c', 'c.id', 'a.contact_id')
    .leftJoin('users as u', 'u.id', 'a.decided_by')
    .select('a.*', 'op.title as problem_title', 'c.name as contact_name', 'c.email as contact_email', db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as decided_by_name"));

/** A problem's answers, newest first. */
export async function listResponses(problemId) {
  const rows = await responseQuery().where('a.problem_id', problemId).orderBy([{ column: 'a.submitted_at', order: 'desc' }, { column: 'a.id', order: 'desc' }]);
  return rows.map(toResponse);
}

/** One answer with its files. */
export async function getResponse(id) {
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(404, 'not_found', 'That answer was not found.');
  const row = await responseQuery().where('a.id', n).first();
  if (!row) throw new HttpError(404, 'not_found', 'That answer was not found.');
  const files = await db('application_files as af')
    .join('media as m', 'm.id', 'af.media_id')
    .where('af.application_id', n)
    .whereNull('m.deleted_at')
    .orderBy('af.created_at')
    .select('m.id', 'm.byte_size', 'm.caption');
  return { ...toResponse(row), files: files.map((f) => ({ id: f.id, byteSize: f.byte_size, caption: f.caption })) };
}

const decisionSchema = z.object({
  status: z.enum(RESPONSE_STATUSES, { error: 'Choose a status.' }),
  note: optionalTrimmed(4000),
});

/** Move an answer to another status, with an optional note; approving or declining records who decided. */
export async function updateResponse(id, input, { user = null, req = null } = {}) {
  const actor = actorOf(user, req);
  const before = await getResponse(id);
  const d = decisionSchema.parse(input ?? {});
  const decided = ['approved', 'declined'].includes(d.status);
  await db.transaction(async (trx) => {
    await trx('applications')
      .where({ id: before.id })
      .update({
        status: d.status,
        decision_note: d.note,
        decided_by: decided ? actor.id : null,
        decided_at: decided ? (['approved', 'declined'].includes(before.status) && before.status === d.status ? before.decidedAt : trx.fn.now()) : null,
        updated_at: trx.fn.now(),
      });
    await audit(
      auditRequest(req, actor),
      { action: 'board.response_update', entityType: 'application', entityId: before.id, before: { status: before.status }, after: { status: d.status } },
      trx,
    );
  });
  return getResponse(before.id);
}
