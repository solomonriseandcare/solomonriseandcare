// The CRM (§9.4). Two halves in one file, so the intake and the staff screens share one
// meaning of "record", "contact", "spam" and "answered":
//   - the intake (phase 4): what happens when a visitor sends the shared inquiry form
//     (§6.3), just below;
//   - the staff half (phase 6), from "Staff half" down: the records list and its
//     filters, record detail, statuses, owners, the notes timeline, replies, contacts,
//     the spam filter, the partner listing, and the 5-business-day flag with admin
//     Home's response-time figures. CSV exports (routes/admin/crm-export.js) reuse
//     parseRecordFilters / applyRecordFilter / applyInquiryFilter, so an export always
//     matches the list on screen.
//
// Intake, in one transaction per submission:
//   1. An identical message from the same address within 10 minutes is ignored (a
//      double click, a reload that re-posts); from another address it is spam (§15).
//   2. The email (trimmed, lower-cased) finds the contact. A known email adds a new
//      inquiry to that contact's record; a new one creates a record (status New) and
//      its primary contact (§9.4 "match repeat submitters to one contact by email").
//   3. A new email whose organization name already has a record is not merged: staff
//      confirm "Add {name} as another contact on {record}?", so the inquiry points at
//      that record's latest inquiry through possible_duplicate_of (§9.4), or, when staff
//      added the record by hand and it has no inquiry yet, at the record itself through
//      possible_duplicate_record_id. Either way the record screen offers the same
//      Yes / No.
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
//
// The activity history (audit_log) never holds a person's details: it is append-only
// (§15), so anything written there would outlive a deletion the privacy policy
// promises. Audit entries about records, contacts and inquiries name the columns that
// changed and keep only the values AUDIT_VALUE_COLUMNS allows (auditableChange, also
// used by the Data screen, services/data.js).

import { z } from 'zod';
import config from '../config.js';
import db from '../db.js';
import logger from '../logger.js';
import { HttpError } from '../middleware/errors.js';
import { isCountryCode, isUsStateCode, US_COUNTRY_CODE } from '../data/countries.js';
import { normalizeEmail } from './users.js';
import { getSetting } from './settings.js';
import { EMAIL_TEMPLATES, sendEmail } from './email.js';
import { REPLY_STARTER_TEXTS, replyStarterKey } from '../content/pages/emails.js';
import { helpersFor, loadContent } from './cms.js';
import { REGISTRY_BY_KEY } from '../content/registry.js';
import { SPAM_REASONS, SPAM_RULES, spamReasonText } from './spam.js';
import { audit } from './audit.js';
import { auditRequest } from './versions.js';
import { getBusinessCalendar, responseOverdueCutoff, startOfDayIn } from './holidays.js';
import { isBoardFile } from './media.js';

// ---------------------------------------------------------------------------------
// Which fields each kind of inquiry asks for (§5.2, §6.3)

/** The seeded inquiry type keys (§5.2), in the order the form lists them. */
export const INQUIRY_TYPE_KEYS = Object.freeze(['donor', 'funder', 'business', 'university', 'nonprofit', 'volunteer_mentor', 'other']);

/**
 * The kinds a visitor can choose on the public form: all but "Other", so everyone
 * picks the kind that describes them (team request, 2026-12-01). "Other" stays a CRM
 * relationship type for records staff add by hand and for older inquiries.
 */
export const FORM_TYPE_KEYS = Object.freeze(INQUIRY_TYPE_KEYS.filter((t) => t !== 'other'));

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

// A project the public may see: published, and an example only while example data is
// shown (§2.3).
const publicProjects = () =>
  db('projects as p')
    .join('focus_areas as fa', 'fa.id', 'p.focus_area_id')
    .join('pillars as pl', 'pl.id', 'fa.pillar_id')
    .where('p.is_published', true)
    .andWhereRaw('(srca_show_example_data() or not p.is_example)');
const toPublicProject = (r) => ({ id: r.id, slug: r.slug, name: r.name, isExample: r.is_example, pillarKey: r.pillar_key });
const PUBLIC_PROJECT_COLUMNS = ['p.id', 'p.slug', 'p.name', 'p.is_example', 'pl.key as pillar_key'];

/**
 * A project a visitor may name on the form (the form's project list, "Help with this
 * project" → /contact?project=<slug>, or Donate's "Sponsor a project", §6.3). Anything
 * that isn't a public project is treated as no project at all.
 * @param {string|null|undefined} slug
 * @returns {Promise<{id: number, slug: string, name: string, isExample: boolean, pillarKey: string}|null>}
 */
export async function findPublicProject(slug) {
  if (typeof slug !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 80) return null;
  const row = await publicProjects().where('p.slug', slug).first(PUBLIC_PROJECT_COLUMNS);
  return row ? toPublicProject(row) : null;
}

/**
 * Every project a visitor may name on the form, by name: the choices in its "Which
 * project is this about?" list (team request, 2026-12-01).
 * @returns {Promise<Array<{id: number, slug: string, name: string, isExample: boolean, pillarKey: string}>>}
 */
export async function listPublicProjects() {
  const rows = await publicProjects().orderByRaw('lower(p.name), p.id').select(PUBLIC_PROJECT_COLUMNS);
  return rows.map(toPublicProject);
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
    // The standard form requires at least one of each (src/routes/site/inquiries.js).
    // Donate's step form asks for neither: the project the donor picks gives the area,
    // and "Ways to give" says how they want to help.
    pillarKeys: z.array(z.string().max(40)).max(INQUIRY_LIMITS.maxChoices).default([]),
    supportKeys: z.array(z.string().max(40)).max(INQUIRY_LIMITS.maxChoices).default([]),
    givingRangeId: z.number().int().positive().nullable().default(null),
    waysToGive: z.array(z.string().trim().min(1).max(80)).max(INQUIRY_LIMITS.maxChoices).default([]),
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
 *   possibleDuplicateOf: number|null, possibleDuplicateRecordId: number|null,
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
      return { status: 'ignored', inquiryId: own.id, recordId: own.record_id, contactId: own.contact_id, newRecord: false, newContact: false, possibleDuplicateOf: null, possibleDuplicateRecordId: null, suggestion: null };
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
    let possibleDuplicateRecordId = null;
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
        // A record staff added by hand has no inquiry to point at: point at the record.
        if (!latest) possibleDuplicateRecordId = match.id;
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
        ways_to_give: data.waysToGive.length ? data.waysToGive.join('; ').slice(0, 500) : null,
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
        possible_duplicate_record_id: possibleDuplicateRecordId,
        is_example: data.isExample,
      })
      .returning(['id']);
    if (pillarIds.length) await trx('inquiry_pillars').insert(pillarIds.map((id) => ({ inquiry_id: inquiry.id, pillar_id: id })));
    if (supportIds.length) await trx('inquiry_support_types').insert(supportIds.map((id) => ({ inquiry_id: inquiry.id, support_type_id: id })));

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
      possibleDuplicateRecordId,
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

// Was the record `r` made by its own first inquiry? Record and inquiry are inserted in
// one transaction, so created_at equals that submitted_at; a record staff added by hand
// is older than any inquiry on it, and one with no inquiry yields null. One definition
// for the intake's takeover (isSpamOnlyRecord) and the records list (applyRecordFilter),
// so "exists only because of spam" means the same in both.
const MADE_BY_ITS_FIRST_INQUIRY = 'r.created_at = (select min(fi.submitted_at) from inquiries as fi where fi.record_id = r.id)';

/**
 * Whether a record exists only because of suspected spam, so a genuine inquiry may
 * take it over: made by its own first inquiry, and every inquiry on it still flagged.
 * A record staff added by hand, and one with an inquiry staff marked "not spam", belong
 * to a real person: neither is overwritten.
 */
