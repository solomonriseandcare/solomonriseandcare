// Inquiries → Contacts (brief 2.5): everyone SRCA has heard from.
//
// A contact is a crm_records row with a name, a kind, a status, notes, and several email
// addresses and phone numbers (crm_contact_emails, crm_contact_phones), each list with one
// main entry. An email address belongs to one contact only (unique, compared lower-cased),
// so every website form finds the same contact by ANY of its addresses
// (findContactByEmail, used by the intake in services/crm.js and the University board's
// portal). Nothing detects duplicates automatically. (The screens' way of joining two
// contacts was removed in the final polish, R7; the database function stays.)
//
// crm_contacts holds the people who wrote in; inquiries and applications point at one.
// Their email/phone are kept in step with the lists here (an address staff remove becomes
// null there too), so the board, the portal and older rows keep reading them unchanged.
//
// Privacy: audit_log never holds a name, address, phone number or notes (auditableChange);
// "Delete" removes the contact and everything they sent, for good (admins, fresh sign-in
// code, see routes/admin/inquiries-contacts.js). "Archive" (final polish R7, D2) hides a
// contact from the list until "Show archived" is ticked; it is kept whole and changes no
// email the person asked for.
//
// Who calls this file: src/routes/admin/inquiries-contacts.js (the Contacts tab: list,
// panel, Save, Add a contact, Archive, Delete), services/crm.js (the intake's address
// lookup, person row and phone; applyStatus for replies and status changes),
// services/portal.js (the University board's applicants, by the same address rules),
// services/data.js (Data → Tables' delete of a contact) and server.js (the boot-time
// syncLegacyContactDetails).
//
// Tables read: crm_records, crm_contacts, crm_contact_emails, crm_contact_phones,
// inquiries, inquiry_types, crm_notes, users (note authors), applications and
// open_problems (board history), email_log. Tables written: crm_records, crm_contacts,
// crm_contact_emails, crm_contact_phones, crm_notes, inquiries (privacy delete),
// email_log (privacy delete) and audit_log.
//
// Concurrency: every change locks the contact's crm_records row first (lockRecord), so
// two people saving the same contact run one after the other; the contact form also
// carries the updated_at it was drawn from (expectedUpdatedAt) and is refused with 409
// when someone else saved in between, so neither silently overwrites the other.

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
  lockRecord,
  nameOf,
  optionalText,
  phoneDigits,
  plural,
  requiredText,
  sourcePageLabel,
} from './crm-model.js';

