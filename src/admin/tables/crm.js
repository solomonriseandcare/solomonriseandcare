// The Data screen's descriptors of the CRM tables (Inquiries; §5.2, §9.4). Kept in their
// own file so the Inquiries area changes them without touching src/admin/tables.js,
// which lists them in its 'crm' group in this order. Fields: see src/admin/tables.js.
//
// Data → Tables (routes/admin/data-tables.js, services/data.js) reads these objects to
// draw each table's list, its row form and its download, and to decide what it allows:
//   actions   true = allowed; a string = refused, and the string is what the page says
//             instead (where to make that change). The contact tables are view-only
//             here, so an address can never be moved off its contact by hand and the
//             "one address, one contact" rule holds.
//   columns   one helper per column (helpers.js): its label, type and limits; readOnly
//             columns are shown but never written; fixed ones are set once on create.
//   secret    a column that is never shown or exported (inquiries.ip_hash).
// The spelling "organisation" in some labels is this file's older wording; the screens
// elsewhere say "organization".

import {
  col,
  idKey,
  text,
  longtext,
  bool,
  date,
  when,
  ref,
  choice,
  secret,
  createdAt,
  stamps,
  example,
  RELATIONSHIP_TYPES,
} from './helpers.js';

/** Contacts and their addresses are changed in Inquiries → Contacts, never by hand here. */
export const VIEW_ONLY_CRM = 'Change contacts in Inquiries → Contacts, so each email address stays with one contact.';
// The help text for columns the redesign stopped using (kept in the database so older
// rows and the migrations stay valid, shown read-only).
const RETIRED = 'No longer used (2026-12 redesign).';