async function isSpamOnlyRecord(trx, recordId) {
  const row = await trx('crm_records as r')
    .where('r.id', recordId)
    .whereRaw(MADE_BY_ITS_FIRST_INQUIRY)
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
// Short and plain (harden note F5): room for a full name, not for a sentence.
const GREETING_MAX_CHARS = 40;
const GREETING_MAX_WORDS = 4;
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
      if (reply.status === 'sent' || reply.status === 'logged') await db('inquiries').where({ id: inquiryId }).update({ auto_reply_sent_at: db.fn.now(), updated_at: db.fn.now() });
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
 * Joins `recordAlias`: the record an inquiry's §9.4 suggestion points at, through its
 * latest inquiry (possible_duplicate_of) or, for a record added by hand, directly
 * (possible_duplicate_record_id). The schema allows at most one of the two, so the
 * coalesce never has to choose. Inquiries without a suggestion drop out (inner join).
 */
function joinSuggestedRecord(inquiryAlias, recordAlias) {
  const via = `${recordAlias}_via`;
  return (qb) =>
    qb
      .leftJoin(`inquiries as ${via}`, `${via}.id`, `${inquiryAlias}.possible_duplicate_of`)
      .join(`crm_records as ${recordAlias}`, (on) =>
        on.on(`${recordAlias}.id`, '=', db.raw(`coalesce(??, ??)`, [`${via}.record_id`, `${inquiryAlias}.possible_duplicate_record_id`])),
      );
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
    .modify(joinSuggestedRecord('i', 'r'))
    .where('i.id', inquiryId)
    .andWhereRaw('i.record_id <> r.id')
    .first('c.id as contact_id', 'c.name as contact_name', 'r.id as record_id', 'r.display_name as record_name');
  return row ? { contactId: row.contact_id, contactName: row.contact_name, recordId: row.record_id, recordName: row.record_name } : null;
}

// =================================================================================
// Staff half (phase 6): Admin → CRM, with the Replies panel that was admin Home's
// =================================================================================
//
// Routes check the role (crm.view to read, crm.edit to change, §4); these functions
// check the data: the contact, inquiry or note belongs to the record in the address,
// a status move is one §9.4 allows, an owner is someone who can work in the CRM.
//
// Every change a person may need to trace later leaves a timeline note (crm_notes,
// shown on the record with its author and time) and bumps the record's last activity.
// Changes that alter what the public sees, remove something or send something out
// also write an audit row (§15). Adding a note or logging a call writes only the note:
// the note *is* the record of it.
//
// "Overdue" (the 5-business-day flag, §9.4) has one definition, services/holidays.js
// responseOverdueCutoff(): an unanswered, non-spam inquiry is overdue exactly when it
// was submitted before the cut-off instant. The CRM list, the record page, its Replies
// panel and the 08:00 digest all use it, so they always flag the same inquiries.
//
// Example data (§2.3) follows one staff-side rule: figures that ask for attention
// (the Replies panel's counts and key metric, the digest) leave example inquiries out
// while show_example_data is off; the list, the record page and the exports keep
// showing them, labelled "Example", so staff can still find and tidy them, and the
// Replies panel says how many the list shows beyond its counts.

/** Statuses in their order (§5.2) and the words staff see (§9.4). */
export const RECORD_STATUSES = Object.freeze(['new', 'contacted', 'in_conversation', 'partner_donor', 'closed']);
export const STATUS_LABELS = Object.freeze({
  new: 'New',
  contacted: 'Contacted',
  in_conversation: 'In conversation',
  partner_donor: 'Partner/Donor',
  closed: 'Closed',
});

/**
 * Where a record may move from a status (§9.4): one step along New → Contacted → In
 * conversation → Partner/Donor → Closed, or to Closed from any status. A closed record
 * can be reopened, as New: people write again months later, and their record (with
 * its history) is where that conversation belongs. Reopening starts the sequence over
 * rather than jumping back, so every record still walks the §9.4 order.
 * @param {string} status
 * @returns {string[]}
 */
export function nextStatuses(status) {
  if (status === 'closed') return ['new'];
  const i = RECORD_STATUSES.indexOf(status);
  if (i < 0) return [];
  const next = RECORD_STATUSES[i + 1];
  return next === 'closed' ? ['closed'] : [next, 'closed'];
}

export const RECORD_KIND_LABELS = Object.freeze({ individual: 'Person', organization: 'Organization' });

export const NOTE_KIND_LABELS = Object.freeze({
  note: 'Note',
  email_out: 'Email sent',
  call_or_meeting: 'Call or meeting',
  status_change: 'Status changed',
  assignment: 'Owner changed',
  system: 'Automatic note',
});

// Staff may correct what they typed. Emails sent, status and owner changes and the
// system's own notes are history: changing them would rewrite what happened.
const EDITABLE_NOTE_KINDS = Object.freeze(['note', 'call_or_meeting']);

/** §9.4 "Pages hold 50 rows." */
export const CRM_PAGE_SIZE = 50;
// The timeline shows the most recent notes; a record with years of history still opens fast.
const TIMELINE_LIMIT = 200;
const MESSAGE_MAX = 4000;
const NOT_FOUND = 'That record was not found. It may have been joined with another record.';

// ---------------------------------------------------------------------------------
// Small helpers

// Form fields arrive as strings (urlencoded); a missing box is ''.
const formText = (max) =>
  z.preprocess((v) => (v === undefined || v === null ? '' : typeof v === 'string' ? v.trim() : v), z.string().max(max, `Keep this under ${max} characters.`));
const optionalText = (max) => formText(max).transform((v) => v || null);
const requiredText = (max, message) => formText(max).pipe(z.string().min(1, message));
const ticked = z.preprocess((v) => v === true || v === '1' || v === 'on' || v === 'true' || v === 'yes', z.boolean());
const positiveId = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** A numeric id from an address, or a 404 with a plain message. */
function idOf(value, message = NOT_FOUND) {
  const parsed = positiveId.safeParse(value);
  if (!parsed.success) throw new HttpError(404, 'not_found', message);
  return parsed.data;
}

const actorOf = ({ req, user } = {}) => user ?? req?.user ?? null;
const nameOf = (person) => person?.displayName?.trim() || person?.display_name?.trim() || person?.email || 'Someone';

/** 'YYYY-MM-DD' plus n calendar days (UTC day numbers: no daylight-saving surprises). */
function shiftDay(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const DAY_TEXT = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
/** "Dec 1, 2026" for a 'YYYY-MM-DD' day, for timeline notes. */
const dayText = (iso) => DAY_TEXT.format(new Date(`${iso}T00:00:00Z`));

// ILIKE wildcards typed into the search box are matched literally.
const likeTerm = (text) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/**
 * The stored spam_reason as staff should read it (§2.9 plain language). The intake
 * stores "<rule key>: <sentence>" (spam.js spamReasonText) so the reason stays
 * filterable; staff see only the sentence. Staff's own "Marked as spam by …" and
 * anything unrecognized are shown as stored.
 * @param {string|null} stored
 * @returns {string|null}
 */
export function spamReasonForStaff(stored) {
  const m = typeof stored === 'string' ? /^([a-z_]+): (.+)$/s.exec(stored) : null;
  return m && Object.hasOwn(SPAM_REASONS, m[1]) ? m[2] : stored;
}

/**
 * The business-day clock for one request: the overdue cut-off (services/holidays.js)
 * and the calendar it came from. `now` is for tests and the digest; screens pass nothing.
 * @param {Date} [now]
 */
export async function crmClock(now = new Date()) {
  const cut = await responseOverdueCutoff({ now });
  return { now, days: cut.days, submittedBefore: cut.submittedBefore, calendar: cut.calendar, today: cut.calendar.today(now) };
}

async function lockRecord(trx, id) {
  const row = await trx('crm_records').where({ id }).forUpdate().first();
  if (!row) throw new HttpError(404, 'not_found', NOT_FOUND);
  return row;
}

/** One timeline entry; every entry also counts as activity on the record (§5.2 last_activity_at). */
async function addTimelineNote(trx, { recordId, inquiryId = null, authorId = null, kind, body }) {
  const [note] = await trx('crm_notes')
    .insert({ record_id: recordId, inquiry_id: inquiryId, author_id: authorId, kind, body: String(body).slice(0, 10000) })
    .returning(['id']);
  await trx('crm_records').where({ id: recordId }).update({ last_activity_at: trx.fn.now() });
  return note.id;
}

/** A unique-violation on crm_contacts.email, raced past the friendly check below. */
const isEmailClash = (err) => err?.code === '23505' && /email/.test(err?.constraint ?? '');

async function assertEmailFree(conn, email, { exceptContactId = null, field = 'email' } = {}) {
  if (!email) return;
  const q = conn('crm_contacts as c').join('crm_records as r', 'r.id', 'c.record_id').where('c.email', email);
  if (exceptContactId) q.whereNot('c.id', exceptContactId);
  const taken = await q.first('c.name', 'r.id as record_id', 'r.display_name');
  if (taken) {
    throw new HttpError(
      409,
      'email_taken',
      `This email address already belongs to ${taken.name} on the record “${taken.display_name}”. Each email address can belong to one contact only, so repeat messages reach the same record.`,
      { field, recordId: taken.record_id },
    );
  }
}

// ---------------------------------------------------------------------------------
// The records list and its filters (§9.4)

const blank = (v) => (v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
// A list filter that doesn't parse (an old bookmark, a stale cookie) is dropped, never
// refused: the list still opens, and the summary above it says what was applied.
const lenient = (schema) => z.preprocess(blank, schema.optional()).catch(undefined);
const flag = z.preprocess((v) => ['1', 'true', 'on', 'yes'].includes(String(v ?? '').toLowerCase()), z.boolean()).catch(false);

const filterSchema = z.object({
  q: lenient(z.string().trim().max(100)),
  type: lenient(z.enum(INQUIRY_TYPE_KEYS)),
  status: lenient(z.enum(RECORD_STATUSES)),
  pillar: lenient(z.string().regex(/^[a-z0-9_]{1,40}$/)),
  owner: lenient(z.union([z.enum(['me', 'none']), z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)])),
  // §9.4 "awaiting response only": an inquiry past the response limit.
  awaiting: flag,
  // Not answered yet, overdue or not: what the Replies panel's "Not answered yet" counts.
  waiting: flag,
  // The Spam filter (§15).
  spam: flag,
  from: lenient(z.iso.date()),
  to: lenient(z.iso.date()),
});

/** Every key the records list reads from its address (and remembers in srca_admin_prefs). */
export const RECORD_FILTER_KEYS = Object.freeze(Object.keys(filterSchema.shape));

/**
 * The CRM list's filter from a query string or a remembered one. Unknown keys and
 * values that don't parse are dropped. `owner=me` stays "me" so a remembered filter
 * follows whoever is signed in; applyRecordFilter resolves it with its `user`.
 * @param {Record<string, unknown>} [input]
 * @returns {{q?: string, type?: string, status?: string, pillar?: string, owner?: number|'me'|'none',
 *   awaiting: boolean, waiting: boolean, spam: boolean, from?: string, to?: string}}
 */
export function parseRecordFilters(input) {
  const source = input && typeof input === 'object' ? input : {};
  const raw = filterSchema.parse(Object.fromEntries(RECORD_FILTER_KEYS.map((k) => [k, Array.isArray(source[k]) ? source[k][0] : source[k]])));
  const f = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined));
  if (f.from && f.to && f.from > f.to) [f.from, f.to] = [f.to, f.from];
  return f;
}

/** The filter as a query string in a fixed order ('' when nothing is set), for links. */
export function recordFilterParams(filters) {
  const f = parseRecordFilters(filters);
  const params = new URLSearchParams();
  for (const key of ['q', 'type', 'status', 'pillar', 'owner', 'from', 'to']) if (f[key] !== undefined) params.set(key, String(f[key]));
  for (const key of ['awaiting', 'waiting', 'spam']) if (f[key]) params.set(key, '1');
  return params.toString();
}

/** Does the filter ask for something only an inquiry can have? */
const asksAboutInquiries = (f) => Boolean(f.spam || f.pillar || f.awaiting || f.waiting);

/**
 * Limit a query to the inquiries (alias `i` unless given) the filter is about: suspected
 * spam or not, area of work, waiting for a reply, waiting too long, received in the date
 * range. A record matches when ONE of its inquiries meets all of them, so "education,
 * waiting too long" never matches a record whose education inquiry was answered and
 * whose other one is late.
 * @param {import('knex').Knex.QueryBuilder} qb
 * @param {ReturnType<typeof parseRecordFilters>} f
 * @param {{submittedBefore: Date, calendar: {tz: string}}} clock from crmClock()
 * @param {string} [alias]
 */
export function applyInquiryFilter(qb, f, clock, alias = 'i') {
  qb.where(`${alias}.is_spam`, Boolean(f.spam));
  if (f.pillar) {
    qb.whereExists(
      db('inquiry_pillars as fip')
        .join('pillars as fp', 'fp.id', 'fip.pillar_id')
        .whereRaw('fip.inquiry_id = ??', [`${alias}.id`])
        .where('fp.key', f.pillar)
        .select(db.raw('1')),
    );
  }
  if (f.waiting || f.awaiting) qb.whereNull(`${alias}.first_staff_response_at`);
  if (f.awaiting) qb.where(`${alias}.submitted_at`, '<', clock.submittedBefore);
  if (f.from) qb.where(`${alias}.submitted_at`, '>=', startOfDayIn(clock.calendar.tz, f.from));
  if (f.to) qb.where(`${alias}.submitted_at`, '<', startOfDayIn(clock.calendar.tz, shiftDay(f.to, 1)));
  return qb;
}

