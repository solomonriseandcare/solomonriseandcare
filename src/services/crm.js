// Inquiries (brief 2.5): what happens when someone sends a website form (the intake),
// and the Messages tab (every inquiry, newest first, with its reply box and status).
// Contacts, archive and the privacy delete are services/crm-contacts.js; the words and
// helpers both share are services/crm-model.js (re-exported here for older importers).
//
// Intake, in one transaction per submission:
//   1. An identical message from the same address within 10 minutes is ignored (a double
//      click, a reload that re-posts); from another address it is spam (§15).
//   2. The address (trimmed, lower-cased) finds the contact it belongs to, by ANY of the
//      contact's emails (crm_contact_emails, unique across contacts). A known address adds
//      the inquiry to that contact; a new one makes a contact (status New) with that
//      address as its main email. Nothing detects duplicates automatically.
//   3. The inquiry, its areas of work and its support types are inserted, pointing at the
//      person who wrote (crm_contacts), made on first contact from that address.
// Then, after commit (nobody is emailed about a rolled-back inquiry): the thank-you reply
// when its switch is on (auto_reply_enabled, Settings → Organization since final polish
// R8), and the new-inquiry alert to the team inbox and every
// staff member who has it switched on (services/notify.js). Both carry as little personal
// data as possible.
//
// Suspected spam is stored, flagged and never deleted (§15), but it changes nothing staff
// rely on: no emails, no newsletter opt-in, no "last activity" bump, not counted as New.
// Spam from a new address still makes a contact (an inquiry needs one), so when the real
// owner of that address writes in, their message takes that contact over as if new.
//
// "New" means not answered yet (no reply by email, call or meeting); "Late" means new for
// longer than the reply limit in working days (crmClock). The sidebar badge, the
// Messages tab count and the weekly summary use the same rule.
//
// Who calls this file:
//   - src/routes/site/inquiries.js: the public form (GET locals, POST /inquiries) uses
//     inquiryLookups, findPublicProject, listPublicProjects, the field rules and
//     receiveInquiry.
//   - src/services/portal.js: the University board's application form files a suspected
//     spam application as an inquiry through receiveInquiry, and reuses alertStaff and
//     greetingName (and crm-contacts.js findContactByEmail / personForIntake).
//   - src/services/board.js: greetingName for the board's own emails.
//   - src/services/insights.js, src/routes/admin/data.js, spending.js: crmClock.
//   - src/routes/admin/inquiries.js: the Messages tab (listMessages, getMessage, the
//     reply, "Answered another way", status, Move to, Archive, Delete).
//   - src/routes/admin/inquiries-contacts.js: addNote and sendContactEmail from a contact.
//   - src/services/data.js (Data → Tables): setInquirySpam, editNote, addNote and
//     clearInquiryLookups when staff edit the reference tables or rows by hand.
//   - src/admin/inquiries-screen.js and src/services/notify.js: inquiryCounts for the
//     Messages tab count and the weekly summary. (The sidebar badge counts with its own
//     SQL, services/badges.js INQUIRIES_WAITING_WHERE, written to the same rule.)
//
// Tables read: inquiry_types, pillars, support_types, giving_ranges, projects (with
// focus_areas and pillars, for the form's project list), crm_records, crm_contacts,
// crm_contact_emails, crm_notes, audit_log (follow limit, the spam-delete guard),
// email_log (the reply's subject). Tables written: crm_records, crm_contacts (through
// crm-contacts.js), crm_contact_emails, crm_contact_phones, inquiries, inquiry_pillars,
// inquiry_support_types, crm_notes, audit_log, email_log (through services/email.js) and
// project_followers (through services/project-follow.js).
//
// Lock order: every change that touches one contact locks its crm_records row first
// (lockRecord), then the inquiry rows. Keeping one order everywhere is what stops two
// staff actions on the same contact from deadlocking each other.

import { z } from 'zod';
import config from '../config.js';
import db from '../db.js';
import logger from '../logger.js';
import { HttpError } from '../middleware/errors.js';
import { countryName, usStateName, US_COUNTRY_CODE } from '../data/countries.js';
import { normalizeEmail } from './users.js';
import { getSetting } from './settings.js';
import { EMAIL_TEMPLATES, sendEmail } from './email.js';
import { notifyStaff } from './notify.js';
import { REPLY_STARTER_TEXTS, replyStarterKey } from '../content/pages/emails.js';
import { helpersFor, loadContent } from './cms.js';
import { REGISTRY_BY_KEY } from '../content/registry.js';
import { SPAM_RULES, spamReasonText } from './spam.js';
import { audit } from './audit.js';
import { auditRequest } from './versions.js';
import { getBusinessCalendar } from './holidays.js';
import { recordFollow } from './project-follow.js';
import { liveProjectSql } from './project-state.js';
import {
  AUDIT_VALUE_COLUMNS,
  MESSAGE_MAX,
  NOTE_KIND_LABELS,
  PERSONAL_TYPES,
  recordKindFor,
  RECORD_KIND_LABELS,
  RECORD_STATUSES,
  STATUS_LABELS,
  actorOf,
  addTimelineNote,
  auditableChange,
  auditableRow,
  blank,
  crmClock,
  idOf,
  isSpamOnlyRecord,
  lockRecord,
  nameOf,
  requiredText,
  signerName,
  sourcePageLabel,
  spamReasonForStaff,
  staffFormatter,
} from './crm-model.js';
import { addPhoneForIntake, applyStatus, findContactByEmail, personForIntake } from './crm-contacts.js';

// Re-exported so files written before the split (crm.js into crm.js, crm-model.js and
// crm-contacts.js) keep importing these names from services/crm.js unchanged.
export {
  AUDIT_VALUE_COLUMNS,
  NOTE_KIND_LABELS,
  RECORD_KIND_LABELS,
  RECORD_STATUSES,
  STATUS_LABELS,
  auditableChange,
  auditableRow,
  crmClock,
  sourcePageLabel,
  spamReasonForStaff,
};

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

/**
 * Must `field` be filled in for this kind of inquiry? A field with no rule (name, email,
 * message) is never conditionally required here: the route's schema requires it.
 * @param {string} field  a key of INQUIRY_FIELD_RULES
 * @param {string} type   an inquiry type key
 * @returns {boolean}
 */
export const isRequiredFor = (field, type) => INQUIRY_FIELD_RULES[field]?.requiredFor.includes(type) ?? false;
/**
 * Is `field` shown for this kind of inquiry? A field with no rule is always shown. The
 * route also uses this to drop answers to fields the chosen kind does not ask for.
 * @param {string} field
 * @param {string} type
 * @returns {boolean}
 */
export const isShownFor = (field, type) => INQUIRY_FIELD_RULES[field]?.showFor.includes(type) ?? true;

/** "Organization, Role", the one form answer §5.2 stores as organization_and_role. */
export function joinOrganizationAndRole(organization, role) {
  return [organization, role].filter(Boolean).join(', ') || null;
}

// ---------------------------------------------------------------------------------
// The form's choices (reference rows, §5.2)

// Read on every public page view that might show the form, and changed only on the
// Data screen, so they are cached briefly per instance like settings are. The cache is
// per Node process: clearInquiryLookups empties this instance's copy at once, while
// other instances behind the load balancer pick up a change within 60 seconds.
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

// A project a visitor may name on the form: published and live (not a draft, not in
// Recently deleted: D8), and an example only while example data is shown (§2.3; local
// seeds and the demo). D7: the new "Show example projects on the website" switch never
// offers one here (production keeps show_example_data off, DECISIONS §85), the same
// rule as Donate's donateData. Example projects can never be followed (followableProject).
// The base query, not run here: callers add a where and a select. The joins to
// focus_areas and pillars give each project its area of work (pillarKey), which the form
// pre-ticks for "Help with this project" and Donate files as the inquiry's area.
// liveProjectSql (services/project-state.js) is the shared "not a draft, not in Recently
// deleted" test; srca_show_example_data() is a database function reading the setting.
const publicProjects = () =>
  db('projects as p')
    .join('focus_areas as fa', 'fa.id', 'p.focus_area_id')
    .join('pillars as pl', 'pl.id', 'fa.pillar_id')
    .where('p.is_published', true)
    .andWhereRaw(liveProjectSql('p'))
    .andWhereRaw('(srca_show_example_data() or not p.is_example)');

/**
 * A project a person may follow (R10, D7): a public one that is not an example. Runs in
 * the caller's transaction. Resolves to {id, name} or undefined.
 */
