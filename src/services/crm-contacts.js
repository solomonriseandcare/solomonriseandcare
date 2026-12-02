// Inquiries → Contacts (brief 2.5): everyone SRCA has heard from.
//
// A contact is a crm_records row with a name, a kind, a status, notes, and several email
// addresses and phone numbers (crm_contact_emails, crm_contact_phones), each list with one
// main entry. An email address belongs to one contact only (unique, compared lower-cased),
// so every website form finds the same contact by ANY of its addresses
// (findContactByEmail, used by the intake in services/crm.js and the University board's
// portal). Nothing detects duplicates automatically: staff tick two contacts and Merge,
// which runs the SQL function srca_crm_merge in one transaction (it moves every child row
// and refuses if anything would still point at the merged contact).
//
// crm_contacts holds the people who wrote in; inquiries and applications point at one.
// Their email/phone are kept in step with the lists here (an address staff remove becomes
// null there too), so the board, the portal and older rows keep reading them unchanged.
//
// Privacy: audit_log never holds a name, address, phone number or notes (auditableChange);
// "Delete" removes the contact and everything they sent, for good (admins, fresh sign-in
// code, see routes/admin/inquiries-contacts.js).

import { z } from 'zod';
import db from '../db.js';
import logger from '../logger.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { isCountryCode, isUsStateCode, US_COUNTRY_CODE } from '../data/countries.js';
import { normalizeEmail } from './users.js';
import { audit } from './audit.js';
import { auditRequest } from './versions.js';
import {
  NOT_FOUND,
  NOTES_MAX,
  isBoardNote,
  recordKindFor,
  RECORD_STATUSES,
  STATUS_LABELS,
  MADE_BY_ITS_FIRST_INQUIRY,
  actorOf,
  addTimelineNote,
  auditableChange,
  formText,
  idOf,
  likeTerm,
  listing,
  lockRecord,
  nameOf,
  optionalText,
  phoneDigits,
  plural,
  requiredText,
  sourcePageLabel,
} from './crm-model.js';

const KIND_KEYS = Object.freeze(['donor', 'funder', 'business', 'university', 'nonprofit', 'volunteer_mentor', 'other']);
const isEmail = (v) => z.email().safeParse(v).success && v.length <= 254;

/** The labels of the kinds (inquiry_types, editable on Data → Tables), by key. */
export async function kindLabels(conn = db) {
  const rows = await conn('inquiry_types').orderBy(['sort_order', 'id']).select('key', 'label');
  return new Map(rows.map((r) => [r.key, r.label]));
}

/** Kinds as a select list: [{ key, label }] in the form's order. */
export async function kindChoices() {
  const labels = await kindLabels();
  return [...labels].map(([key, label]) => ({ key, label }));
}

// ---------------------------------------------------------------------------------
// Intake: by any of a contact's emails

/**
 * The contact an address belongs to, for the intake and the portal (call inside the
 * transaction holding the `srca.crm.intake:<email>` advisory lock).
 * @param {import('knex').Knex.Transaction} trx
 * @param {string} email already normalized
 * @returns {Promise<{recordId: number, emailId: number}|null>}
 */
export async function findContactByEmail(trx, email) {
  const row = await trx('crm_contact_emails').where({ email }).forUpdate().first('id', 'record_id');
  if (row) return { recordId: row.record_id, emailId: row.id };
  // A person row the previous app version wrote during the roll-out: adopt its address.
  const legacy = await trx('crm_contacts').where({ email }).forUpdate().first('id', 'record_id');
  if (!legacy) return null;
  const hasMain = await trx('crm_contact_emails').where({ record_id: legacy.record_id, is_primary: true }).first('id');
  const [created] = await trx('crm_contact_emails')
    .insert({ record_id: legacy.record_id, email, is_primary: !hasMain })
    .returning(['id']);
  logger.info({ recordId: legacy.record_id }, 'crm: adopted an address written by the previous app version');
  return { recordId: legacy.record_id, emailId: created.id };
}

/**
 * The person row an inquiry or application points at (crm_contacts), made if needed.
 * A known person's details are filled where empty (staff may have corrected them); a
 * spam-made contact being taken over by its real owner (`claimed`) gets their answers.
 * @returns {Promise<{contactId: number, newPerson: boolean}>}
 */
export async function personForIntake(trx, recordId, { name, email, phone = null, role = null, newsletter = false, isSpam = false, claimed = false }) {
  const person = await trx('crm_contacts').where({ email }).forUpdate().first('id', 'record_id', 'phone', 'role_title', 'newsletter_opt_in');
  if (person && person.record_id === recordId) {
    if (!isSpam) {
      const patch = claimed ? { name, phone, role_title: role } : {};
      if (!claimed && !person.phone && phone) patch.phone = phone;
      if (!claimed && !person.role_title && role) patch.role_title = role;
      if (newsletter && !person.newsletter_opt_in) Object.assign(patch, { newsletter_opt_in: true, newsletter_opt_in_at: trx.fn.now() });
      if (Object.keys(patch).length) await trx('crm_contacts').where({ id: person.id }).update({ ...patch, updated_at: trx.fn.now() });
    }
    return { contactId: person.id, newPerson: false };
  }
  if (person) {
    // Only possible for rows left from the roll-out: the address's list entry says one
    // contact, its person row another. The message goes with the address's contact.
    logger.warn({ recordId }, 'crm: an address and its person row are on different contacts; using the contact the address belongs to');
    const main = await trx('crm_contacts').where({ record_id: recordId }).orderBy([{ column: 'is_primary', order: 'desc' }, { column: 'id' }]).first('id');
    if (main) return { contactId: main.id, newPerson: false };
  }
  const hasMain = await trx('crm_contacts').where({ record_id: recordId, is_primary: true }).first('id');
  const optIn = newsletter && !isSpam;
  const [created] = await trx('crm_contacts')
    .insert({
      record_id: recordId,
      name,
      email: person ? null : email,
      phone,
      role_title: role,
      is_primary: !hasMain,
      newsletter_opt_in: optIn,
      newsletter_opt_in_at: optIn ? trx.fn.now() : null,
    })
    .returning(['id']);
  return { contactId: created.id, newPerson: true };
}