/**
 * Limit a query on `crm_records as r` to the records the CRM list shows for a filter.
 * For the list, its count and the three CSV exports, so a download holds exactly the
 * rows on screen (§9.4 "each using the current filter").
 * - A record is listed when one of its genuine (not spam) inquiries meets the filter.
 * - A record with no genuine inquiry is listed when the filter asks nothing only an
 *   inquiry can have, and its date range is then the day it was added. That is a
 *   record added by hand (§9.4 "Add record"), even after its contact's later message
 *   was caught as spam: the partner, their status and notes must not vanish from the
 *   list. Only a record its own spam made (the intake's isSpamOnlyRecord rule) is left
 *   out; it is in the Spam filter, never deleted (§15).
 * @param {import('knex').Knex.QueryBuilder} qb
 * @param {ReturnType<typeof parseRecordFilters>} f
 * @param {object} clock from crmClock()
 * @param {{user?: {id: number}|null}} [opts] for owner=me
 */
export function applyRecordFilter(qb, f, clock, { user = null } = {}) {
  if (f.type) qb.where('r.relationship_type', f.type);
  if (f.status) qb.where('r.status', f.status);
  if (f.owner === 'none') qb.whereNull('r.owner_id');
  else if (f.owner === 'me') qb.where('r.owner_id', user?.id ?? 0);
  else if (f.owner !== undefined) qb.where('r.owner_id', f.owner);
  if (f.q) {
    // §9.4: search across name, email, organization and message.
    const like = likeTerm(f.q);
    qb.where((w) =>
      w
        .whereRaw('r.display_name ilike ?', [like])
        .orWhereExists(
          db('crm_contacts as sc')
            .whereRaw('sc.record_id = r.id')
            .andWhere((c) => c.whereRaw('sc.name ilike ?', [like]).orWhereRaw('sc.email::text ilike ?', [like]))
            .select(db.raw('1')),
        )
        .orWhereExists(
          db('inquiries as si')
            .whereRaw('si.record_id = r.id')
            .andWhere((c) => c.whereRaw('si.organization_and_role ilike ?', [like]).orWhereRaw('si.message ilike ?', [like]))
            .select(db.raw('1')),
        ),
    );
  }
  qb.where((w) => {
    w.whereExists(applyInquiryFilter(db('inquiries as mi').whereRaw('mi.record_id = r.id').select(db.raw('1')), f, clock, 'mi'));
    if (!asksAboutInquiries(f)) {
      w.orWhere((hand) => {
        hand
          .whereNotExists(db('inquiries as ni').whereRaw('ni.record_id = r.id').andWhere('ni.is_spam', false).select(db.raw('1')))
          // null (no inquiry at all) counts as "not made by spam".
          .whereRaw(`not coalesce(${MADE_BY_ITS_FIRST_INQUIRY}, false)`);
        if (f.from) hand.where('r.created_at', '>=', startOfDayIn(clock.calendar.tz, f.from));
        if (f.to) hand.where('r.created_at', '<', startOfDayIn(clock.calendar.tz, shiftDay(f.to, 1)));
      });
    }
  });
  return qb;
}

/**
 * One page of the records list (§9.4): Name, Type, Status, Owner, Pillars of interest,
 * Last activity, and the "Awaiting response" badge when any inquiry is overdue.
 * @param {Record<string, unknown>} filters
 * @param {{page?: number|string, user?: {id: number}|null, now?: Date}} [opts]
 */
export async function listRecords(filters, { page = 1, user = null, now } = {}) {
  const f = parseRecordFilters(filters);
  if (f.spam) throw new Error('listRecords lists records; use listSpam for the Spam filter');
  const clock = await crmClock(now);
  const base = applyRecordFilter(db('crm_records as r'), f, clock, { user });
  const { n: total } = await base.clone().count({ n: '*' }).first();
  const pageCount = Math.max(1, Math.ceil(total / CRM_PAGE_SIZE));
  const current = Math.min(Math.max(1, Number.parseInt(page, 10) || 1), pageCount);
  const rows = await base
    .leftJoin('users as o', 'o.id', 'r.owner_id')
    .leftJoin('inquiry_types as t', 't.key', 'r.relationship_type')
    .orderBy([
      { column: 'r.last_activity_at', order: 'desc' },
      { column: 'r.id', order: 'desc' },
    ])
    .limit(CRM_PAGE_SIZE)
    .offset((current - 1) * CRM_PAGE_SIZE)
    .select(
      'r.id',
      'r.display_name',
      'r.record_kind',
      'r.relationship_type',
      'r.status',
      'r.last_activity_at',
      'r.show_as_partner',
      'r.is_example',
      'o.display_name as owner_name',
      'o.email as owner_email',
      't.label as type_label',
      db.raw('(select c.name from crm_contacts c where c.record_id = r.id order by c.is_primary desc, c.id limit 1) as contact_name'),
      // §9.4 "Pillars of interest (from their inquiries)": spam says nothing about interest.
      db.raw(
        `array(select p.name from pillars p
               where exists (select 1 from inquiries pi join inquiry_pillars ip on ip.inquiry_id = pi.id
                             where pi.record_id = r.id and not pi.is_spam and ip.pillar_id = p.id)
               order by p.sort_order, p.id) as pillars`,
      ),
      db.raw('(select count(*) from inquiries wi where wi.record_id = r.id and not wi.is_spam and wi.first_staff_response_at is null)::int as waiting_count'),
      db.raw(
        '(select count(*) from inquiries oi where oi.record_id = r.id and not oi.is_spam and oi.first_staff_response_at is null and oi.submitted_at < ?)::int as overdue_count',
        [clock.submittedBefore],
      ),
    );
  return {
    filters: f,
    total,
    page: current,
    pageCount,
    days: clock.days,
    rows: rows.map((r) => ({
      id: r.id,
      name: r.display_name,
      kindLabel: RECORD_KIND_LABELS[r.record_kind] ?? r.record_kind,
      type: r.relationship_type,
      typeLabel: r.type_label ?? r.relationship_type,
      status: r.status,
      statusLabel: STATUS_LABELS[r.status] ?? r.status,
      ownerName: r.owner_name || r.owner_email || null,
      contactName: r.contact_name && r.contact_name !== r.display_name ? r.contact_name : null,
      pillars: r.pillars ?? [],
      lastActivityAt: r.last_activity_at,
      isPartner: r.show_as_partner,
      isExample: r.is_example,
      waitingCount: r.waiting_count,
      overdueCount: r.overdue_count,
    })),
  };
}

/**
 * The Spam filter (§15 "Suspected spam goes to the Spam filter. It's never deleted."):
 * one row per suspected-spam inquiry, newest first, with what staff need to judge it.
 * Takes the same filter as the records list, so the CSV exports offered under it match.
 * @param {Record<string, unknown>} filters
 * @param {{page?: number|string, user?: {id: number}|null, now?: Date}} [opts]
 */
export async function listSpam(filters, { page = 1, user = null, now } = {}) {
  const f = { ...parseRecordFilters(filters), spam: true };
  const clock = await crmClock(now);
  const base = applyInquiryFilter(db('inquiries as i').join('crm_records as r', 'r.id', 'i.record_id'), f, clock);
  applyRecordFilter(base, f, clock, { user });
  const { n: total } = await base.clone().count({ n: '*' }).first();
  const pageCount = Math.max(1, Math.ceil(total / CRM_PAGE_SIZE));
  const current = Math.min(Math.max(1, Number.parseInt(page, 10) || 1), pageCount);
  const rows = await base
    .join('crm_contacts as c', 'c.id', 'i.contact_id')
    .leftJoin('inquiry_types as t', 't.id', 'i.inquiry_type_id')
    .orderBy([
      { column: 'i.submitted_at', order: 'desc' },
      { column: 'i.id', order: 'desc' },
    ])
    .limit(CRM_PAGE_SIZE)
    .offset((current - 1) * CRM_PAGE_SIZE)
    .select('i.id', 'i.record_id', 'i.submitted_at', 'i.spam_reason', 'i.message', 'i.is_example', 'r.display_name as record_name', 'c.name as contact_name', 'c.email as contact_email', 't.label as type_label');
  return {
    filters: f,
    total,
    page: current,
    pageCount,
    rows: rows.map((r) => ({
      id: r.id,
      recordId: r.record_id,
      recordName: r.record_name,
      contactName: r.contact_name,
      contactEmail: r.contact_email,
      typeLabel: r.type_label,
      submittedAt: r.submitted_at,
      reason: spamReasonForStaff(r.spam_reason),
      excerpt: r.message.length > 240 ? `${r.message.slice(0, 240).trimEnd()}…` : r.message,
      isExample: r.is_example,
    })),
  };
}

/** How many inquiries are in the Spam filter (the tab's count). */
export async function countSpam() {
  const { n } = await db('inquiries').where('is_spam', true).count({ n: '*' }).first();
  return n;
}

/** People who can own a record: active admins and editors (§4 "CRM: edit … owners"). */
export async function assignableOwners() {
  const rows = await db('users as u')
    .where('u.status', 'active')
    .whereExists(
      db('user_roles as ur').join('roles as ro', 'ro.id', 'ur.role_id').whereRaw('ur.user_id = u.id').whereIn('ro.key', ['admin', 'editor']).select(db.raw('1')),
    )
    .orderByRaw('lower(coalesce(u.display_name, u.email::text)), u.id')
    .select('u.id', 'u.display_name', 'u.email');
  return rows.map((r) => ({ id: r.id, name: r.display_name || r.email }));
}

/**
 * Owners the list can filter by: everyone who can own a record, plus anyone who still
 * owns one after losing that role or leaving, so their records can be found and handed on.
 */
export async function ownerFilterChoices() {
  const rows = await db('users as u')
    .where((w) =>
      w
        .whereIn('u.id', db('crm_records').whereNotNull('owner_id').select('owner_id'))
        .orWhere((x) =>
          x
            .where('u.status', 'active')
            .whereExists(
              db('user_roles as ur').join('roles as ro', 'ro.id', 'ur.role_id').whereRaw('ur.user_id = u.id').whereIn('ro.key', ['admin', 'editor']).select(db.raw('1')),
            ),
        ),
    )
    .orderByRaw('lower(coalesce(u.display_name, u.email::text)), u.id')
    .select('u.id', 'u.display_name', 'u.email', 'u.status');
  return rows.map((r) => ({ id: r.id, name: r.display_name || r.email, active: r.status === 'active' }));
}

// ---------------------------------------------------------------------------------
// One record (§9.4 "Record detail")

/**
 * Everything the record screen shows: the record, its contacts, its inquiries with
 * their form answers, the "add as another contact" suggestions, and the timeline.
 * @param {number|string} id
 * @param {{now?: Date}} [opts]
 */