const followableProject =(trx, projectId) => publicProjects().transacting(trx).where('p.id', projectId).andWhere('p.is_example', false).first('p.id', 'p.name');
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
  // The slug comes straight from the visitor (?project= or the posted form): anything
  // not shaped like a slug is refused before it reaches the database.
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

// The intake's own check of what it is given. The public route has already validated
// the visitor's answers against the form's rules; this schema is the last line for every
// caller (the route, portal.js, seed and test scripts), so a caller that forgets a field
// fails loudly (a ZodError, a 500) instead of storing a half-filled inquiry. .strict()
// refuses unknown keys, so a misspelt option is caught too.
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
    // Donate's step form asks for neither.
    pillarKeys: z.array(z.string().max(40)).max(INQUIRY_LIMITS.maxChoices).default([]),
    supportKeys: z.array(z.string().max(40)).max(INQUIRY_LIMITS.maxChoices).default([]),
    givingRangeId: z.number().int().positive().nullable().default(null),
    waysToGive: z.array(z.string().trim().min(1).max(80)).max(INQUIRY_LIMITS.maxChoices).default([]),
    message: z.string().min(1).max(INQUIRY_LIMITS.message),
    newsletter: z.boolean().default(false),
    consent: z.literal(true),
    sourcePage: z.string().min(1).max(500),
    projectId: z.number().int().positive().nullable().default(null),
    // "Email me updates on {project}" (final polish R10): stored on the inquiry as the
    // consent record; followed only with a project, never for spam, at most
    // FOLLOWS_PER_DAY new follows per address a day.
    projectUpdates: z.boolean().default(false),
    isExample: z.boolean().default(false),
  })
  .strict();

/** At most this many new project follows per address a day (R10, abuse limit). */
export const FOLLOWS_PER_DAY = 3;

/**
 * How many new project follows this address started in the last 24 hours, counted from
 * the follow audit rows of its contacts (ids only; no address is stored in the log).
 */
async function followsToday(trx, email) {
  // audit_log.after is jsonb; recordFollow writes {contactId} there. The join turns each
  // follow row back into that person's current address (crm_contacts.email is unique),
  // so the log itself never needs to hold an address.
  const row = await trx('audit_log as a')
    .join('crm_contacts as c', function () {
      this.on(trx.raw("(a.after ->> 'contactId')::bigint"), '=', 'c.id');
    })
    .where('a.action', 'project.follow')
    .andWhere('c.email', email)
    .andWhereRaw("a.at > now() - interval '24 hours'")
    .first(trx.raw('count(*)::int as n'));
  return row?.n ?? 0;
}

/**
 * Record one inquiry from a website form (or a test or seed script).
 *
 * @param {z.input<typeof intakeSchema>} input
 * @param {{ ipHash?: string|null, spamReason?: string|null, req?: import('express').Request|null }} [opts]
 *   req: the form's request, for the follow's audit row (ip hash, request id)
 * @returns {Promise<{
 *   status: 'created'|'spam'|'ignored',
 *   inquiryId: number, recordId: number, contactId: number,
 *   newRecord: boolean, newContact: boolean,
 *   possibleDuplicateOf: null, possibleDuplicateRecordId: null, suggestion: null,
 *   emails: {autoReply: string|null, notifications: string[]},
 * }>}  (the three nulls are kept for older callers: duplicates are no longer flagged)
 *
 * Statuses: 'created' (a genuine inquiry, emails sent), 'spam' (stored with is_spam and
 * a reason, no emails) and 'ignored' (the same address sent the same words within 10
 * minutes: nothing new is stored and the earlier inquiry's ids come back). The visitor
 * sees the same thank-you in all three cases; only the caller can tell them apart.
 * Throws a ZodError for input the schema refuses, and an Error for an inquiry type or
 * reference key missing from the database (both reach the error handler as a 500,
 * which the public route never triggers because it validated the same things first).
 */
