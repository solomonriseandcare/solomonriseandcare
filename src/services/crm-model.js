// Shared building blocks of the Inquiries area (brief 2.5): the words for statuses and
// kinds, small form helpers, the record lock and timeline note, the overdue clock and the
// rule for which columns the activity history may keep. Imported by services/crm.js
// (intake and Messages) and services/crm-contacts.js (Contacts, archive, privacy delete),
// so neither imports the other's internals.
//
// A "contact" on screen is a crm_records row. Its email addresses and phone numbers live
// in crm_contact_emails / crm_contact_phones; crm_contacts holds the people who wrote in
// (each inquiry and application points at one of them).
//
// Also imported directly by: src/routes/admin/inquiries.js and inquiries-contacts.js (the
// status words), src/admin/inquiries-screen.js (staffFormatter), and
// src/services/quarterly-reports.js (MADE_BY_ITS_FIRST_INQUIRY). Nothing here writes to
// the database except lockRecord (a row lock) and addTimelineNote (one crm_notes row and
// the contact's last_activity_at).

import { z } from 'zod';
import config from '../config.js';
import { HttpError } from '../middleware/errors.js';
import { SPAM_REASONS } from './spam.js';
import { getSetting } from './settings.js';
import { responseOverdueCutoff } from './holidays.js';
import { dateTimeFormat } from '../admin/format.js';

/** Statuses in their order (brief 2.5) and the words staff see. Any status may follow any other. */
export const RECORD_STATUSES = Object.freeze(['new', 'contacted', 'in_conversation', 'partner_donor', 'closed']);
export const STATUS_LABELS = Object.freeze({
  new: 'New',
  contacted: 'Contacted',
  in_conversation: 'In conversation',
  partner_donor: 'Partner / donor',
  closed: 'Closed',
});

/** Kept for Data's downloads and older screens. */
export const RECORD_KIND_LABELS = Object.freeze({ individual: 'Person', organization: 'Organization' });

/** The words for each crm_notes.kind (the database CHECK allows exactly these six). */
export const NOTE_KIND_LABELS = Object.freeze({
  note: 'Note',
  email_out: 'Email sent',
  call_or_meeting: 'Call or meeting',
  status_change: 'Status changed',
  assignment: 'Owner changed',
  system: 'Automatic note',
});

/** Kinds of inquiry written by a person for themselves (a donor, a volunteer), not for an organization. */
export const PERSONAL_TYPES = Object.freeze(['donor', 'volunteer_mentor']);

/**
 * crm_records.record_kind for a relationship kind: donors and volunteers are people,
 * every other kind an organization, unless an inquiry named no organization (R-2: one
 * rule for the intake, Add contact and a contact's Save).
 * @param {string} kind  relationship_type
 * @param {boolean} [hasOrganization=true]
 * @returns {'individual'|'organization'}
 */
export const recordKindFor = (kind, hasOrganization = true) => (!PERSONAL_TYPES.includes(kind) && hasOrganization ? 'organization' : 'individual');

/**
 * A University board line in a contact's history (SC-5): the notes services/board.js
 * crmNote writes ("University board: … approved/declined the application …") and the
 * portal's ("… applied to the open problem … (application #N)." / "(submission #N).").
 * They name the team, the problem and the decision, which are for people who may open
 * the board (board.view): a viewer does not see them. The same rule matched the notes
 * already stored, so no migration was needed; tests/api/crm.test.js checks each writer.
 */