/** Add a number from a form to the contact's phones once (by digits); main when it has none. */
export async function addPhoneForIntake(trx, recordId, phone) {
  const value = String(phone ?? '').trim();
  const digits = phoneDigits(value);
  if (!digits || value.length > 40) return false;
  const same = await trx('crm_contact_phones').where({ record_id: recordId }).whereRaw("regexp_replace(phone, '[^0-9]', '', 'g') = ?", [digits]).first('id');
  if (same) return false;
  const hasMain = await trx('crm_contact_phones').where({ record_id: recordId, is_primary: true }).first('id');
  await trx('crm_contact_phones').insert({ record_id: recordId, phone: value, is_primary: !hasMain });
  return true;
}

/**
 * Adopt rows the previous app version wrote (the migration's backfill, run again): every
 * person's address and number in the contact's lists. Called at boot; never throws.
 * @returns {Promise<{emails: number, phones: number}>}
 */
export async function syncLegacyContactDetails() {
  try {
    return await db.transaction(async (trx) => {
      const emails = await trx.raw(`
        insert into crm_contact_emails (record_id, email, is_primary, created_at)
        select c.record_id, c.email, false, c.created_at
          from crm_contacts c
         where c.email is not null and char_length(c.email) <= 254
           and not exists (select 1 from crm_contact_emails e where e.email = c.email)
         order by c.id
        on conflict (email) do nothing`);
      await trx.raw(`
        update crm_contact_emails e set is_primary = true
          from (select distinct on (e2.record_id) e2.id
                  from crm_contact_emails e2
                  left join crm_contacts c on c.email = e2.email and c.record_id = e2.record_id
                 where not exists (select 1 from crm_contact_emails p where p.record_id = e2.record_id and p.is_primary)
                 order by e2.record_id, coalesce(c.is_primary, false) desc, e2.id) pick
         where e.id = pick.id`);
      const phones = await trx.raw(`
        insert into crm_contact_phones (record_id, phone, is_primary, created_at)
        select distinct on (c.record_id, regexp_replace(c.phone, '[^0-9]', '', 'g'))
               c.record_id, btrim(c.phone), false, c.created_at
          from crm_contacts c
         where c.phone ~ '[0-9]' and char_length(btrim(c.phone)) between 1 and 40
           and not exists (select 1 from crm_contact_phones p
                            where p.record_id = c.record_id
                              and regexp_replace(p.phone, '[^0-9]', '', 'g') = regexp_replace(c.phone, '[^0-9]', '', 'g'))
         order by c.record_id, regexp_replace(c.phone, '[^0-9]', '', 'g'), c.is_primary desc, c.id`);
      await trx.raw(`
        update crm_contact_phones f set is_primary = true
          from (select distinct on (f2.record_id) f2.id
                  from crm_contact_phones f2
                  left join crm_contacts c on c.record_id = f2.record_id
                                          and regexp_replace(c.phone, '[^0-9]', '', 'g') = regexp_replace(f2.phone, '[^0-9]', '', 'g')
                 where not exists (select 1 from crm_contact_phones p where p.record_id = f2.record_id and p.is_primary)
                 order by f2.record_id, coalesce(c.is_primary, false) desc, f2.id) pick
         where f.id = pick.id`);
      const out = { emails: emails.rowCount ?? 0, phones: phones.rowCount ?? 0 };
      if (out.emails || out.phones) logger.info(out, 'crm: adopted contact details written by the previous app version');
      return out;
    });
  } catch (err) {
    logger.error({ err }, 'crm: could not adopt contact details written by the previous app version');
    return { emails: 0, phones: 0 };
  }
}

// ---------------------------------------------------------------------------------
// The Contacts tab

export const CONTACTS_PAGE_SIZE = 50;

// A contact made only by suspected spam is not someone SRCA heard from: it stays out of
// the list (its message is under Messages → Spam) until a real message takes it over.
const SPAM_ONLY = `(coalesce(${MADE_BY_ITS_FIRST_INQUIRY}, false) and not exists (select 1 from inquiries g where g.record_id = r.id and not g.is_spam))`;

/**
 * Contacts, newest heard from first. `q` finds a name, any email, any person's name or
 * a phone number (by its digits).
 */