export async function receiveInquiry(input, { ipHash = null, spamReason = null, req = null } = {}) {
  // Addresses are compared trimmed and lower-cased everywhere in the CRM (users.js
  // normalizeEmail), so "Ana@Example.org " finds the contact "ana@example.org".
  const data = intakeSchema.parse({ ...input, email: normalizeEmail(input.email) });
  // A university's organization is the university itself (the form hides the separate
  // Organization box for universities), so its name names the contact.
  const organization = data.organization || (data.type === 'university' ? data.university : null) || null;
  const none = { possibleDuplicateOf: null, possibleDuplicateRecordId: null, suggestion: null };

  const result = await db.transaction(async (trx) => {
    // One submission per address at a time: two tabs sending at once must not make two
    // contacts for one address, and the duplicate check below must see the first.
    await trx.raw('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`srca.crm.intake:${data.email}`]);

    // The repeat check (§15): the same words within the last 10 minutes. md5() lets
    // Postgres compare a short hash first; the plain equality after it rules out a hash
    // collision. Spam and archived inquiries count too: a bot resending its text from
    // fresh addresses is exactly what this catches.
    let reason = spamReason;
    const repeats = await trx('inquiries as i')
      .join('crm_contacts as c', 'c.id', 'i.contact_id')
      .whereRaw('md5(i.message) = md5(?)', [data.message])
      .andWhere('i.message', data.message)
      .andWhereRaw('i.submitted_at > now() - make_interval(mins => ?)', [SPAM_RULES.duplicateWindowMinutes])
      .orderBy('i.submitted_at', 'desc')
      .select('i.id', 'i.record_id', 'i.contact_id', 'c.email');
    // From the same address: a double click or a reload that re-posted. Nothing is
    // stored and no email goes out a second time.
    const own = repeats.find((r) => r.email === data.email);
    if (own) {
      return { status: 'ignored', inquiryId: own.id, recordId: own.record_id, contactId: own.contact_id, newRecord: false, newContact: false, ...none };
    }
    // From another address: the same text sent from several addresses is a bot's
    // pattern, so it is filed as spam (unless a form rule already named a reason).
    if (!reason && repeats.length > 0) reason = 'repeated_message';
    const isSpam = Boolean(reason);

    // Reference rows by key. idsFor throws if a key is unknown: the route only offers
    // keys it read from these tables, so that means a crafted post or a stale script.
    const type = await trx('inquiry_types').where({ key: data.type }).first('id', 'label');
    if (!type) throw new Error(`Inquiry type "${data.type}" is not in inquiry_types`);
    const pillarIds = await idsFor(trx, 'pillars', data.pillarKeys);
    const supportIds = await idsFor(trx, 'support_types', data.supportKeys);

    // A person writing as a donor or volunteer is an individual even if they name an
    // employer; anyone else writes on behalf of their organization, which names the
    // contact so the list reads "Pacific Water Trust", not the person who wrote.
    const recordKind = recordKindFor(data.type, Boolean(organization));
    const recordFields = {
      display_name: recordKind === 'organization' ? organization : data.name,
      record_kind: recordKind,
      relationship_type: data.type,
      country_code: data.countryCode,
      region: data.region,
    };

    // Find the contact by ANY of its addresses (crm_contact_emails is unique across
    // contacts), or make a new one. A known contact keeps its name, kind and status: a
    // donor who later writes for their company stays the contact staff already know.
    const match = await findContactByEmail(trx, data.email);
    let recordId;
    let newRecord = false;
    let claimed = false;
    if (match) {
      recordId = match.recordId;
      // Lock the contact (the same order every CRM change takes: record first).
      await trx('crm_records').where({ id: recordId }).forUpdate().first('id');
      claimed = !isSpam && (await isSpamOnlyRecord(trx, recordId));
      if (claimed) {
        // Everything on this contact came from a message we think was spam, often a bot
        // using a real person's address: their answers replace it, as for a new contact.
        await trx('crm_records').where({ id: recordId }).update({ ...recordFields, status: 'new', last_activity_at: trx.fn.now(), updated_at: trx.fn.now() });
      } else if (!isSpam) {
        // A genuine message from a known contact only bumps its activity time.
        await trx('crm_records').where({ id: recordId }).update({ last_activity_at: trx.fn.now(), updated_at: trx.fn.now() });
      }
    } else {
      // A new address: a new contact, status New, no owner (owners were retired in the
      // 2026-12 redesign), marked as an example only when a seed script says so.
      const [record] = await trx('crm_records').insert({ ...recordFields, status: 'new', owner_id: null, is_example: data.isExample }).returning(['id']);
      recordId = record.id;
      newRecord = true;
      // Spam too: a later genuine message from this address must find and take it over.
      await trx('crm_contact_emails').insert({ record_id: recordId, email: data.email, is_primary: true });
    }
    // The person row (crm_contacts) the inquiry points at: found by address, or made.
    // For spam it is made but never given the newsletter tick (crm-contacts.js).
    const person = await personForIntake(trx, recordId, {
      name: data.name,
      email: data.email,
      phone: data.phone,
      role: data.role,
      newsletter: data.newsletter,
      isSpam,
      claimed,
    });
    if (!isSpam && data.phone) await addPhoneForIntake(trx, recordId, data.phone);

    // The inquiry row itself. Conditional answers are stored only for the kinds that
    // ask them (a giving range only for donors and funders), joined answers stay inside
    // their 200- or 500-character columns, and consent_to_contact is always true: the
    // schema refuses a post without the consent tick (§2.6). ip_hash is a salted hash
    // (services/audit.js hashIp), never the address itself.
    const [inquiry] = await trx('inquiries')
      .insert({
        record_id: recordId,
        contact_id: person.contactId,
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
        project_updates_opt_in: Boolean(data.projectUpdates && data.projectId),
        source_page: data.sourcePage,
        is_spam: isSpam,
        spam_reason: isSpam ? spamReasonText(reason) : null,
        ip_hash: ipHash,
        is_example: data.isExample,
      })
      .returning(['id']);
    if (pillarIds.length) await trx('inquiry_pillars').insert(pillarIds.map((id) => ({ inquiry_id: inquiry.id, pillar_id: id })));
    if (supportIds.length) await trx('inquiry_support_types').insert(supportIds.map((id) => ({ inquiry_id: inquiry.id, support_type_id: id })));

    // A new message un-archives the thread (R6): the contact and its archived messages
    // come back to the lists. Spam changes nothing staff rely on, so it leaves them.
    if (!isSpam) await unarchiveOnArrival(trx, recordId);

    // "Email me updates on {project}" (R10): stored above as the consent record;
    // followed only when not spam (spam "subscribes nobody", THREAT_MODEL). A message
    // caught as spam keeps its tick, and Move to New or Replied starts the follow.
    const follow =
      !isSpam && data.projectUpdates && data.projectId
        ? await followFromInquiry(trx, { inquiryId: inquiry.id, recordId, projectId: data.projectId, contactId: person.contactId, email: data.email }, { req })
        : null;

    if (claimed) {
      await trx('crm_notes').insert({
        record_id: recordId,
        inquiry_id: inquiry.id,
        kind: 'system',
        body: `This contact was first made by a message that looks like spam. ${data.name} has now written from the same email address, so the contact shows their details instead.`,
      });
    }

    return {
      status: isSpam ? 'spam' : 'created',
      inquiryId: inquiry.id,
      recordId,
      contactId: person.contactId,
      newRecord,
      newContact: person.newPerson,
      ...none,
      follow,
      typeLabel: type.label,
    };
  });

  // After commit: emails only for a genuine new inquiry. Spam and ignored repeats send
  // nothing (a bot must not be able to make SRCA email a stranger). typeLabel is only
  // for the staff alert, so it is taken off the result callers see.
  const { typeLabel, ...out } = result;
  out.emails = { autoReply: null, notifications: [] };
  if (result.status !== 'created') return out;
  out.emails = await sendInquiryEmails({ inquiryId: result.inquiryId, name: data.name, email: data.email, typeLabel });
  return out;
}

/**
 * A new message from an archived contact brings the contact and its messages back (R6).
 * Inside the intake's transaction; writes one audit row per row it un-archives, with
 * actorLabel 'system' and reason 'new_message', so the history says why they came back.
 */
async function unarchiveOnArrival(trx, recordId) {
  const rec = await trx('crm_records').where({ id: recordId }).whereNotNull('archived_at').update({ archived_at: null, archived_by: null, updated_at: trx.fn.now() }).returning(['id']);
  const msgs = await trx('inquiries').where({ record_id: recordId }).whereNotNull('archived_at').update({ archived_at: null, archived_by: null, updated_at: trx.fn.now() }).returning(['id']);
  if (rec.length) await audit(null, { action: 'crm.record_unarchive', actorLabel: 'system', entityType: 'crm_record', entityId: recordId, after: { recordId, reason: 'new_message' } }, trx);
  for (const m of msgs) await audit(null, { action: 'crm.inquiry_unarchive', actorLabel: 'system', entityType: 'inquiry', entityId: m.id, after: { recordId, reason: 'new_message' } }, trx);
}

/** Follows a form's tick never restarts: the person stopped them, or the team did. */
const STOPPED_BY_PERSON_OR_TEAM = Object.freeze(['unsubscribe', 'staff']);

/**
 * Start the follow an inquiry's "Email me updates on {project}" tick asked for (R10),
 * inside the caller's transaction: at intake when the message is not spam, and when
 * staff move a message out of Spam. Only a project the public sees that is not an
 * example (followableProject: a crafted post can't follow a hidden one); at most
 * FOLLOWS_PER_DAY new follows per address a day (further ticks stay on the inquiry,
 * logged quietly).
 *
 * Anyone can type an address into the form, so a tick never undoes that address's
 * "stop" (attacker sweep): a follow stopped by an unsubscribe link or by staff stays
 * stopped, no unsubscribe (email_suppressions) is lifted, and the message's history
 * says so. Changes R10's "a new tick lifts that address's project_updates
 * suppression" (inbox decision 15, approved by Julian as built: DECISIONS §150 item 2).
 * A follow stopped for another reason (for example its project was deleted) may restart.
 * Side effects: a project_followers row and its audit row (recordFollow), or a system
 * note on the contact's history when the follow stays stopped.
 * @returns {Promise<{followed: boolean, already?: boolean, reason?: string, projectName?: string}|null>}
 *   null when the project can't be followed
 */
async function followFromInquiry(trx, { inquiryId, recordId, projectId, contactId, email }, { req = null, user = null } = {}) {
  const project = await followableProject(trx, projectId);
  if (!project) return null;
  const stopped = await trx('project_followers')
    .where({ project_id: projectId, contact_id: contactId })
    .whereNotNull('stopped_at')
    .whereIn('stop_reason', STOPPED_BY_PERSON_OR_TEAM)
    .first('id');
  if (stopped) {
    await addTimelineNote(trx, {
      recordId,
      inquiryId,
      kind: 'system',
      body: `This message asks for updates on ${project.name}, but they stay stopped: this address stopped them earlier (or the team did), and a website form can't start them again because anyone can type an address.`,
    });
    return { followed: false, reason: 'stopped', projectName: project.name };
  }
  if ((await followsToday(trx, email)) >= FOLLOWS_PER_DAY) {
    logger.info({ inquiryId }, 'crm: project follow not made: daily limit for this address');
    return { followed: false, reason: 'limit', projectName: project.name };
  }
  const out = await recordFollow(trx, { projectId, contactId, inquiryId }, { req, user });
  return { ...out, projectName: project.name };
}

/**
 * Ids for a list of reference keys; every key must exist (the form offered them).
 * Duplicates are dropped first, so a key ticked twice is one row, not an error.
 * @throws {Error} when a key is unknown (a 500: the route never sends one)
 */
async function idsFor(trx, table, keys) {
  const unique = [...new Set(keys)];
  const rows = await trx(table).whereIn('key', unique).select('id');
  if (rows.length !== unique.length) throw new Error(`Unknown ${table} key in an inquiry`);
  return rows.map((r) => r.id);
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
  // Collapse runs of spaces first, so the word count is honest.
  const n = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!n || n.length > GREETING_MAX_CHARS || n.split(' ').length > GREETING_MAX_WORDS) return null;
  return NAME_LIKE.test(n) && !DOMAIN_LIKE.test(n) ? n : null;
}

/** Send one staff alert of `kind` ('inquiries', 'applications', …) to the team inbox and
 *  everyone who has it switched on (services/notify.js). Never throws. A thin wrapper,
 *  kept so portal.js and this file share one entry point for staff alerts.
 *  @returns {Promise<string[]>} one delivery status per recipient, as notify.js reports */
export async function alertStaff(kind, { templateKey, data, related }) {
  return notifyStaff(kind, { data, related, templateKey });
}

/** The greeting fallback word (CMS) for someone whose name can't be repeated in an email. */
async function greetingFallback() {
  return helpersFor({ cmsContent: await loadContent() }).value(GREETING_FALLBACK_KEY);
}

/**
 * The thank-you reply (when its switch, auto_reply_enabled, is on) and the new-inquiry alert. Sent
 * after the inquiry is committed. sendEmail never throws for delivery problems and logs
 * every attempt in email_log. Minimal data (§15): the visitor's email carries only their
 * name, when it reads like one; staff get the kind and a link, never the message.
 * Automatic emails are signed "The SRCA team" (no signer).
 */