// The seven relationship kinds (the same list as crm.js INQUIRY_TYPE_KEYS, repeated
// here so this file does not import crm.js). crm_records.relationship_type has a CHECK
// on exactly these.
const KIND_KEYS = Object.freeze(['donor', 'funder', 'business', 'university', 'nonprofit', 'volunteer_mentor', 'other']);
// 254 characters is the longest address SMTP can deliver.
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
  // crm_contact_emails.email is case-insensitive and unique, so this finds at most one.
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
 * Callers: crm.js receiveInquiry and portal.js (applicants), inside the transaction
 * that holds the address's intake lock.
 * Newsletter: a genuine form's tick turns it on (source 'form'); spam never does, and a
 * form never turns it off (stopping is the unsubscribe link or staff's Stop news).
 * @returns {Promise<{contactId: number, newPerson: boolean}>}
 */
export async function personForIntake(trx, recordId, { name, email, phone = null, role = null, newsletter = false, isSpam = false, claimed = false }) {
  const person = await trx('crm_contacts').where({ email }).forUpdate().first('id', 'record_id', 'phone', 'role_title', 'newsletter_opt_in');
  if (person && person.record_id === recordId) {
    // A known person: never overwrite what staff may have corrected, only fill gaps.
    // Spam changes nothing at all on a known person.
    if (!isSpam) {
      const patch = claimed ? { name, phone, role_title: role } : {};
      if (!claimed && !person.phone && phone) patch.phone = phone;
      if (!claimed && !person.role_title && role) patch.role_title = role;
      // A form's tick is the person's own yes (email-mail requests 13): not an earlier staff
      // member's spoken yes.
      if (newsletter && !person.newsletter_opt_in) {
        Object.assign(patch, { newsletter_opt_in: true, newsletter_opt_in_at: trx.fn.now(), newsletter_opt_in_source: 'form', newsletter_opt_in_by: null });
      }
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
  // A new person on this contact: the main person if the contact has none yet. When
  // another contact's person row already holds this address (the roll-out case above
  // with no person on this contact), the new row has no email, because
  // crm_contacts.email is unique across the CRM.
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

/**
 * Add a number from a form to the contact's phones once (by digits); main when it has none.
 * "+677 756 6868" and "6777566868" are the same number, so the second is not added.
 * Called by the intake for genuine messages only.
 * @returns {Promise<boolean>} whether a row was added
 */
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
    // Four idempotent statements in one transaction. Running them on every boot is
    // safe: each only adds what is missing, so on a settled database they change nothing.
    return await db.transaction(async (trx) => {
      // 1. Every person's address that no contact lists yet joins its contact's list
      //    (on conflict: an address already on another contact stays there).
      const emails = await trx.raw(`
        insert into crm_contact_emails (record_id, email, is_primary, created_at)
        select c.record_id, c.email, false, c.created_at
          from crm_contacts c
         where c.email is not null and char_length(c.email) <= 254
           and not exists (select 1 from crm_contact_emails e where e.email = c.email)
         order by c.id
        on conflict (email) do nothing`);
      // 2. A contact with addresses but no main one: the main person's address wins,
      //    else the oldest (distinct on picks one row per contact).
      await trx.raw(`
        update crm_contact_emails e set is_primary = true
          from (select distinct on (e2.record_id) e2.id
                  from crm_contact_emails e2
                  left join crm_contacts c on c.email = e2.email and c.record_id = e2.record_id
                 where not exists (select 1 from crm_contact_emails p where p.record_id = e2.record_id and p.is_primary)
                 order by e2.record_id, coalesce(c.is_primary, false) desc, e2.id) pick
         where e.id = pick.id`);
      // 3. Every person's phone number (compared by digits) that the contact's list
      //    lacks, once per contact.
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
      // 4. A main phone for each contact that has numbers but no main one, as in 2.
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
    // A failure here must not stop the server starting: the rows stay as they were and
    // the intake's findContactByEmail still adopts a legacy address when it is used.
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
 * GET /admin/inquiries/contacts (crm.view). Read-only. 50 a page. Leaves out contacts
 * made only by spam and, unless `archived` is true, archived ones. "Inquiries" and
 * "Last heard from" count genuine messages only (and University applications for the
 * date); a contact never heard from (added by hand) sorts by when it was added.
 * The search term is cut to 100 characters and always passed as a bound parameter.
 * A phone search needs at least 3 digits, so a short number in a name does not match
 * every phone.
 */
export async function listContacts({ q = '', page = 1, archived = false } = {}) {
  const term = String(q ?? '').trim().slice(0, 100);
  const digits = phoneDigits(term);
  const pageNo = Math.max(1, Math.min(10_000, Number(page) || 1));
  const withArchived = archived === true;
  const base = db('crm_records as r')
    .whereRaw(`not ${SPAM_ONLY}`)
    .modify((qb) => {
      // Archived contacts (R7) are left out unless "Show archived" is ticked.
      if (!withArchived) qb.whereNull('r.archived_at');
    })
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
  // One count for the pager, then the page itself. The main address is a left join
  // (a contact may have none); the counts and dates are correlated subqueries, which
  // stay cheap because only one page of 50 rows is read.
  const [{ total }] = await base.clone().count({ total: '*' });
  const count = Number(total);
  // A page past the last one shows the last one (Select more returns to the page it was
  // on, which an archive or delete may just have emptied).
  const pageCount = Math.max(1, Math.ceil(count / CONTACTS_PAGE_SIZE));
  const shownPage = Math.min(pageNo, pageCount);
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
      'r.archived_at',
      'r.created_at',
      'me.email as main_email',
      db.raw('(select count(*) from inquiries i where i.record_id = r.id and not i.is_spam)::int as inquiry_count'),
      db.raw(
        'greatest((select max(i.submitted_at) from inquiries i where i.record_id = r.id and not i.is_spam), (select max(a.submitted_at) from applications a where a.record_id = r.id)) as last_heard_at',
      ),
    )
    .orderByRaw('last_heard_at desc nulls last, r.created_at desc, r.id desc')
    .limit(CONTACTS_PAGE_SIZE)
    .offset((shownPage - 1) * CONTACTS_PAGE_SIZE);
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
      isArchived: Boolean(r.archived_at),
    })),
    total: count,
    page: shownPage,
    pageCount,
    q: term,
    archived: withArchived,
  };
}

/**
 * One contact for its panel: details, every email and phone, and the history.
 * @param {number|string} id
 * @param {{user?: object|null}} [opts] who is reading: University board lines are only
 *   for people with board.view (SC-5); with no user they are left out.
 * GET /admin/inquiries/contacts/:id (crm.view). Read-only. Throws 404 when the contact
 * is not there. `updatedAt` goes into the form as expectedUpdatedAt for the stale-save
 * check. The message and application counts include spam (they are for the privacy
 * delete's preview and the panel, not the list).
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
    isArchived: Boolean(r.archived_at),
    archivedAt: r.archived_at,
    recordKind: r.record_kind,
    emails: emails.map((e) => ({ id: e.id, email: e.email, isPrimary: e.is_primary })),
    phones: phones.map((p) => ({ id: p.id, phone: p.phone, isPrimary: p.is_primary })),
    inquiryCount: counts.inquiries,
    applicationCount: counts.applications,
    history,
  };
}

// The history's title for each note kind (fuller than NOTE_KIND_LABELS, because here
// the title is the only line above the note's text).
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
  // Three sources read in parallel, each capped at `limit`, merged and sorted by time
  // below, then cut to `limit` again. Applications are not even queried for a user
  // without board.view.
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
      .select('n.id', 'n.kind', 'n.body', 'n.created_at', 'n.inquiry_id', 'n.board_only', db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as author")),
    board
      ? db('applications as a')
          .join('open_problems as p', 'p.id', 'a.problem_id')
          .where('a.record_id', recordId)
          .orderBy('a.submitted_at', 'desc')
          .limit(limit)
          .select('a.id', 'a.submitted_at', 'p.title')
      : [],
  ]);
  // R55: a note the board marked board_only (its decisions) is for board.view only; the
  // wording rule (isBoardNote) still covers notes written before the flag.
  const notes = board ? allNotes : allNotes.filter((n) => !n.board_only && !isBoardNote(n.kind, n.body));
  // Each item: when, a kind (the view's CSS modifier), a title, who, the text, and a
  // link to the message or application it is about. A spam message is listed without
  // its kind or page, so the history does not dress it up as a real enquiry.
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

/**
 * Change the status inside the caller's transaction: a timeline note and the audit row.
 * `rec` is the locked crm_records row (lockRecord). Callers: changeStatus, the contact
 * form's Save, and sendContactEmail (New → Contacted after a delivered reply).
 * @returns {Promise<boolean>} false when the status was already that (nothing written)
 */
export async function applyStatus(trx, rec, status, actor, req) {
  if (rec.status === status) return false;
  await trx('crm_records').where({ id: rec.id }).update({ status, updated_at: trx.fn.now() });
  await addTimelineNote(trx, { recordId: rec.id, authorId: actor?.id ?? null, kind: 'status_change', body: `Status changed from ${STATUS_LABELS[rec.status]} to ${STATUS_LABELS[status]}.` });
  await audit(auditRequest(req, actor), { action: 'crm.status_change', entityType: 'crm_record', entityId: rec.id, before: { status: rec.status }, after: { status } }, trx);
  return true;
}

// ---------------------------------------------------------------------------------
// "+ Add a contact"

// "+ Add a contact": every message is the words shown beside the field. A region is
// kept only for the United States (a state code); the address is normalized.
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

/**
 * An address already on another contact: a friendly 409 naming them.
 * Checks both lists that hold addresses: crm_contact_emails and the person rows
 * (crm_contacts.email), each unique across the CRM. details.otherId lets the page link
 * to the other contact. This check reads without a lock, so a race can still hit the
 * unique index: the callers catch that (isEmailClash) and try once more.
 */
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
    throw new HttpError(409, 'email_taken', `This address already belongs to ${taken.display_name}. An address can belong to one contact only: remove it from that contact first.`, {
      field,
      otherId: taken.id,
    });
  }
}