export async function listContacts({ q = '', page = 1 } = {}) {
  const term = String(q ?? '').trim().slice(0, 100);
  const digits = phoneDigits(term);
  const pageNo = Math.max(1, Math.min(10_000, Number(page) || 1));
  const base = db('crm_records as r')
    .whereRaw(`not ${SPAM_ONLY}`)
    .modify((qb) => {
      if (!term) return;
      const like = likeTerm(term);
      qb.where((w) => {
        w.where('r.display_name', 'ilike', like)
          .orWhereExists(db('crm_contact_emails as e').whereRaw('e.record_id = r.id').andWhereRaw('e.email::text ilike ?', [like]).select(db.raw('1')))
          .orWhereExists(db('crm_contacts as c').whereRaw('c.record_id = r.id').andWhere('c.name', 'ilike', like).select(db.raw('1')));
        if (digits.length >= 3) {
          w.orWhereExists(
            db('crm_contact_phones as p').whereRaw('p.record_id = r.id').andWhereRaw("regexp_replace(p.phone, '[^0-9]', '', 'g') like ?", [`%${digits}%`]).select(db.raw('1')),
          );
        }
      });
    });
  const [{ total }] = await base.clone().count({ total: '*' });
  const labels = await kindLabels();
  const rows = await base
    .clone()
    .leftJoin('crm_contact_emails as me', function () {
      this.on('me.record_id', 'r.id').andOn('me.is_primary', db.raw('true'));
    })
    .select(
      'r.id',
      'r.display_name',
      'r.relationship_type',
      'r.status',
      'r.is_example',
      'r.created_at',
      'me.email as main_email',
      db.raw('(select count(*) from inquiries i where i.record_id = r.id and not i.is_spam)::int as inquiry_count'),
      db.raw(
        'greatest((select max(i.submitted_at) from inquiries i where i.record_id = r.id and not i.is_spam), (select max(a.submitted_at) from applications a where a.record_id = r.id)) as last_heard_at',
      ),
    )
    .orderByRaw('last_heard_at desc nulls last, r.created_at desc, r.id desc')
    .limit(CONTACTS_PAGE_SIZE)
    .offset((pageNo - 1) * CONTACTS_PAGE_SIZE);
  const count = Number(total);
  return {
    rows: rows.map((r) => ({
      id: r.id,
      name: r.display_name,
      kindKey: r.relationship_type,
      kindLabel: labels.get(r.relationship_type) ?? r.relationship_type,
      status: r.status,
      statusLabel: STATUS_LABELS[r.status] ?? r.status,
      mainEmail: r.main_email,
      inquiryCount: r.inquiry_count,
      lastHeardAt: r.last_heard_at ?? r.created_at,
      isExample: r.is_example,
    })),
    total: count,
    page: pageNo,
    pageCount: Math.max(1, Math.ceil(count / CONTACTS_PAGE_SIZE)),
    q: term,
  };
}

/**
 * One contact for its panel: details, every email and phone, and the history.
 * @param {number|string} id
 * @param {{user?: object|null}} [opts] who is reading: University board lines are only
 *   for people with board.view (SC-5); with no user they are left out.
 */
export async function getContactDetail(id, { user = null } = {}) {
  const rid = idOf(id);
  const r = await db('crm_records').where({ id: rid }).first();
  if (!r) throw new HttpError(404, 'not_found', NOT_FOUND);
  const [labels, emails, phones, counts, history] = await Promise.all([
    kindLabels(),
    db('crm_contact_emails').where({ record_id: rid }).orderBy([{ column: 'is_primary', order: 'desc' }, { column: 'id' }]).select('id', 'email', 'is_primary'),
    db('crm_contact_phones').where({ record_id: rid }).orderBy([{ column: 'is_primary', order: 'desc' }, { column: 'id' }]).select('id', 'phone', 'is_primary'),
    db('crm_records as r')
      .where('r.id', rid)
      .first(
        db.raw('(select count(*) from inquiries i where i.record_id = r.id)::int as inquiries'),
        db.raw('(select count(*) from applications a where a.record_id = r.id)::int as applications'),
      ),
    contactHistory(rid, { user }),
  ]);
  return {
    id: r.id,
    name: r.display_name,
    kindKey: r.relationship_type,
    kindLabel: labels.get(r.relationship_type) ?? r.relationship_type,
    status: r.status,
    statusLabel: STATUS_LABELS[r.status] ?? r.status,
    notes: r.notes ?? '',
    updatedAt: new Date(r.updated_at).toISOString(),
    isExample: r.is_example,
    recordKind: r.record_kind,
    emails: emails.map((e) => ({ id: e.id, email: e.email, isPrimary: e.is_primary })),
    phones: phones.map((p) => ({ id: p.id, phone: p.phone, isPrimary: p.is_primary })),
    inquiryCount: counts.inquiries,
    applicationCount: counts.applications,
    history,
  };
}

const NOTE_TITLES = {
  note: 'Note',
  email_out: 'Reply sent',
  call_or_meeting: 'Call or meeting, counted as the answer',
  status_change: 'Status changed',
  assignment: 'Owner changed',
  system: 'Note from the system',
};

/**
 * Everything that happened with a contact, newest first: messages they sent, thank-you
 * replies, replies from staff, notes, calls, status changes and university applications.
 * University board lines (the applications and the board's system notes, which name the
 * team, the problem and the decision) only for a user with board.view (SC-5): viewers
 * have crm.view but not the board.
 * @param {number|string} recordId
 * @param {{limit?: number, user?: object|null}} [opts]
 * @returns {Promise<Array<{at: Date, kind: string, title: string, by?: string|null, text?: string|null, href?: string|null}>>}
 */
