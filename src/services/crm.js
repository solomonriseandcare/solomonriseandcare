// The CRM (§9.4). Phase 4 builds the intake half: what happens when a visitor sends
// the shared inquiry form (§6.3). Phase 6 adds the staff half (records, contacts,
// notes, statuses, the overdue flag, CSV exports) to this same file.
//
// Intake, in one transaction per submission:
//   1. An identical message from the same address within 10 minutes is ignored (a
//      double click, a reload that re-posts); from another address it is spam (§15).
//   2. The email (trimmed, lower-cased) finds the contact. A known email adds a new
//      inquiry to that contact's record; a new one creates a record (status New) and
//      its primary contact (§9.4 "match repeat submitters to one contact by email").
//   3. A new email whose organization name already has a record is not merged: staff
//      confirm "Add {name} as another contact on {record}?", so the inquiry points at
//      that record's latest inquiry through possible_duplicate_of (§9.4).
//   4. The inquiry, its areas of work and its support types are inserted.
// Then, after commit (nobody is emailed about a rolled-back inquiry): the auto-reply,
// when Settings has it on, and the staff notification (§13). Both are editable
// templates logged in email_log, and both carry as little personal data as possible.
//
// Suspected spam is stored, flagged and never deleted (§15), but it changes nothing
// staff rely on: no owner, no emails, no newsletter opt-in, no "last activity" bump.
// Spam from a new address still needs a record and contact (inquiries require both,
// and the address is what staff judge it by), so when the real owner of that address
// later writes in, their inquiry takes that record over as if it were new (see
// claimsSpamRecord below): bots often send real people's addresses.

import { z } from 'zod';
import config from '../config.js';
import db from '../db.js';
import logger from '../logger.js';
import { normalizeEmail } from './users.js';
import { getSetting } from './settings.js';
import { sendEmail } from './email.js';
import { helpersFor, loadContent } from './cms.js';
import { SPAM_RULES, spamReasonText } from './spam.js';

// ---------------------------------------------------------------------------------
// Which fields each kind of inquiry asks for (§5.2, §6.3)

/** The seeded inquiry type keys (§5.2), in the order the form lists them. */
export const INQUIRY_TYPE_KEYS = Object.freeze(['donor', 'funder', 'business', 'university', 'nonprofit', 'volunteer_mentor', 'other']);

/** Types for which organization and role are optional (§6.3: "Unless donor or volunteer/mentor"). */
const PERSONAL_TYPES = ['donor', 'volunteer_mentor'];
const ORGANIZATION_TYPES = INQUIRY_TYPE_KEYS.filter((t) => !PERSONAL_TYPES.includes(t));

/**
 * The conditional fields, as data, so the server's validation, the form's markup and
 * the browser script (which gets this object as JSON) can never disagree.
 *   showFor      types the field is shown to when JavaScript runs (without it, every
 *                field is shown, §6.3)
 *   requiredFor  types that must fill it in
 *
 * "Organization and role" is two boxes, so the record can be named after the
 * organization and the contact keep their role (crm_contacts.role_title); they are
 * joined into inquiries.organization_and_role. A university's organization is the
 * university, so that box is hidden for universities rather than asking for the same
 * name twice (WCAG 3.3.7); the intake uses the university name instead.
 */
export const INQUIRY_FIELD_RULES = Object.freeze({
  organization: { showFor: INQUIRY_TYPE_KEYS.filter((t) => t !== 'university'), requiredFor: ORGANIZATION_TYPES.filter((t) => t !== 'university') },
  role: { showFor: INQUIRY_TYPE_KEYS, requiredFor: ORGANIZATION_TYPES },
  university: { showFor: ['university'], requiredFor: ['university'] },
  program: { showFor: ['university'], requiredFor: ['university'] },
  giving_range: { showFor: ['donor', 'funder'], requiredFor: ['donor', 'funder'] },
});

/** Per-field limits. Joined values stay inside the 200-character columns (§5.2). */
export const INQUIRY_LIMITS = Object.freeze({
  name: 200,
  email: 254,
  phone: 40,
  organization: 120,
  role: 75,
  university: 120,
  program: 75,
  message: 4000,
  maxChoices: 10,
});

export const isRequiredFor = (field, type) => INQUIRY_FIELD_RULES[field]?.requiredFor.includes(type) ?? false;
export const isShownFor = (field, type) => INQUIRY_FIELD_RULES[field]?.showFor.includes(type) ?? true;