async function sendInquiryEmails({ inquiryId, name, email, typeLabel }) {
  // `related` ties each email_log row to the inquiry, so the message's detail and the
  // privacy delete can find (and remove) them.
  const related = { type: 'inquiry', id: inquiryId };
  const out = { autoReply: null, notifications: [] };
  try {
    // The automatic thank-you switch, on Settings → Organization since final polish R8
    // (it used to be on Inquiries → Automatic emails).
    const autoReplyOn = await getSetting('auto_reply_enabled');
    // The alert links into the admin; the link alone reveals nothing without a sign-in.
    const link = `${config.publicBaseUrl}/admin/inquiries/messages/${inquiryId}`;
    const greeting = greetingName(name) ?? (await greetingFallback());
    // Both at once: the visitor's reply and the staff alert do not depend on each other.
    // The auto-reply may still be suppressed by email.js when that address unsubscribed
    // from automatic emails (category 'automatic').
    const [reply, notes] = await Promise.all([
      autoReplyOn ? sendEmail({ to: email, templateKey: 'inquiry_auto_reply', data: { name: greeting }, related }) : null,
      alertStaff('inquiries', { templateKey: 'inquiry_notification', data: { inquiry_type: typeLabel, link }, related }),
    ]);
    if (reply) {
      out.autoReply = reply.status;
      // 'logged' is a delivered email in log mode (local, tests): the reply exists
      // and staff can read it, so it counts as sent there too.
      if (reply.status === 'sent' || reply.status === 'logged') await db('inquiries').where({ id: inquiryId }).update({ auto_reply_sent_at: db.fn.now(), updated_at: db.fn.now() });
    }
    out.notifications = notes;
  } catch (err) {
    // The inquiry is already saved: an email problem must never turn the visitor's
    // thank-you into an error page. It is logged for staff to see.
    logger.error({ err, inquiryId }, 'crm: could not send the inquiry emails');
  }
  return out;
}

// =================================================================================
// Messages (Inquiries → Messages)
// =================================================================================

/** Messages → Message type (R5): All, New, Replied, Spam, Archived. */
export const MESSAGE_SHOWS = Object.freeze(['all', 'new', 'replied', 'spam', 'archived']);
export const MESSAGES_PAGE_SIZE = 50;

// .catch(undefined) on each field: a hand-typed or old link with a bad value falls back
// to the default instead of answering an error page.
const filterSchema = z.object({
  show: z.preprocess(blank, z.enum(MESSAGE_SHOWS).optional()).catch(undefined),
  kind: z.preprocess(blank, z.enum(INQUIRY_TYPE_KEYS).optional()).catch(undefined),
  page: z.preprocess(blank, z.coerce.number().int().min(1).max(10_000).optional()).catch(undefined),
});

/** The Messages filters from a query string; anything that doesn't parse is dropped. */
export function parseMessageFilters(query = {}) {
  const f = filterSchema.parse({ show: query.show, kind: query.kind, page: query.page });
  return { show: f.show ?? 'all', kind: f.kind ?? null, page: f.page ?? 1 };
}

/** '?show=new&kind=donor' for the chosen filters, without defaults ('' when all are default). */
export function messageFilterParams(f, { page = false } = {}) {
  const p = new URLSearchParams();
  if (f.show && f.show !== 'all') p.set('show', f.show);
  if (f.kind) p.set('kind', f.kind);
  if (page && f.page > 1) p.set('page', String(f.page));
  const s = p.toString();
  return s ? `?${s}` : '';
}

// Archived messages (R6, D2) leave All, New, Replied and Spam and show only under
// Archived; they are never New or Late, never in the badge or the weekly summary.
// There is no status column on inquiries: the place is read from three columns
// (is_spam, first_staff_response_at, archived_at). These are fixed SQL fragments, never
// built from input, so they are safe to put into whereRaw; they expect the alias `i`.
export const SHOW_WHERE = Object.freeze({
  all: 'not i.is_spam and i.archived_at is null',
  new: 'not i.is_spam and i.first_staff_response_at is null and i.archived_at is null',
  replied: 'not i.is_spam and i.first_staff_response_at is not null and i.archived_at is null',
  spam: 'i.is_spam and i.archived_at is null',
  archived: 'i.archived_at is not null',
});

// The list's one-line preview: line breaks flattened, cut at 140 characters.
const preview = (text) => {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > 140 ? `${t.slice(0, 140)}…` : t;
};

/**
 * Messages, newest first, with the counts for both dropdowns (R5): each Message type
 * counted within the chosen Donor type, and each of the seven Donor types counted
 * within the chosen Message type, so every number matches the list it would show.
 * Read-only (GET /admin/inquiries, crm.view). Unlike inquiryCounts, the list and its
 * dropdown counts include example inquiries (marked "Example" on screen), so staff can
 * always see what is stored. 50 a page; a page past the last one shows the last one
 * (after Select more empties the last page, its redirect still lands on messages and a
 * pager); `now` is for tests of the Late flag.
 * @param {{show: string, kind: string|null, page: number}} f
 */
export async function listMessages(f, { now } = {}) {
  const clock = await crmClock(now);
  const show = MESSAGE_SHOWS.includes(f?.show) ? f.show : 'all';
  const kind = f?.kind ?? null;
  const pageNo = Math.max(1, Number(f?.page) || 1);
  const byKind = (qb) => (kind ? qb.where('t.key', kind) : qb);
  const base = () => db('inquiries as i').join('inquiry_types as t', 't.id', 'i.inquiry_type_id');

  // Three reads at once: one row with a count per Message type (Postgres's
  // count(*) filter (where …), one scan for all five), the count per Donor type within
  // the chosen Message type, and the seven type labels in the form's order.
  const [counts, kindCounts, types] = await Promise.all([
    base()
      .modify(byKind)
      .first(...MESSAGE_SHOWS.map((key) => db.raw(`(count(*) filter (where ${SHOW_WHERE[key]}))::int as ??`, [key]))),
    base()
      .whereRaw(SHOW_WHERE[show])
      .groupBy('t.key')
      .select('t.key', db.raw('count(*)::int as count')),
    db('inquiry_types').whereIn('key', INQUIRY_TYPE_KEYS).orderBy([{ column: 'sort_order' }, { column: 'key' }]).select('key', 'label'),
  ]);
  const perKind = new Map(kindCounts.map((k) => [k.key, k.count]));
  const total = counts?.[show] ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / MESSAGES_PAGE_SIZE));
  const page = Math.min(pageNo, pageCount);

  // The page of rows. contactName is the contact (often the organization), personName
  // the person who wrote; the project is a left join because most messages name none.
  // Newest first, with the id as a tie-break so paging never repeats or skips a row.
  const rows = await base()
    .join('crm_records as r', 'r.id', 'i.record_id')
    .join('crm_contacts as c', 'c.id', 'i.contact_id')
    .leftJoin('projects as p', 'p.id', 'i.project_id')
    .whereRaw(SHOW_WHERE[show])
    .modify(byKind)
    .orderBy([{ column: 'i.submitted_at', order: 'desc' }, { column: 'i.id', order: 'desc' }])
    .limit(MESSAGES_PAGE_SIZE)
    .offset((page - 1) * MESSAGES_PAGE_SIZE)
    .select(
      'i.id',
      'i.record_id',
      'i.submitted_at',
      'i.message',
      'i.first_staff_response_at',
      'i.is_spam',
      'i.is_example',
      'i.archived_at',
      't.key as kind_key',
      't.label as kind_label',
      'r.display_name as contact_name',
      'c.name as person_name',
      'p.name as project_name',
    );
  return {
    rows: rows.map((i) => {
      const archived = Boolean(i.archived_at);
      const isNew = !i.is_spam && !i.first_staff_response_at && !archived;
      return {
        id: i.id,
        recordId: i.record_id,
        contactName: i.contact_name,
        personName: i.person_name,
        kindKey: i.kind_key,
        kindLabel: i.kind_label,
        submittedAt: i.submitted_at,
        preview: preview(i.message),
        projectName: i.project_name,
        isNew,
        // Late: still New and sent before the cut-off (the reply limit counted back in
        // working days from now, skipping weekends and holidays: services/holidays.js).
        isLate: isNew && i.submitted_at < clock.submittedBefore,
        isReplied: !i.is_spam && Boolean(i.first_staff_response_at),
        isSpam: i.is_spam,
        isArchived: archived,
        isExample: i.is_example,
      };
    }),
    total,
    page,
    pageCount,
    counts: Object.fromEntries(MESSAGE_SHOWS.map((key) => [key, counts?.[key] ?? 0])),
    kinds: types.map((t) => ({ key: t.key, label: t.label, count: perKind.get(t.key) ?? 0 })),
    kindTotal: kindCounts.reduce((n, k) => n + k.count, 0),
    days: clock.days,
  };
}