export async function contactHistory(recordId, { limit = 200, user = null } = {}) {
  const board = Boolean(user) && can(user, 'board.view');
  const [labels, inquiries, allNotes, applications] = await Promise.all([
    kindLabels(),
    db('inquiries as i')
      .join('inquiry_types as t', 't.id', 'i.inquiry_type_id')
      .where('i.record_id', recordId)
      .orderBy('i.submitted_at', 'desc')
      .limit(limit)
      .select('i.id', 'i.submitted_at', 'i.auto_reply_sent_at', 'i.is_spam', 'i.source_page', 't.key as type_key'),
    db('crm_notes as n')
      .leftJoin('users as u', 'u.id', 'n.author_id')
      .where('n.record_id', recordId)
      .orderBy([{ column: 'n.created_at', order: 'desc' }, { column: 'n.id', order: 'desc' }])
      .limit(limit)
      .select('n.id', 'n.kind', 'n.body', 'n.created_at', 'n.inquiry_id', db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as author")),
    board
      ? db('applications as a')
          .join('open_problems as p', 'p.id', 'a.problem_id')
          .where('a.record_id', recordId)
          .orderBy('a.submitted_at', 'desc')
          .limit(limit)
          .select('a.id', 'a.submitted_at', 'p.title')
      : [],
  ]);
  const notes = board ? allNotes : allNotes.filter((n) => !isBoardNote(n.kind, n.body));
  const items = [];
  for (const i of inquiries) {
    const kind = labels.get(i.type_key) ?? i.type_key;
    items.push({
      at: i.submitted_at,
      kind: 'inquiry',
      title: i.is_spam ? 'A message marked as spam' : `Sent a form (${kind})${i.source_page ? ` from ${sourcePageLabel(i.source_page)}` : ''}`,
      href: `/admin/inquiries/messages/${i.id}`,
    });
    if (i.auto_reply_sent_at) items.push({ at: i.auto_reply_sent_at, kind: 'auto_reply', title: 'Thank-you reply sent automatically' });
  }
  for (const n of notes) {
    items.push({
      at: n.created_at,
      kind: n.kind === 'email_out' ? 'reply' : n.kind === 'call_or_meeting' ? 'call' : n.kind === 'status_change' ? 'status' : n.kind === 'note' ? 'note' : 'system',
      title: NOTE_TITLES[n.kind] ?? 'Note',
      by: n.author ?? null,
      text: n.body,
      href: n.inquiry_id ? `/admin/inquiries/messages/${n.inquiry_id}` : null,
    });
  }
  for (const a of applications) {
    items.push({ at: a.submitted_at, kind: 'application', title: `University board: ${a.title}`, href: `/admin/board/applications/${a.id}` });
  }
  items.sort((a, b) => new Date(b.at) - new Date(a.at));
  return items.slice(0, limit);
}

// ---------------------------------------------------------------------------------
// Status (shared with the Messages tab, services/crm.js changeStatus)

/** Change the status inside the caller's transaction: a timeline note and the audit row. */
export async function applyStatus(trx, rec, status, actor, req) {
  if (rec.status === status) return false;
  await trx('crm_records').where({ id: rec.id }).update({ status, updated_at: trx.fn.now() });
  await addTimelineNote(trx, { recordId: rec.id, authorId: actor?.id ?? null, kind: 'status_change', body: `Status changed from ${STATUS_LABELS[rec.status]} to ${STATUS_LABELS[status]}.` });
  await audit(auditRequest(req, actor), { action: 'crm.status_change', entityType: 'crm_record', entityId: rec.id, before: { status: rec.status }, after: { status } }, trx);
  return true;
}

// ---------------------------------------------------------------------------------
// "+ Add a contact"

const createSchema = z
  .object({
    name: requiredText(200, 'Enter the name of the person or organization.'),
    kind: z.enum(KIND_KEYS, { error: 'Choose what kind of contact this is.' }),
    countryCode: formText(2).pipe(z.string().refine(isCountryCode, 'Choose a country.')),
    region: optionalText(2),
    email: optionalText(254).pipe(z.string().refine(isEmail, 'Enter an email address like name@example.org.').nullable()),
    phone: optionalText(40).pipe(z.string().refine((v) => phoneDigits(v).length > 0, 'Enter a phone number with digits.').nullable()),
    notes: optionalText(NOTES_MAX),
  })
  .superRefine((v, ctx) => {
    if (v.countryCode === US_COUNTRY_CODE && v.region && !isUsStateCode(v.region)) ctx.addIssue({ code: 'custom', path: ['region'], message: 'Choose a state from the list.' });
  })
  .transform((v) => ({ ...v, region: v.countryCode === US_COUNTRY_CODE ? v.region : null, email: v.email ? normalizeEmail(v.email) : null }));

/** An address already on another contact: a friendly 409 naming them (with a merge in mind). */
async function assertEmailFree(conn, email, { exceptRecordId = null, field = 'email' } = {}) {
  const q = conn('crm_contact_emails as e').join('crm_records as r', 'r.id', 'e.record_id').where('e.email', email);
  if (exceptRecordId) q.whereNot('e.record_id', exceptRecordId);
  let taken = await q.first('r.id', 'r.display_name');
  if (!taken) {
    const p = conn('crm_contacts as c').join('crm_records as r', 'r.id', 'c.record_id').where('c.email', email);
    if (exceptRecordId) p.whereNot('c.record_id', exceptRecordId);
    taken = await p.first('r.id', 'r.display_name');
  }
  if (taken) {
    throw new HttpError(409, 'email_taken', `This address already belongs to ${taken.display_name}. An address can belong to one contact only: if they are the same, merge the two contacts.`, {
      field,
      otherId: taken.id,
    });
  }
}

const isEmailClash = (err) => err?.code === '23505' && /email/.test(err?.constraint ?? '');

/** "+ Add a contact" (by hand). No person row is made until they write in. @returns {Promise<number>} */
export async function createContact(input, opts = {}, retried = false) {
  const actor = actorOf(opts);
  const v = createSchema.parse(input ?? {});
  try {
    return await db.transaction(async (trx) => {
      if (v.email) await assertEmailFree(trx, v.email);
      const [record] = await trx('crm_records')
        .insert({
          display_name: v.name,
          record_kind: recordKindFor(v.kind),
          relationship_type: v.kind,
          status: 'new',
          country_code: v.countryCode,
          region: v.region,
          notes: v.notes,
        })
        .returning(['id']);
      if (v.email) await trx('crm_contact_emails').insert({ record_id: record.id, email: v.email, is_primary: true });
      if (v.phone) await trx('crm_contact_phones').insert({ record_id: record.id, phone: v.phone, is_primary: true });
      await addTimelineNote(trx, { recordId: record.id, authorId: actor?.id, kind: 'system', body: `Contact added by ${nameOf(actor)}.` });
      await audit(
        auditRequest(opts.req, actor),
        { action: 'crm.record_create', entityType: 'crm_record', entityId: record.id, after: { relationshipType: v.kind, withEmail: Boolean(v.email), withPhone: Boolean(v.phone) } },
        trx,
      );
      return record.id;
    });
  } catch (err) {
    if (isEmailClash(err) && !retried) return createContact(input, opts, true);
    throw err;
  }
}

// ---------------------------------------------------------------------------------
// The contact form's one Save

const ROW_KEY = /^(\d{1,15}|n\d{1,2})$/;
const rowSchema = z.object({ key: z.string().regex(ROW_KEY), value: z.string().max(400).default(''), remove: z.boolean().default(false) });
const updateSchema = z.object({
  name: requiredText(200, 'Enter the name of the person or organization.'),
  kind: z.enum(KIND_KEYS, { error: 'Choose what kind of contact this is.' }),
  status: z.enum(RECORD_STATUSES, { error: 'Choose a status.' }),
  notes: optionalText(NOTES_MAX),
  expectedUpdatedAt: z.preprocess((v) => (v === '' ? undefined : v), z.string().max(40).optional()),
  emails: z.array(rowSchema).max(25).default([]),
  mainEmail: z.preprocess((v) => (v === '' ? null : v), z.string().regex(ROW_KEY).nullable().default(null)),
  phones: z.array(rowSchema).max(25).default([]),
  mainPhone: z.preprocess((v) => (v === '' ? null : v), z.string().regex(ROW_KEY).nullable().default(null)),
});

const formError = (status, code, message, field) => new HttpError(status, code, message, { field });

/**
 * Save the contact form: name, kind, status, notes, and the email and phone lists (each
 * row kept, changed or removed; new rows added; one main of each).
 * @param {number|string} id
 * @param {{name, kind, status, notes, expectedUpdatedAt?, emails: Array<{key, value, remove}>, mainEmail,
 *   phones: Array<{key, value, remove}>, mainPhone}} input  key = a row id, or n1..n20 for a new row
 * @returns {Promise<{changed: string[]}>}
 */
export async function updateContact(id, input, opts = {}, retried = false) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  const v = updateSchema.parse(input ?? {});
  try {
    return await db.transaction(async (trx) => {
      const rec = await lockRecord(trx, rid);
      if (v.expectedUpdatedAt && v.expectedUpdatedAt !== new Date(rec.updated_at).toISOString()) {
        throw new HttpError(409, 'stale_contact', 'Someone else changed this contact while you were editing. Reload it to see their changes, then make yours again.', { field: '_form' });
      }
      const changed = [];
      if (await saveEmails(trx, rid, v, changed)) changed.push('emails');
      if (await savePhones(trx, rid, v, changed)) changed.push('phones');

      const next = { display_name: v.name, relationship_type: v.kind, notes: v.notes };
      const fields = Object.keys(next).filter((k) => (rec[k] ?? null) !== (next[k] ?? null));
      changed.unshift(...fields);
      // A new kind moves Person/Organization with it (R-2): record_kind chooses the reply
      // greeting and the download's "Person or organization" column.
      const kind = fields.includes('relationship_type') ? { record_kind: recordKindFor(v.kind) } : {};
      if (fields.length || changed.length) await trx('crm_records').where({ id: rid }).update({ ...next, ...kind, updated_at: trx.fn.now() });
      const statusChanged = await applyStatus(trx, rec, v.status, actor, opts.req);
      if (changed.length) {
        await audit(
          auditRequest(opts.req, actor),
          { action: 'crm.record_update', entityType: 'crm_record', entityId: rid, ...auditableChange('crm_records', { relationship_type: rec.relationship_type }, { relationship_type: v.kind }), after: { relationship_type: v.kind, changed } },
          trx,
        );
      }
      return { changed: statusChanged ? [...changed, 'status'] : changed };
    });
  } catch (err) {
    if (isEmailClash(err) && !retried) return updateContact(id, input, opts, true);
    throw err;
  }
}