export const CRM_TABLES = [
  {
    name: 'crm_records',
    label: 'Contacts',
    one: 'contact',
    group: 'crm',
    about: 'Everyone SRCA has heard from (Inquiries → Contacts): donors, funders, partners and anyone who has written in.',
    key: ['id'],
    title: ['display_name'],
    mainScreen: { label: 'Inquiries → Contacts', href: '/admin/inquiries/contacts', rowHref: '/admin/inquiries/contacts/:key' },
    actions: { create: VIEW_ONLY_CRM, update: VIEW_ONLY_CRM, delete: true },
    deleteHow: 'The contact and everything they sent (inquiries, replies, notes, emails and phone numbers) are deleted for good, and the email records sent to them. Not possible while they have university applications.',
    deleteNeedsReason: false,
    columns: [
      idKey(),
      text('display_name', 'Name', 200, { required: true }),
      choice('record_kind', 'Person or organisation', [['individual', 'A person'], ['organization', 'An organisation']], { required: true }),
      choice('relationship_type', 'Relationship', RELATIONSHIP_TYPES, { required: true }),
      choice('status', 'Status', [['new', 'New'], ['contacted', 'Contacted'], ['in_conversation', 'In conversation'], ['partner_donor', 'Partner / donor'], ['closed', 'Closed']]),
      ref('owner_id', 'Owner', 'users', { readOnly: true, help: RETIRED }),
      ref('country_code', 'Country', 'countries', { required: true }),
      text('region', 'State or region', 100),
      longtext('notes', 'Notes', 4000, { help: 'What staff want to remember about this contact.' }),
      bool('show_as_partner', 'Listed as a partner on the website', { readOnly: true, help: `${RETIRED} Partners are listed in the Website editor (About).` }),
      text('public_name', 'Public name', 200, { readOnly: true, help: RETIRED }),
      ref('public_logo_media_id', 'Public logo', 'media', { readOnly: true, help: RETIRED }),
      col('public_website', 'Public website', 'url', { maxLength: 500, readOnly: true, help: RETIRED }),
      when('last_activity_at', 'Last activity'),
      example(),
      ...stamps(),
    ],
  },

  {
    name: 'crm_contacts',
    label: 'People who wrote in',
    one: 'person who wrote in',
    group: 'crm',
    about: 'The people who wrote in: each inquiry and application points at one. Their email and phone are kept in step with their contact’s lists.',
    key: ['id'],
    title: ['name', 'email'],
    mainScreen: { label: 'Inquiries → Contacts', href: '/admin/inquiries/contacts' },
    actions: { create: VIEW_ONLY_CRM, update: VIEW_ONLY_CRM, delete: VIEW_ONLY_CRM },
    columns: [
      idKey(),
      ref('record_id', 'Contact', 'crm_records', { required: true, fixed: true, help: 'Which contact this person belongs to. Change contacts in Inquiries → Contacts.' }),
      text('name', 'Name', 200, { required: true }),
      col('email', 'Email address', 'email', { maxLength: 254, help: 'Kept in step with the contact’s emails.' }),
      text('phone', 'Phone', 40),
      text('role_title', 'Role', 120),
      bool('is_primary', 'Main contact', { help: 'One per record.' }),
      bool('newsletter_opt_in', 'Wants the newsletter'),
      when('newsletter_opt_in_at', 'Asked for the newsletter', { readOnly: true }),
      ...stamps(),
    ],
  },

  {
    name: 'crm_contact_emails',
    label: 'Contact email addresses',
    one: 'contact email address',
    group: 'crm',
    about: 'Every email address of each contact. An address belongs to one contact only; one is the main one.',
    key: ['id'],
    title: ['email'],
    mainScreen: { label: 'Inquiries → Contacts', href: '/admin/inquiries/contacts' },
    actions: { create: VIEW_ONLY_CRM, update: VIEW_ONLY_CRM, delete: VIEW_ONLY_CRM },
    columns: [
      idKey(),
      ref('record_id', 'Contact', 'crm_records', { required: true, fixed: true }),
      col('email', 'Email address', 'email', { required: true, maxLength: 254 }),
      bool('is_primary', 'Main address', { help: 'One per contact.' }),
      ...stamps(),
    ],
  },

  {
    name: 'crm_contact_phones',
    label: 'Contact phone numbers',
    one: 'contact phone number',
    group: 'crm',
    about: 'Every phone number of each contact; one is the main one.',
    key: ['id'],
    title: ['phone'],
    mainScreen: { label: 'Inquiries → Contacts', href: '/admin/inquiries/contacts' },
    actions: { create: VIEW_ONLY_CRM, update: VIEW_ONLY_CRM, delete: VIEW_ONLY_CRM },
    columns: [
      idKey(),
      ref('record_id', 'Contact', 'crm_records', { required: true, fixed: true }),
      text('phone', 'Phone', 40, { required: true, help: 'Needs at least one digit. A number is kept once per contact.' }),
      bool('is_primary', 'Main number', { help: 'One per contact.' }),
      ...stamps(),
    ],
  },

  {
    name: 'inquiries',
    label: 'Inquiries',
    one: 'inquiry',
    group: 'crm',
    about: 'Every message sent through the website’s forms.',
    key: ['id'],
    title: ['submitted_at', 'organization_and_role'],
    mainScreen: { label: 'Inquiries → Messages', href: '/admin/inquiries', rowHref: '/admin/inquiries/messages/:key' },
    // §15 "Suspected spam … is never deleted", and a real inquiry is the CRM's record of
    // what was asked, so neither is offered a delete here. The one way to delete a
    // single message is Inquiries → Messages → Select more → Delete (final polish R6:
    // admins, a fresh sign-in code, refused for spam), and the contact's privacy delete
    // removes all of a person's messages.
    actions: {
      create: true,
      update: true,
      delete:
        'Inquiries are kept as the record of what people sent, and suspected spam is never deleted. To set one aside, mark it as spam in Inquiries → Messages, or here with Change → Suspected spam.',
  },
    columns: [
      idKey(),
      ref('record_id', 'CRM record', 'crm_records', { required: true }),
      ref('contact_id', 'Contact', 'crm_contacts', { required: true, help: 'Must be a contact of the CRM record above.' }),
      ref('inquiry_type_id', 'Inquiry type', 'inquiry_types', { required: true }),
      ref('project_id', 'About project', 'projects'),
      text('organization_and_role', 'Organisation and role', 200),
      text('university_program', 'University programme', 200),
      ref('giving_range_id', 'Giving range', 'giving_ranges'),
      text('ways_to_give', 'Ways to give', 500, { help: 'From the Donate form: the ways to give the visitor chose.' }),
      ref('country_code', 'Country', 'countries', { required: true }),
      text('region', 'State or region', 100),
      longtext('message', 'Message', 4000, { required: true }),
      bool('consent_to_contact', 'Agreed to be contacted', { required: true, help: 'Every inquiry needs this (§2.6).' }),
      bool('newsletter_opt_in', 'Wants the newsletter'),
      text('source_page', 'Sent from page', 500, { required: true }),
      // The response-time figures and the overdue flag count from this (§9.2, §9.4), so
      // it is set when the inquiry is added and never moved afterwards.
      when('submitted_at', 'Sent', { fixed: true, help: 'When it arrived (left empty: now). It can’t change later, because reply times are counted from it.' }),
      // §9.4: only an email reply or a logged call or meeting is a staff response, and
      // the CRM sets this when one happens; typing a date would clear "Awaiting response".
      // Since final polish R6, Messages → Move to also changes it: to Replied sets it
      // (when empty), to New clears it. The help text below predates that.
      when('first_staff_response_at', 'First answered', { readOnly: true, help: 'Set when someone replies by email or saves “Answered another way” in Inquiries.' }),
      bool('is_spam', 'Suspected spam'),
      text('spam_reason', 'Why it looks like spam', 200),
      secret('ip_hash', 'Network fingerprint'),
      when('auto_reply_sent_at', 'Automatic reply sent', { readOnly: true }),
      ref('possible_duplicate_of', 'Possibly the same as', 'inquiries'),
      ref('possible_duplicate_record_id', 'Possibly the same organization as', 'crm_records', {
        help: 'Used instead of “Possibly the same as” when that organization’s record has no inquiry. Fill in one of the two, not both.',
      }),
      example(),
      ...stamps(),
    ],
  },

  {
    name: 'inquiry_pillars',
    label: 'Pillars in inquiries',
    one: 'pillar in an inquiry',
    group: 'crm',
    about: 'Which areas of work each inquiry is about.',
    key: ['inquiry_id', 'pillar_id'],
    title: ['inquiry_id', 'pillar_id'],
    actions: { create: true, update: true, delete: true },
    columns: [ref('inquiry_id', 'Inquiry', 'inquiries', { required: true, fixed: true }), ref('pillar_id', 'Pillar', 'pillars', { required: true }), createdAt()],
  },

  {
    name: 'inquiry_support_types',
    label: 'Support offered in inquiries',
    one: 'support offered in an inquiry',
    group: 'crm',
    about: 'Which kinds of help each inquiry offers.',
    key: ['inquiry_id', 'support_type_id'],
    title: ['inquiry_id', 'support_type_id'],
    actions: { create: true, update: true, delete: true },
    columns: [ref('inquiry_id', 'Inquiry', 'inquiries', { required: true, fixed: true }), ref('support_type_id', 'Support type', 'support_types', { required: true }), createdAt()],
  },

  {
    name: 'crm_notes',
    label: 'CRM notes',
    one: 'CRM note',
    group: 'crm',
    about: 'The history of each contact in Inquiries → Contacts: notes, emails, calls and changes.',
    key: ['id'],
    title: ['kind', 'created_at'],
    mainScreen: { label: 'Inquiries → Contacts', href: '/admin/inquiries/contacts' },
    actions: { create: true, update: true, delete: true },
    deleteHow:
      'Only a written note can be deleted, and it is deleted for good. Calls and meetings (they can count as answering an inquiry), emails sent, status and owner changes and automatic notes stay on the timeline.',
    columns: [
      idKey(),
      ref('record_id', 'CRM record', 'crm_records', { required: true, fixed: true }),
      ref('inquiry_id', 'About inquiry', 'inquiries', { readOnly: true }),
      ref('author_id', 'Written by', 'users', { readOnly: true }),
      choice('kind', 'Kind', [['note', 'Note'], ['email_out', 'Email sent'], ['call_or_meeting', 'Call or meeting'], ['status_change', 'Status change'], ['assignment', 'Owner change'], ['system', 'System']], {
        required: true,
        fixed: true,
        help: 'Add a note or a call or meeting; the other kinds are written by the system.',
      }),
      longtext('body', 'Text', 10000, { required: true }),
      ...stamps(),
    ],
  },
];