const MESSAGE_NOT_FOUND = 'That message was not found. Its contact may have been deleted.';

/** "Utah, United States" for a US state, otherwise the country's name (or its code). */
function placeText(countryCode, region) {
  const country = countryName(countryCode) ?? countryCode;
  if (countryCode === US_COUNTRY_CODE && region) return `${usStateName(region) ?? region}, ${country}`;
  return country;
}

/**
 * One message for its detail panel: the message, its contact, details, replies.
 * Read-only (crm.view). Throws a 404 HttpError for an id that is not a number or not
 * there (for example after a privacy delete). The answer carries everything the
 * _message.ejs partial draws: the badges (isNew, isLate, isReplied, isSpam,
 * isArchived), the reply-by date, the form's answers as label/value pairs (only those
 * given), the replies and calls kept with it, the contact's addresses for the Reply
 * box's "To", and which address to start on (the one the person wrote from).
 * University board notes never appear here: only email_out and call_or_meeting notes
 * linked to this message are read.
 */
export async function getMessage(id, { now } = {}) {
  const iid = idOf(id, MESSAGE_NOT_FOUND);
  const clock = await crmClock(now);
  const i = await db('inquiries as i')
    .join('inquiry_types as t', 't.id', 'i.inquiry_type_id')
    .join('crm_records as r', 'r.id', 'i.record_id')
    .join('crm_contacts as c', 'c.id', 'i.contact_id')
    .leftJoin('projects as p', 'p.id', 'i.project_id')
    .leftJoin('giving_ranges as g', 'g.id', 'i.giving_range_id')
    .where('i.id', iid)
    .first(
      'i.*',
      't.key as kind_key',
      't.label as kind_label',
      'r.display_name as record_name',
      'r.status as record_status',
      'r.relationship_type as record_kind_key',
      'r.updated_at as record_updated_at',
      'c.name as person_name',
      'c.email as person_email',
      'p.name as project_name',
      'g.label as giving_range_label',
    );
  if (!i) throw new HttpError(404, 'not_found', MESSAGE_NOT_FOUND);
  const [emails, pillars, supports, notes, recordKind] = await Promise.all([
    db('crm_contact_emails').where({ record_id: i.record_id }).orderBy([{ column: 'is_primary', order: 'desc' }, { column: 'id' }]).select('id', 'email', 'is_primary'),
    db('inquiry_pillars as ip').join('pillars as p', 'p.id', 'ip.pillar_id').where('ip.inquiry_id', iid).orderBy(['p.sort_order', 'p.id']).pluck('p.name'),
    db('inquiry_support_types as s').join('support_types as st', 'st.id', 's.support_type_id').where('s.inquiry_id', iid).orderBy('st.id').pluck('st.label'),
    db('crm_notes as n')
      .leftJoin('users as u', 'u.id', 'n.author_id')
      .where('n.inquiry_id', iid)
      .whereIn('n.kind', ['email_out', 'call_or_meeting'])
      .orderBy([{ column: 'n.created_at' }, { column: 'n.id' }])
      .select('n.id', 'n.kind', 'n.body', 'n.created_at', db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as by_name")),
    db('inquiry_types').where({ key: i.record_kind_key }).first('label'),
  ]);
  // Only answers that were given: an empty answer adds no line.
  const details = [];
  const add = (label, value) => value && details.push({ label, value });
  add('Organization and role', i.organization_and_role);
  add('University and programme', i.university_program);
  add('Giving range', i.giving_range_label);
  add('Ways to give', i.ways_to_give);
  add('Areas of work', pillars.join(', '));
  add('Support offered', supports.join(', '));
  add('Country', placeText(i.country_code, i.region));
  add('Wants the newsletter', i.newsletter_opt_in ? 'Yes' : null);
  const isNew = !i.is_spam && !i.first_staff_response_at && !i.archived_at;
  const personEmail = i.person_email ? emails.find((e) => e.email === i.person_email) : null;
  return {
    id: i.id,
    recordId: i.record_id,
    submittedAt: i.submitted_at,
    message: i.message,
    isNew,
    isLate: isNew && i.submitted_at < clock.submittedBefore,
    isReplied: !i.is_spam && Boolean(i.first_staff_response_at),
    repliedAt: i.first_staff_response_at,
    // A calendar day 'YYYY-MM-DD' in the staff time zone (the working-day calendar),
    // not a timestamp; the view draws it at noon UTC so no zone shifts the date.
    replyBy: isNew ? clock.calendar.responseDueDate(i.submitted_at, clock.days) : null,
    days: clock.days,
    isSpam: i.is_spam,
    isArchived: Boolean(i.archived_at),
    archivedAt: i.archived_at,
    spamReason: spamReasonForStaff(i.spam_reason),
    isExample: i.is_example,
    autoReplySentAt: i.auto_reply_sent_at,
    kindKey: i.kind_key,
    kindLabel: i.kind_label,
    sourcePage: i.source_page,
    sourcePageLabel: sourcePageLabel(i.source_page),
    project: i.project_id ? { id: i.project_id, name: i.project_name } : null,
    contact: {
      id: i.record_id,
      name: i.record_name,
      status: i.record_status,
      statusLabel: STATUS_LABELS[i.record_status] ?? i.record_status,
      kindLabel: recordKind?.label ?? i.record_kind_key,
      // ISO text, the same form updateContact compares against (stale-edit check).
      updatedAt: new Date(i.record_updated_at).toISOString(),
      emails: emails.map((e) => ({ id: e.id, email: e.email, isPrimary: e.is_primary })),
    },
    person: { name: i.person_name, email: i.person_email },
    details,
    replies: notes.filter((n) => n.kind === 'email_out').map((n) => ({ noteId: n.id, at: n.created_at, by: n.by_name, body: n.body })),
    answeredOtherWay: notes.filter((n) => n.kind === 'call_or_meeting').map((n) => ({ noteId: n.id, at: n.created_at, by: n.by_name, body: n.body })),
    // Reply to the address the message came from; if staff removed it, the main one.
    defaultToEmailId: personEmail?.id ?? emails.find((e) => e.is_primary)?.id ?? emails[0]?.id ?? null,
  };
}

/**
 * The Messages count, the sidebar badge and the weekly summary: non-spam inquiries not
 * answered yet (`waiting`) and those past the reply limit (`overdue`), counted per
 * inquiry. Example inquiries count only while show_example_data is on; `examplesLeftOut`
 * says how many the list shows beyond the counts. Archived messages are never counted.
 * Callers: inquiries-screen.js (the Messages tab count) and notify.js (the weekly
 * summary email). The sidebar badge is counted by services/badges.js with the same
 * rule in its own SQL (INQUIRIES_WAITING_WHERE). Read-only.
 * @returns {Promise<{waiting: number, overdue: number, examplesLeftOut: {waiting: number, overdue: number}, days: number}>}
 */
export async function inquiryCounts({ now } = {}) {
  const clock = await crmClock(now);
  // Fixed SQL fragments (no input): one scan gives both the listed and the counted
  // figures, so examplesLeftOut is their difference.
  const counted = '(srca_show_example_data() or not is_example)';
  const late = 'submitted_at < ?';
  const row = await db('inquiries')
    .where('is_spam', false)
    .whereNull('first_staff_response_at')
    .whereNull('archived_at')
    .first(
      db.raw('count(*)::int as listed_waiting'),
      db.raw(`(count(*) filter (where ${late}))::int as listed_overdue`, [clock.submittedBefore]),
      db.raw(`(count(*) filter (where ${counted}))::int as waiting`),
      db.raw(`(count(*) filter (where ${counted} and ${late}))::int as overdue`, [clock.submittedBefore]),
    );
  const n = (key) => row?.[key] ?? 0;
  return {
    waiting: n('waiting'),
    overdue: n('overdue'),
    examplesLeftOut: { waiting: n('listed_waiting') - n('waiting'), overdue: n('listed_overdue') - n('overdue') },
    days: clock.days,
  };
}

// ---------------------------------------------------------------------------------
// Status, notes, calls and spam

const statusSchema = z.object({
  status: z.enum(RECORD_STATUSES, { error: 'Choose a status.' }),
  // The status the person was looking at, so two people changing it at once can't
  // silently overwrite each other.
  from: z.preprocess(blank, z.enum(RECORD_STATUSES).optional()).catch(undefined),
});

/**
 * Set a contact's status (any of the five), with a timeline note and an audit row.
 * Called by POST /admin/inquiries/messages/:id/status (crm.edit). The status is the
 * contact's, not the message's: even Closed does not answer a message (FA-7).
 * Throws 404 for an unknown contact, a ZodError for an unknown status, and 409
 * 'stale_status' when `from` no longer matches (someone changed it meanwhile).
 * @param {number|string} id  the contact (crm_records.id)
 * @param {{status: string, from?: string}} input
 * @param {{req?: object, user?: object}} [opts]  who did it, for the note and the audit row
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
    await applyStatus(trx, rec, v.status, actor, opts.req);
    return { changed: true, from: rec.status, to: v.status };
  });
}

const noteSchema = z.object({ body: requiredText(MESSAGE_MAX, 'Write the note first.') });

// Which inquiries a call or reply answers: every unanswered one on the contact (the
// default), one in particular, or none (a general catch-up).
const answersSchema = z.preprocess(
  (v) => (v === undefined || v === null || v === '' ? 'all' : v),
  z.union([z.enum(['all', 'none']), z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER)]),
);

/**
 * Add a plain note to the contact's history (Contacts → "Add a note", and Data →
 * Tables). Locks the contact, writes a crm_notes row of kind 'note' and bumps
 * last_activity_at. No audit row: the note itself is the record, and its text must not
 * be copied into audit_log (privacy). Throws a ZodError for an empty or too long note.
 * @returns {Promise<number>} the note id
 */
export async function addNote(id, input, opts = {}) {
  const rid = idOf(id);
  const actor = actorOf(opts);
  const v = noteSchema.parse(input ?? {});
  return db.transaction(async (trx) => {
    await lockRecord(trx, rid);
    return addTimelineNote(trx, { recordId: rid, authorId: actor?.id, kind: 'note', body: v.body });
  });
}

/**
 * Which inquiries a reply or a call answers, locked for update in the caller's
 * transaction. `ids` are the ones to mark answered now (never spam, never one already
 * answered); `noteInquiryId` is the message the timeline note is filed under (the one
 * message, or the only unanswered one, otherwise none). Refuses (422) a message that
 * moved to another contact or is marked spam: spam is never "answered".
 */
async function inquiriesAnswered(trx, recordId, answers) {
  if (answers === 'none') return { ids: [], noteInquiryId: null };
  if (answers === 'all') {
    const rows = await trx('inquiries').where({ record_id: recordId, is_spam: false }).whereNull('first_staff_response_at').orderBy('id').forUpdate().select('id');
    return { ids: rows.map((r) => r.id), noteInquiryId: rows.length === 1 ? rows[0].id : null };
  }
  const row = await trx('inquiries').where({ id: answers, record_id: recordId }).forUpdate().first('id', 'is_spam', 'first_staff_response_at');
  if (!row) throw new HttpError(422, 'inquiry_not_on_record', 'That message is not on this contact any more. Reload the page.', { field: 'answers' });
  if (row.is_spam) throw new HttpError(422, 'inquiry_is_spam', 'That message is marked as spam. Mark it as not spam first if it needs an answer.', { field: 'body' });
  return { ids: row.first_staff_response_at ? [] : [row.id], noteInquiryId: row.id };
}

/**
 * Set first_staff_response_at once: later replies never move it. The reply-time
 * figures on Data and Home count from submitted_at to this time, so moving it would
 * change history. The `whereNull` guard makes a race between two replies harmless.
 * @returns {Promise<number>} how many inquiries became answered
 */
async function markAnswered(trx, ids) {
  if (!ids.length) return 0;
  return trx('inquiries').whereIn('id', ids).whereNull('first_staff_response_at').update({ first_staff_response_at: trx.fn.now() });
}

/**
 * "Answered another way": a call or meeting counts as the answer.
 * Called by POST /admin/inquiries/messages/:id/answered (crm.edit; `answers` is that
 * message's id) and by Data → Tables. Writes a call_or_meeting note (what was said) and
 * sets first_staff_response_at on the answered messages. No email is sent. The contact's
 * status does not change (only an emailed reply moves New to Contacted).
 * @param {number|string} id  the contact
 * @param {{body: string, answers?: 'all'|'none'|number}} input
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

// Staff may correct what they typed. Emails sent, status changes and the system's own
// notes are history.
const EDITABLE_NOTE_KINDS = Object.freeze(['note', 'call_or_meeting']);


/**
 * Correct a note or a call/meeting note (Data → Tables; the screen's caller checks the
 * capability). Emails sent, status changes and system notes are refused (422): they
 * record what happened. The audit row names the note and its kind, never its text.
 * @returns {Promise<{changed: boolean}>}
 */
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
      throw new HttpError(422, 'note_not_editable', 'Emails sent, status changes and automatic notes stay as they were written.');
    }
    if (note.body === v.body) return { changed: false };
    await trx('crm_notes').where({ id: nid }).update({ body: v.body });
    await audit(auditRequest(opts.req, actor), { action: 'crm.note_update', entityType: 'crm_note', entityId: nid, after: { recordId: rid, kind: note.kind } }, trx);
    return { changed: true };
  });
}