/** Apply the email rows. Returns whether anything changed; pushes 'main_email' when the main one moved. */
async function saveEmails(trx, rid, v, changed) {
  const existing = await trx('crm_contact_emails').where({ record_id: rid }).forUpdate().select('id', 'email', 'is_primary');
  const byId = new Map(existing.map((e) => [String(e.id), e]));
  const seen = new Map();
  const removals = [];
  const edits = [];
  const additions = [];
  for (const row of v.emails) {
    const value = normalizeEmail(row.value);
    const field = `email.${row.key}`;
    const isNew = row.key.startsWith('n');
    if (!isNew && !byId.has(row.key)) throw formError(422, 'not_on_contact', 'That address is not on this contact any more. Reload the page.', field);
    if (row.remove || !value) {
      if (!isNew) removals.push(byId.get(row.key));
      continue;
    }
    if (!isEmail(value)) throw formError(422, 'invalid_email', 'Enter an email address like name@example.org.', field);
    if (seen.has(value)) throw formError(422, 'duplicate', 'This address is listed twice.', field);
    seen.set(value, row.key);
    if (isNew) additions.push({ key: row.key, email: value });
    else if (byId.get(row.key).email !== value) edits.push({ row: byId.get(row.key), email: value, key: row.key });
  }
  for (const e of [...edits, ...additions]) await assertEmailFree(trx, e.email, { exceptRecordId: rid, field: `email.${e.key}` });

  const keptKeys = new Set([...existing.filter((e) => !removals.includes(e)).map((e) => String(e.id)), ...additions.map((a) => a.key)]);
  // A main row ticked for removal: the first row left becomes the main one.
  const chosenEmail = v.mainEmail && keptKeys.has(v.mainEmail) ? v.mainEmail : null;

  // A person whose address is removed takes the contact's main address afterwards (or
  // the first one left) below, so a University board team's lead contact keeps an
  // address while the contact still has one (FA-5).
  const orphaned = [];
  for (const r of removals) {
    await trx('crm_contact_emails').where({ id: r.id }).delete();
    const ids = await trx('crm_contacts').where({ record_id: rid, email: r.email }).update({ email: null, updated_at: trx.fn.now() }, ['id']);
    orphaned.push(...ids.map((row) => row.id));
  }
  // Addresses may move between this contact's rows in one Save (two rows swapped, or
  // a→b while b→c). The unique index is checked row by row, so with more than one edit
  // every edited row first takes a placeholder address of its own, then its new one.
  if (edits.length > 1) {
    for (const e of edits) {
      const parked = `moving-${e.row.id}@address.invalid`;
      await trx('crm_contact_emails').where({ id: e.row.id }).update({ email: parked });
      await trx('crm_contacts').where({ record_id: rid, email: e.row.email }).update({ email: parked });
      e.from = parked;
    }
  }
  for (const e of edits) {
    await trx('crm_contact_emails').where({ id: e.row.id }).update({ email: e.email });
    await trx('crm_contacts').where({ record_id: rid, email: e.from ?? e.row.email }).update({ email: e.email, updated_at: trx.fn.now() });
  }
  const keyToId = new Map(existing.map((e) => [String(e.id), e.id]));
  for (const a of additions) {
    const [row] = await trx('crm_contact_emails').insert({ record_id: rid, email: a.email, is_primary: false }).returning(['id']);
    keyToId.set(a.key, row.id);
  }
  const oldMain = existing.find((e) => e.is_primary && !removals.includes(e));
  const wanted = chosenEmail ? keyToId.get(chosenEmail) : (oldMain?.id ?? null);
  const remaining = await trx('crm_contact_emails').where({ record_id: rid }).orderBy('id').select('id', 'is_primary');
  const mainId = remaining.some((r) => r.id === wanted) ? wanted : (remaining[0]?.id ?? null);
  const currentMain = remaining.find((r) => r.is_primary)?.id ?? null;
  if (mainId !== currentMain) {
    await trx('crm_contact_emails').where({ record_id: rid, is_primary: true }).update({ is_primary: false });
    if (mainId) await trx('crm_contact_emails').where({ id: mainId }).update({ is_primary: true });
    if (existing.some((e) => e.is_primary)) changed.push('main_email');
  }
  if (orphaned.length) {
    // crm_contacts.email is unique across the CRM, so skip an address another person holds.
    const left = await trx('crm_contact_emails').where({ record_id: rid }).orderBy([{ column: 'is_primary', order: 'desc' }, 'id']).pluck('email');
    const held = new Set((await trx('crm_contacts').whereIn('email', left).pluck('email')).map((e) => e.toLowerCase()));
    for (const id of orphaned) {
      const next = left.find((e) => !held.has(e.toLowerCase()));
      if (!next) break;
      await trx('crm_contacts').where({ id }).update({ email: next, updated_at: trx.fn.now() });
      held.add(next.toLowerCase());
    }
  }
  return removals.length + edits.length + additions.length > 0;
}