// 23505 is Postgres's unique_violation; the constraint name tells an address clash
// from any other.
const isEmailClash = (err) => err?.code === '23505' && /email/.test(err?.constraint ?? '');

/**
 * "+ Add a contact" (by hand). No person row is made until they write in.
 * POST /admin/inquiries/contacts (crm.edit). Writes the contact (status New), its
 * address and number as the main ones, a system note "Contact added by …" and an audit
 * row that says only whether an address and a number were given. A race on the address
 * (two people adding it at once) is retried once, and the retry then answers the
 * friendly 409. Throws a ZodError for a field that needs fixing.
 * @returns {Promise<number>} the new contact's id
 */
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

// A row's key: an existing row's id, or n1…n99 for a row added on the page.
const ROW_KEY = /^(\d{1,15}|n\d{1,2})$/;
const rowSchema =z.object({ key: z.string().regex(ROW_KEY), value: z.string().max(400).default(''), remove: z.boolean().default(false) });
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
 * POST /admin/inquiries/contacts/:id (crm.edit). One transaction: the contact is locked,
 * the stale check runs, the email and phone lists are applied (with the person rows kept
 * in step), then the name, kind and notes, then the status (its own note and audit row).
 * The crm.record_update audit row names the changed columns, never their values.
 * Throws 409 'stale_contact', 409 'email_taken', 422 for a row problem (with
 * details.field = 'email.<key>' or 'phone.<key>' so the page marks that row), 422
 * 'duplicate' on '_form' for a number the contact already holds on a row the form did
 * not post, or a ZodError.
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

      // Which of the three plain fields really changed (null and '' count as the same).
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
    // A backstop: a number this contact already holds on a row the form did not post
    // (a crafted or partial post) still meets the per-contact digits index. It reads as
    // a form problem, not a 500.
    if (err?.code === '23505' && err?.constraint === 'ux_crm_contact_phones_record_digits') {
      throw formError(422, 'duplicate', 'This contact already has that number.', '_form');
    }
    throw err;
  }
}