export async function getRecord(id, { now } = {}) {
  const rid = idOf(id);
  const clock = await crmClock(now);
  const r = await db('crm_records as r')
    .leftJoin('users as o', 'o.id', 'r.owner_id')
    .leftJoin('inquiry_types as t', 't.key', 'r.relationship_type')
    .leftJoin('media as m', 'm.id', 'r.public_logo_media_id')
    .where('r.id', rid)
    .first(
      'r.*',
      'o.display_name as owner_name',
      'o.email as owner_email',
      't.label as type_label',
      'm.alt_text as logo_alt',
      'm.width as logo_width',
      'm.height as logo_height',
      db.raw('exists (select 1 from v_media_public_usable u where u.media_id = r.public_logo_media_id) as logo_usable'),
    );
  if (!r) throw new HttpError(404, 'not_found', NOT_FOUND);

  const [contacts, inquiries, notes] = await Promise.all([
    db('crm_contacts as c')
      .where('c.record_id', rid)
      .orderBy([{ column: 'c.is_primary', order: 'desc' }, { column: 'c.id' }])
      .select(
        'c.*',
        db.raw('(select count(*) from inquiries i where i.contact_id = c.id)::int as inquiry_count'),
        db.raw('(select count(*) from applications a where a.contact_id = c.id)::int as application_count'),
      ),
    db('inquiries as i')
      .join('crm_contacts as c', 'c.id', 'i.contact_id')
      .leftJoin('inquiry_types as t', 't.id', 'i.inquiry_type_id')
      .leftJoin('giving_ranges as g', 'g.id', 'i.giving_range_id')
      .leftJoin('projects as p', 'p.id', 'i.project_id')
      .where('i.record_id', rid)
      .orderBy([
        { column: 'i.submitted_at', order: 'desc' },
        { column: 'i.id', order: 'desc' },
      ])
      .select('i.*', 'c.name as contact_name', 'c.email as contact_email', 't.label as type_label', 'g.label as giving_range_label', 'p.name as project_name', 'p.slug as project_slug'),
    db('crm_notes as n')
      .leftJoin('users as u', 'u.id', 'n.author_id')
      .where('n.record_id', rid)
      .orderBy([
        { column: 'n.created_at', order: 'desc' },
        { column: 'n.id', order: 'desc' },
      ])
      .limit(TIMELINE_LIMIT + 1)
      .select('n.*', 'u.display_name as author_name', 'u.email as author_email'),
  ]);

  const ids = inquiries.map((i) => i.id);
  const [pillarRows, supportRows, suggestionRows] = ids.length
    ? await Promise.all([
        db('inquiry_pillars as ip').join('pillars as p', 'p.id', 'ip.pillar_id').whereIn('ip.inquiry_id', ids).orderBy(['p.sort_order', 'p.id']).select('ip.inquiry_id', 'p.name'),
        db('inquiry_support_types as s').join('support_types as st', 'st.id', 's.support_type_id').whereIn('s.inquiry_id', ids).orderBy('st.id').select('s.inquiry_id', 'st.label as name'),
        // §9.4: the same organization under a different email is a suggestion staff confirm.
        db('inquiries as i')
          .join('crm_contacts as c', 'c.id', 'i.contact_id')
          .modify(joinSuggestedRecord('i', 't'))
          .where('i.record_id', rid)
          .andWhere('i.is_spam', false)
          .andWhereRaw('t.id <> i.record_id')
          .orderBy('i.id')
          .select('i.id as inquiry_id', 'c.id as contact_id', 'c.name as contact_name', 't.id as record_id', 't.display_name as record_name'),
      ])
    : [[], [], []];
  const grouped = (rows) => rows.reduce((m, row) => m.set(row.inquiry_id, [...(m.get(row.inquiry_id) ?? []), row.name]), new Map());
  const pillarsBy = grouped(pillarRows);
  const supportBy = grouped(supportRows);
  const cal = clock.calendar;

  const suggestions = [];
  const seen = new Set();
  for (const s of suggestionRows) {
    const key = `${s.contact_id}:${s.record_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    suggestions.push({ contactId: s.contact_id, contactName: s.contact_name, recordId: s.record_id, recordName: s.record_name });
  }

  const inquiryViews = inquiries.map((i) => {
    const waiting = !i.is_spam && !i.first_staff_response_at;
    return {
      id: i.id,
      submittedAt: i.submitted_at,
      submittedDay: cal.dayOf(i.submitted_at),
      typeLabel: i.type_label,
      contactId: i.contact_id,
      contactName: i.contact_name,
      contactEmail: i.contact_email,
      organizationAndRole: i.organization_and_role,
      universityProgram: i.university_program,
      givingRange: i.giving_range_label,
      waysToGive: i.ways_to_give,
      countryCode: i.country_code,
      region: i.region,
      pillars: pillarsBy.get(i.id) ?? [],
      supportTypes: supportBy.get(i.id) ?? [],
      message: i.message,
      newsletter: i.newsletter_opt_in,
      sourcePage: i.source_page,
      project: i.project_id ? { id: i.project_id, name: i.project_name, slug: i.project_slug } : null,
      autoReplySentAt: i.auto_reply_sent_at,
      firstResponseAt: i.first_staff_response_at,
      responseDays: i.first_staff_response_at ? cal.businessDaysBetween(i.submitted_at, i.first_staff_response_at) : null,
      isSpam: i.is_spam,
      spamReason: spamReasonForStaff(i.spam_reason),
      isExample: i.is_example,
      waiting,
      overdue: waiting && i.submitted_at < clock.submittedBefore,
      replyBy: waiting ? cal.responseDueDate(i.submitted_at, clock.days) : null,
    };
  });

  return {
    days: clock.days,
    today: clock.today,
    record: {
      id: r.id,
      name: r.display_name,
      kind: r.record_kind,
      kindLabel: RECORD_KIND_LABELS[r.record_kind] ?? r.record_kind,
      type: r.relationship_type,
      typeLabel: r.type_label ?? r.relationship_type,
      status: r.status,
      statusLabel: STATUS_LABELS[r.status] ?? r.status,
      nextStatuses: nextStatuses(r.status).map((key) => ({ key, label: STATUS_LABELS[key] })),
      ownerId: r.owner_id,
      ownerName: r.owner_id ? r.owner_name || r.owner_email : null,
      countryCode: r.country_code,
      region: r.region,
      createdAt: r.created_at,
      lastActivityAt: r.last_activity_at,
      isExample: r.is_example,
      partner: {
        show: r.show_as_partner,
        publicName: r.public_name,
        publicWebsite: r.public_website,
        logoMediaId: r.public_logo_media_id,
        logoUsable: Boolean(r.public_logo_media_id && r.logo_usable),
        logoAlt: r.logo_alt,
        logoWidth: r.logo_width,
        logoHeight: r.logo_height,
      },
      waitingCount: inquiryViews.filter((i) => i.waiting).length,
      overdueCount: inquiryViews.filter((i) => i.overdue).length,
    },
    contacts: contacts.map((c) => ({
      id: c.id,
      name: c.name,
      email: c.email,
      phone: c.phone,
      roleTitle: c.role_title,
      isPrimary: c.is_primary,
      newsletter: c.newsletter_opt_in,
      createdAt: c.created_at,
      inquiryCount: c.inquiry_count,
      applicationCount: c.application_count,
    })),
    inquiries: inquiryViews,
    suggestions,
    notes: notes.slice(0, TIMELINE_LIMIT).map((n) => ({
      id: n.id,
      kind: n.kind,
      kindLabel: NOTE_KIND_LABELS[n.kind] ?? n.kind,
      body: n.body,
      inquiryId: n.inquiry_id,
      authorName: n.author_id ? n.author_name || n.author_email : null,
      createdAt: n.created_at,
      editable: EDITABLE_NOTE_KINDS.includes(n.kind),
    })),
    notesTruncated: notes.length > TIMELINE_LIMIT,
  };
}

// ---------------------------------------------------------------------------------
// Adding and editing records

const kindSchema = z.enum(['individual', 'organization'], { error: 'Choose a person or an organization.' });
const typeSchema = z.enum(INQUIRY_TYPE_KEYS, { error: 'Choose what kind of contact this is.' });
const countrySchema = formText(2).pipe(z.string().refine(isCountryCode, 'Choose a country.'));
const emailSchema = optionalText(254).pipe(z.email('Enter an email address like name@example.org.').nullable());
const ownerSchema = z.preprocess((v) => (v === '' || v === undefined || v === null ? null : v), positiveId.nullable().catch(-1));

const RECORD_SHAPE = {
  displayName: requiredText(200, 'Enter the name of the person or organization.'),
  recordKind: kindSchema,
  relationshipType: typeSchema,
  countryCode: countrySchema,
  // The US state, as the inquiry form stores it (crm_records.region); other countries have none.
  region: optionalText(2),
};

/** §5.2: region is the US state code when the country is US, and nothing otherwise. */
function checkRegion(v, ctx) {
  if (v.countryCode === US_COUNTRY_CODE && v.region && !isUsStateCode(v.region)) {
    ctx.addIssue({ code: 'custom', path: ['region'], message: 'Choose a state from the list.' });
  }
}
// The form always shows the state list (it works without JavaScript), so a state left
// chosen before switching to another country is dropped rather than refused.
const dropForeignRegion = (v) => ({ ...v, region: v.countryCode === US_COUNTRY_CODE ? v.region : null });

const recordSchema = z.object(RECORD_SHAPE).superRefine(checkRegion).transform(dropForeignRegion);

const addRecordSchema = z
  .object({
    ...RECORD_SHAPE,
    ownerId: ownerSchema,
    contactName: optionalText(200),
    contactEmail: emailSchema,
    contactPhone: optionalText(40),
    contactRole: optionalText(120),
  })
  .superRefine((v, ctx) => {
    checkRegion(v, ctx);
    // The first contact is optional (a partner may be known only by name for now), but
    // a contact SRCA can't reach is no contact: name plus an email or phone.
    if (!(v.contactName || v.contactEmail || v.contactPhone || v.contactRole)) return;
    if (!v.contactName) ctx.addIssue({ code: 'custom', path: ['contactName'], message: 'Enter the contact’s name, or leave all the contact boxes empty.' });
    if (!v.contactEmail && !v.contactPhone) ctx.addIssue({ code: 'custom', path: ['contactEmail'], message: 'Enter an email address or a phone number.' });
  })
  .transform(dropForeignRegion);

/** The chosen owner ({id, name}), or null for nobody; refuses anyone who can't edit the CRM. */
async function checkOwner(ownerId) {
  if (ownerId === null) return null;
  const owner = (await assignableOwners()).find((o) => o.id === ownerId);
  if (!owner) throw new HttpError(422, 'owner_not_allowed', 'Choose someone who can work in the CRM (an admin or an editor).', { field: 'ownerId' });
  return owner;
}

/**
 * §9.4 "Add record (for partners who never used the form)".
 * @returns {Promise<number>} the new record's id
 */
export async function createRecord(input, opts = {}) {
  const actor = actorOf(opts);
  const v = addRecordSchema.parse(input ?? {});
  const owner = await checkOwner(v.ownerId);
  const ownerId = owner?.id ?? null;
  const email = v.contactEmail ? normalizeEmail(v.contactEmail) : null;
  try {
    return await db.transaction(async (trx) => {
      await assertEmailFree(trx, email, { field: 'contactEmail' });
      const [record] = await trx('crm_records')
        .insert({
          display_name: v.displayName,
          record_kind: v.recordKind,
          relationship_type: v.relationshipType,
          status: 'new',
          owner_id: ownerId,
          country_code: v.countryCode,
          region: v.region,
        })
        .returning(['id']);
      if (v.contactName) {
        await trx('crm_contacts').insert({ record_id: record.id, name: v.contactName, email, phone: v.contactPhone, role_title: v.contactRole, is_primary: true });
      }
      await addTimelineNote(trx, { recordId: record.id, authorId: actor?.id, kind: 'system', body: `Record added by ${nameOf(actor)}.` });
      if (owner) await addTimelineNote(trx, { recordId: record.id, authorId: actor?.id, kind: 'assignment', body: `Assigned to ${owner.name}.` });
      await audit(auditRequest(opts.req, actor), { action: 'crm.record_create', entityType: 'crm_record', entityId: record.id, after: { relationshipType: v.relationshipType, recordKind: v.recordKind, ownerId, withContact: Boolean(v.contactName) } }, trx);
      return record.id;
    });
  } catch (err) {
    if (isEmailClash(err)) return createRecord(input, opts); // the friendly check now finds it
    throw err;
  }
}

/** Name, person or organization, type, country and state. */
export async function updateRecordDetails(id, input, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  const v = recordSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    const before = await lockRecord(trx, rid);
    const next = { display_name: v.displayName, record_kind: v.recordKind, relationship_type: v.relationshipType, country_code: v.countryCode, region: v.region };
    const changed = Object.keys(next).filter((k) => (before[k] ?? null) !== next[k]);
    if (!changed.length) return { changed: false };
    await trx('crm_records').where({ id: rid }).update({ ...next });
    const what = { display_name: 'name', record_kind: 'person or organization', relationship_type: 'type', country_code: 'country', region: 'state' };
    await addTimelineNote(trx, { recordId: rid, authorId: actor?.id, kind: 'system', body: `${nameOf(actor)} changed the ${listing(changed.map((k) => what[k]))}.` });
    await audit(auditRequest(opts.req, actor), { action: 'crm.record_update', entityType: 'crm_record', entityId: rid, ...auditableChange('crm_records', pick(before, changed), pick(next, changed)) }, trx);
    return { changed: true };
  });
}

const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k] ?? null]));

// ---------------------------------------------------------------------------------
// Personal details and the activity history (docs/PRIVACY_POLICY.md, "Note for the
// build team: deletions and the activity history")

/**
 * The columns of the CRM's person tables whose values may be written into the activity
 * history: states, flags, kinds, references to other rows and times. Everything else
 * (a name, an email address, a phone number, a role, a country or state, a giving
 * range, the message, a public name or website, a timeline note's text) is recorded by
 * its column name only,
 * as crm.contact_update always did, so a later deletion leaves none of it behind. A
 * column added to these tables later is name-only until it is listed here.
 */
export const AUDIT_VALUE_COLUMNS = Object.freeze({
  crm_records: Object.freeze(['id', 'record_kind', 'relationship_type', 'status', 'owner_id', 'show_as_partner', 'public_logo_media_id', 'last_activity_at', 'is_example', 'created_at', 'updated_at']),
  crm_contacts: Object.freeze(['id', 'record_id', 'is_primary', 'newsletter_opt_in', 'newsletter_opt_in_at', 'created_at', 'updated_at']),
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
    'created_at',
    'updated_at',
  ]),
  // The timeline: what staff wrote, and the replies sent, are about the person (the
  // CRM's own crm.note_update never kept the text either).
  crm_notes: Object.freeze(['id', 'record_id', 'inquiry_id', 'author_id', 'kind', 'created_at', 'updated_at']),
  // A contact's emails and phones (Inquiries → Contacts): only which is the main one.
  crm_contact_emails: Object.freeze(['id', 'record_id', 'is_primary', 'created_at', 'updated_at']),
  crm_contact_phones: Object.freeze(['id', 'record_id', 'is_primary', 'created_at', 'updated_at']),
});

/**
 * An audit entry's before and after for a change to a row of `table`: the values of the
 * columns AUDIT_VALUE_COLUMNS allows, and in `after.changed` the name of every column
 * that changed (personal ones included, so the history still says what was edited).
 * Tables not listed come back as they are.
 * @param {string} table
 * @param {object|null} before the changed columns' old values (or the whole row)
 * @param {object|null} after the changed columns' new values
 * @returns {{before: object|null, after: object|null}}
 */
export function auditableChange(table, before, after) {
  const allowed = AUDIT_VALUE_COLUMNS[table];
  if (!allowed) return { before, after };
  const keep = (o) => (o ? Object.fromEntries(Object.entries(o).filter(([k]) => allowed.includes(k))) : o);
  const changed = Object.keys(after ?? before ?? {});
  return { before: keep(before), after: after ? { ...keep(after), changed } : null };
}

/**
 * A whole row of `table` as the activity history may keep it (a row added on the Data
 * screen): only the columns AUDIT_VALUE_COLUMNS allows. Tables not listed come back as
 * they are.
 * @param {string} table
 * @param {object|null} row
 */
export function auditableRow(table, row) {
  const allowed = AUDIT_VALUE_COLUMNS[table];
  if (!allowed || !row) return row;
  return Object.fromEntries(Object.entries(row).filter(([k]) => allowed.includes(k)));
}

/** "a, b and c" */
function listing(parts) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

const statusSchema = z.object({
  status: z.enum(RECORD_STATUSES, { error: 'Choose a status.' }),
  // The status the person was looking at, so two people changing it at once can't
  // silently skip a step.
  from: z.preprocess(blank, z.enum(RECORD_STATUSES).optional()).catch(undefined),
});

/**
 * Move a record to another status (§9.4), with a status_change note.
 * @returns {Promise<{changed: boolean, from?: string, to?: string}>}
 */
export async function changeStatus(id, input, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  const v = statusSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    const rec = await lockRecord(trx, rid);
    if (v.from && v.from !== rec.status) {
      throw new HttpError(409, 'stale_status', `Someone changed the status to ${STATUS_LABELS[rec.status]} while you were looking. Check it and choose again.`, { field: 'status' });
    }
    if (v.status === rec.status) return { changed: false };
    const allowed = nextStatuses(rec.status);
    if (!allowed.includes(v.status)) {
      throw new HttpError(
        422,
        'status_not_allowed',
        `A record that is ${STATUS_LABELS[rec.status]} can move to ${listing(allowed.map((s) => STATUS_LABELS[s]))} only. Statuses go New, Contacted, In conversation, Partner/Donor, Closed, and any record can be closed.`,
        { field: 'status' },
      );
    }
    await trx('crm_records').where({ id: rid }).update({ status: v.status });
    await addTimelineNote(trx, { recordId: rid, authorId: actor?.id, kind: 'status_change', body: `Status changed from ${STATUS_LABELS[rec.status]} to ${STATUS_LABELS[v.status]}.` });
    await audit(auditRequest(opts.req, actor), { action: 'crm.status_change', entityType: 'crm_record', entityId: rid, before: { status: rec.status }, after: { status: v.status } }, trx);
    return { changed: true, from: rec.status, to: v.status };
  });
}

/**
 * Give a record an owner (or none), with an assignment note (§9.4 "Owner: assign one").
 * @returns {Promise<{changed: boolean}>}
 */
export async function assignOwner(id, input, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  const { ownerId: raw } = z.object({ ownerId: ownerSchema }).parse(input ?? {});
  const ownerId = (await checkOwner(raw))?.id ?? null;
  return db.transaction(async (trx) => {
    const rec = await lockRecord(trx, rid);
    if ((rec.owner_id ?? null) === ownerId) return { changed: false };
    const people = await trx('users').whereIn('id', [rec.owner_id, ownerId].filter(Boolean)).select('id', 'display_name', 'email');
    const who = (uid) => nameOf(people.find((p) => p.id === uid));
    let body;
    if (!ownerId) body = `${nameOf(actor)} removed the owner (it was ${who(rec.owner_id)}).`;
    else if (!rec.owner_id) body = `Assigned to ${who(ownerId)} by ${nameOf(actor)}.`;
    else body = `Owner changed from ${who(rec.owner_id)} to ${who(ownerId)} by ${nameOf(actor)}.`;
    await trx('crm_records').where({ id: rid }).update({ owner_id: ownerId });
    await addTimelineNote(trx, { recordId: rid, authorId: actor?.id, kind: 'assignment', body });
    await audit(auditRequest(opts.req, actor), { action: 'crm.owner_change', entityType: 'crm_record', entityId: rid, before: { ownerId: rec.owner_id }, after: { ownerId } }, trx);
    return { changed: true };
  });
}

const isWebAddress = (v) => /^https?:\/\/[^\s]+$/i.test(v) && URL.canParse(v) && v.length <= 500;

const partnerSchema = z
  .object({
    showAsPartner: ticked,
    publicName: optionalText(200),
    publicWebsite: optionalText(500).pipe(z.string().refine(isWebAddress, 'Enter the full web address, starting with https://').nullable()),
    publicLogoMediaId: z.preprocess((v) => (v === '' || v === undefined || v === null ? null : v), z.uuid('Choose the logo again from Photos & files.').nullable()),
  })
  .superRefine((v, ctx) => {
    if (v.showAsPartner && !v.publicName) {
      ctx.addIssue({ code: 'custom', path: ['publicName'], message: 'Enter the name to show on the website, or untick “Show on the website as a partner”.' });
    }
  });

/**
 * §9.4 "Partner listing": what About → Current partners shows for this record, used
 * only with the partner's permission. It changes the public site, so it is audited.
 * @returns {Promise<{changed: boolean, nowShown: boolean}>}
 */
export async function updatePartnerListing(id, input, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  const v = partnerSchema.parse(input ?? {});
  if (v.publicLogoMediaId) {
    const logo = await db('media').where({ id: v.publicLogoMediaId }).whereNull('deleted_at').first('mime_type');
    // A University board photo is a private board record (§9.10) and never a logo, even
    // when its id is typed in by hand; it gets the same answer as a missing file.
    if (!logo || !logo.mime_type.startsWith('image/') || (await isBoardFile(db, v.publicLogoMediaId))) {
      throw new HttpError(422, 'logo_not_usable', 'That logo is no longer in Photos & files. Choose another picture.', { field: 'publicLogoMediaId' });
    }
  }
  return db.transaction(async (trx) => {
    const rec = await lockRecord(trx, rid);
    const before = { show_as_partner: rec.show_as_partner, public_name: rec.public_name, public_website: rec.public_website, public_logo_media_id: rec.public_logo_media_id };
    const after = { show_as_partner: v.showAsPartner, public_name: v.publicName, public_website: v.publicWebsite, public_logo_media_id: v.publicLogoMediaId };
    const changed = Object.keys(after).filter((k) => (before[k] ?? null) !== (after[k] ?? null));
    if (!changed.length) return { changed: false, nowShown: v.showAsPartner };
    await trx('crm_records').where({ id: rid }).update({ ...after });
    let body;
    if (v.showAsPartner && !rec.show_as_partner) body = `${nameOf(actor)} listed this record on the website as a partner, as “${v.publicName}”.`;
    else if (!v.showAsPartner && rec.show_as_partner) body = `${nameOf(actor)} took this record off the website’s partner list.`;
    else body = `${nameOf(actor)} changed the website partner listing.`;
    await addTimelineNote(trx, { recordId: rid, authorId: actor?.id, kind: 'system', body });
    // show_as_partner and the logo keep their values; the public name and website, which
    // can be a person's, are named only (auditableChange).
    await audit(auditRequest(opts.req, actor), { action: 'crm.partner_update', entityType: 'crm_record', entityId: rid, ...auditableChange('crm_records', pick(before, changed), pick(after, changed)) }, trx);
    return { changed: true, nowShown: v.showAsPartner };
  });
}

// ---------------------------------------------------------------------------------
// The timeline: notes, calls and meetings, replies (§9.4)

const noteSchema = z.object({ body: requiredText(MESSAGE_MAX, 'Write the note first.') });

// Which inquiries a call or reply answers: every unanswered one on the record (the
// default: talking to someone answers what they asked), one in particular, or none
// (a general catch-up). Only a staff response moves first_staff_response_at (§9.4).
const answersSchema = z.preprocess(
  (v) => (v === undefined || v === null || v === '' ? 'all' : v),
  z.union([z.enum(['all', 'none']), z.string().regex(/^\d{1,15}$/, 'Choose which inquiry this answers.').transform(Number)]),
);

/** Add a plain note to the timeline. @returns {Promise<number>} the note id */
export async function addNote(id, input, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  const v = noteSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    await lockRecord(trx, rid);
    return addTimelineNote(trx, { recordId: rid, authorId: actor?.id, kind: 'note', body: v.body });
  });
}

async function inquiriesAnswered(trx, recordId, answers) {
  if (answers === 'none') return { ids: [], noteInquiryId: null };
  if (answers === 'all') {
    const rows = await trx('inquiries').where({ record_id: recordId, is_spam: false }).whereNull('first_staff_response_at').orderBy('id').forUpdate().select('id');
    return { ids: rows.map((r) => r.id), noteInquiryId: rows.length === 1 ? rows[0].id : null };
  }
  const row = await trx('inquiries').where({ id: answers, record_id: recordId }).forUpdate().first('id', 'is_spam', 'first_staff_response_at');
  if (!row) throw new HttpError(422, 'inquiry_not_on_record', 'That inquiry is not on this record any more. Choose another.', { field: 'answers' });
  if (row.is_spam) throw new HttpError(422, 'inquiry_is_spam', 'That inquiry is marked as spam. Mark it as not spam first if it needs an answer.', { field: 'answers' });
  return { ids: row.first_staff_response_at ? [] : [row.id], noteInquiryId: row.id };
}

/** Set first_staff_response_at once (§9.4): later replies never move it. */
async function markAnswered(trx, ids) {
  if (!ids.length) return 0;
  return trx('inquiries').whereIn('id', ids).whereNull('first_staff_response_at').update({ first_staff_response_at: trx.fn.now() });
}

/**
 * §9.4 "Log a call or meeting: this counts as a staff response."
 * @returns {Promise<{noteId: number, answered: number}>}
 */
export async function logCallOrMeeting(id, input, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  const v = z.object({ body: requiredText(MESSAGE_MAX, 'Write down what was said.'), answers: answersSchema }).parse(input ?? {});
  return db.transaction(async (trx) => {
    await lockRecord(trx, rid);
    const target = await inquiriesAnswered(trx, rid, v.answers);
    const answered = await markAnswered(trx, target.ids);
    const noteId = await addTimelineNote(trx, { recordId: rid, inquiryId: target.noteInquiryId, authorId: actor?.id, kind: 'call_or_meeting', body: v.body });
    return { noteId, answered };
  });
}

/** The one note, for its edit form. Only notes staff wrote can be edited. */
export async function getNote(id, noteId) {
  const rid = idOf(id);
  const nid = idOf(noteId, 'That note was not found.');
  const note = await db('crm_notes').where({ id: nid, record_id: rid }).first('id', 'kind', 'body', 'created_at');
  if (!note) throw new HttpError(404, 'not_found', 'That note was not found.');
  return { id: note.id, kind: note.kind, kindLabel: NOTE_KIND_LABELS[note.kind], body: note.body, createdAt: note.created_at, editable: EDITABLE_NOTE_KINDS.includes(note.kind) };
}

/** Correct a note or a call/meeting note (§4 "CRM: edit … notes"). */
export async function editNote(id, noteId, input, opts = {}) {
  const rid = idOf(id);
  const nid = idOf(noteId, 'That note was not found.');
  const actor = actorOf(opts);
  const v = noteSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    await lockRecord(trx, rid);
    const note = await trx('crm_notes').where({ id: nid, record_id: rid }).forUpdate().first('id', 'kind', 'body');
    if (!note) throw new HttpError(404, 'not_found', 'That note was not found.');
    if (!EDITABLE_NOTE_KINDS.includes(note.kind)) {
      throw new HttpError(422, 'note_not_editable', 'Emails sent, status and owner changes and automatic notes stay as they were written.');
    }
    if (note.body === v.body) return { changed: false };
    await trx('crm_notes').where({ id: nid }).update({ body: v.body });
    // The audit says who changed which note; the words themselves stay in the CRM.
    await audit(auditRequest(opts.req, actor), { action: 'crm.note_update', entityType: 'crm_note', entityId: nid, after: { recordId: rid, kind: note.kind } }, trx);
    return { changed: true };
  });
}

// Replies by email (§9.4 "pick a template, edit the text, send via SES"). The email
// goes through services/email.js like every other message: the template wraps the
// staff member's words with the greeting, their name and SRCA's footer, and its
// subject and wrapper are editable in Website → Emails (§8.6). The starting texts
// below are what "pick a template" offers; staff always edit before sending.
export const REPLY_TEMPLATE_KEY = 'crm_reply';

/** Is the reply email template registered (src/content/pages/emails.js)? */
export const replyByEmailAvailable = () => EMAIL_TEMPLATES.some((t) => t.key === REPLY_TEMPLATE_KEY);

// Square brackets mark the part staff must write themselves; a reply still holding
// one is refused, so nobody receives "[Write your answer here.]".
const FILL_IN = /\[[^\]\n]{1,80}\]/;

/**
 * Starting texts for a reply, as shipped: the words live in src/content/pages/emails.js
 * (REPLY_STARTER_TEXTS, Website → Emails beside the crm_reply wrapper), plus a blank
 * start that is never a block. Screens use replyStarters(), which shows the owner's
 * published words instead of these defaults.
 */
export const REPLY_STARTERS = Object.freeze([...REPLY_STARTER_TEXTS, { key: 'blank', label: 'Start from a blank message', body: '' }]);

/** The CMS block holding a starting text's words (declared in src/content/pages/emails.js). */
export { replyStarterKey };

/**
 * The starting texts offered on the reply screen, each with its published words
 * (block replyStarterKey), so the owner writes SRCA's giving options into "Ways to
 * give" once, in the admin, instead of in every reply (§1.3 non-technical owner, §13
 * templates editable). A starter whose block is not in the registry keeps its shipped
 * words rather than showing an empty box. The blank starter is never a block.
 * @returns {Promise<Array<{key: string, label: string, body: string}>>}
 */
export async function replyStarters() {
  const editable = REPLY_STARTERS.filter((s) => s.body && REGISTRY_BY_KEY.has(replyStarterKey(s.key)));
  if (!editable.length) return REPLY_STARTERS;
  const cms = helpersFor({ cmsContent: await loadContent() });
  return REPLY_STARTERS.map((s) => (editable.includes(s) ? { ...s, body: cms.value(replyStarterKey(s.key)) } : s));
}

const replySchema = z
  .object({
    contactId: z.coerce.number({ error: 'Choose who the email goes to.' }).int().positive('Choose who the email goes to.'),
    answers: answersSchema,
    body: requiredText(MESSAGE_MAX, 'Write the message first.'),
  })
  .superRefine((v, ctx) => {
    if (FILL_IN.test(v.body)) ctx.addIssue({ code: 'custom', path: ['body'], message: 'Replace the words in [square brackets] with your own before sending.' });
  });

/**
 * Send a reply by email and log it on the timeline (email_out). A reply that reaches
 * the mail system is a staff response (§9.4) for the inquiries it answers; one that
 * fails is not, and nothing is logged except the attempt in email_log.
 * @returns {Promise<{noteId: number, answered: number, status: 'sent'|'logged'}>}
 */
export async function sendReply(id, input, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  const v = replySchema.parse(input ?? {});
  if (!replyByEmailAvailable()) {
    throw new HttpError(503, 'reply_unavailable', 'Replying by email is not set up on this server yet. Reply from your own email and log it here as a note, or ask an admin.');
  }
  const record = await db('crm_records').where({ id: rid }).first('id');
  if (!record) throw new HttpError(404, 'not_found', NOT_FOUND);
  const contact = await db('crm_contacts').where({ id: v.contactId, record_id: rid }).first('id', 'name', 'email');
  if (!contact) throw new HttpError(422, 'contact_not_on_record', 'That person is no longer a contact on this record. Choose another.', { field: 'contactId' });
  if (!contact.email) throw new HttpError(422, 'contact_without_email', `${contact.name} has no email address. Add one under Contacts, or log a call instead.`, { field: 'contactId' });
  // Checked before sending, and again in the transaction after: an email that has
  // left can't be taken back, so the obvious mistakes must stop it first.
  await db.transaction((trx) => inquiriesAnswered(trx, rid, v.answers));

  // The greeting uses the contact's name only when it reads like one (greetingName):
  // the name was typed by a visitor, and SRCA must not mail a stranger's link for them.
  const greeting = greetingName(contact.name) ?? helpersFor({ cmsContent: await loadContent() }).value(GREETING_FALLBACK_KEY);
  const sent = await sendEmail({
    to: contact.email,
    templateKey: REPLY_TEMPLATE_KEY,
    data: { name: greeting, message: v.body, sender: nameOf(actor) },
    related: { type: 'crm_record', id: rid },
  });
  if (sent.status === 'failed') {
    throw new HttpError(502, 'email_failed', 'The email could not be sent, so nothing was logged. Your message is still below: try again in a few minutes.');
  }
  const logged = sent.id ? await db('email_log').where({ id: sent.id }).first('subject') : null;
  // 'logged' is a delivered email where sending is switched off (local, tests) or the
  // address can't receive mail (example.org demo data): the timeline says so plainly.
  const notDelivered = sent.status === 'logged' ? `\n\n(Not delivered: ${sent.error ? 'the address is an example that cannot receive email' : 'this server writes emails to its log instead of sending them'}.)` : '';
  return db.transaction(async (trx) => {
    await lockRecord(trx, rid);
    const target = await inquiriesAnswered(trx, rid, v.answers);
    const answered = await markAnswered(trx, target.ids);
    const body = `To ${contact.name} <${contact.email}>${logged?.subject ? `\nSubject: ${logged.subject}` : ''}\n\n${v.body}${notDelivered}`;
    const noteId = await addTimelineNote(trx, { recordId: rid, inquiryId: target.noteInquiryId, authorId: actor?.id, kind: 'email_out', body });
    await audit(auditRequest(opts.req, actor), { action: 'crm.reply_send', entityType: 'crm_record', entityId: rid, after: { contactId: contact.id, inquiryIds: target.ids, emailLogId: sent.id, status: sent.status } }, trx);
    return { noteId, answered, status: sent.status };
  });
}

// ---------------------------------------------------------------------------------
// Contacts (§9.4 "add, edit or remove additional contacts and mark one as primary")

const contactSchema = z
  .object({
    name: requiredText(200, 'Enter their name.'),
    email: emailSchema,
    phone: optionalText(40),
    roleTitle: optionalText(120),
    newsletter: ticked,
  })
  .superRefine((v, ctx) => {
    if (!v.email && !v.phone) ctx.addIssue({ code: 'custom', path: ['email'], message: 'Enter an email address or a phone number, so SRCA can reach them.' });
  });

async function lockContact(trx, recordId, contactId) {
  const contact = await trx('crm_contacts').where({ id: contactId, record_id: recordId }).forUpdate().first();
  if (!contact) throw new HttpError(404, 'not_found', 'That contact is not on this record any more.');
  return contact;
}

/** The one contact, for its edit form. */
export async function getContact(id, contactId) {
  const rid = idOf(id);
  const cid = idOf(contactId, 'That contact is not on this record any more.');
  const c = await db('crm_contacts').where({ id: cid, record_id: rid }).first();
  if (!c) throw new HttpError(404, 'not_found', 'That contact is not on this record any more.');
  return { id: c.id, recordId: c.record_id, name: c.name, email: c.email, phone: c.phone, roleTitle: c.role_title, isPrimary: c.is_primary, newsletter: c.newsletter_opt_in };
}

/** Add another contact; the first contact on a record becomes its main one. @returns {Promise<number>} */
export async function addContact(id, input, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  const v = contactSchema.parse(input ?? {});
  const email = v.email ? normalizeEmail(v.email) : null;
  try {
    return await db.transaction(async (trx) => {
      await lockRecord(trx, rid);
      await assertEmailFree(trx, email);
      const hasPrimary = await trx('crm_contacts').where({ record_id: rid, is_primary: true }).first('id');
      const [contact] = await trx('crm_contacts')
        .insert({
          record_id: rid,
          name: v.name,
          email,
          phone: v.phone,
          role_title: v.roleTitle,
          is_primary: !hasPrimary,
          newsletter_opt_in: v.newsletter,
          newsletter_opt_in_at: v.newsletter ? trx.fn.now() : null,
        })
        .returning(['id']);
      await addTimelineNote(trx, { recordId: rid, authorId: actor?.id, kind: 'system', body: `${nameOf(actor)} added ${v.name} as a contact.` });
      await audit(auditRequest(opts.req, actor), { action: 'crm.contact_create', entityType: 'crm_contact', entityId: contact.id, after: { recordId: rid } }, trx);
      return contact.id;
    });
  } catch (err) {
    if (isEmailClash(err)) return addContact(id, input, opts);
    throw err;
  }
}

/** Edit a contact's details. Unticking the newsletter box records that they left it. */
export async function updateContact(id, contactId, input, opts = {}) {
  const rid = idOf(id);
  const cid = idOf(contactId, 'That contact is not on this record any more.');
  const actor = actorOf(opts);
  const v = contactSchema.parse(input ?? {});
  const email = v.email ? normalizeEmail(v.email) : null;
  try {
    return await db.transaction(async (trx) => {
      await lockRecord(trx, rid);
      const before = await lockContact(trx, rid, cid);
      await assertEmailFree(trx, email, { exceptContactId: cid });
      const next = { name: v.name, email, phone: v.phone, role_title: v.roleTitle, newsletter_opt_in: v.newsletter };
      const changed = Object.keys(next).filter((k) => (before[k] ?? null) !== (next[k] ?? null));
      if (!changed.length) return { changed: false };
      const patch = { ...next};
      if (v.newsletter && !before.newsletter_opt_in) patch.newsletter_opt_in_at = trx.fn.now();
      if (!v.newsletter) patch.newsletter_opt_in_at = null;
      await trx('crm_contacts').where({ id: cid }).update(patch);
      await audit(auditRequest(opts.req, actor), { action: 'crm.contact_update', entityType: 'crm_contact', entityId: cid, after: { recordId: rid, changed } }, trx);
      return { changed: true };
    });
  } catch (err) {
    if (isEmailClash(err)) return updateContact(id, contactId, input, opts);
    throw err;
  }
}

/** Make a contact the record's main one (the partial unique index needs two statements). */
export async function makePrimaryContact(id, contactId, opts = {}) {
  const rid = idOf(id);
  const cid = idOf(contactId, 'That contact is not on this record any more.');
  const actor = actorOf(opts);
  return db.transaction(async (trx) => {
    await lockRecord(trx, rid);
    const contact = await lockContact(trx, rid, cid);
    if (contact.is_primary) return { changed: false };
    await trx('crm_contacts').where({ record_id: rid, is_primary: true }).update({ is_primary: false });
    await trx('crm_contacts').where({ id: cid }).update({ is_primary: true });
    await addTimelineNote(trx, { recordId: rid, authorId: actor?.id, kind: 'system', body: `${nameOf(actor)} made ${contact.name} the main contact.` });
    await audit(auditRequest(opts.req, actor), { action: 'crm.contact_primary', entityType: 'crm_contact', entityId: cid, after: { recordId: rid } }, trx);
    return { changed: true };
  });
}

/** Keep one main contact after the old one leaves the record: the longest-standing one. */
async function promoteNextPrimary(trx, recordId) {
  const next = await trx('crm_contacts').where({ record_id: recordId }).orderBy('id').first('id');
  if (next) await trx('crm_contacts').where({ id: next.id }).update({ is_primary: true });
}

/**
 * Remove a contact who never wrote in (added by hand). Someone who sent an inquiry or
 * an application stays: those rows are the conversation, and the contact is who it was
 * with. They can be moved to another record instead.
 */
export async function removeContact(id, contactId, opts = {}) {
  const rid = idOf(id);
  const cid = idOf(contactId, 'That contact is not on this record any more.');
  const actor = actorOf(opts);
  return db.transaction(async (trx) => {
    await lockRecord(trx, rid);
    const contact = await lockContact(trx, rid, cid);
    // One connection runs one query at a time: these two go one after the other.
    const { n: inquiries } = await trx('inquiries').where({ contact_id: cid }).count({ n: '*' }).first();
    const { n: applications } = await trx('applications').where({ contact_id: cid }).count({ n: '*' }).first();
    if (inquiries || applications) {
      const what = listing([inquiries ? `${inquiries} ${inquiries === 1 ? 'inquiry' : 'inquiries'}` : null, applications ? `${applications} university ${applications === 1 ? 'application' : 'applications'}` : null].filter(Boolean));
      throw new HttpError(409, 'contact_has_history', `${contact.name} sent ${what}, so they stay on a record. To join them with another record, choose “Move to another record” instead.`);
    }
    await trx('crm_contacts').where({ id: cid }).delete();
    if (contact.is_primary) await promoteNextPrimary(trx, rid);
    await addTimelineNote(trx, { recordId: rid, authorId: actor?.id, kind: 'system', body: `${nameOf(actor)} removed ${contact.name} from the contacts.` });
    // Which contact went, not who they were: the activity history is append-only, and
    // docs/PRIVACY_POLICY.md promises a deletion leaves no name, email or phone there.
    await audit(auditRequest(opts.req, actor), { action: 'crm.contact_delete', entityType: 'crm_contact', entityId: cid, before: { recordId: rid } }, trx);
    return { name: contact.name };
  });
}

/**
 * Records a contact could move to: a name, email or organization search, with the
 * records the §9.4 suggestion points at listed first.
 * @param {number|string} id the record the contact is on now
 * @param {string} [q]
 */
export async function findMoveTargets(id, q) {
  const rid = idOf(id);
  const term = typeof q === 'string' ? q.trim().slice(0, 100) : '';
  if (!term) return [];
  const like = likeTerm(term);
  const rows = await db('crm_records as r')
    .whereNot('r.id', rid)
    .andWhere((w) =>
      w
        .whereRaw('r.display_name ilike ?', [like])
        .orWhereExists(
          db('crm_contacts as sc')
            .whereRaw('sc.record_id = r.id')
            .andWhere((c) => c.whereRaw('sc.name ilike ?', [like]).orWhereRaw('sc.email::text ilike ?', [like]))
            .select(db.raw('1')),
        ),
    )
    .leftJoin('inquiry_types as t', 't.key', 'r.relationship_type')
    .orderByRaw('lower(r.display_name), r.id')
    .limit(20)
    .select('r.id', 'r.display_name', 'r.status', 'r.is_example', 't.label as type_label', db.raw('(select c.name from crm_contacts c where c.record_id = r.id order by c.is_primary desc, c.id limit 1) as contact_name'));
  return rows.map((r) => ({ id: r.id, name: r.display_name, typeLabel: r.type_label, statusLabel: STATUS_LABELS[r.status], contactName: r.contact_name, isExample: r.is_example }));
}

/**
 * Move a contact, with their inquiries and the notes about them, onto another record:
 * §9.4 "Add {name} as another contact on {record}?" once staff confirm it.
 * The schema's ON UPDATE CASCADE keys carry the inquiries (and their notes, and any
 * university applications) along with the contact in the same statement. A record left
 * with nothing on it (no contacts, inquiries or applications, not a listed partner) is
 * removed, after its remaining notes join the person's new record, so the history moves
 * too; one that still has something is kept.
 * @returns {Promise<{targetRecordId: number, removedRecord: boolean, contactName: string, targetName: string}>}
 */
export async function moveContact(id, contactId, input, opts = {}) {
  const rid = idOf(id);
  const cid = idOf(contactId, 'That contact is not on this record any more.');
  const actor = actorOf(opts);
  const { targetRecordId: target } = z.object({ targetRecordId: positiveId }).parse(input ?? {});
  if (target === rid) throw new HttpError(422, 'same_record', 'That is the record they are already on. Choose another.', { field: 'targetRecordId' });
  return db.transaction(async (trx) => {
    // Both rows, locked in id order, so two moves in opposite directions can't deadlock.
    const locked = await trx('crm_records').whereIn('id', [rid, target]).orderBy('id').forUpdate().select('*');
    const from = locked.find((r) => r.id === rid);
    const to = locked.find((r) => r.id === target);
    if (!from) throw new HttpError(404, 'not_found', NOT_FOUND);
    if (!to) throw new HttpError(422, 'target_missing', 'That record no longer exists. Search again.', { field: 'targetRecordId' });
    const contact = await lockContact(trx, rid, cid);
    const targetHasPrimary = await trx('crm_contacts').where({ record_id: target, is_primary: true }).first('id');
    await trx('crm_contacts').where({ id: cid }).update({ record_id: target, is_primary: !targetHasPrimary });
    if (contact.is_primary) await promoteNextPrimary(trx, rid);

    let removedRecord = false;
    const { rows: [left] } = await trx.raw(
      `select exists (select 1 from crm_contacts where record_id = ?)
           or exists (select 1 from inquiries where record_id = ?)
           or exists (select 1 from applications where record_id = ?) as anything`,
      [rid, rid, rid],
    );
    if (!left.anything && !from.show_as_partner) {
      await trx('crm_notes').where({ record_id: rid }).update({ record_id: target });
      await trx('crm_records').where({ id: rid }).delete();
      removedRecord = true;
    }
    await addTimelineNote(trx, {
      recordId: target,
      authorId: actor?.id,
      kind: 'system',
      body: `${nameOf(actor)} added ${contact.name} as another contact, from the record “${from.display_name}”${removedRecord ? ', which was then removed because nothing else was on it' : ''}.`,
    });
    if (!removedRecord) {
      await addTimelineNote(trx, { recordId: rid, authorId: actor?.id, kind: 'system', body: `${nameOf(actor)} moved ${contact.name} to the record “${to.display_name}”.` });
    }
    await audit(auditRequest(opts.req, actor), { action: 'crm.contact_move', entityType: 'crm_contact', entityId: cid, before: { recordId: rid }, after: { recordId: target, removedRecord } }, trx);
    return { targetRecordId: target, removedRecord, contactName: contact.name, targetName: to.display_name };
  });
}

/**
 * "No, keep them separate": staff answered the §9.4 suggestion, so it stops showing.
 * The pointer (possible_duplicate_of, or possible_duplicate_record_id for a record
 * added by hand) is cleared only on this contact's inquiries that point at that record;
 * the timeline keeps the decision.
 */
export async function keepSeparate(id, input, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  const v = z.object({ contactId: positiveId, targetRecordId: positiveId }).parse(input ?? {});
  return db.transaction(async (trx) => {
    await lockRecord(trx, rid);
    const contact = await lockContact(trx, rid, v.contactId);
    const target = await trx('crm_records').where({ id: v.targetRecordId }).first('display_name');
    const cleared = await trx('inquiries')
      .where({ record_id: rid, contact_id: v.contactId })
      .andWhere((w) =>
        w
          .whereIn('possible_duplicate_of', trx('inquiries').where({ record_id: v.targetRecordId }).select('id'))
          .orWhere('possible_duplicate_record_id', v.targetRecordId),
      )
      .update({ possible_duplicate_of: null, possible_duplicate_record_id: null });
    if (!cleared) return { changed: false };
    await addTimelineNote(trx, {
      recordId: rid,
      authorId: actor?.id,
      kind: 'system',
      body: `${nameOf(actor)} kept ${contact.name} separate from “${target?.display_name ?? 'another record'}”.`,
    });
    await audit(auditRequest(opts.req, actor), { action: 'crm.suggestion_dismiss', entityType: 'crm_contact', entityId: v.contactId, after: { recordId: rid, targetRecordId: v.targetRecordId } }, trx);
    return { changed: true };
  });
}

// ---------------------------------------------------------------------------------
// Spam (§9.4 "Mark inquiry as spam / not spam"; §15: never deleted)

/**
 * Mark an inquiry as spam or not. Nothing is deleted either way; spam simply stops
 * counting (no "awaiting response", no pillars of interest) and moves to the Spam filter.
 * @returns {Promise<{changed: boolean}>}
 */
export async function setInquirySpam(id, inquiryId, spam, opts = {}) {
  const rid = idOf(id);
  const iid = idOf(inquiryId, 'That inquiry is not on this record any more.');
  const actor = actorOf(opts);
  const calendar = await getBusinessCalendar();
  return db.transaction(async (trx) => {
    await lockRecord(trx, rid);
    const inquiry = await trx('inquiries').where({ id: iid, record_id: rid }).forUpdate().first('id', 'is_spam', 'submitted_at', 'inquiry_type_id');
    if (!inquiry) throw new HttpError(404, 'not_found', 'That inquiry is not on this record any more.');
    if (inquiry.is_spam === spam) return { changed: false };
    // The intake gives a spam-made record no owner (§15: spam lands in nobody's list).
    // Once staff say its first genuine inquiry isn't spam, it gets the owner the intake
    // would have given it, so it appears in that person's list and digest.
    const takeOver = !spam && (await isSpamOnlyRecord(trx, rid));
    await trx('inquiries')
      .where({ id: iid })
      .update({ is_spam: spam, spam_reason: spam ? `Marked as spam by ${nameOf(actor)}`.slice(0, 200) : null });
    const day = dayText(calendar.dayOf(inquiry.submitted_at));
    const body = spam
      ? `${nameOf(actor)} marked the inquiry of ${day} as spam. It stays in the Spam filter and is never deleted.`
      : `${nameOf(actor)} marked the inquiry of ${day} as not spam.`;
    await addTimelineNote(trx, { recordId: rid, inquiryId: iid, authorId: actor?.id, kind: 'system', body });
    let assignedOwnerId = null;
    if (takeOver) {
      const record = await trx('crm_records').where({ id: rid }).first('owner_id');
      const type = await trx('inquiry_types').where({ id: inquiry.inquiry_type_id }).first('label', 'default_owner_id');
      if (!record.owner_id && type?.default_owner_id) {
        assignedOwnerId = type.default_owner_id;
        await trx('crm_records').where({ id: rid }).update({ owner_id: assignedOwnerId, updated_at: trx.fn.now() });
        const owner = await trx('users').where({ id: assignedOwnerId }).first('display_name', 'email');
        await addTimelineNote(trx, {
          recordId: rid,
          inquiryId: iid,
          authorId: actor?.id,
          kind: 'assignment',
          body: `Assigned to ${owner?.display_name || owner?.email || 'the default owner'}, who looks after ${type.label} inquiries.`,
        });
      }
    }
    await audit(
      auditRequest(opts.req, actor),
      { action: spam ? 'crm.inquiry_spam' : 'crm.inquiry_not_spam', entityType: 'inquiry', entityId: iid, after: assignedOwnerId ? { recordId: rid, ownerId: assignedOwnerId } : { recordId: rid } },
      trx,
    );
    return { changed: true };
  });
}

// ---------------------------------------------------------------------------------
// The CRM's Replies panel (admin Home's cards and key metric, §9.2, until DECISIONS §62)

/**
 * The two inquiry cards (§9.2), counted in records because each card opens the CRM
 * list, which lists records: `waiting` has an inquiry with no first staff response yet
 * (the list's "Not answered yet" filter), `overdue` one past the response limit (its
 * "Awaiting response only" filter, the red card). Spam never counts.
 *
 * Example inquiries count only while show_example_data is on (§2.3), as in the key
 * metric (responseTimes) and the 08:00 digest: once example data is hidden at launch,
 * it stops asking anyone for attention. The admin list still shows example records,
 * badged, so `examplesLeftOut` (per card, the records the list shows and the card
 * skips for that reason; always 0 while examples are shown) lets Home say why its
 * number is smaller than the list's.
 * @param {{now?: Date}} [opts]
 * @returns {Promise<{waiting: number, overdue: number, examplesLeftOut: {waiting: number, overdue: number}, days: number}>}
 */
export async function inquiryCounts({ now } = {}) {
  const clock = await crmClock(now);
  const counted = '(srca_show_example_data() or not is_example)';
  const late = 'submitted_at < ?';
  const row = await db('inquiries')
    .where('is_spam', false)
    .whereNull('first_staff_response_at')
    .first(
      db.raw('count(distinct record_id)::int as listed_waiting'),
      db.raw(`(count(distinct record_id) filter (where ${late}))::int as listed_overdue`, [clock.submittedBefore]),
      db.raw(`(count(distinct record_id) filter (where ${counted}))::int as waiting`),
      db.raw(`(count(distinct record_id) filter (where ${counted} and ${late}))::int as overdue`, [clock.submittedBefore]),
    );
  const n = (key) => row?.[key] ?? 0;
  return {
    waiting: n('waiting'),
    overdue: n('overdue'),
    examplesLeftOut: { waiting: n('listed_waiting') - n('waiting'), overdue: n('listed_overdue') - n('overdue') },
    days: clock.days,
  };
}

/** Median of numbers, or null for none; halves are kept (1.5 business days). */
function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * §9.2 key metric: how fast staff answer. Over inquiries received in the last `days`
 * staff days (not spam; example inquiries only while show_example_data is on):
 *   - median: the median first staff response time, in business days (same staff
 *     day = 0), over the inquiries answered so far;
 *   - pct: "% answered within N business days", out of the inquiries whose outcome is
 *     known: answered, or past the limit unanswered. One still inside its limit is
 *     left out, because it may yet be answered in time.
 * @param {{now?: Date, days?: number}} [opts]
 */
export async function responseTimes({ now, days = 30 } = {}) {
  const clock = await crmClock(now);
  const cal = clock.calendar;
  const since = startOfDayIn(cal.tz, shiftDay(clock.today, -(days - 1)));
  const rows = await db('inquiries')
    .where('is_spam', false)
    .andWhere('submitted_at', '>=', since)
    .andWhereRaw('(srca_show_example_data() or not is_example)')
    .select('submitted_at', 'first_staff_response_at');
  const durations = [];
  let onTime = 0;
  let late = 0;
  let pending = 0;
  for (const r of rows) {
    if (r.first_staff_response_at) {
      durations.push(cal.businessDaysBetween(r.submitted_at, r.first_staff_response_at));
      if (cal.dayOf(r.first_staff_response_at) <= cal.responseDueDate(r.submitted_at, clock.days)) onTime += 1;
      else late += 1;
    } else if (r.submitted_at < clock.submittedBefore) {
      late += 1;
    } else {
      pending += 1;
    }
  }
  const decided = onTime + late;
  return {
    periodDays: days,
    limitDays: clock.days,
    received: rows.length,
    answered: durations.length,
    medianDays: median(durations),
    pct: decided ? Math.round((100 * onTime) / decided) : null,
    onTime,
    decided,
    pending,
  };
}