/** Apply the phone rows (compared by digits). */
async function savePhones(trx, rid, v, changed) {
  const existing = await trx('crm_contact_phones').where({ record_id: rid }).forUpdate().select('id', 'phone', 'is_primary');
  const byId = new Map(existing.map((p) => [String(p.id), p]));
  const seen = new Set();
  const removals = [];
  const edits = [];
  const additions = [];
  for (const row of v.phones) {
    const value = row.value.trim();
    const field = `phone.${row.key}`;
    const isNew = row.key.startsWith('n');
    if (!isNew && !byId.has(row.key)) throw formError(422, 'not_on_contact', 'That number is not on this contact any more. Reload the page.', field);
    if (row.remove || !value) {
      if (!isNew) removals.push(byId.get(row.key));
      continue;
    }
    const digits = phoneDigits(value);
    if (!digits) throw formError(422, 'invalid_phone', 'Enter a phone number with digits.', field);
    if (value.length > 40) throw formError(422, 'too_long', 'Keep a phone number under 40 characters.', field);
    if (seen.has(digits)) throw formError(422, 'duplicate', 'This number is listed twice.', field);
    seen.add(digits);
    if (isNew) additions.push({ key: row.key, phone: value });
    else if (byId.get(row.key).phone !== value) edits.push({ row: byId.get(row.key), phone: value });
  }
  for (const r of removals) {
    await trx('crm_contact_phones').where({ id: r.id }).delete();
    await trx('crm_contacts')
      .where({ record_id: rid })
      .whereRaw("regexp_replace(phone, '[^0-9]', '', 'g') = ?", [phoneDigits(r.phone)])
      .update({ phone: null, updated_at: trx.fn.now() });
  }
  for (const e of edits) {
    await trx('crm_contact_phones').where({ id: e.row.id }).update({ phone: e.phone });
    await trx('crm_contacts')
      .where({ record_id: rid })
      .whereRaw("regexp_replace(phone, '[^0-9]', '', 'g') = ?", [phoneDigits(e.row.phone)])
      .update({ phone: e.phone, updated_at: trx.fn.now() });
  }
  const keyToId = new Map(existing.map((p) => [String(p.id), p.id]));
  for (const a of additions) {
    const [row] = await trx('crm_contact_phones').insert({ record_id: rid, phone: a.phone, is_primary: false }).returning(['id']);
    keyToId.set(a.key, row.id);
  }
  const keptKeys = new Set([...existing.filter((p) => !removals.includes(p)).map((p) => String(p.id)), ...additions.map((a) => a.key)]);
  const chosenPhone = v.mainPhone && keptKeys.has(v.mainPhone) ? v.mainPhone : null;
  const oldMain = existing.find((p) => p.is_primary && !removals.includes(p));
  const wanted = chosenPhone ? keyToId.get(chosenPhone) : (oldMain?.id ?? null);
  const remaining = await trx('crm_contact_phones').where({ record_id: rid }).orderBy('id').select('id', 'is_primary');
  const mainId = remaining.some((r) => r.id === wanted) ? wanted : (remaining[0]?.id ?? null);
  const currentMain = remaining.find((r) => r.is_primary)?.id ?? null;
  if (mainId !== currentMain) {
    await trx('crm_contact_phones').where({ record_id: rid, is_primary: true }).update({ is_primary: false });
    if (mainId) await trx('crm_contact_phones').where({ id: mainId }).update({ is_primary: true });
    if (existing.some((p) => p.is_primary)) changed.push('main_phone');
  }
  return removals.length + edits.length + additions.length > 0;
}