export const isBoardNote = (kind, body) => kind === 'system' && (String(body).startsWith('University board:') || /\((application|submission) #[0-9]+\)\.$/.test(String(body)));

export const NOT_FOUND = 'That contact was not found. It may have been deleted.';
/** Longest staff reply, call note or plain note (the textareas say maxlength="4000"). */
export const MESSAGE_MAX = 4000;
/** Longest contact notes (crm_records.notes). */
export const NOTES_MAX = 4000;

// ---------------------------------------------------------------------------------
// Form helpers (fields arrive as strings from urlencoded forms; a missing box is '')

/** A trimmed string of at most `max` characters; a missing field becomes ''. */
export const formText = (max) =>
  z.preprocess((v) => (v === undefined || v === null ? '' : typeof v === 'string' ? v.trim() : v), z.string().max(max, `Keep this under ${max} characters.`));
/** formText, with an empty answer stored as null. */
export const optionalText = (max) => formText(max).transform((v) => v || null);
/** formText that must not be empty; `message` is the words shown beside the field. */
export const requiredText = (max, message) => formText(max).pipe(z.string().min(1, message));
/** A row id from a form or an address: a whole number from 1 to 2^53 - 1. */
export const positiveId = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
/** For z.preprocess: an empty or blank value counts as "not given" (undefined). */
export const blank = (v) => (v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);

/** A numeric id from an address, or a 404 with a plain message. */
export function idOf(value, message = NOT_FOUND) {
  const parsed = positiveId.safeParse(value);
  if (!parsed.success) throw new HttpError(404, 'not_found', message);
  return parsed.data;
}

/**
 * Who is acting: an explicit `user` (scripts, tests, Data → Tables) or the signed-in
 * user on `req`; null for the system (the intake).
 */
export const actorOf = ({ req, user } = {}) => user ?? req?.user ?? null;
/** A person's name for a timeline note: display name, else address, else "Someone". */
export const nameOf = (person) => person?.displayName?.trim() || person?.display_name?.trim() || person?.email || 'Someone';
/** Who signs a reply ({name} in the signature): the person's display name, never an address. */
export const signerName = (user) => user?.displayName?.trim() || user?.display_name?.trim() || null;

/** Digits of a phone number, how two numbers are compared ("+677 756 6868" = "6777566868"). */
export const phoneDigits = (p) => String(p ?? '').replace(/[^0-9]/g, '');

/** "a, b and c" */
export function listing(parts) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** "1 message", "3 messages" (or the given plural). */
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ILIKE wildcards typed into a search box are matched literally. The value is still
// passed as a bound parameter, so this is about meaning ("50%" finds "50%"), not about
// SQL injection.
export const likeTerm = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

// ---------------------------------------------------------------------------------
// The record and its timeline

/**
 * Lock one contact (crm_records row) for the rest of the caller's transaction, and
 * return the whole row as it is now. Every CRM change takes this lock first, so two
 * changes to one contact run one after the other. Throws 404 when the contact is gone.
 */
export async function lockRecord(trx, id) {
  const row = await trx('crm_records').where({ id }).forUpdate().first();
  if (!row) throw new HttpError(404, 'not_found', NOT_FOUND);
  return row;
}

/**
 * One timeline entry; every entry also counts as activity on the contact. The body is
 * cut at 10,000 characters (the column's limit). `inquiryId` files the note under one
 * message (shown with it on Messages); authorId null means the system wrote it.
 * @returns {Promise<number>} the note id
 */
export async function addTimelineNote(trx, { recordId, inquiryId = null, authorId = null, kind, body }) {
  const [note] = await trx('crm_notes')
    .insert({ record_id: recordId, inquiry_id: inquiryId, author_id: authorId, kind, body: String(body).slice(0, 10000) })
    .returning(['id']);
  await trx('crm_records').where({ id: recordId }).update({ last_activity_at: trx.fn.now() });
  return note.id;
}

// Was the record `r` made by its own first inquiry? Record and inquiry are inserted in
// one transaction, so created_at equals that submitted_at; a contact staff added by hand
// is older than any inquiry on it. (Both columns default to now(), which in Postgres is
// the transaction's start time, so the two values are exactly equal.) A SQL fragment
// that expects the alias `r`; a contact with no inquiry gives null, which callers treat
// as "no".
export const MADE_BY_ITS_FIRST_INQUIRY = 'r.created_at = (select min(fi.submitted_at) from inquiries as fi where fi.record_id = r.id)';

/**
 * Whether a contact exists only because of suspected spam, so a genuine message may take
 * it over: made by its own first inquiry, and every inquiry on it still flagged.
 */
export async function isSpamOnlyRecord(trx, recordId) {
  const row = await trx('crm_records as r')
    .where('r.id', recordId)
    .whereRaw(MADE_BY_ITS_FIRST_INQUIRY)
    .whereNotExists(trx('inquiries as g').whereRaw('g.record_id = r.id').andWhere('g.is_spam', false).select(trx.raw('1')))
    .first('r.id');
  return Boolean(row);
}

// ---------------------------------------------------------------------------------
// Spam and the working-day clock

/**
 * The stored spam_reason as staff should read it: the intake stores
 * "<rule key>: <sentence>" (spam.js spamReasonText); staff see only the sentence.
 * @param {string|null} stored
 */
export function spamReasonForStaff(stored) {
  const m = typeof stored === 'string' ? /^([a-z_]+): (.+)$/s.exec(stored) : null;
  return m && Object.hasOwn(SPAM_REASONS, m[1]) ? m[2] : stored;
}

/**
 * The working-day clock for one request: the overdue cut-off (services/holidays.js) and
 * the calendar it came from. A message is Late when it was sent before `submittedBefore`
 * and nobody has answered it yet.
 * The reply limit (inquiry_response_business_days) and the working days are settings,
 * the public holidays a stored list; the calendar works in the staff time zone (the
 * staff_time_zone setting, else STAFF_TZ: Pacific/Guadalcanal in production), so
 * "2 working days" means Solomon Islands working days whatever the server's zone.
 * @param {Date} [now]
 * @returns {Promise<{now: Date, days: number, submittedBefore: Date, calendar: object, today: string}>}
 */
export async function crmClock(now = new Date()) {
  const cut = await responseOverdueCutoff({ now });
  return { now, days: cut.days, submittedBefore: cut.submittedBefore, calendar: cut.calendar, today: cut.calendar.today(now) };
}

/**
 * Dates and times in the staff time zone, for the Inquiries screens (screenLocals puts
 * it on every page as `fmt`). The zone is the staff_time_zone setting when set, else
 * STAFF_TZ from the environment. Each formatter returns '' for a missing value, so a
 * view can call fmt.date(x) without checking x first.
 * @returns {Promise<{date: Function, dateTime: Function, short: Function}>}
 */
export async function staffFormatter() {
  let timeZone = config.staffTz;
  try {
    timeZone = (await getSetting('staff_time_zone')) || timeZone;
  } catch {
    // The configured zone is fine if settings can't be read.
  }
  const dateFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone });
  const dateTimeFmt = dateTimeFormat(timeZone);
  const shortFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone });
  return {
    date: (d) => (d ? dateFmt.format(new Date(d)) : ''),
    dateTime: (d) => (d ? dateTimeFmt.format(new Date(d)) : ''),
    short: (d) => (d ? shortFmt.format(new Date(d)) : ''),
  };
}