// "Dec 2, 2026" for a calendar day 'YYYY-MM-DD'. The day itself was already worked out
// in the staff time zone (calendar.dayOf), so it is formatted in UTC at midnight UTC,
// where no zone can move it to the day before or after.
const DAY_TEXT = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });
const dayText = (iso) => DAY_TEXT.format(new Date(`${iso}T00:00:00Z`));

/**
 * Mark a message as spam or not. Nothing is deleted either way; spam stops counting as
 * New and is listed under Messages → Spam.
 * Now called only by Data → Tables (Change → Suspected spam); the Messages screen uses
 * moveMessage. It writes the same audit actions (crm.inquiry_spam / crm.inquiry_not_spam)
 * that spamRecently reads, so the 30-day delete guard sees these changes too. Unlike
 * moveMessage, "not spam" here does not start a held-back project follow.
 * @returns {Promise<{changed: boolean}>}
 */
export async function setInquirySpam(id, inquiryId, spam, opts = {}) {
  const rid = idOf(id);
  const iid = idOf(inquiryId, 'That message is not on this contact any more.');
  const actor = actorOf(opts);
  const calendar = await getBusinessCalendar();
  return db.transaction(async (trx) => {
    await lockRecord(trx, rid);
    const inquiry = await trx('inquiries').where({ id: iid, record_id: rid }).forUpdate().first('id', 'is_spam', 'submitted_at');
    if (!inquiry) throw new HttpError(404, 'not_found', 'That message is not on this contact any more.');
    if (inquiry.is_spam === spam) return { changed: false };
    await trx('inquiries')
      .where({ id: iid })
      .update({ is_spam: spam, spam_reason: spam ? `Marked as spam by ${nameOf(actor)}`.slice(0, 200) : null });
    const day = dayText(calendar.dayOf(inquiry.submitted_at));
    const body = spam ? `${nameOf(actor)} marked the message of ${day} as spam. It is kept under Spam and never deleted.` : `${nameOf(actor)} marked the message of ${day} as not spam.`;
    await addTimelineNote(trx, { recordId: rid, inquiryId: iid, authorId: actor?.id, kind: 'system', body });
    await audit(auditRequest(opts.req, actor), { action: spam ? 'crm.inquiry_spam' : 'crm.inquiry_not_spam', entityType: 'inquiry', entityId: iid, after: { recordId: rid } }, trx);
    return { changed: true };
  });
}

// ---------------------------------------------------------------------------------
// Move, Archive and Delete (final polish R6; Messages → Select more and the open
// message's "Move to"). Each is one message in its own transaction, so a bulk run
// (src/admin/bulk.js runBulk) skips a refused one and carries on.

/** Messages → Move to: where a message can go, and its words. */
export const MOVE_TARGETS = Object.freeze({ new: 'New', replied: 'Replied', spam: 'Spam' });

/** Which of New, Replied, Spam a message is in now. */
const placeOf = (row) => (row.is_spam ? 'spam' : row.first_staff_response_at ? 'replied' : 'new');

/** A skip for a bulk run (and a plain answer for one message): 422 with a short reason. */
const skip = (reason, message) => new HttpError(422, 'skipped', message, { reason, field: '_form' });

/**
 * Lock one message for a change, in the caller's transaction: its contact first, then
 * the message (the order every CRM change takes, so two changes never deadlock).
 * Reads the record id without a lock first only to know which contact to lock.
 * Throws 404 for an id that is not a number or not there.
 * @returns {Promise<object>} the inquiry's columns the move, archive and delete need
 */