// ---------------------------------------------------------------------------------
// Merge

const MERGE_PICK = 'Tick two contacts to merge them.';

function twoIds(ids) {
  const list = [...new Set([].concat(ids ?? []).map(String))].filter((x) => /^\d{1,15}$/.test(x)).map(Number);
  if (list.length !== 2) throw new HttpError(422, 'pick_two', MERGE_PICK, { field: 'ids' });
  return list;
}

/** The merge panel: both contacts, every email (with whose), totals. */
export async function mergePreview(ids) {
  const [a, b] = twoIds(ids);
  const labels = await kindLabels();
  const records = await db('crm_records as r')
    .whereIn('r.id', [a, b])
    .select(
      'r.id',
      'r.display_name',
      'r.relationship_type',
      'r.status',
      db.raw('(select count(*) from inquiries i where i.record_id = r.id)::int as inquiry_count'),
      db.raw('(select count(*) from applications x where x.record_id = r.id)::int as application_count'),
    );
  if (records.length !== 2) throw new HttpError(404, 'not_found', NOT_FOUND);
  const ordered = [a, b].map((id) => records.find((r) => r.id === id));
  const [emails, phones] = await Promise.all([
    db('crm_contact_emails').whereIn('record_id', [a, b]).orderBy([{ column: 'is_primary', order: 'desc' }, { column: 'id' }]).select('id', 'email', 'is_primary', 'record_id'),
    db('crm_contact_phones').whereIn('record_id', [a, b]).orderBy('id').select('phone', 'record_id'),
  ]);
  const sortedEmails = [...emails].sort((x, y) => (x.record_id === a ? 0 : 1) - (y.record_id === a ? 0 : 1));
  return {
    contacts: ordered.map((r) => ({
      id: r.id,
      name: r.display_name,
      kindLabel: labels.get(r.relationship_type) ?? r.relationship_type,
      statusLabel: STATUS_LABELS[r.status] ?? r.status,
      inquiryCount: r.inquiry_count,
      applicationCount: r.application_count,
    })),
    emails: sortedEmails.map((e) => ({ id: e.id, email: e.email, isPrimary: e.is_primary, contactId: e.record_id })),
    phones: phones.map((p) => ({ phone: p.phone, contactId: p.record_id })),
    inquiryTotal: ordered.reduce((n, r) => n + r.inquiry_count, 0),
    applicationTotal: ordered.reduce((n, r) => n + r.application_count, 0),
    defaultMainEmailId: emails.find((e) => e.record_id === a && e.is_primary)?.id ?? sortedEmails[0]?.id ?? null,
  };
}

/**
 * Merge two contacts: everything on `otherId` ends up on `keepId` (whose name, kind and
 * status stay), with `mainEmailId` as the main email. One transaction: the SQL function
 * srca_crm_merge moves every child row, then the timeline note and the audit row.
 */