/** "Organization, Role", the one form answer §5.2 stores as organization_and_role. */
export function joinOrganizationAndRole(organization, role) {
  return [organization, role].filter(Boolean).join(', ') || null;
}

// ---------------------------------------------------------------------------------
// The form's choices (reference rows, §5.2)

// Read on every public page view that might show the form, and changed only on the
// Data screen, so they are cached briefly per instance like settings are.
const LOOKUP_CACHE_MS = 60_000;
let lookupCache = null; // { value, expiresAt }

/**
 * Kinds of inquiry, areas of work, support types and giving ranges, in display order.
 * @returns {Promise<{
 *   types: Array<{id: number, key: string, label: string, defaultOwnerId: number|null}>,
 *   pillars: Array<{id: number, key: string, name: string}>,
 *   supportTypes: Array<{id: number, key: string, label: string}>,
 *   givingRanges: Array<{id: number, label: string}>,
 * }>}
 */
export async function inquiryLookups() {
  if (lookupCache && lookupCache.expiresAt > Date.now()) return lookupCache.value;
  const [types, pillars, supportTypes, givingRanges] = await Promise.all([
    db('inquiry_types').orderBy(['sort_order', 'id']).select('id', 'key', 'label', 'default_owner_id'),
    db('pillars').orderBy(['sort_order', 'id']).select('id', 'key', 'name'),
    db('support_types').orderBy('id').select('id', 'key', 'label'),
    db('giving_ranges').orderBy(['sort_order', 'id']).select('id', 'label'),
  ]);
  const value = Object.freeze({
    // Only the seven §5.2 kinds: crm_records.relationship_type has a CHECK on exactly
    // these and the conditional rules above are keyed on them, so a kind added on the
    // Data screen could be chosen but never sent. Labels and order stay editable.
    types: types
      .filter((t) => INQUIRY_TYPE_KEYS.includes(t.key))
      .map((t) => ({ id: t.id, key: t.key, label: t.label, defaultOwnerId: t.default_owner_id })),
    pillars,
    supportTypes,
    givingRanges,
  });
  lookupCache = { value, expiresAt: Date.now() + LOOKUP_CACHE_MS };
  return value;
}

/** Forget the cached choices (the Data screen calls this after editing those tables). */
export function clearInquiryLookups() {
  lookupCache = null;
}

/**
 * A project a visitor may name on the form ("Help with this project" →
 * /contact?project=<slug>, §6.3): published, and an example only while example data
 * is shown (§2.3). Anything else is treated as no project at all.
 * @param {string|null|undefined} slug
 * @returns {Promise<{id: number, slug: string, name: string, isExample: boolean}|null>}
 */
export async function findPublicProject(slug) {
  if (typeof slug !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 80) return null;
  const row = await db('projects')
    .where({ slug, is_published: true })
    .andWhereRaw('(srca_show_example_data() or not is_example)')
    .first('id', 'slug', 'name', 'is_example');
  return row ? { id: row.id, slug: row.slug, name: row.name, isExample: row.is_example } : null;
}

// ---------------------------------------------------------------------------------
// Intake

const intakeSchema = z
  .object({
    type: z.enum(INQUIRY_TYPE_KEYS),
    name: z.string().trim().min(1).max(INQUIRY_LIMITS.name),
    email: z.string().max(INQUIRY_LIMITS.email).pipe(z.email()),
    phone: z.string().trim().max(INQUIRY_LIMITS.phone).nullable().default(null),
    organization: z.string().trim().max(INQUIRY_LIMITS.organization).nullable().default(null),
    role: z.string().trim().max(INQUIRY_LIMITS.role).nullable().default(null),
    university: z.string().trim().max(INQUIRY_LIMITS.university).nullable().default(null),
    program: z.string().trim().max(INQUIRY_LIMITS.program).nullable().default(null),
    countryCode: z.string().length(2),
    region: z.string().max(100).nullable().default(null),
    pillarKeys: z.array(z.string().max(40)).min(1).max(INQUIRY_LIMITS.maxChoices),
    supportKeys: z.array(z.string().max(40)).min(1).max(INQUIRY_LIMITS.maxChoices),
    givingRangeId: z.number().int().positive().nullable().default(null),
    message: z.string().min(1).max(INQUIRY_LIMITS.message),
    newsletter: z.boolean().default(false),
    consent: z.literal(true),
    sourcePage: z.string().min(1).max(500),
    projectId: z.number().int().positive().nullable().default(null),
    isExample: z.boolean().default(false),
  })
  .strict();