async function lockMessage(trx, inquiryId) {
  const iid = idOf(inquiryId, MESSAGE_NOT_FOUND);
  const row = await trx('inquiries').where({ id: iid }).first('id', 'record_id');
  if (!row) throw new HttpError(404, 'not_found', MESSAGE_NOT_FOUND);
  // The contact first, then the message: the order every CRM change takes.
  await lockRecord(trx, row.record_id);
  return trx('inquiries')
    .where({ id: iid })
    .forUpdate()
    .first('id', 'record_id', 'contact_id', 'project_id', 'project_updates_opt_in', 'is_spam', 'spam_reason', 'first_staff_response_at', 'submitted_at', 'archived_at');
}

/**
 * Move one message to New, Replied or Spam by hand (R6). To Spam is Mark as spam; to New
 * clears the spam flag and the answer (it is waiting again); to Replied clears the spam
 * flag and counts it as answered now unless it already was. A system note on the
 * contact's history and one audit row (crm.inquiry_move: from, to). Already there:
 * refused with the reason "already <place>" (a bulk run counts it as skipped).
 * Callers: POST /admin/inquiries/messages/:id/move and Select more → Move (crm.edit).
 * Moving does not un-archive the message, send any email, or change the contact's
 * status. Moving out of Spam starts the project follow the message's tick asked for.
 * @param {number|string} inquiryId
 * @param {'new'|'replied'|'spam'} to
 * @returns {Promise<{from: string, to: string}>}
 */
export async function moveMessage(inquiryId, to, opts = {}) {
  if (!Object.hasOwn(MOVE_TARGETS, to)) throw new HttpError(422, 'invalid_input', 'Choose New, Replied or Spam.', { field: 'to' });
  const actor = actorOf(opts);
  const calendar = await getBusinessCalendar();
  return db.transaction(async (trx) => {
    const m = await lockMessage(trx, inquiryId);
    const from = placeOf(m);
    if (from === to) throw skip(`already ${MOVE_TARGETS[to].toLowerCase()}`, `This message is already under ${MOVE_TARGETS[to]}.`);
    // To Spam keeps first_staff_response_at as it was, so a later move back to Replied
    // keeps the original answer time. The reason is cut to the column's 200 characters.
    const patch =
      to === 'spam'
        ? { is_spam: true, spam_reason: `Marked as spam by ${nameOf(actor)}`.slice(0, 200) }
        : to === 'new'
          ? { is_spam: false, spam_reason: null, first_staff_response_at: null }
          : { is_spam: false, spam_reason: null, first_staff_response_at: m.first_staff_response_at ?? trx.fn.now() };
    await trx('inquiries').where({ id: m.id }).update({ ...patch, updated_at: trx.fn.now() });
    const day = dayText(calendar.dayOf(m.submitted_at));
    await addTimelineNote(trx, {
      recordId: m.record_id,
      inquiryId: m.id,
      authorId: actor?.id,
      kind: 'system',
      body: `${nameOf(actor)} moved the message of ${day} from ${MOVE_TARGETS[from]} to ${MOVE_TARGETS[to]}.`,
    });
    await audit(auditRequest(opts.req, actor), { action: 'crm.inquiry_move', entityType: 'inquiry', entityId: m.id, before: { place: from }, after: { recordId: m.record_id, place: to } }, trx);
    // Out of Spam: staff say it is a real message, so its "Email me updates on
    // {project}" tick, kept on the inquiry, starts the follow intake held back (R10).
    let follow = null;
    if (from === 'spam' && m.project_updates_opt_in && m.project_id && m.contact_id) {
      const person = await trx('crm_contacts').where({ id: m.contact_id }).first('email');
      if (person?.email) {
        follow = await followFromInquiry(trx, { inquiryId: m.id, recordId: m.record_id, projectId: m.project_id, contactId: m.contact_id, email: person.email }, { req: opts.req, user: actor });
        if (follow?.followed && !follow.already) {
          await addTimelineNote(trx, { recordId: m.record_id, inquiryId: m.id, authorId: actor?.id, kind: 'system', body: `Updates on ${follow.projectName} start now: this message asked for them.` });
        } else if (follow?.reason === 'limit') {
          await addTimelineNote(trx, {
            recordId: m.record_id,
            inquiryId: m.id,
            authorId: actor?.id,
            kind: 'system',
            body: `This message asks for updates on ${follow.projectName}, but they did not start: this address started ${FOLLOWS_PER_DAY} follows in the last day.`,
          });
        }
      }
    }
    return { from, to, follow };
  });
}

/**
 * Archive one message (D2): hidden from All, New, Replied and Spam, kept whole, shown
 * under Archived, reversible. Never stops emails the person asked for.
 * Callers: POST /admin/inquiries/messages/:id/archive and Select more (crm.edit).
 * Refused (422 'skipped') when already archived. One audit row; no timeline note.
 */
export async function archiveMessage(inquiryId, opts = {}) {
  const actor = actorOf(opts);
  return db.transaction(async (trx) => {
    const m = await lockMessage(trx, inquiryId);
    if (m.archived_at) throw skip('already archived', 'This message is already archived.');
    await trx('inquiries').where({ id: m.id }).update({ archived_at: trx.fn.now(), archived_by: actor?.id ?? null, updated_at: trx.fn.now() });
    await audit(auditRequest(opts.req, actor), { action: 'crm.inquiry_archive', entityType: 'inquiry', entityId: m.id, after: { recordId: m.record_id } }, trx);
    return { archived: true };
  });
}

/**
 * Unarchive one message: back in its place (New, Replied or Spam), which is read from
 * its spam flag and answer time, so nothing else needs restoring. crm.edit; refused
 * (422 'skipped') when not archived. A new genuine message from the same address also
 * un-archives (unarchiveOnArrival).
 */
export async function unarchiveMessage(inquiryId, opts = {}) {
  const actor = actorOf(opts);
  return db.transaction(async (trx) => {
    const m = await lockMessage(trx, inquiryId);
    if (!m.archived_at) throw skip('not archived', 'This message is not archived.');
    await trx('inquiries').where({ id: m.id }).update({ archived_at: null, archived_by: null, updated_at: trx.fn.now() });
    await audit(auditRequest(opts.req, actor), { action: 'crm.inquiry_unarchive', entityType: 'inquiry', entityId: m.id, after: { recordId: m.record_id } }, trx);
    return { archived: false };
  });
}

/** How long a message marked as spam stays undeletable after it was moved out of Spam. */
export const SPAM_DELETE_WINDOW_DAYS = 30;

/**
 * Was this message marked as spam, or moved out of Spam, in the last 30 days? From its
 * own audit rows (Mark as spam, Not spam, Move to/from Spam), so Move to New, which
 * clears the flag, cannot be used to get round "spam is never deleted".
 */
async function spamRecently(trx, inquiryId) {
  // audit_log.entity_id is text (it holds ids of every kind), hence String(). The
  // jsonb ->> reads the move's before/after place.
  const row = await trx('audit_log')
    .where({ entity_type: 'inquiry', entity_id: String(inquiryId) })
    .andWhereRaw(`at > now() - make_interval(days => ?)`, [SPAM_DELETE_WINDOW_DAYS])
    .andWhere((w) =>
      w
        .whereIn('action', ['crm.inquiry_spam', 'crm.inquiry_not_spam'])
        .orWhere((x) => x.where('action', 'crm.inquiry_move').andWhereRaw("(before ->> 'place' = 'spam' or after ->> 'place' = 'spam')")),
    )
    .first('id');
  return Boolean(row);
}

/**
 * Delete one message for good (R6; admins with a fresh sign-in code, checked by the
 * route). Refused for a message marked as spam, or marked or moved out of Spam in the
 * last 30 days ("archive it instead"), so suspected spam is never deleted (§15). One
 * transaction: inquiries that named it as their possible duplicate forget it, its own
 * timeline notes and its email records go, its areas and support types cascade, and a
 * project follow it started keeps going without it (inquiry_id set null by the FK).
 * The audit row keeps counts only.
 * Reached only through Select more → Delete (bulkRequest checks data.manage; the
 * confirmation page and the POST check a sign-in code from the last 15 minutes). The
 * message's contact stays, even when this was its only message. Refusal: 409
 * 'spam_kept' (a bulk run reports it as skipped with the reason).
 * @returns {Promise<{counts: {notes: number, emailRecords: number}}>}
 */