export async function mergeContacts({ keepId, otherId, mainEmailId = null }, opts = {}) {
  const keep = idOf(keepId);
  const other = idOf(otherId);
  if (keep === other) throw new HttpError(422, 'pick_two', 'Choose two different contacts to merge.', { field: 'keep' });
  const main = mainEmailId === null || mainEmailId === undefined || mainEmailId === '' ? null : idOf(mainEmailId, 'Choose the main email again.');
  const actor = actorOf(opts);
  return db.transaction(async (trx) => {
    const names = await trx('crm_records').whereIn('id', [keep, other]).select('id', 'display_name');
    const otherName = names.find((n) => n.id === other)?.display_name;
    let result;
    try {
      ({
        rows: [{ result }],
      } = await trx.raw('select srca_crm_merge(?::bigint, ?::bigint, ?::bigint) as result', [keep, other, main]));
    } catch (err) {
      const message = String(err?.message ?? '').replace(/^.*srca_crm_merge: /s, '');
      if (err?.code === 'P0002') throw new HttpError(404, 'not_found', NOT_FOUND);
      if (err?.code === '22023') throw new HttpError(422, 'merge_refused', message.charAt(0).toUpperCase() + message.slice(1) + '.', { field: /main email/.test(message) ? 'mainEmail' : 'keep' });
      throw err;
    }
    const parts = [
      result.inquiries ? plural(result.inquiries, 'inquiry', 'inquiries') : null,
      result.applications ? plural(result.applications, 'university application') : null,
      result.emails ? plural(result.emails, 'email') : null,
      result.phones ? plural(result.phones, 'phone number') : null,
    ].filter(Boolean);
    await addTimelineNote(trx, {
      recordId: keep,
      authorId: actor?.id ?? null,
      kind: 'system',
      body: `${nameOf(actor)} merged “${otherName}” into this contact${parts.length ? `: ${listing(parts)} moved here` : ''}.`,
    });
    await audit(auditRequest(opts.req, actor), { action: 'crm.merge', entityType: 'crm_record', entityId: keep, before: { mergedRecordId: other }, after: result }, trx);
    return { keepId: keep, ...result };
  });
}

// ---------------------------------------------------------------------------------
// Delete for privacy

/** What "Delete" would remove, or why it can't. */
export async function deletePreview(id) {
  const rid = idOf(id);
  const r = await db('crm_records').where({ id: rid }).first('id', 'display_name');
  if (!r) throw new HttpError(404, 'not_found', NOT_FOUND);
  const count = async (q) => Number((await q.count({ n: '*' }))[0].n);
  const addresses = await contactAddresses(db, rid);
  const inquiryIds = (await db('inquiries').where({ record_id: rid }).select('id')).map((x) => String(x.id));
  const [inquiries, replies, notes, emails, phones, applications, emailRecords] = await Promise.all([
    count(db('inquiries').where({ record_id: rid })),
    count(db('crm_notes').where({ record_id: rid, kind: 'email_out' })),
    count(db('crm_notes').where({ record_id: rid })),
    count(db('crm_contact_emails').where({ record_id: rid })),
    count(db('crm_contact_phones').where({ record_id: rid })),
    count(db('applications').where({ record_id: rid })),
    count(emailLogFor(db, rid, addresses, inquiryIds)),
  ]);
  return {
    id: rid,
    name: r.display_name,
    inquiries,
    replies,
    notes,
    emails,
    phones,
    emailRecords,
    applications,
    blocker: applications
      ? `${r.display_name} applied to the University board (${plural(applications, 'application')}). The board keeps those: delete them in Data → Tables → Applications first.`
      : null,
  };
}

async function contactAddresses(conn, rid) {
  const rows = await conn
    .select(conn.raw('lower(email::text) as email'))
    .from('crm_contact_emails')
    .where({ record_id: rid })
    .union((u) => u.select(conn.raw('lower(email::text)')).from('crm_contacts').where({ record_id: rid }).whereNotNull('email'));
  return [...new Set(rows.map((r) => r.email))];
}

function emailLogFor(conn, rid, addresses, inquiryIds) {
  return conn('email_log').where((w) => {
    w.where((x) => x.where({ related_type: 'crm_record', related_id: String(rid) }));
    if (addresses.length) w.orWhereRaw('lower(to_email::text) = any(?::text[])', [addresses]);
    if (inquiryIds.length) w.orWhere((x) => x.where('related_type', 'inquiry').whereIn('related_id', inquiryIds));
  });
}

/**
 * Delete a contact for good (privacy): the contact, its people, emails, phones,
 * inquiries, notes and the email records sent to them. Refused while they have
 * university applications. The audit row keeps counts and the reason only.
 */
export async function deleteContact(id, { reason = null } = {}, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  const why = reason ? String(reason).trim().slice(0, 500) || null : null;
  return db.transaction(async (trx) => {
    const rec = await lockRecord(trx, rid);
    const applications = Number((await trx('applications').where({ record_id: rid }).count({ n: '*' }))[0].n);
    if (applications) {
      throw new HttpError(409, 'has_applications', `${rec.display_name} applied to the University board (${plural(applications, 'application')}). The board keeps those: delete them in Data → Tables → Applications first.`);
    }
    const addresses = await contactAddresses(trx, rid);
    const inquiryIds = (await trx('inquiries').where({ record_id: rid }).select('id')).map((x) => x.id);
    if (inquiryIds.length) {
      await trx('inquiries').whereIn('possible_duplicate_of', inquiryIds).update({ possible_duplicate_of: null });
    }
    await trx('inquiries').where({ possible_duplicate_record_id: rid }).update({ possible_duplicate_record_id: null });
    const notes = await trx('crm_notes').where({ record_id: rid }).delete();
    const inquiries = await trx('inquiries').where({ record_id: rid }).delete();
    const emailRecords = await emailLogFor(trx, rid, addresses, inquiryIds.map(String)).delete();
    const emails = Number((await trx('crm_contact_emails').where({ record_id: rid }).count({ n: '*' }))[0].n);
    const phones = Number((await trx('crm_contact_phones').where({ record_id: rid }).count({ n: '*' }))[0].n);
    await trx('crm_records').where({ id: rid }).delete();
    const counts = { inquiries, notes, emails, phones, emailRecords };
    await audit(auditRequest(opts.req, actor), { action: 'crm.record_delete', entityType: 'crm_record', entityId: rid, before: counts, ...(why ? { reason: why } : {}) }, trx);
    return { name: rec.display_name, counts };
  });
}