/**
 * Record one inquiry from the public form (or a test or seed script).
 *
 * The caller has already applied the form's own rules (src/routes/site/inquiries.js);
 * this re-checks the shape, because the database's CHECKs are the last line, not the
 * first.
 *
 * @param {z.input<typeof intakeSchema>} input
 * @param {{ ipHash?: string|null, spamReason?: string|null, now?: Date }} [opts]
 *   spamReason: the key from services/spam.js when a form-level rule matched
 * @returns {Promise<{
 *   status: 'created'|'spam'|'ignored',
 *   inquiryId: number, recordId: number, contactId: number,
 *   newRecord: boolean, newContact: boolean,
 *   possibleDuplicateOf: number|null,
 *   suggestion: {recordId: number, recordName: string}|null,
 *   emails: {autoReply: string|null, notifications: string[]},
 * }>}
 */
export async function receiveInquiry(input, { ipHash = null, spamReason = null } = {}) {
  const data = intakeSchema.parse({ ...input, email: normalizeEmail(input.email) });
  const organization = data.organization || (data.type === 'university' ? data.university : null) || null;

  const result = await db.transaction(async (trx) => {
    // One submission per address at a time: two tabs sending at once must not create
    // two contacts for one email, and the duplicate check below must see the first.
    await trx.raw('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`srca.crm.intake:${data.email}`]);

    let reason = spamReason;
    const repeats = await trx('inquiries as i')
      .join('crm_contacts as c', 'c.id', 'i.contact_id')
      // md5(message) is what ix_inquiries_message_md5 indexes; the plain comparison
      // rules out a hash collision.
      .whereRaw('md5(i.message) = md5(?)', [data.message])
      .andWhere('i.message', data.message)
      .andWhereRaw('i.submitted_at > now() - make_interval(mins => ?)', [SPAM_RULES.duplicateWindowMinutes])
      .orderBy('i.submitted_at', 'desc')
      .select('i.id', 'i.record_id', 'i.contact_id', 'c.email');
    const own = repeats.find((r) => r.email === data.email);
    if (own) {
      return { status: 'ignored', inquiryId: own.id, recordId: own.record_id, contactId: own.contact_id, newRecord: false, newContact: false, possibleDuplicateOf: null, suggestion: null };
    }
    if (!reason && repeats.length > 0) reason = 'repeated_message';
    const isSpam = Boolean(reason);

    const type = await trx('inquiry_types').where({ key: data.type }).first('id', 'label', 'default_owner_id');
    if (!type) throw new Error(`Inquiry type "${data.type}" is not in inquiry_types`);
    const pillarIds = await idsFor(trx, 'pillars', data.pillarKeys);
    const supportIds = await idsFor(trx, 'support_types', data.supportKeys);

    let contact = await trx('crm_contacts').where({ email: data.email }).forUpdate().first('id', 'record_id', 'phone', 'role_title', 'newsletter_opt_in');
    let record;
    let newRecord = false;
    let newContact = false;
    // The first genuine inquiry on a record that only suspected spam has used so far.
    let claimed = false;
    // Whether this inquiry gave the record the kind's default owner (the timeline says so).
    let assignedDefaultOwner = false;

    // A person writing as a donor or volunteer is an individual even if they name an
    // employer; anyone else writes on behalf of their organization, which names the
    // record so the CRM list reads "Pacific Water Trust", not the person who wrote.
    const isOrganization = !PERSONAL_TYPES.includes(data.type) && Boolean(organization);
    const recordFields = {
      display_name: isOrganization ? organization : data.name,
      record_kind: isOrganization ? 'organization' : 'individual',
      relationship_type: data.type,
      country_code: data.countryCode,
      region: data.region,
    };

    if (contact) {
      record = await trx('crm_records').where({ id: contact.record_id }).forUpdate().first('id', 'owner_id', 'display_name');
      claimed = !isSpam && (await isSpamOnlyRecord(trx, record.id));
      if (claimed) {
        // Everything on this record and contact came from a submission we think was
        // spam, often a bot using a real person's address. Filling gaps would leave the
        // real person filed under the bot's name and kind with no owner, so their
        // answers replace it, as for a new record. An owner staff chose is kept.
        assignedDefaultOwner = !record.owner_id && Boolean(type.default_owner_id);
        [record] = await trx('crm_records')
          .where({ id: record.id })
          .update({
            ...recordFields,
            status: 'new',
            owner_id: record.owner_id ?? type.default_owner_id,
            last_activity_at: trx.fn.now(),
            updated_at: trx.fn.now(),
          })
          .returning(['id', 'owner_id', 'display_name']);
      }
      if (!isSpam) {
        // A contact taken over from spam gets the real person's details. Otherwise fill
        // gaps only: staff may have corrected the name or details by hand, and a form
        // must not overwrite that. Unticking the newsletter box on a later inquiry is
        // not an unsubscribe request, so an opt-in is never removed here.
        const patch = claimed ? { name: data.name, phone: data.phone, role_title: data.role } : {};
        if (!claimed && !contact.phone && data.phone) patch.phone = data.phone;
        if (!claimed && !contact.role_title && data.role) patch.role_title = data.role;
        if (data.newsletter && !contact.newsletter_opt_in) Object.assign(patch, { newsletter_opt_in: true, newsletter_opt_in_at: trx.fn.now() });
        if (Object.keys(patch).length) await trx('crm_contacts').where({ id: contact.id }).update({ ...patch, updated_at: trx.fn.now() });
        if (!claimed) await trx('crm_records').where({ id: record.id }).update({ last_activity_at: trx.fn.now(), updated_at: trx.fn.now() });
      }
    } else {
      assignedDefaultOwner = !isSpam && Boolean(type.default_owner_id);
      [record] = await trx('crm_records')
        .insert({
          ...recordFields,
          status: 'new',
          // Spam gets no owner: it would land in someone's "my records" list.
          owner_id: isSpam ? null : type.default_owner_id,
          is_example: data.isExample,
        })
        .returning(['id', 'owner_id', 'display_name']);
      [contact] = await trx('crm_contacts')
        .insert({
          record_id: record.id,
          name: data.name,
          email: data.email,
          phone: data.phone,
          role_title: data.role,
          is_primary: true,
          // Never subscribe anyone on the strength of a submission we think is spam.
          newsletter_opt_in: data.newsletter && !isSpam,
          newsletter_opt_in_at: data.newsletter && !isSpam ? trx.fn.now() : null,
        })
        .returning(['id', 'record_id']);
      newRecord = true;
      newContact = true;
    }

    // §9.4: the same organization under a different email is a suggestion for staff,
    // never an automatic merge (a common name, or a former employee, would merge the
    // wrong people). Only a contact new to staff (brand new, or just taken over from
    // spam) can be "another contact" on a record.
    let suggestion = null;
    let possibleDuplicateOf = null;
    if ((newContact || claimed) && !isSpam && organization) {
      const match = await trx('crm_records')
        .whereNot('id', record.id)
        .andWhere('record_kind', 'organization')
        .andWhereRaw('lower(btrim(display_name)) = lower(btrim(?))', [organization])
        .orderBy('last_activity_at', 'desc')
        .first('id', 'display_name');
      if (match) {
        suggestion = { recordId: match.id, recordName: match.display_name };
        const latest = await trx('inquiries')
          .where({ record_id: match.id })
          .orderBy([{ column: 'is_spam', order: 'asc' }, { column: 'submitted_at', order: 'desc' }])
          .first('id');
        possibleDuplicateOf = latest?.id ?? null;
      }
    }

    const [inquiry] = await trx('inquiries')
      .insert({
        record_id: record.id,
        contact_id: contact.id,
        inquiry_type_id: type.id,
        project_id: data.projectId,
        organization_and_role: joinOrganizationAndRole(organization, data.role),
        university_program: data.type === 'university' ? joinOrganizationAndRole(data.university, data.program) : null,
        giving_range_id: INQUIRY_FIELD_RULES.giving_range.showFor.includes(data.type) ? data.givingRangeId : null,
        country_code: data.countryCode,
        region: data.region,
        message: data.message,
        consent_to_contact: true,
        newsletter_opt_in: data.newsletter,
        source_page: data.sourcePage,
        is_spam: isSpam,
        spam_reason: isSpam ? spamReasonText(reason) : null,
        ip_hash: ipHash,
        possible_duplicate_of: possibleDuplicateOf,
        is_example: data.isExample,
      })
      .returning(['id']);
    if (pillarIds.length) await trx('inquiry_pillars').insert(pillarIds.map((id) => ({ inquiry_id: inquiry.id, pillar_id: id })));
    if (supportIds.length) await trx('inquiry_support_types').insert(supportIds.map((id) => ({ inquiry_id: inquiry.id, support_type_id: id })));

    if (suggestion && !possibleDuplicateOf) {
      // The matching record was added by hand and has no inquiry to point at, so the
      // suggestion goes on the new record's timeline instead.
      await trx('crm_notes').insert({
        record_id: record.id,
        inquiry_id: inquiry.id,
        kind: 'system',
        body: `Possible match: "${suggestion.recordName}" already has a record. Add ${data.name} as another contact on it?`,
      });
    }
    if (claimed) {
      await trx('crm_notes').insert({
        record_id: record.id,
        inquiry_id: inquiry.id,
        kind: 'system',
        body: `This record was first made by a message that looks like spam. ${data.name} has now written from the same email address, so the record shows their details instead.`,
      });
    }
    if (assignedDefaultOwner) {
      const owner = await trx('users').where({ id: record.owner_id }).first('display_name', 'email');
      await trx('crm_notes').insert({
        record_id: record.id,
        inquiry_id: inquiry.id,
        kind: 'assignment',
        body: `Assigned to ${owner?.display_name || owner?.email || 'the default owner'}, who looks after ${type.label} inquiries.`,
      });
    }

    return {
      status: isSpam ? 'spam' : 'created',
      inquiryId: inquiry.id,
      recordId: record.id,
      contactId: contact.id,
      newRecord,
      newContact,
      possibleDuplicateOf,
      suggestion,
      ownerId: record.owner_id ?? type.default_owner_id ?? null,
      typeLabel: type.label,
    };
  });

  const { ownerId, typeLabel, ...out } = result;
  out.emails = { autoReply: null, notifications: [] };
  if (result.status !== 'created') return out;
  out.emails = await sendInquiryEmails({ inquiryId: result.inquiryId, recordId: result.recordId, name: data.name, email: data.email, ownerId, typeLabel });
  return out;
}

/** Ids for a list of reference keys; every key must exist (the form offered them). */
async function idsFor(trx, table, keys) {
  const unique = [...new Set(keys)];
  const rows = await trx(table).whereIn('key', unique).select('id');
  if (rows.length !== unique.length) throw new Error(`Unknown ${table} key in an inquiry`);
  return rows.map((r) => r.id);
}

/**
 * Whether a record exists only because of suspected spam, so a genuine inquiry may
 * take it over. It must have been made by its own first inquiry (record and inquiry are
 * inserted in one transaction, so created_at equals that submitted_at), and every
 * inquiry on it must still be flagged. A record staff added by hand is older than any
 * inquiry on it, and one with an inquiry staff marked "not spam" belongs to a real
 * person: neither is overwritten.
 */
async function isSpamOnlyRecord(trx, recordId) {
  const row = await trx('crm_records as r')
    .where('r.id', recordId)
    .whereRaw('r.created_at = (select min(i.submitted_at) from inquiries as i where i.record_id = r.id)')
    .whereNotExists(trx('inquiries as g').whereRaw('g.record_id = r.id').andWhere('g.is_spam', false).select(trx.raw('1')))
    .first('r.id');
  return Boolean(row);
}

/**
 * Who hears about a new inquiry: the record's owner (or the inquiry type's default
 * owner), else the Settings notification address, else every active admin (§9.4,
 * §9.13). A disabled owner is skipped rather than emailed into the void.
 * @param {number|null} ownerId
 * @returns {Promise<string[]>}
 */
export async function notificationRecipients(ownerId) {
  if (ownerId) {
    const owner = await db('users').where({ id: ownerId, status: 'active' }).first('email');
    if (owner) return [owner.email];
  }
  const configured = await getSetting('notification_email');
  if (configured) return [configured];
  const admins = await db('users as u')
    .join('user_roles as ur', 'ur.user_id', 'u.id')
    .join('roles as r', 'r.id', 'ur.role_id')
    .where({ 'r.key': 'admin', 'u.status': 'active' })
    .distinct('u.email')
    .orderBy('u.email');
  return admins.map((a) => a.email);
}

// The auto-reply goes to whatever address was typed and greets "Hello {name},", so the
// name box is the one piece of visitor text SRCA emails out. A script could fill it
// with a link or a phone number and a stranger's address, and SRCA's own signed email
// would deliver it (contact-form reflection; mail clients link bare domains too). The
// greeting therefore uses the name only when it reads like one: letters, marks,
// apostrophes, hyphens, dots and spaces, nothing shaped like a web address, and short.
// Anything else (a real "St.John" included) is greeted with the CMS's neutral word.
const NAME_LIKE = /^[\p{L}\p{M}][\p{L}\p{M}'’.\- ]*$/u;
const DOMAIN_LIKE = /[\p{L}\p{N}]\.\p{L}{2,}/u;
const GREETING_MAX_CHARS = 60;
const GREETING_MAX_WORDS = 6;
const GREETING_FALLBACK_KEY = 'forms.inquiry.reply_greeting_fallback';

/**
 * The name the auto-reply may greet the visitor with, or null when it should not be
 * repeated in an email.
 * @param {string|null|undefined} name
 * @returns {string|null}
 */
export function greetingName(name) {
  const n = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!n || n.length > GREETING_MAX_CHARS || n.split(' ').length > GREETING_MAX_WORDS) return null;
  return NAME_LIKE.test(n) && !DOMAIN_LIKE.test(n) ? n : null;
}

/**
 * The auto-reply (when Settings → Auto-reply is on) and the staff notification. Sent
 * after the inquiry is committed. sendEmail never throws for delivery problems and
 * logs every attempt in email_log, so a slow or failing SES costs the visitor a few
 * seconds at most and never their inquiry.
 *
 * Minimal data (§15): the visitor's email carries only their name, and only when it
 * reads like one (greetingName); staff get the kind of inquiry and a link to the staff
 * site, never the message or contact details.
 */
async function sendInquiryEmails({ inquiryId, recordId, name, email, ownerId, typeLabel }) {
  const related = { type: 'inquiry', id: inquiryId };
  const out = { autoReply: null, notifications: [] };
  try {
    const [autoReplyOn, recipients] = await Promise.all([getSetting('auto_reply_enabled'), notificationRecipients(ownerId)]);
    const link = `${config.publicBaseUrl}/admin/crm/${recordId}`;
    const greeting = greetingName(name) ?? helpersFor({ cmsContent: await loadContent() }).value(GREETING_FALLBACK_KEY);
    const [reply, ...notes] = await Promise.all([
      autoReplyOn ? sendEmail({ to: email, templateKey: 'inquiry_auto_reply', data: { name: greeting }, related }) : null,
      ...recipients.map((to) => sendEmail({ to, templateKey: 'inquiry_notification', data: { inquiry_type: typeLabel, link }, related })),
    ]);
    if (reply) {
      out.autoReply = reply.status;
      // 'logged' is a delivered email in log mode (local, tests): the reply exists
      // and staff can read it, so it counts as sent there too.
      if (reply.status !== 'failed') await db('inquiries').where({ id: inquiryId }).update({ auto_reply_sent_at: db.fn.now(), updated_at: db.fn.now() });
    }
    out.notifications = notes.map((n) => n.status);
  } catch (err) {
    // The inquiry is safely stored; a problem here (settings unreadable, the pool
    // busy) must not turn the visitor's "thank you" into an error page.
    logger.error({ err, inquiryId }, 'crm: could not send the inquiry emails');
  }
  return out;
}

/**
 * The §9.4 suggestion for an inquiry, for the CRM's record screen (phase 6): "Add
 * {name} as another contact on {record}?" while the contact is still on its own record.
 * @param {number} inquiryId
 * @returns {Promise<{contactId: number, contactName: string, recordId: number, recordName: string}|null>}
 */
export async function contactSuggestionFor(inquiryId) {
  const row = await db('inquiries as i')
    .join('crm_contacts as c', 'c.id', 'i.contact_id')
    .join('inquiries as d', 'd.id', 'i.possible_duplicate_of')
    .join('crm_records as r', 'r.id', 'd.record_id')
    .where('i.id', inquiryId)
    .andWhereRaw('i.record_id <> d.record_id')
    .first('c.id as contact_id', 'c.name as contact_name', 'r.id as record_id', 'r.display_name as record_name');
  return row ? { contactId: row.contact_id, contactName: row.contact_name, recordId: row.record_id, recordName: row.record_name } : null;
}