export async function deleteMessage(inquiryId, opts = {}) {
  const actor = actorOf(opts);
  return db.transaction(async (trx) => {
    const m = await lockMessage(trx, inquiryId);
    if (m.is_spam || (await spamRecently(trx, m.id))) {
      throw new HttpError(409, 'spam_kept', 'This message is or was recently marked as spam, so it is kept. Archive it instead.', { reason: 'marked as spam: archive it instead', field: '_form' });
    }
    // Order matters: the rows that point at the inquiry go first, because those foreign
    // keys (possible_duplicate_of, crm_notes.inquiry_id) do not cascade. email_log has
    // no foreign key (related_id is text), so its rows are found by type and id.
    await trx('inquiries').where({ possible_duplicate_of: m.id }).update({ possible_duplicate_of: null });
    const notes = await trx('crm_notes').where({ inquiry_id: m.id }).delete();
    const emailRecords = await trx('email_log').where({ related_type: 'inquiry', related_id: String(m.id) }).delete();
    await trx('inquiries').where({ id: m.id }).delete();
    const counts = { notes, emailRecords };
    await audit(auditRequest(opts.req, actor), { action: 'crm.inquiry_delete', entityType: 'inquiry', entityId: m.id, before: { recordId: m.record_id, ...counts } }, trx);
    return { counts };
  });
}

// ---------------------------------------------------------------------------------
// Replies by email

export const REPLY_TEMPLATE_KEY = 'crm_reply';

/** Is the reply email template registered (src/content/pages/emails.js)? */
export const replyByEmailAvailable = () => EMAIL_TEMPLATES.some((t) => t.key === REPLY_TEMPLATE_KEY);

// Square brackets mark the part staff must write themselves; a reply still holding one
// is refused, so nobody receives "[Write your answer here.]".
const FILL_IN = /\[[^\]\n]{1,80}\]/;

/** Starting texts for a reply (edited under Automatic emails → Reply from staff), plus a blank start. */
export const REPLY_STARTERS = Object.freeze([...REPLY_STARTER_TEXTS, { key: 'blank', label: 'Blank', body: '' }]);
export { replyStarterKey };

/**
 * The starting texts with their published words: each starter's body is replaced by
 * the CMS block staff edited (Automatic emails → Reply from staff) when that block is
 * registered; "Blank" stays empty. Read on each Messages page view that shows a Reply box.
 */
export async function replyStarters() {
  const editable = REPLY_STARTERS.filter((s) => s.body && REGISTRY_BY_KEY.has(replyStarterKey(s.key)));
  if (!editable.length) return REPLY_STARTERS;
  const cms = helpersFor({ cmsContent: await loadContent() });
  return REPLY_STARTERS.map((s) => (editable.includes(s) ? { ...s, body: cms.value(replyStarterKey(s.key)) } : s));
}

const replySchema = z
  .object({
    toEmailId: z.coerce.number({ error: 'Choose the address the email goes to.' }).int().positive('Choose the address the email goes to.'),
    body: requiredText(MESSAGE_MAX, 'Write the message first.'),
    inquiryId: z.preprocess(blank, z.coerce.number().int().positive().optional()),
  })
  .superRefine((v, ctx) => {
    if (FILL_IN.test(v.body)) ctx.addIssue({ code: 'custom', path: ['body'], message: 'Replace the words in [square brackets] with your own before sending.' });
  });

/**
 * Email a contact: a reply to one message, or "Email" on the contact. Sent with the
 * crm_reply template and the signature signed by the person sending (their name as
 * {name}). On success the message (or every unanswered message of the contact, when no
 * message is given) is answered, the text is kept as a reply in the history, and a New
 * contact becomes Contacted. A failed send writes nothing.
 * @param {number|string} recordId
 * @param {{toEmailId: number|string, body: string, inquiryId?: number|string}} input
 * Over the reply cap (emailCaps.js crm_reply) it is refused with a 429 and nothing saved.
 * @returns {Promise<{noteId: number, status: 'sent'|'logged', answered: number, to: string}>}
 */
// Order of work: validate, check the target messages, send, and only then write. The
// send happens outside any transaction, because an email cannot be rolled back and a
// database lock should not be held while waiting on the mail provider. The checks are
// repeated inside the final transaction (a message may have moved meanwhile).
export async function sendContactEmail(recordId, input, opts = {}) {
  const rid = idOf(recordId);
  const actor = actorOf(opts);
  const v = replySchema.parse(input ?? {});
  if (!replyByEmailAvailable()) {
    throw new HttpError(503, 'reply_unavailable', 'Replying by email is not set up on this server yet. Reply from your own email and add a note here.');
  }
  const record = await db('crm_records').where({ id: rid }).first('id', 'display_name', 'record_kind');
  if (!record) throw new HttpError(404, 'not_found', 'That contact was not found. It may have been deleted.');
  // The address is chosen by its row id and must belong to this contact: a crafted
  // post cannot send SRCA's signed email to an address that is not on the contact.
  const to = await db('crm_contact_emails').where({ id: v.toEmailId, record_id: rid }).first('id', 'email');
  if (!to) throw new HttpError(422, 'not_on_contact', 'That address is not on this contact any more. Choose another.', { field: 'to' });
  // Checked before sending: an email that has left can't be taken back.
  await db.transaction((trx) => inquiriesAnswered(trx, rid, v.inquiryId ?? 'all'));

  // Greet the person who owns that address; failing that a person-contact's own name;
  // failing that the CMS's neutral word. An organization's name is never used as a
  // greeting ("Hello Pacific Water Trust," reads wrong).
  const person = await db('crm_contacts').where({ email: to.email }).first('name');
  const greeting = greetingName(person?.name) ?? (record.record_kind === 'individual' ? greetingName(record.display_name) : null) ?? (await greetingFallback());
  // The signature's {name}: the sender's display name, never their address. With no
  // display name no signer is passed, and email.js signs it the way it signs automatic
  // emails ("The SRCA team").
  const signer = signerName(actor);
  const sent = await sendEmail({
    to: to.email,
    templateKey: REPLY_TEMPLATE_KEY,
    data: { name: greeting, message: v.body, sender: signer ?? nameOf(actor) },
    related: { type: 'crm_record', id: rid },
    ...(signer ? { signer } : {}),
  });
  if (sent.status === 'failed') {
    throw new HttpError(502, 'email_failed', 'The email could not be sent, so nothing was saved. Your reply is still below: try again in a few minutes.', { field: 'body' });
  }
  // Over the staff reply cap (emailCaps.js, SC-8) nothing left SRCA, so nothing is
  // saved either: no reply note, the messages stay unanswered, the status unchanged.
  if (sent.status === 'capped') {
    throw new HttpError(429, 'email_capped', 'SRCA has sent a lot of email in the last hour, so this reply was not sent and nothing was saved. Your reply is still below: try again later.', { field: 'body' });
  }
  // The subject as it was rendered, so the history shows exactly what went out.
  const logged = sent.id ? await db('email_log').where({ id: sent.id }).first('subject') : null;
  // Held (house rule 19, call 32: MAIL_FROM blank, SES in the sandbox or paused): kept in
  // the history so the words aren't lost, but nothing left SRCA, so the messages stay
  // waiting (Late still counts them) and the contact's status doesn't move to Contacted.
  const held = sent.status === 'held';
  const notDelivered = held
    ? '\n\n(Not sent: email is not set up on this server yet. The messages still wait for an answer.)'
    : sent.status === 'logged'
      ? `\n\n(Not delivered: ${sent.error ? 'the address is an example that cannot receive email' : 'this server writes emails to its log instead of sending them'}.)`
      : '';
  // The write: the reply kept as an email_out note (who it went to, the subject and the
  // words), the messages answered, New → Contacted, and one audit row with ids and the
  // delivery status only (never the words or the address).
  return db.transaction(async (trx) => {
    const rec = await lockRecord(trx, rid);
    const target = await inquiriesAnswered(trx, rid, v.inquiryId ?? 'all');
    const answered = held ? 0 : await markAnswered(trx, target.ids);
    const body = `To ${to.email}${logged?.subject ? `\nSubject: ${logged.subject}` : ''}\n\n${v.body}${notDelivered}`;
    const noteId = await addTimelineNote(trx, { recordId: rid, inquiryId: target.noteInquiryId, authorId: actor?.id, kind: 'email_out', body });
    if (rec.status === 'new' && !held) await applyStatus(trx, rec, 'contacted', actor, opts.req);
    await audit(
      auditRequest(opts.req, actor),
      { action: 'crm.reply_send', entityType: 'crm_record', entityId: rid, after: { inquiryIds: target.ids, emailLogId: sent.id, status: sent.status, noteId } },
      trx,
    );
    return { noteId, answered, status: sent.status, to: to.email };
  });
}

// Re-exported for older importers (see the export block at the top).
export { staffFormatter };