/**
 * Apply the email rows. Returns whether anything changed; pushes 'main_email' when the main one moved.
 * Steps: check every row (on this contact, a valid address, not listed twice, not on
 * another contact), then remove, edit and add, then settle the one main address, then
 * give any person row that lost its address another one of the contact's addresses.
 * The person rows (crm_contacts.email) follow every change, so the board, the portal
 * and replies keep reading the right address.
 */
async function saveEmails(trx, rid, v, changed) {
  const existing =await trx('crm_contact_emails').where({ record_id: rid }).forUpdate().select('id', 'email', 'is_primary');
  const byId = new Map(existing.map((e) => [String(e.id), e]));
  const seen = new Map();
  const removals = [];
  const edits = [];
  const additions = [];
  for (const row of v.emails) {
    const value = normalizeEmail(row.value);
    const field = `email.${row.key}`;
    const isNew = row.key.startsWith('n');
    // An id that is not this contact's (another tab removed it, or a crafted post naming
    // another contact's row) is refused: rows are only ever changed on their own contact.
    if (!isNew && !byId.has(row.key)) throw formError(422, 'not_on_contact', 'That address is not on this contact any more. Reload the page.', field);
    // Ticked ✕ or emptied: an existing row is removed; an empty new row is ignored.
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
  // The main address: the one chosen, else the old main if it is still there, else the
  // oldest left. Cleared and set in two statements, so the "one main per contact" index
  // never sees two at once.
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

/**
 * Apply the phone rows (compared by digits). The same steps as saveEmails, simpler:
 * a number may be on several contacts, so there is no clash check with other contacts.
 * Within one contact each number is unique by its digits (the index
 * ux_crm_contact_phones_record_digits), and that index is checked row by row, so when
 * more than one row is edited every edited row is first parked on a placeholder, as
 * saveEmails does: a number can then move between rows in one Save (two swapped, or
 * a→b while b→c) without meeting the index.
 * The person rows' phone follows a removal or an edit (matched by digits).
 */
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
  // Numbers may move between this contact's rows in one Save. With more than one edit,
  // every edited row (and the person rows holding its number) first takes a placeholder
  // of its own: "moving " and twenty zeros before the row id, at most 40 characters,
  // whose digits no real number has. The person rows are then matched on the
  // placeholder, so a swap leaves each person with their own row's new number.
  if (edits.length > 1) {
    for (const e of edits) {
      const parked = `moving ${'0'.repeat(20)}${e.row.id}`;
      await trx('crm_contact_phones').where({ id: e.row.id }).update({ phone: parked });
      await trx('crm_contacts')
        .where({ record_id: rid })
        .whereRaw("regexp_replace(phone, '[^0-9]', '', 'g') = ?", [phoneDigits(e.row.phone)])
        .update({ phone: parked });
      e.from = parked;
    }
  }
  for (const e of edits) {
    await trx('crm_contact_phones').where({ id: e.row.id }).update({ phone: e.phone });
    await trx('crm_contacts')
      .where({ record_id: rid })
      .whereRaw("regexp_replace(phone, '[^0-9]', '', 'g') = ?", [phoneDigits(e.from ?? e.row.phone)])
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
// Archive (final polish R7, D2)

/**
 * Archive one contact: hidden from the list until "Show archived", kept whole, reversible.
 * POST /admin/inquiries/contacts/:id/archive and Select more (crm.edit). The contact's
 * messages are not archived with it and stay on Messages. A new genuine message un-archives
 * it (crm.js unarchiveOnArrival). Refused (422 'skipped') when already archived.
 */
export async function archiveContact(id, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  return db.transaction(async (trx) => {
    const rec = await lockRecord(trx, rid);
    if (rec.archived_at) throw new HttpError(422, 'skipped', 'This contact is already archived.', { reason: 'already archived', field: '_form' });
    await trx('crm_records').where({ id: rid }).update({ archived_at: trx.fn.now(), archived_by: actor?.id ?? null, updated_at: trx.fn.now() });
    await audit(auditRequest(opts.req, actor), { action: 'crm.record_archive', entityType: 'crm_record', entityId: rid, after: { recordId: rid } }, trx);
    return { archived: true };
  });
}

/** Unarchive one contact: back in the list. crm.edit; 422 'skipped' when not archived. */
export async function unarchiveContact(id, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  return db.transaction(async (trx) => {
    const rec = await lockRecord(trx, rid);
    if (!rec.archived_at) throw new HttpError(422, 'skipped', 'This contact is not archived.', { reason: 'not archived', field: '_form' });
    await trx('crm_records').where({ id: rid }).update({ archived_at: null, archived_by: null, updated_at: trx.fn.now() });
    await audit(auditRequest(opts.req, actor), { action: 'crm.record_unarchive', entityType: 'crm_record', entityId: rid, after: { recordId: rid } }, trx);
    return { archived: false };
  });
}

// ---------------------------------------------------------------------------------
// Delete for privacy

/**
 * What "Delete" would remove, or why it can't. Read-only: the numbers on the
 * confirmation page (GET /admin/inquiries/contacts/:id/delete, data.manage and a fresh
 * sign-in code) and on Data → Tables. `blocker` is set while the contact has University
 * applications, which the board keeps.
 */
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

/** Every address the contact has or had on a person row, lower-cased, once each. */
async function contactAddresses(conn, rid) {
  const rows = await conn
    .select(conn.raw('lower(email::text) as email'))
    .from('crm_contact_emails')
    .where({ record_id: rid })
    .union((u) => u.select(conn.raw('lower(email::text)')).from('crm_contacts').where({ record_id: rid }).whereNotNull('email'));
  return [...new Set(rows.map((r) => r.email))];
}

/**
 * The email_log rows about this contact, as a query (counted by the preview, deleted by
 * deleteContact): emails tied to the contact, emails sent to any of its addresses (for
 * any reason, project updates and news included), and emails tied to its messages.
 */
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
 * Callers: POST /admin/inquiries/contacts/:id/delete, Select more → Delete (both
 * data.manage plus a sign-in code from the last 15 minutes) and Data → Tables.
 * What goes: crm_notes and inquiries (their areas and support types cascade), the
 * email_log rows (emailLogFor), then the crm_records row, whose crm_contacts,
 * crm_contact_emails and crm_contact_phones rows cascade, and with the people their
 * project_followers rows. What stays: email_suppressions (an unsubscribe is kept as a
 * hash, so the person stays unsubscribed) and audit rows (ids and counts only).
 * Throws 409 'has_applications' while the board holds applications, 404 when gone.
 * @returns {Promise<{name: string, counts: object}>}
 */
export async function deleteContact(id, { reason = null } = {}, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  const why = reason ? String(reason).trim().slice(0, 500) || null : null;
  return db.transaction(async (trx) => {
    const rec = await lockRecord(trx, rid);
    const applications = Number((await trx('applications').where({ record_id: rid }).count({ n: '*' }))[0].n);
    if (applications) {
      throw new HttpError(409, 'has_applications', `${rec.display_name} applied to the University board (${plural(applications, 'application')}). The board keeps those: delete them in Data → Tables → Applications first.`, { reason: 'has university applications' });
    }
    // Collected before anything is deleted: once the person rows go, their addresses
    // can no longer be found to clear the email log.
    const addresses = await contactAddresses(trx, rid);
    const inquiryIds = (await trx('inquiries').where({ record_id: rid }).select('id')).map((x) => x.id);
    // Other contacts' messages that point here as a possible duplicate forget it (those
    // foreign keys do not cascade).
    if (inquiryIds.length) {
      await trx('inquiries').whereIn('possible_duplicate_of', inquiryIds).update({ possible_duplicate_of: null });
    }
    await trx('inquiries').where({ possible_duplicate_record_id: rid }).update({ possible_duplicate_record_id: null });
    const notes = await trx('crm_notes').where({ record_id: rid }).delete();
    const inquiries = await trx('inquiries').where({ record_id: rid }).delete();
    const emailRecords = await emailLogFor(trx, rid, addresses, inquiryIds.map(String)).delete();
    // Counted for the audit row, then removed by the cascade from crm_records.
    const emails = Number((await trx('crm_contact_emails').where({ record_id: rid }).count({ n: '*' }))[0].n);
    const phones = Number((await trx('crm_contact_phones').where({ record_id: rid }).count({ n: '*' }))[0].n);
    await trx('crm_records').where({ id: rid }).delete();
    const counts = { inquiries, notes, emails, phones, emailRecords };
    await audit(auditRequest(opts.req, actor), { action: 'crm.record_delete', entityType: 'crm_record', entityId: rid, before: counts, ...(why ? { reason: why } : {}) }, trx);
    return { name: rec.display_name, counts };
  });
}