// ---------------------------------------------------------------------------------
// Personal details and the activity history (docs/PRIVACY_POLICY.md)

/**
 * The columns of the CRM's person tables whose values may be written into the activity
 * history: states, flags, kinds, references to other rows and times. Everything else (a
 * name, an email address, a phone number, notes, a message) is recorded by its column
 * name only, so a later privacy deletion leaves none of it behind.
 */
export const AUDIT_VALUE_COLUMNS = Object.freeze({
  crm_records: Object.freeze([
    'id',
    'record_kind',
    'relationship_type',
    'status',
    'owner_id',
    'show_as_partner',
    'public_logo_media_id',
    'last_activity_at',
    'is_example',
    // Final polish (D2, D9): Archive and Unarchive.
    'archived_at',
    'archived_by',
    'created_at',
    'updated_at',
  ]),
  crm_contacts: Object.freeze([
    'id',
    'record_id',
    'is_primary',
    'newsletter_opt_in',
    'newsletter_opt_in_at',
    // Final polish (R15): how the yes to news was given, and who recorded a spoken yes.
    'newsletter_opt_in_source',
    'newsletter_opt_in_by',
    'created_at',
    'updated_at',
  ]),
  crm_contact_emails: Object.freeze(['id', 'record_id', 'is_primary', 'created_at', 'updated_at']),
  crm_contact_phones: Object.freeze(['id', 'record_id', 'is_primary', 'created_at', 'updated_at']),
  inquiries: Object.freeze([
    'id',
    'record_id',
    'contact_id',
    'inquiry_type_id',
    'project_id',
    'consent_to_contact',
    'newsletter_opt_in',
    'source_page',
    'submitted_at',
    'first_staff_response_at',
    'is_spam',
    'spam_reason',
    'auto_reply_sent_at',
    'possible_duplicate_of',
    'possible_duplicate_record_id',
    'is_example',
    // Final polish (R6, R10): Archive, and the "Email me updates on [project]" box.
    'archived_at',
    'archived_by',
    'project_updates_opt_in',
    'created_at',
    'updated_at',
  ]),
  crm_notes: Object.freeze(['id', 'record_id', 'inquiry_id', 'author_id', 'kind', 'board_only', 'created_at', 'updated_at']),
  // Final polish (D9): follows and unsubscribes are recorded with ids, times and kinds
  // only. Never an email address or its fingerprint (email_suppressions.email_hash).
  project_followers: Object.freeze(['id', 'project_id', 'contact_id', 'inquiry_id', 'stopped_at', 'stop_reason', 'last_sent_through', 'created_at', 'updated_at']),
  email_suppressions: Object.freeze(['id', 'category', 'project_id', 'source', 'created_at']),
});

/**
 * An audit entry's before and after for a change to a row of `table`: the values of the
 * columns AUDIT_VALUE_COLUMNS allows, and in `after.changed` the name of every column
 * that changed. Tables not listed come back as they are.
 */
export function auditableChange(table, before, after) {
  // `changed` lists the column names only (never values), so the history can say "the
  // email changed" without keeping the address.
  const allowed = AUDIT_VALUE_COLUMNS[table];
  if (!allowed) return { before, after };
  const keep = (o) => (o ? Object.fromEntries(Object.entries(o).filter(([k]) => allowed.includes(k))) : o);
  const changed = Object.keys(after ?? before ?? {});
  return { before: keep(before), after: after ? { ...keep(after), changed } : null };
}

/** A whole row of `table` as the activity history may keep it. */
export function auditableRow(table, row) {
  const allowed = AUDIT_VALUE_COLUMNS[table];
  if (!allowed || !row) return row;
  return Object.fromEntries(Object.entries(row).filter(([k]) => allowed.includes(k)));
}

/**
 * "Get involved", "Donate", "Contact", "University board", "A project's page", "Home" or the path.
 * For the message's "Sent from" line and the contact's history. Matched by prefix, so a
 * page's sub-pages (/get-involved/donate) take the first matching name.
 */
export function sourcePageLabel(path) {
  const p = String(path ?? '');
  if (!p) return '';
  if (p === '/' || p === '/home') return 'Home';
  if (p.startsWith('/get-involved')) return 'Get involved';
  if (p.startsWith('/donate')) return 'Donate';
  if (p.startsWith('/contact')) return 'Contact';
  if (p.startsWith('/universities') || p.startsWith('/university') || p.startsWith('/apply')) return 'University board';
  if (p.startsWith('/projects/') || p.startsWith('/our-work/')) return 'A project’s page';
  return p;
}
