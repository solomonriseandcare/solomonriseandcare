// The Data screen's description of every table (§9.14): what each column is called in
// plain words, how it is edited, which other table it points at, and what the screen
// may and may not do with the table. src/services/data.js reads only this file to
// build its lists, forms, validation and delete checks, so adding a table to
// db/schema.sql means adding it here (tests/api/data-screen.test.js fails until every
// table and column in the database is described).
//
// This file is pure data: no database, no services. The behaviour that routes a write
// through a main screen's service (versions, check-in plans, consent…) lives in
// services/data.js, keyed by table name.
//
// Column fields
//   name      the database column
//   label     what the admin sees (plain language, §2.9)
//   type      key | text | longtext | integer | decimal | boolean | date | datetime |
//             email | url | uuid | choice | ref | json | secret
//               key     a value the database makes (identity): never typed in
//               secret  password, MFA and token columns: never selected, never shown
//                       (§9.14 documented exception)
//   required  must have a value (the column is NOT NULL with no default)
//   readOnly  shown, never edited here (the system or a main screen maintains it)
//   fixed     typed when the row is added, then read-only (keys other code relies on,
//             and the parent a row belongs to)
//   maxLength, min, max   the CHECK limits, so a bad value gets a plain message first
//   options   [value, label] pairs for a choice (the CHECK's values)
//   ref       the table a reference points at (its one-column key)
//   help      one line under the input
//   auditValue false: staff-only or personal (exact spot, address, phones, the story
//             subject's name, consent names, help messages). A change is named in the activity
//             history (after.changed) but its value never reaches audit_log, which is
//             append-only (services/data.js).
//   versionField  on a *_versions table: the camelCase field services/versions.js saves
//   blockTypes    content_versions only: the block types the field belongs to
//
// Table fields
//   name, label (plural), one (singular, lower case), group, about (one line)
//   key       the primary key column(s); a composite key is written "a,b" in addresses
//   title     columns that name a row in lists, pickers and messages
//   actions   { list, view, create, update, delete }: true, or the plain-language reason
//             it is not offered here (the documented exceptions, §9.14 and §21.1 #12)
//   deleteHow what Delete does, shown before anyone confirms; tables without it are
//             deleted for good, and only once nothing else refers to the row
//   deleteNeedsReason  Delete asks why (it records a withdrawal or rejection)
//   sensitive sign-in tables (§15: role changes). Every table's rows, read or changed,
//             now need a sign-in code from the last 15 minutes (routes/admin/data-tables.js,
//             routes/api/admin/data.js), so the routes no longer read this flag.
//   versions  publishable records (§5.1): the table holding their saved versions
//   mainScreen where people normally change these rows: { label, href, rowHref? };
//             rowHref is one row's own page there, with ':key' standing for the
//             row's key (encode it first)
//   hidden    the table is never listed (its list action carries the reason)
//   hiddenRows { column, values, reason }: rows of an otherwise listed table that the
//             screen never lists, opens or changes (settings: retired keys, final polish
//             LE C.1 #20); services/data.js filters them and answers with the reason
//   versionOf { table, kind, column } on a *_versions table: the record it saves text for,
//             the kind services/data.js saveText uses, and the column naming the record
//
// Who reads it: services/data.js (every list, form, check and write), the Data routes
// (allows / reasonNot for the not-offered pages), and tests/api/data-screen.test.js,
// which compares it with the live schema. Privacy rules that live here, not in code:
// `secret` columns are never selected; `auditValue: false` keeps a value out of the
// append-only audit log; `hidden` tables (sign-in sessions, file bytes, unsent replies)
// are never listed or opened.

// ---------------------------------------------------------------------------------
// Column builders (src/admin/tables/helpers.js; CRM tables in src/admin/tables/crm.js).

import {
  col,
  idKey,
  uuidKey,
  text,
  longtext,
  int,
  dec,
  bool,
  date,
  when,
  ref,
  choice,
  secret,
  json,
  createdAt,
  updatedAt,
  stamps,
  example,
  publishState,
  versionMeta,
  versionTail,
} from './tables/helpers.js';
import { CRM_TABLES } from './tables/crm.js';

// ---------------------------------------------------------------------------------
// Shared option lists (the CHECK constraints' values in plain words)

const ENTRY_TYPES = [
  ['visit', 'Visit'],
  ['people_served', 'People served'],
  ['business_metrics', 'Business numbers'],
  ['story', 'Story'],
  ['photos', 'Photos only'],
  ['adjustment', 'Adjustment'],
];
// Check-in rules keep the four kinds they had: a "Photos only" entry is the field app's
// and an adjustment an admin's (DECISIONS §160), never something a plan asks for
// (db/schema.sql: the rules' CHECKs list four values).
const RULE_ENTRY_TYPES = ENTRY_TYPES.filter(([v]) => v !== 'photos' && v !== 'adjustment');
const SCHEDULES = [
  ['once', 'Once'],
  ['weekly', 'Every week'],
  ['monthly', 'Every month'],
  ['quarterly', 'Every three months'],
  ['yearly', 'Every year'],
];
const PUBLISH_STATUSES = [
  ['draft', 'Draft'],
  ['in_review', 'Waiting for approval'],
  ['published', 'On the website'],
  ['withdrawn', 'Withdrawn'],
];

// Reasons shared by several tables. Each names where to go instead.
const VERSION_HISTORY = 'Saved versions are the record’s history and are never changed or removed. To change the text, edit the record itself or add a version here: either way a new version is saved.';
const FROM_REGISTRY = 'The website’s pages declare these, and the system adds them when it starts. Change the words and pictures by editing the block (a new draft is saved), or on the Website screen.';
const TEAM_INVITE = 'A new account needs a sign-up link the person opens to choose their own password and sign-in code. Use Team → Invite someone, which emails the link.';

// ---------------------------------------------------------------------------------
// Groups, in the order the Data screen lists them

// The headings of the Tables page, in order. Every table names one of these keys.
export const GROUPS = Object.freeze([
  // Named as the sidebar names the areas (LC-8).
  { key: 'people', label: 'Team and sign-in' },
  { key: 'reference', label: 'Lists used in forms' },
  { key: 'projects', label: 'Projects and businesses' },
  { key: 'plans', label: 'Check-ins' },
  { key: 'numbers', label: 'Indicators' },
  { key: 'field', label: 'Field entries' },
  { key: 'consent', label: 'Consent and stories' },
  { key: 'media', label: 'Photos and documents' },
  { key: 'website', label: 'Website' },
  { key: 'crm', label: 'Inquiries' },
  { key: 'board', label: 'University board' },
  { key: 'system', label: 'System records' },
]);

// ---------------------------------------------------------------------------------
// The tables

// Every table is pushed here in the order the Tables page lists it within its group;
// the checks at the end freeze the list and build the lookups.
const T = [];

// --- People and sign-in (§4, §9.11). Changes here need a recent sign-in code (§15).

T.push({
  name: 'users',
  label: 'Staff accounts',
  one: 'staff account',
  group: 'people',
  about: 'Everyone who can sign in to the admin or Rise OnTheGo.',
  key: ['id'],
  title: ['display_name', 'email'],
  sensitive: true,
  mainScreen: { label: 'Team', href: '/admin/team' },
  actions: { create: TEAM_INVITE, update: true, delete: true },
  deleteHow: 'Accounts are never deleted, because their name stays on everything they did. This turns the account off (Disabled) and signs the person out everywhere. You can turn it back on later by changing Account to Active.',
  columns: [
    idKey(),
    col('email', 'Email address', 'email', { required: true, maxLength: 254 }),
    text('display_name', 'Name', 120, { help: 'Required once the person has accepted their invite.' }),
    secret('password_hash', 'Password'),
    choice('status', 'Account', [['invited', 'Invited, not signed up yet'], ['active', 'Active'], ['disabled', 'Disabled']], {
      help: 'Disabled signs the person out everywhere. Invited accounts become active when the person accepts their link.',
    }),
    // §9.14 "MFA columns are never shown", read as the database team did for
    // srca_readonly (db/schema.sql grants): the on/off flag counts as an MFA column.
    secret('mfa_enabled', 'Sign-in code app'),
    secret('mfa_secret_enc', 'Sign-in code secret'),
    secret('mfa_last_step', 'Last sign-in code used'),
    int('failed_logins', 'Wrong passwords in a row', 0, 2147483647, { readOnly: true }),
    when('locked_until', 'Locked until', { readOnly: true }),
    when('last_login_at', 'Last signed in', { readOnly: true }),
    text('phone', 'Phone (staff only)', 40, { auditValue: false, help: 'Digits, spaces and + ( ) . / - only, 3 to 40 characters. Shown to the team, never on the website.' }),
    when('last_seen_at', 'Last active', { readOnly: true }),
    choice('last_seen_app', 'Last active in', [['admin', 'The admin'], ['field', 'Rise OnTheGo']], { readOnly: true }),
    ...stamps(),
  ],
});

// A notification choice is yes, no or empty (null: the default for the person's roles),
// so it is a choice rather than a tick box: a form's unticked box would save "no" for
// every notification the admin did not touch.
const notifyChoice = (name, label, roleDefault) =>
  choice(name, label, [['true', 'Yes'], ['false', 'No']], { help: `Empty (none) = the default for the person’s roles (${roleDefault}).` });

T.push({
  name: 'user_preferences',
  label: 'Personal settings',
  one: 'person’s settings',
  group: 'people',
  about: 'Each person’s own choices: which emails they get, how the admin looks, and their language and text size in Rise OnTheGo.',
  key: ['user_id'],
  title: ['user_id'],
  mainScreen: { label: 'Settings', href: '/admin/settings/notifications' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The person’s own choices are removed, so they get the defaults for their roles again.',
  columns: [
    ref('user_id', 'Person', 'users', { required: true, fixed: true }),
    notifyChoice('notify_inquiries', 'Email me new inquiries', 'admins: yes'),
    notifyChoice('notify_entries', 'Email me entries to review', 'admins: yes'),
    notifyChoice('notify_field_help', 'Email me field app help messages', 'admins: yes'),
    notifyChoice('notify_applications', 'Email me university applications', 'off'),
    notifyChoice('notify_weekly_summary', 'Email me the weekly summary', 'admins: yes'),
    choice('admin_text_size', 'Admin text size', [['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']]),
    bool('admin_high_contrast', 'Admin high contrast'),
    bool('admin_reduce_motion', 'Admin reduced motion'),
    choice('field_language', 'Language in Rise OnTheGo', [['en', 'English'], ['pis', 'Pijin']]),
    choice('field_text_size', 'Text size in Rise OnTheGo', [['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']]),
    when('field_prefs_updated_at', 'Rise OnTheGo choices last changed', { readOnly: true }),
    ...stamps(),
  ],
});

T.push({
  name: 'roles',
  label: 'Roles',
  one: 'role',
  group: 'people',
  about: 'What a person can do: admin, editor, viewer or field staff (§4).',
  key: ['id'],
  title: ['label', 'key'],
  sensitive: true,
  actions: {
    create: 'The four roles are fixed: the permission rules are written for exactly these. You can change how a role is named.',
    update: true,
    delete: 'The four roles are fixed: the permission rules are written for exactly these. You can change how a role is named.',
  },
  columns: [
    idKey(),
    text('key', 'Code name', 40, { required: true, fixed: true, help: 'Used by the system; it never changes.' }),
    text('label', 'Name shown', 80, { required: true }),
    ...stamps(),
  ],
});

T.push({
  name: 'user_roles',
  label: 'Roles given to people',
  one: 'role given to a person',
  group: 'people',
  about: 'Which roles each person holds. A person can hold more than one.',
  key: ['user_id', 'role_id'],
  title: ['user_id', 'role_id'],
  sensitive: true,
  mainScreen: { label: 'Team', href: '/admin/team' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The person loses this role at once. The last active admin can’t lose the admin role.',
  columns: [
    ref('user_id', 'Person', 'users', { required: true, fixed: true }),
    ref('role_id', 'Role', 'roles', { required: true }),
    ref('granted_by', 'Given by', 'users', { readOnly: true }),
    when('granted_at', 'Given', { readOnly: true }),
    createdAt(),
  ],
});

T.push({
  name: 'invites',
  label: 'Sign-up links',
  one: 'sign-up link',
  group: 'people',
  about: 'Links emailed to new staff. Only a fingerprint of each link is stored.',
  key: ['id'],
  title: ['email', 'expires_at'],
  sensitive: true,
  mainScreen: { label: 'Team', href: '/admin/team' },
  actions: { create: TEAM_INVITE, update: true, delete: true },
  deleteHow: 'The link stops working at once. The row stays as a record that the link was sent.',
  columns: [
    idKey(),
    col('email', 'Sent to', 'email', { readOnly: true }),
    secret('token_hash', 'Link fingerprint'),
    ref('invited_by', 'Sent by', 'users', { readOnly: true }),
    // Only ever moved earlier (services/data.js): a later time would reopen a withdrawn
    // or replaced link, past the 7 days a sign-up link lasts (§9.11).
    when('expires_at', 'Works until', {
      required: true,
      help: 'It can only be made to end sooner; set it to now to end the link. A new link with its own 7 days comes from Team → Invite someone.',
    }),
    when('accepted_at', 'Used', { readOnly: true }),
    ...stamps(),
  ],
});

T.push({
  name: 'invite_roles',
  label: 'Roles on sign-up links',
  one: 'role on a sign-up link',
  group: 'people',
  about: 'The roles a person gets when they accept their sign-up link.',
  key: ['invite_id', 'role_id'],
  title: ['invite_id', 'role_id'],
  sensitive: true,
  mainScreen: { label: 'Team', href: '/admin/team' },
  actions: {
    create: 'A link’s roles are fixed when it is sent. To change them, send a new link from Team with the right roles.',
    update: 'A link’s roles are fixed when it is sent. To change them, send a new link from Team with the right roles.',
    delete: 'A link’s roles are fixed when it is sent. To change them, send a new link from Team with the right roles.',
  },
  columns: [ref('invite_id', 'Sign-up link', 'invites', { required: true, fixed: true }), ref('role_id', 'Role', 'roles', { required: true, fixed: true }), createdAt()],
});

T.push({
  name: 'mfa_recovery_codes',
  label: 'Recovery codes',
  one: 'recovery code',
  group: 'people',
  about: 'Single-use codes for signing in without the code app. Only fingerprints are stored.',
  key: ['id'],
  title: ['user_id', 'used_at'],
  sensitive: true,
  actions: {
    create: 'Recovery codes are made in sets of ten and shown once to their owner, under Your account → New recovery codes.',
    update: 'Recovery codes can only be used or removed. Their owner makes new ones under Your account.',
    delete: true,
  },
  deleteHow: 'This code stops working at once. Its owner can make a new set under Your account.',
  columns: [idKey(), ref('user_id', 'Person', 'users', { readOnly: true }), secret('code_hash', 'Code fingerprint'), when('used_at', 'Used', { readOnly: true }), ...stamps()],
});

T.push({
  // Hidden (never listed or opened): a session id works like a key to someone's account,
  // so even its existence stays off this screen (§9.14 documented exception).
  name: 'session',
  label: 'Sign-in sessions',
  one: 'sign-in session',
  group: 'people',
  hidden: true,
  about: 'Who is signed in where.',
  key: ['sid'],
  title: ['sid'],
  actions: {
    list: 'Sign-in sessions are hidden: each one works like a key to someone’s account. To sign a person out, use Team → Sign out all devices.',
    view: 'Sign-in sessions are hidden: each one works like a key to someone’s account. To sign a person out, use Team → Sign out all devices.',
    create: 'Sign-in sessions are hidden: each one works like a key to someone’s account.',
    update: 'Sign-in sessions are hidden: each one works like a key to someone’s account.',
    delete: 'Sign-in sessions are hidden. To sign a person out, use Team → Sign out all devices.',
  },
  columns: [secret('sid', 'Session'), secret('sess', 'Session contents'), secret('expire', 'Ends')],
});

// --- Lists used in forms (§5.2 reference tables)

T.push({
  // Reference lists (pillars to holidays) are what this screen is mostly for: most have
  // no other editing screen. A change empties the public text cache and, for the lists
  // the inquiry form reads, its lookup cache (services/data.js afterWrite).
  name: 'pillars',
  label: 'Pillars',
  one: 'pillar',
  group: 'reference',
  about: 'SRCA’s three areas of work. Each has its own page under Our work.',
  key: ['id'],
  title: ['name'],
  actions: { create: true, update: true, delete: true },
  columns: [
    idKey(),
    text('key', 'Code name', 40, { required: true, fixed: true, help: 'Lower-case letters and _ only; the system refers to it, so it can’t change later.' }),
    text('name', 'Name', 120, { required: true }),
    text('page_slug', 'Page address', 80, { required: true, help: 'The end of the page’s web address, e.g. “basic-needs”: lower-case letters, numbers and hyphens.' }),
    int('sort_order', 'Position in lists', -32768, 32767),
    ...stamps(),
  ],
});

T.push({
  name: 'focus_areas',
  label: 'Focus areas',
  one: 'focus area',
  group: 'reference',
  about: 'The kinds of work under each pillar, e.g. clean water or shelter.',
  key: ['id'],
  title: ['name'],
  actions: { create: true, update: true, delete: true },
  columns: [
    idKey(),
    text('key', 'Code name', 40, { required: true, fixed: true, help: 'Lower-case letters and _ only; it can’t change later.' }),
    text('name', 'Name', 120, { required: true }),
    ref('pillar_id', 'Pillar', 'pillars', { required: true }),
    ...stamps(),
  ],
});

T.push({
  name: 'provinces',
  label: 'Provinces',
  one: 'province',
  group: 'reference',
  about: 'Provinces of the Solomon Islands, used to place projects.',
  key: ['id'],
  title: ['name'],
  actions: { create: true, update: true, delete: true },
  columns: [idKey(), text('name', 'Name', 120, { required: true }), ...stamps()],
});

T.push({
  name: 'countries',
  label: 'Countries',
  one: 'country',
  group: 'reference',
  about: 'The country list in forms (ISO 3166-1).',
  key: ['code'],
  title: ['name', 'code'],
  actions: { create: true, update: true, delete: true },
  columns: [
    text('code', 'Two-letter code', 2, { required: true, fixed: true, help: 'Two capital letters, e.g. SB.' }),
    text('name', 'Name', 120, { required: true }),
    ...stamps(),
  ],
});

T.push({
  name: 'project_types',
  label: 'Project types',
  one: 'project type',
  group: 'reference',
  about: 'Kinds of project. Each starts new projects from its own check-in plan.',
  key: ['id'],
  title: ['name'],
  mainScreen: { label: 'Projects', href: '/admin/projects' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The project type and its starting check-in plan are deleted for good. It can only be deleted while no project uses it.',
  columns: [
    idKey(),
    text('name', 'Name', 120, { required: true }),
    ref('default_focus_area_id', 'Usual focus area', 'focus_areas'),
    int('sort_order', 'Position in lists', -32768, 32767),
    ...stamps(),
  ],
});

T.push({
  name: 'inquiry_types',
  label: 'Inquiry types',
  one: 'inquiry type',
  group: 'reference',
  about: 'The “I am a…” choices on the contact form.',
  key: ['id'],
  title: ['label'],
  actions: { create: true, update: true, delete: true },
  columns: [
    idKey(),
    text('key', 'Code name', 40, { required: true, fixed: true, help: 'Get involved offers the six built-in code names other than “other”. A new code name needs a change to the website’s code.' }),
    text('label', 'Name shown', 120, { required: true }),
    // Retired (DECISIONS: owners are retired from routing): a new message goes to the
    // team inbox and to staff whose inquiry emails are on in their own settings (admins
    // start with them on; services/notify.js), and nothing reads this column. Read-only,
    // so no one sets it believing it routes mail; a JSON save naming it gets 422.
    ref('default_owner_id', 'Default owner (no longer used)', 'users', { readOnly: true, help: 'No longer used (2026-12 redesign). New messages go to the team inbox and to staff whose inquiry emails are on in their own settings.' }),
    int('sort_order', 'Position in lists', -32768, 32767),
    ...stamps(),
  ],
});

T.push({
  name: 'support_types',
  label: 'Support types',
  one: 'support type',
  group: 'reference',
  about: 'The “How would you like to help?” choices on the contact form.',
  key: ['id'],
  title: ['label'],
  actions: { create: true, update: true, delete: true },
  columns: [
    idKey(),
    text('key', 'Code name', 40, { required: true, fixed: true, help: 'Lower-case letters and _ only; it can’t change later.' }),
    text('label', 'Name shown', 120, { required: true }),
    ...stamps(),
  ],
});

T.push({
  name: 'giving_ranges',
  label: 'Giving ranges',
  one: 'giving range',
  group: 'reference',
  about: 'The amount choices donors and funders see on the contact form.',
  key: ['id'],
  title: ['label'],
  actions: { create: true, update: true, delete: true },
  columns: [idKey(), text('label', 'Name shown', 120, { required: true }), int('sort_order', 'Position in lists', -32768, 32767), ...stamps()],
});

T.push({
  name: 'holidays',
  label: 'Public holidays',
  one: 'public holiday',
  group: 'reference',
  about: 'Days that don’t count as business days when timing inquiry replies. Filled in automatically.',
  key: ['date', 'country_code'],
  title: ['name', 'date'],
  actions: { create: true, update: true, delete: true },
  columns: [
    date('date', 'Date', { required: true, fixed: true }),
    ref('country_code', 'Country', 'countries', { required: true, fixed: true }),
    text('name', 'Name', 200, { required: true }),
    ...stamps(),
  ],
});

// --- Projects and businesses (§5.2, §9.6)

T.push({
  // Projects: exact_lat, exact_lon and address are staff-only (DECISIONS: the website shows
  // only the rounded public point and the area name); auditValue: false keeps their values
  // out of the activity history too.
  name: 'projects',
  label: 'Projects',
  one: 'project',
  group: 'projects',
  about: 'Every project and business. The public text is saved in versions.',
  key: ['id'],
  title: ['name'],
  versions: 'project_versions',
  mainScreen: { label: 'Projects', href: '/admin/projects' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The project, its field team, its check-in plan and its saved text are deleted for good. It can only be deleted while nothing else (field entries, stories, map pins, inquiries) refers to it.',
  columns: [
    idKey(),
    text('slug', 'Web address', 80, { readOnly: true, help: 'Made from the name when the project is added, and kept so links keep working.' }),
    text('name', 'Name', 120, { required: true }),
    ref('project_type_id', 'Project type', 'project_types', { required: true }),
    ref('focus_area_id', 'Focus area', 'focus_areas', { required: true }),
    ref('province_id', 'Province', 'provinces', { required: true }),
    text('area_label', 'Area', 120, { required: true, help: 'For example “Auki area, Malaita”.' }),
    dec('public_lat', 'Map latitude', { help: 'Area only, rounded to 2 decimals. Between −12.9 and −4.9. Set from the exact spot when there is one.' }),
    dec('public_lon', 'Map longitude', { help: 'Area only, rounded to 2 decimals. Between 155.0 and 170.5. Set from the exact spot when there is one.' }),
    dec('exact_lat', 'Exact spot: latitude (staff only)', { auditValue: false, help: 'For staff and the project’s field team only, never on the website. Between −12.9 and −4.9; set both or neither. The website’s map point follows it, rounded to about 1 km.' }),
    dec('exact_lon', 'Exact spot: longitude (staff only)', { auditValue: false, help: 'Between 155.0 and 170.5; set both or neither.' }),
    longtext('address', 'Address (staff only)', 300, { auditValue: false, help: 'For staff and the project’s field team only, never on the website.' }),
    choice('status', 'Status', [['planned', 'Planned'], ['active', 'Active'], ['completed', 'Completed'], ['paused', 'Paused']]),
    date('start_date', 'Start date', { required: true }),
    date('end_date', 'End date'),
    choice('progress_mode', 'Progress', [['goal', 'Works toward a goal'], ['ongoing', 'Ongoing']], { help: 'Goal or ongoing (not the check-in bar). A goal needs an indicator and a target.' }),
    ref('goal_metric_id', 'Goal indicator', 'metric_definitions', { help: 'One of the project’s indicators.' }),
    dec('goal_target', 'Goal target', { help: 'More than 0.' }),
    date('goal_date', 'Goal date', { help: 'Optional: when the goal should be reached.' }),
    bool('is_published', 'Shown on the website', { help: 'Never for a draft or a project in Recently deleted.' }),
    // Added (final polish R18-R19): drafts and Recently deleted, kept by Projects.
    bool('is_draft', 'Draft (not added yet)', { readOnly: true, help: 'Finish a draft with Add project on its page under Projects → Drafts. A draft is never on the website, the map or Rise OnTheGo.' }),
    when('deleted_at', 'In Recently deleted since', { readOnly: true, help: 'Restore it, or delete it for good, under Projects → Recently deleted.' }),
    ref('deleted_by', 'Deleted by', 'users', { readOnly: true }),
    bool('deleted_was_published', 'Was on the website when deleted', { readOnly: true, help: 'Restore puts it back on the website when it still passes the checks.' }),
    ref('deleted_pin_id', 'Map pin Restore puts back', 'map_pins', { readOnly: true }),
    example(),
    ...publishState('project_versions'),
    ...stamps(),
  ],
});

T.push({
  name: 'project_versions',
  label: 'Project text versions',
  one: 'project text version',
  group: 'projects',
  about: 'Every saved version of a project’s summary, goals and cover picture.',
  key: ['id'],
  title: ['project_id', 'version_no'],
  versionOf: { table: 'projects', kind: 'project', column: 'project_id' },
  actions: { create: true, update: VERSION_HISTORY, delete: VERSION_HISTORY },
  columns: [
    ...versionMeta('project_id', 'Project', 'projects'),
    longtext('summary', 'Summary', 4000, { versionField: 'summary' }),
    longtext('goals', 'Goals', 4000, { versionField: 'goals' }),
    ref('cover_media_id', 'Cover picture', 'media', { versionField: 'coverMediaId' }),
    ...versionTail(),
  ],
});

T.push({
  name: 'project_assignments',
  label: 'Field teams',
  one: 'field team member',
  group: 'projects',
  about: 'Which field staff work on which project. They see only these projects on the phone.',
  key: ['project_id', 'user_id'],
  title: ['project_id', 'user_id'],
  mainScreen: { label: 'Projects', href: '/admin/projects' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The person comes off this project’s field team. Their past entries stay.',
  columns: [ref('project_id', 'Project', 'projects', { required: true, fixed: true }), ref('user_id', 'Field staff member', 'users', { required: true }), createdAt()],
});

T.push({
  name: 'project_tags',
  label: 'Project tags',
  one: 'project tag',
  group: 'projects',
  about: 'Labels that group projects on Our impact, such as one per area of work.',
  key: ['id'],
  title: ['name'],
  mainScreen: { label: 'Projects → Tags & indicators', href: '/admin/projects/tags' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The tag is deleted for good and comes off every project that had it.',
  columns: [
    idKey(),
    text('name', 'Name', 40, { required: true }),
    text('slug', 'Web address name', 50, { required: true, fixed: true, help: 'Lower-case letters, digits and single hyphens, e.g. clean-water.' }),
    ref('pillar_id', 'Area of work it stands for', 'pillars', { help: 'Optional. New projects in this area start with this tag.' }),
    int('sort_order', 'Position in lists', -32768, 32767),
    when('retired_at', 'Removed on', { help: 'A removed tag stays on the projects that had it but is no longer offered or shown on the website. Empty = in use.' }),
    ...stamps(),
  ],
});

T.push({
  name: 'project_tag_links',
  label: 'Project tag links',
  one: 'project tag link',
  group: 'projects',
  about: 'Which tags each project has.',
  key: ['project_id', 'tag_id'],
  title: ['project_id', 'tag_id'],
  mainScreen: { label: 'Projects', href: '/admin/projects' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The tag comes off this project. The project and the tag stay.',
  columns: [ref('project_id', 'Project', 'projects', { required: true, fixed: true }), ref('tag_id', 'Tag', 'project_tags', { required: true }), createdAt()],
});

T.push({
  name: 'business_profiles',
  label: 'Business profiles',
  one: 'business profile',
  group: 'projects',
  about: 'The public profile of each SRCA business. Its name and text are saved in versions.',
  key: ['id'],
  title: ['slug'],
  versions: 'business_profile_versions',
  mainScreen: { label: 'Projects', href: '/admin/projects' },
  actions: { create: true, update: true, delete: true },
  // Soft once it has been public, like the Businesses screen's "Take off the website"
  // (§9.14 "soft wherever history matters"); only a profile nobody ever saw goes for good.
  deleteHow:
    'A profile on the website (or waiting for approval) is taken off it and kept, with its saved versions; publish it again from the business’s page under Projects. One that was on the website before is kept for the record. Only a profile that was never on the website is deleted for good.',
  columns: [
    idKey(),
    ref('project_id', 'Project', 'projects', { required: true, fixed: true }),
    text('slug', 'Web address', 80, { required: true, fixed: true, help: 'Lower-case letters, numbers and hyphens. It can’t change later, so links keep working.' }),
    date('started_on', 'Started', { required: true }),
    choice('stage', 'Stage', [['training', 'Training'], ['operating', 'Operating'], ['community_run', 'Run by the community']]),
    bool('is_published', 'Shown on the website', { readOnly: true, help: 'Publish or take it down from the business’s page under Projects.' }),
    example(),
    ...publishState('business_profile_versions'),
    ...stamps(),
  ],
});

T.push({
  name: 'business_profile_versions',
  label: 'Business profile versions',
  one: 'business profile version',
  group: 'projects',
  about: 'Every saved version of a business’s name, description and photo.',
  key: ['id'],
  title: ['name', 'version_no'],
  versionOf: { table: 'business_profiles', kind: 'business_profile', column: 'business_profile_id' },
  actions: { create: true, update: VERSION_HISTORY, delete: VERSION_HISTORY },
  columns: [
    ...versionMeta('business_profile_id', 'Business profile', 'business_profiles'),
    text('name', 'Business name', 120, { required: true, versionField: 'name' }),
    longtext('what_it_does', 'What it does', 2000, { versionField: 'whatItDoes' }),
    ref('photo_media_id', 'Photo', 'media', { versionField: 'photoMediaId' }),
    ...versionTail(),
  ],
});

// --- Check-ins (§5.2, §9.6). The plan templates are no longer used (LC-8): projects
// get their own indicators (Projects → a project), and nothing copies a template now.

const ruleColumns = () => [
  text('name', 'Name', 80, { required: true }),
  choice('entry_type', 'Kind of update', RULE_ENTRY_TYPES, { required: true }),
  choice('schedule', 'How often', SCHEDULES, { required: true }),
  int('interval_count', 'Every how many (weeks, months…)', 1, 99),
  int('first_due_offset_days', 'First due, days after the start', 0, 3650),
  int('due_window_days', 'Days before it counts as overdue', 0, 365),
  int('photos_required', 'Photos needed', 0, 20),
  bool('report_required', 'Written note needed'),
  bool('counts_toward_completion', 'Counts toward “complete”', { help: 'Only for a one-time check-in, or one with an end date.' }),
  int('weight', 'Weight (1–10)', 1, 10),
  int('sort_order', 'Position in the plan', -32768, 32767, { readOnly: true }),
];

T.push({
  name: 'checkin_template_rules',
  label: 'Check-in plan templates (no longer used)',
  one: 'template check-in',
  group: 'plans',
  about: 'No longer used: before the redesign a new project copied its type’s check-ins from here. Kept as a record; changing these changes no project.',
  key: ['id'],
  title: ['name'],
  mainScreen: { label: 'Projects', href: '/admin/projects' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'This template check-in is deleted. No project uses the templates any more, and projects that copied it before keep their own copy.',
  columns: [idKey(), ref('project_type_id', 'Project type', 'project_types', { required: true, fixed: true }), ...ruleColumns(), ...stamps()],
});

T.push({
  name: 'checkin_template_rule_metrics',
  label: 'Indicators in plan templates (no longer used)',
  one: 'indicator in a plan template',
  group: 'plans',
  about: 'No longer used: the indicators a template check-in asked for before the redesign. Kept as a record.',
  key: ['rule_id', 'metric_definition_id'],
  title: ['rule_id', 'metric_definition_id'],
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The template check-in no longer lists this indicator. No project uses the templates any more.',
  columns: [
    ref('rule_id', 'Template check-in', 'checkin_template_rules', { required: true, fixed: true }),
    ref('metric_definition_id', 'Number', 'metric_definitions', { required: true }),
    createdAt(),
  ],
});

T.push({
  name: 'project_checkin_rules',
  label: 'Project check-in plans',
  one: 'project check-in',
  group: 'plans',
  about: 'Each project’s own plan: what field staff send, and how often.',
  key: ['id'],
  title: ['name'],
  mainScreen: { label: 'Projects', href: '/admin/projects' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The check-in is taken out of the plan. Upcoming check-ins with no update go; past ones and their updates stay.',
  columns: [
    idKey(),
    ref('project_id', 'Project', 'projects', { required: true, fixed: true }),
    ...ruleColumns(),
    date('start_date', 'Counts from', {
      readOnly: true,
      help: 'The project’s start date. An earlier version keeps the one it had, and so does a one-time check-in due before the project’s start (it was asked before the start moved).',
    }),
    date('end_date', 'Stops on'),
    bool('is_active', 'In the current plan', { readOnly: true, help: 'No means an earlier version of a check-in, kept for the check-ins it already made.' }),
    ref('from_template_rule_id', 'Copied from', 'checkin_template_rules', { readOnly: true }),
    ...stamps(),
  ],
});

T.push({
  name: 'project_checkin_rule_metrics',
  label: 'Numbers asked for in project plans',
  one: 'number asked for in a project plan',
  group: 'plans',
  about: 'The extra numbers a project’s check-in asks field staff for.',
  key: ['rule_id', 'metric_definition_id'],
  title: ['rule_id', 'metric_definition_id'],
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The check-in stops asking for this number. Past check-ins keep what they asked for.',
  columns: [
    ref('rule_id', 'Project check-in', 'project_checkin_rules', { required: true, fixed: true }),
    ref('metric_definition_id', 'Number', 'metric_definitions', { required: true }),
    createdAt(),
  ],
});

T.push({
  name: 'project_indicators',
  label: 'Project indicators',
  one: 'project indicator',
  group: 'plans',
  about: 'The numbers a project’s field team gives on every entry, in order, each optional or required.',
  key: ['project_id', 'metric_definition_id'],
  title: ['project_id', 'metric_definition_id'],
  mainScreen: { label: 'Projects', href: '/admin/projects' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'Rise OnTheGo stops asking for this number on the project’s entries. Entries already sent keep their values.',
  columns: [
    ref('project_id', 'Project', 'projects', { required: true, fixed: true }),
    ref('metric_definition_id', 'Indicator', 'metric_definitions', { required: true, fixed: true }),
    bool('required', 'Required', { help: 'Every entry must give this number.' }),
    int('sort_order', 'Position', 0, 999, { help: 'Lower numbers come first on the Entry form.' }),
    bool('on_website', 'On website', { help: 'Shown on the project’s public page. Off: tracked internally only.' }),
    ...stamps(),
  ],
});

// DECISIONS §164: an Off website choice for an indicator the project does not tick.
// Written by the project page (services/projects.js setProjectIndicators); here an
// admin can add one or take one away. No column to change, so no update.
T.push({
  name: 'project_indicator_website_off',
  label: 'Unticked indicators off the website',
  one: 'unticked indicator off the website',
  group: 'plans',
  about: 'Indicators a project no longer ticks in What workers report but keeps off its public page: their past figures stay hidden there.',
  key: ['project_id', 'metric_definition_id'],
  title: ['project_id', 'metric_definition_id'],
  mainScreen: { label: 'Projects', href: '/admin/projects' },
  actions: {
    create: true,
    update: 'There is nothing to change in a row: delete it to show the indicator’s past figures again, or switch it on the project page.',
    delete: true,
  },
  deleteHow:
    'The indicator’s past figures show on the project’s public page again (when it is approved for the public site). A change here does not count as a change to the project, so a project page already open elsewhere can put it back when it is saved.',
  columns: [
    ref('project_id', 'Project', 'projects', { required: true, fixed: true }),
    ref('metric_definition_id', 'Indicator', 'metric_definitions', { required: true, fixed: true }),
    createdAt(),
  ],
});

T.push({
  name: 'checkins',
  label: 'Check-ins',
  one: 'check-in',
  group: 'plans',
  about: 'One row per due date in a project’s plan. Whether it is done or overdue is worked out, never stored.',
  key: ['id'],
  title: ['due_date', 'rule_id'],
  mainScreen: { label: 'Projects', href: '/admin/projects' },
  actions: { create: true, update: true, delete: true },
  columns: [
    idKey(),
    ref('rule_id', 'Project check-in', 'project_checkin_rules', { required: true, fixed: true }),
    date('due_date', 'Due', { required: true }),
    when('skipped_at', 'Skipped', { readOnly: true }),
    ref('skipped_by', 'Skipped by', 'users', { readOnly: true }),
    longtext('skipped_reason', 'Why it was skipped', 500, { help: 'Write a reason to skip it; clear it to bring it back.' }),
    ...stamps(),
  ],
});

// --- Indicators (§5.2, §9.6; Projects → Tags & indicators)

T.push({
  name: 'metric_definitions',
  label: 'Indicators',
  one: 'indicator',
  group: 'numbers',
  about: 'What each public figure means and how it adds up. The label and meaning are saved in versions.',
  key: ['id'],
  title: ['key'],
  versions: 'metric_definition_versions',
  mainScreen: { label: 'Projects → Tags & indicators', href: '/admin/projects/tags' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The indicator and its saved text are deleted for good. It can only be deleted while no field entry or project uses it.',
  columns: [
    idKey(),
    text('key', 'Code name', 60, { readOnly: true, help: 'Made from the label when the indicator is added.' }),
    text('unit', 'Unit', 40, { required: true, help: 'Shown after the number, e.g. people, hours, SBD, percent.' }),
    choice('value_type', 'Kind of number', [['integer', 'Whole number'], ['decimal', 'Decimal'], ['currency', 'Money']], { required: true }),
    text('currency', 'Currency', 3, { help: 'Three capital letters, e.g. SBD. Only for money.' }),
    choice('aggregation', 'How entries add up', [['sum', 'Add them up'], ['latest', 'Latest one'], ['max', 'Highest one']], { required: true }),
    choice('period', 'Over what time', [['month', 'Each month'], ['quarter', 'Each quarter'], ['year', 'Each year'], ['all_time', 'All time']], { required: true }),
    bool('allows_removals', 'Allows removals', { help: 'Field workers can record removals (minus numbers). Only when entries are added up and the unit is not a percent.' }),
    ref('pillar_id', 'Pillar', 'pillars'),
    bool('is_public', 'Shown on the website', { help: 'Only approved numbers appear.' }),
    int('public_order', 'Position on Our impact', 0, 999, { help: 'Lower numbers come first wherever public figures are listed.' }),
    ref('approved_by', 'Approved by', 'users', { readOnly: true }),
    when('approved_at', 'Approved', { readOnly: true }),
    when('retired_at', 'Removed on', { help: 'A removed indicator keeps its past values but is no longer asked for or shown on the website. Empty = in use.' }),
    example(),
    ...publishState('metric_definition_versions'),
    ...stamps(),
  ],
});

T.push({
  name: 'metric_definition_versions',
  label: 'Indicator text versions',
  one: 'indicator text version',
  group: 'numbers',
  about: 'Every saved version of an indicator’s label, meaning and counting rule.',
  key: ['id'],
  title: ['label', 'version_no'],
  versionOf: { table: 'metric_definitions', kind: 'metric_definition', column: 'metric_definition_id' },
  actions: { create: true, update: VERSION_HISTORY, delete: VERSION_HISTORY },
  columns: [
    ...versionMeta('metric_definition_id', 'Number', 'metric_definitions'),
    text('label', 'Label', 80, { required: true, versionField: 'label' }),
    longtext('definition_text', 'What this indicator means', 2000, { required: true, versionField: 'definitionText' }),
    longtext('dedupe_rule_text', 'How we avoid counting twice', 2000, { versionField: 'dedupeRuleText' }),
    ...versionTail(),
  ],
});

// --- Field entries (§5.2, §9.7, §10)

T.push({
  name: 'field_reports',
  label: 'Field entries',
  one: 'field entry',
  group: 'field',
  about: 'Updates sent from the phones. New ones always wait for review.',
  key: ['id'],
  title: ['visit_date', 'entry_type'],
  mainScreen: { label: 'Projects → To review', href: '/admin/projects/review' },
  // Not added here: an entry made on this screen could be sent in a field worker's name
  // and then approved by the admin who made it, getting round "nobody approves their
  // own entry" (§9.7, §21.1 #4), and it would skip the field app's checks.
  actions: {
    create:
      'Entries come from Rise OnTheGo, which checks the project, the check-ins, the photos and the consent, and records who sent it. To fix an entry, use Change: it is a staff edit, kept in the entry’s history.',
    update: true,
    delete: true,
  },
  deleteHow: 'Entries are kept for the record. A waiting entry is rejected; an approved one is withdrawn, so its numbers leave the website. Please say why.',
  deleteNeedsReason: true,
  columns: [
    uuidKey(),
    ref('project_id', 'Project', 'projects', { required: true, fixed: true }),
    choice('entry_type', 'Kind of update', ENTRY_TYPES, { required: true, fixed: true }),
    ref('submitted_by', 'Sent by', 'users', { required: true, fixed: true }),
    when('device_created_at', 'Made on the phone', { required: true, fixed: true }),
    when('received_at', 'Received', { readOnly: true }),
    date('visit_date', 'Visit date', { required: true }),
    longtext('note', 'Note or story', 2000),
    text('about_name', 'Who the story is about (staff only)', 60, { auditValue: false, help: 'Story entries only: a first name typed by the field worker. Never on the website.' }),
    dec('gps_lat', 'Latitude (staff only)', { fixed: true }),
    dec('gps_lon', 'Longitude (staff only)', { fixed: true }),
    dec('gps_accuracy_m', 'Location accuracy in metres', { fixed: true }),
    choice('gps_status', 'Location', [['captured', 'Recorded'], ['unavailable', 'Not available'], ['denied', 'Not allowed on the phone'], ['skipped', 'Not taken']], { required: true, fixed: true }),
    choice('status', 'Review', [['pending_review', 'Waiting for review'], ['needs_changes', 'Sent back for changes'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['withdrawn', 'Withdrawn']], {
      readOnly: true,
      help: 'Decided in Projects → To review.',
    }),
    int('version', 'Version', 1, 2147483647, { readOnly: true }),
    ref('reviewed_by', 'Reviewed by', 'users', { readOnly: true }),
    when('reviewed_at', 'Reviewed', { readOnly: true }),
    longtext('review_comment', 'Review comment', 2000, { readOnly: true }),
    text('client_app_version', 'Rise OnTheGo version', 40, { required: true, fixed: true }),
    example(),
    ...stamps(),
  ],
});

T.push({
  name: 'field_report_checkins',
  label: 'Check-ins covered by entries',
  one: 'check-in covered by an entry',
  group: 'field',
  about: 'Which check-ins each field entry answers.',
  key: ['report_id', 'checkin_id'],
  title: ['report_id', 'checkin_id'],
  mainScreen: { label: 'Projects → To review', href: '/admin/projects/review' },
  // A link marks a check-in done once its entry is approved, so making one is the field
  // app's job: it refuses a check-in from another project or one whose photos, note or
  // numbers are missing (§21.1 #5). Removing one is what a reviewer does when two
  // entries cover the same check-in (§9.7), so Delete stays, with a reason.
  actions: {
    create:
      'Check-ins are ticked on the phone, which checks that each one belongs to the entry’s project and has its photos, note and numbers. When two entries cover the same check-in, the reviewer chooses which one completes it on the entry’s page.',
    update:
      'Check-ins are ticked on the phone, which checks that each one belongs to the entry’s project and has its photos, note and numbers. To stop an entry covering a check-in, delete this row.',
    delete: true,
  },
  deleteHow:
    'The entry stops covering this check-in. If the entry was approved, the check-in goes back to due or overdue unless another approved entry covers it. The entry itself is not changed. Please say why.',
  deleteNeedsReason: true,
  columns: [ref('report_id', 'Field entry', 'field_reports', { required: true, fixed: true }), ref('checkin_id', 'Check-in', 'checkins', { required: true, fixed: true }), createdAt()],
});

T.push({
  name: 'field_metric_values',
  label: 'Numbers in entries',
  one: 'number in an entry',
  group: 'field',
  about: 'The numbers field staff sent. Changing one is a staff edit of the entry, kept in its history.',
  key: ['report_id', 'metric_definition_id'],
  title: ['metric_definition_id', 'value'],
  mainScreen: { label: 'Projects → To review', href: '/admin/projects/review' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The number is taken out of the entry as a staff edit; the entry keeps its earlier version in its history.',
  columns: [
    ref('report_id', 'Field entry', 'field_reports', { required: true, fixed: true }),
    ref('metric_definition_id', 'Number', 'metric_definitions', { required: true, fixed: true }),
    dec('value', 'Value', { required: true }),
    ...stamps(),
  ],
});

T.push({
  name: 'field_report_revisions',
  label: 'Entry history',
  one: 'entry revision',
  group: 'field',
  about: 'Every earlier version of an entry, from the phone or a staff edit, kept for comparison.',
  key: ['id'],
  title: ['report_id', 'version'],
  mainScreen: { label: 'Projects → To review', href: '/admin/projects/review' },
  actions: {
    create: 'Revisions are written when the phone sends a fix or staff edit an entry, so the history always matches what happened.',
    update: 'Revisions are history and never change. A conflict is settled with “Keep this version” on the entry’s page.',
    delete: 'Revisions are history and are kept with their entry.',
  },
  columns: [
    idKey(),
    ref('report_id', 'Field entry', 'field_reports', { readOnly: true }),
    col('revision_client_id', 'Phone’s revision code', 'uuid', { readOnly: true }),
    int('version', 'Version', 1, 2147483647, { readOnly: true }),
    choice('source', 'Made by', [['device', 'The phone'], ['staff', 'Staff']], { readOnly: true }),
    int('base_version', 'Based on version', 0, 2147483647, { readOnly: true }),
    json('snapshot', 'Content of this version', { readOnly: true }),
    bool('is_conflict', 'Two versions at once', { readOnly: true }),
    ref('created_by', 'Made by', 'users', { readOnly: true }),
    ref('resolved_by', 'Settled by', 'users', { readOnly: true }),
    when('resolved_at', 'Settled', { readOnly: true }),
    choice('resolution', 'Outcome', [['kept', 'Kept'], ['discarded', 'Not used']], { readOnly: true }),
    ...stamps(),
  ],
});

// --- Consent and stories (§2.5, §9.9)

T.push({
  name: 'consent_records',
  label: 'Consent records',
  one: 'consent record',
  group: 'consent',
  about: 'Who agreed to appear in photos and stories, to what, and when. Names are for staff only.',
  key: ['id'],
  title: ['consenter_name', 'obtained_at'],
  mainScreen: { label: 'Projects → Stories', href: '/admin/projects/stories' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'Consent records are kept. This records a withdrawal: its photos leave the website at once, its stories are withdrawn, and pages showing those photos fall back to another picture. It can’t be undone. Please say why.',
  deleteNeedsReason: true,
  columns: [
    uuidKey(),
    // The names stay out of the activity history (auditValue false), as services/consent.js
    // keeps them out of its own entries (§15 minimal data): the person shown is often a
    // child, audit_log can't be changed, and overwriting a name here is the only way to
    // anonymise a record that is never deleted.
    text('consenter_name', 'Who agreed', 120, { required: true, auditValue: false }),
    choice('relationship', 'Who they are', [['self', 'The person shown'], ['parent_or_guardian', 'Their parent or guardian']], { required: true, fixed: true }),
    choice('subject_kind', 'Person shown is', [['adult', 'An adult'], ['child', 'A child']], { required: true, fixed: true }),
    text('subject_name', 'Name of the person shown', 120, { auditValue: false, help: 'When it is not the person who agreed.' }),
    bool('allows_photo', 'Agreed to photos', { fixed: true }),
    bool('allows_story', 'Agreed to stories', { fixed: true }),
    bool('allows_name', 'Agreed to their name being shown', { fixed: true }),
    choice('method', 'How they agreed', [['verbal_recorded_by_staff', 'Out loud, recorded by staff'], ['signed_paper', 'Signed a paper form'], ['other', 'Another way']], { required: true }),
    text('language', 'Language', 60),
    ref('obtained_by', 'Recorded by', 'users', { readOnly: true }),
    when('obtained_at', 'When they agreed', { required: true, help: 'When adding a record, only the day is kept.' }),
    ref('report_id', 'From field entry', 'field_reports', { readOnly: true }),
    when('withdrawn_at', 'Withdrawn', { readOnly: true }),
    ref('withdrawn_by', 'Withdrawal recorded by', 'users', { readOnly: true }),
    longtext('withdrawal_reason', 'Why it was withdrawn', 1000, { readOnly: true }),
    example(),
    ...stamps(),
  ],
});

T.push({
  name: 'stories',
  label: 'Stories',
  one: 'story',
  group: 'consent',
  about: 'Stories from the field. The title and text are saved in versions.',
  key: ['id'],
  title: ['status', 'project_id'],
  versions: 'story_versions',
  mainScreen: { label: 'Projects → Stories', href: '/admin/projects/stories' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'Stories are kept for the record. This withdraws the story: it comes off the website at once and can’t be published again.',
  columns: [
    uuidKey(),
    ref('project_id', 'Project', 'projects', { required: true, fixed: true }),
    ref('report_id', 'From field entry', 'field_reports', { fixed: true }),
    ref('consent_record_id', 'Consent that covers it', 'consent_records', { required: true, fixed: true }),
    choice('status', 'Status', PUBLISH_STATUSES, { readOnly: true, help: 'Publish it from the story’s page under Projects.' }),
    example(),
    ...publishState('story_versions'),
    ...stamps(),
  ],
});

T.push({
  name: 'story_versions',
  label: 'Story versions',
  one: 'story version',
  group: 'consent',
  about: 'Every saved version of a story’s title and text.',
  key: ['id'],
  title: ['title', 'version_no'],
  versionOf: { table: 'stories', kind: 'story', column: 'story_id' },
  actions: { create: true, update: VERSION_HISTORY, delete: VERSION_HISTORY },
  columns: [
    ...versionMeta('story_id', 'Story', 'stories'),
    text('title', 'Title', 120, { required: true, versionField: 'title' }),
    longtext('body', 'Story', 1500, { required: true, versionField: 'body' }),
    ...versionTail(),
  ],
});

// --- Photos and documents (§8.4)

const MEDIA_BYTES = 'The image and PDF files themselves are added and replaced where they are used (the website editor, a project’s page, Website → Documents), which checks every upload.';

T.push({
  // media: the descriptive columns only. The bytes live in media_blobs (hidden), and GPS
  // columns are shown here to admins but never reach a public page or a download.
  name: 'media',
  label: 'Photos and files',
  one: 'photo or file',
  group: 'media',
  about: 'Every image and PDF, with its description and who may see it. The file bytes are kept separately.',
  key: ['id'],
  title: ['alt_text', 'caption', 'kind'],
  mainScreen: { label: 'Website', href: '/admin/website' },
  actions: { create: `Files are added by uploading them. ${MEDIA_BYTES}`, update: true, delete: true },
  deleteHow: 'The file is removed from the library and the website (kept for the record). It can’t be removed while a page, pin or project still uses it.',
  columns: [
    uuidKey(),
    choice('kind', 'Kind', [['field_photo', 'Field photo'], ['site_image', 'Website image'], ['document', 'PDF document'], ['help_picture', 'Picture sent with a field app help message']], { readOnly: true }),
    choice('mime_type', 'File type', [['image/jpeg', 'JPEG'], ['image/png', 'PNG'], ['image/webp', 'WebP'], ['image/svg+xml', 'SVG'], ['application/pdf', 'PDF']], { readOnly: true }),
    int('width', 'Width (pixels)', 1, 2147483647, { readOnly: true }),
    int('height', 'Height (pixels)', 1, 2147483647, { readOnly: true }),
    int('byte_size', 'Size (bytes)', 1, 2147483647, { readOnly: true }),
    text('sha256', 'File fingerprint', 64, { readOnly: true }),
    longtext('alt_text', 'Description for people who can’t see it', 500),
    longtext('caption', 'Caption', 500),
    text('credit', 'Credit', 200),
    int('focal_x', 'Framing: % across', 0, 100, { help: 'The point kept in view wherever the picture is cropped, from the left. Empty for the usual framing; set both or neither.' }),
    int('focal_y', 'Framing: % down', 0, 100, { help: 'The same point, from the top.' }),
    choice('people_in_photo', 'People in it', [['none', 'Nobody'], ['yes', 'Yes'], ['unknown', 'Not known yet']]),
    bool('keep_internal', 'Kept internal', { readOnly: true }),
    ref('report_id', 'From field entry', 'field_reports', { readOnly: true }),
    when('taken_at', 'Taken', { readOnly: true }),
    dec('gps_lat', 'Latitude (staff only)', { readOnly: true }),
    dec('gps_lon', 'Longitude (staff only)', { readOnly: true }),
    choice('review_status', 'Review', [['pending', 'Waiting for review'], ['approved', 'Approved'], ['rejected', 'Kept internal']], { readOnly: true }),
    ref('uploaded_by', 'Uploaded by', 'users', { readOnly: true }),
    when('deleted_at', 'Removed', { readOnly: true }),
    example(),
    ...stamps(),
  ],
});

T.push({
  name: 'media_blobs',
  label: 'File contents',
  one: 'file content',
  group: 'media',
  hidden: true,
  about: 'The bytes of each image and PDF.',
  key: ['media_id'],
  title: ['media_id'],
  mainScreen: { label: 'Website', href: '/admin/website' },
  actions: { list: MEDIA_BYTES, view: MEDIA_BYTES, create: MEDIA_BYTES, update: MEDIA_BYTES, delete: MEDIA_BYTES },
  columns: [
    col('media_id', 'File', 'ref', { ref: 'media', readOnly: true }),
    secret('data', 'File'),
    secret('thumb', 'Small copy'),
    ...stamps(),
  ],
});

T.push({
  name: 'media_consents',
  label: 'Consent for photos',
  one: 'consent for a photo',
  group: 'media',
  about: 'Which consent records cover each photo. A photo of people is public only when everyone shown agreed.',
  key: ['media_id', 'consent_record_id'],
  title: ['media_id', 'consent_record_id'],
  mainScreen: { label: 'Projects → Stories', href: '/admin/projects/stories' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The consent record no longer covers this photo. A withdrawn consent stays linked so its photos stay off the website.',
  columns: [ref('media_id', 'Photo', 'media', { required: true, fixed: true }), ref('consent_record_id', 'Consent record', 'consent_records', { required: true }), createdAt()],
});

T.push({
  name: 'field_help_messages',
  label: 'Field app help messages',
  one: 'field app help message',
  group: 'field',
  about: 'Messages sent from Contact us in Rise OnTheGo, and whether they were answered.',
  key: ['id'],
  title: ['received_at', 'status'],
  mainScreen: { label: 'Team', href: '/admin/team' },
  actions: {
    create: 'Messages come from Contact us in Rise OnTheGo, which records who sent them.',
    update: true,
    delete: true,
  },
  deleteHow: 'The message and the replies recorded with it are deleted for good (the reply emails were already sent). A picture sent with it is removed too.',
  columns: [
    uuidKey(),
    ref('user_id', 'Sent by', 'users', { required: true, fixed: true }),
    longtext('message', 'Message (staff only)', 2000, { required: true, fixed: true, auditValue: false }),
    text('phone', 'Phone to call back (staff only)', 40, { fixed: true, auditValue: false }),
    ref('media_id', 'Picture sent with it', 'media', { readOnly: true }),
    choice('status', 'Status', [['new', 'New'], ['answered', 'Answered']], { help: 'Answered needs the time it was answered.' }),
    ref('answered_by', 'Answered by', 'users', { readOnly: true }),
    when('answered_at', 'Answered', { help: 'Needed when the status is Answered, empty when it is New.' }),
    when('device_created_at', 'Written on the phone', { required: true, fixed: true }),
    when('received_at', 'Received', { readOnly: true }),
    text('client_app_version', 'Rise OnTheGo version', 40, { required: true, fixed: true }),
    example(),
    // Added (final polish R24): shared by the team, set on Team → Field app help.
    when('read_at', 'Read', { readOnly: true, help: 'Mark as unread on Team → Field app help clears it.' }),
    ref('read_by', 'Read by', 'users', { readOnly: true }),
    when('pinned_at', 'Pinned', { readOnly: true, help: 'Pin and unpin on Team → Field app help.' }),
    ref('pinned_by', 'Pinned by', 'users', { readOnly: true }),
    ...stamps(),
  ],
});

// Added (final polish R24): a reply typed and not sent yet. Private to the person who
// wrote it, so the Data screen never lists or opens it.
const REPLY_DRAFTS = 'Unsent replies are private to the person writing them, so they are hidden here. Each person sees their own on Team → Field app help.';
T.push({
  name: 'field_help_reply_drafts',
  label: 'Unsent field app help replies',
  one: 'unsent field app help reply',
  group: 'field',
  hidden: true,
  about: 'Replies typed on Team → Field app help and not sent yet, kept for the person who wrote them.',
  key: ['message_id', 'author_id'],
  title: ['message_id', 'author_id'],
  mainScreen: { label: 'Team', href: '/admin/team' },
  actions: { list: REPLY_DRAFTS, view: REPLY_DRAFTS, create: REPLY_DRAFTS, update: REPLY_DRAFTS, delete: REPLY_DRAFTS },
  columns: [
    ref('message_id', 'Message', 'field_help_messages', { readOnly: true }),
    ref('author_id', 'Written by', 'users', { readOnly: true }),
    longtext('body', 'Unsent reply (private)', 5000, { readOnly: true, auditValue: false }),
    ...stamps(),
  ],
});

T.push({
  name: 'field_help_replies',
  label: 'Field app help replies',
  one: 'field app help reply',
  group: 'field',
  about: 'The replies staff emailed to field app help messages. A reply is an email that was sent, so it is never changed.',
  key: ['id'],
  title: ['message_id', 'created_at'],
  mainScreen: { label: 'Team', href: '/admin/team' },
  actions: {
    create: 'Replies are sent from Team → Field app help, which emails them.',
    update: 'A reply is an email that was sent, so it can’t be changed.',
    delete: true,
  },
  deleteHow: 'This record of a reply is deleted for good (the email itself was already sent).',
  columns: [
    idKey(),
    ref('message_id', 'Message', 'field_help_messages', { required: true, fixed: true }),
    ref('author_id', 'Written by', 'users', { required: true, fixed: true }),
    longtext('body', 'Reply (staff only)', 5000, { required: true, fixed: true, auditValue: false }),
    int('email_log_id', 'Email record', 1, Number.MAX_SAFE_INTEGER, { readOnly: true }),
    createdAt('Sent'),
  ],
});

T.push({
  name: 'public_documents',
  // R-DOCS (final polish, call 34): Accountability's Reports and documents section
  // (DECISIONS §152: no separate page) and its admin screen.
  label: 'Reports & documents',
  one: 'report or document',
  group: 'media',
  about: 'The PDFs listed in the Reports and documents section of the Accountability page.',
  key: ['id'],
  title: ['title'],
  mainScreen: { label: 'Website → Reports & documents', href: '/admin/website/documents' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The document comes off the Accountability page and this list. Its PDF file is kept for the record.',
  columns: [
    idKey(),
    text('title', 'Title', 200, { required: true }),
    choice(
      'category',
      'Kind',
      [
        ['where_the_money_goes', 'Where the money goes'],
        ['annual_report', 'Annual report'],
        ['financial_statement', 'Financial statements and audits'],
        ['donor_report', 'Donor and quarterly reports'],
        ['governance', 'Governance'],
        ['legal', 'Legal'],
        ['policy', 'Policy'],
      ],
      { required: true },
    ),
    ref('media_id', 'PDF', 'media', { required: true }),
    text('period_label', 'Period', 60, { help: 'For example “2026” or “Q4 2026”.' }),
    longtext('description', 'Description', 300, { help: 'One plain line under the title. Leave empty for none.' }),
    date('document_date', 'Date on the document', { help: 'Empty: the page shows the day it was published.' }),
    int('period_year', 'Year it belongs to', 1900, 2100, { help: 'Its year group on the public page.' }),
    int('sort_order', 'Place in its group', -2147483648, 2147483647, { readOnly: true, help: 'Set with Move up and Move down on the main screen.' }),
    bool('is_published', 'On the website'),
    when('published_at', 'Last published', { readOnly: true }),
    ref('published_by', 'Published by', 'users', { readOnly: true }),
    ...stamps(),
  ],
});

// --- Website (§8)

T.push({
  name: 'content_blocks',
  label: 'Website text and images',
  one: 'website block',
  group: 'website',
  about: 'Every editable text, image and button on the public site. Their content is saved in versions.',
  key: ['id'],
  title: ['label', 'key'],
  versions: 'content_versions',
  mainScreen: { label: 'Website', href: '/admin/website' },
  actions: { create: FROM_REGISTRY, update: true, delete: FROM_REGISTRY },
  columns: [
    idKey(),
    text('key', 'Code name', 200, { readOnly: true }),
    text('page', 'Page', 120, { readOnly: true }),
    text('section', 'Section', 120, { readOnly: true }),
    text('label', 'What it is', 200, { readOnly: true }),
    choice('block_type', 'Kind', [['text', 'Text'], ['rich_text', 'Formatted text'], ['image', 'Image'], ['link', 'Button or link']], { readOnly: true }),
    int('max_length', 'Longest allowed', 1, 2147483647, { readOnly: true }),
    bool('required', 'Can’t be empty', { readOnly: true }),
    bool('is_placeholder', 'Still needs SRCA content', { readOnly: true }),
    ...publishState('content_versions'),
    ...stamps(),
  ],
});

T.push({
  name: 'content_versions',
  label: 'Website text versions',
  one: 'website text version',
  group: 'website',
  about: 'Every saved version of every website block.',
  key: ['id'],
  title: ['block_id', 'version_no'],
  versionOf: { table: 'content_blocks', kind: 'content_block', column: 'block_id' },
  actions: { create: true, update: VERSION_HISTORY, delete: VERSION_HISTORY },
  columns: [
    ...versionMeta('block_id', 'Website block', 'content_blocks'),
    longtext('text_value', 'Text', 20000, { versionField: 'textValue', blockTypes: ['text', 'rich_text', 'link'] }),
    ref('media_id', 'Image', 'media', { versionField: 'mediaId', blockTypes: ['image'], help: 'Leave empty for the page’s own illustration.' }),
    longtext('alt_text', 'Image description', 500, { versionField: 'altText', blockTypes: ['image'] }),
    bool('decorative', 'Decorative image', { versionField: 'decorative', blockTypes: ['image'] }),
    int('focal_x', 'Framing: % across', 0, 100, { versionField: 'focalX', blockTypes: ['image'], help: 'The point kept in view where the picture is cropped, from the left. Empty for the usual framing; set both or neither.' }),
    int('focal_y', 'Framing: % down', 0, 100, { versionField: 'focalY', blockTypes: ['image'], help: 'The same point, from the top.' }),
    text('href', 'Link goes to', 2000, { versionField: 'href', blockTypes: ['link'] }),
    ...versionTail(),
  ],
});

T.push({
  name: 'content_lists',
  label: 'Website lists',
  one: 'website list',
  group: 'website',
  about: 'Repeating groups on the website: cards, questions, contacts, board members.',
  key: ['id'],
  title: ['label', 'key'],
  mainScreen: { label: 'Website', href: '/admin/website' },
  actions: { create: FROM_REGISTRY, update: FROM_REGISTRY, delete: FROM_REGISTRY },
  columns: [
    idKey(),
    text('key', 'Code name', 200, { readOnly: true }),
    text('page', 'Page', 120, { readOnly: true }),
    text('label', 'What it is', 200, { readOnly: true }),
    int('max_items', 'Most items', 1, 2147483647, { readOnly: true }),
    ...stamps(),
  ],
});

T.push({
  name: 'content_list_items',
  label: 'Website list items',
  one: 'website list item',
  group: 'website',
  about: 'The items in each website list. Their words are website blocks named after the item.',
  key: ['id'],
  title: ['list_id', 'sort_order'],
  mainScreen: { label: 'Website', href: '/admin/website' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The item is removed from its list (and from the website if it is shown). It is kept, so it can be put back by changing Status to Draft.',
  columns: [
    idKey(),
    ref('list_id', 'List', 'content_lists', { required: true, fixed: true }),
    int('sort_order', 'Position', -2147483648, 2147483647),
    choice('status', 'Status', [['draft', 'Draft'], ['published', 'On the website'], ['removed', 'Removed']], {
      help: 'Publish an item from the Website screen. Here you can only remove it or put a removed one back (as a draft).',
    }),
    bool('pending_remove', 'Removal waiting for Publish', { readOnly: true, help: 'Waiting for Publish on the Website screen.' }),
    int('pending_sort_order', 'New position waiting for Publish', 1, 2147483647, { readOnly: true, help: 'Waiting for Publish on the Website screen.' }),
    ref('created_by', 'Added by', 'users', { readOnly: true }),
    ...stamps(),
  ],
});

T.push({
  name: 'settings',
  label: 'Settings',
  one: 'setting',
  group: 'website',
  // Settings include require_mfa_for_field and the publish rules, so a change needs a
  // sign-in code from the last 15 minutes: a borrowed week-old session can't turn the
  // field accounts' sign-in codes off (finding BB-5).
  sensitive: true,
  about: 'Options for the whole system. Each value is checked before it is saved.',
  key: ['key'],
  title: ['key'],
  mainScreen: { label: 'Settings', href: '/admin/settings' },
  // Rows this screen never lists, opens or changes (LE C.1 #20): require_publish_approval
  // is read by nothing since the 2026-12 redesign (there is no approval step), and the
  // row stays because migrations only add. services/data.js applies this.
  hiddenRows: {
    column: 'key',
    values: ['require_publish_approval'],
    reason: 'This setting is no longer used: anyone who may publish on the Website publishes straight away, so there is nothing to change.',
  },
  actions: {
    create: 'The settings are a fixed list. Most settings are fixed; Settings shows only the team inbox. Change one here only when the admin guide says so.',
    update: true,
    delete: 'The settings are a fixed list. To go back to a starting value, type it in again.',
  },
  columns: [
    text('key', 'Setting', 60, { readOnly: true }),
    json('value', 'Value', { required: true, help: 'Type true or false, a number, text in "double quotes", or a list like [1,2,3].' }),
    ref('updated_by', 'Changed by', 'users', { readOnly: true }),
    updatedAt(),
    createdAt(),
  ],
});

T.push({
  name: 'map_pins',
  label: 'Map pins',
  one: 'map pin',
  group: 'website',
  about: 'The featured projects on the home page map, in tour order. The card text is saved in versions.',
  key: ['id'],
  title: ['project_id', 'tour_order'],
  versions: 'map_pin_versions',
  mainScreen: { label: 'Website → Projects on the website', href: '/admin/website?page=projects' },
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The pin comes off the map (kept for the record). The project can be featured again later.',
  columns: [
    idKey(),
    ref('project_id', 'Project', 'projects', { required: true, fixed: true }),
    choice('status', 'Status', PUBLISH_STATUSES, { readOnly: true, help: 'Set by Featured in the project’s Website section.' }),
    int('tour_order', 'Position in the tour', 0, 2147483647, { readOnly: true, help: 'Change the order in Website → Projects on the website.' }),
    example(),
    ref('published_by', 'Published by', 'users', { readOnly: true }),
    when('published_at', 'Published', { readOnly: true }),
    when('deleted_at', 'Removed', { readOnly: true }),
    ref('published_version_id', 'Version on the website', 'map_pin_versions', { readOnly: true }),
    ref('draft_version_id', 'Newest saved version', 'map_pin_versions', { readOnly: true }),
    ref('approval_requested_by', 'Sent for approval by', 'users', { readOnly: true }),
    when('approval_requested_at', 'Sent for approval', { readOnly: true }),
    longtext('approval_note', 'Note from the approver', 1000, { readOnly: true }),
    ...stamps(),
  ],
});

T.push({
  name: 'map_pin_versions',
  label: 'Map pin versions',
  one: 'map pin version',
  group: 'website',
  about: 'Every saved version of a pin’s card.',
  key: ['id'],
  title: ['card_title', 'version_no'],
  versionOf: { table: 'map_pins', kind: 'map_pin', column: 'map_pin_id' },
  actions: { create: true, update: VERSION_HISTORY, delete: VERSION_HISTORY },
  columns: [
    ...versionMeta('map_pin_id', 'Map pin', 'map_pins'),
    text('card_title', 'Card title', 60, { versionField: 'cardTitle', help: 'Leave empty to use the project’s name.' }),
    longtext('card_text', 'Card text', 280, { versionField: 'cardText' }),
    dec('span', 'Zoom (200–700 km across)', { versionField: 'span' }),
    choice('art_key', 'Illustration', [['bakery', 'Bakery'], ['tank', 'Water tank'], ['house', 'House'], ['solar', 'Solar'], ['canoe', 'Canoe'], ['coconut', 'Coconut']], {
      required: true,
      versionField: 'artKey',
    }),
    ref('photo_media_id', 'Photo', 'media', { versionField: 'photoMediaId', help: 'Leave empty for the project’s newest usable photo.' }),
    bool('photo_consent_confirmed', 'Consent for the photo checked', { versionField: 'photoConsentConfirmed' }),
    ...versionTail(),
  ],
});

// --- CRM (§5.2, §9.4): src/admin/tables/crm.js

// Columns the 2026-12-04 migration adds to the CRM tables (final polish R6, R7, R10, R15,
// R55). Described here, where the foundation adds every new column; the inbox lane owns
// tables/crm.js, and integration may move them there. Each goes before the time stamps.
const CRM_ADDED = {
  crm_records: [
    when('archived_at', 'Archived', { readOnly: true, help: 'Archive and Unarchive on Inquiries → Contacts. Archived contacts leave the list, kept whole.' }),
    ref('archived_by', 'Archived by', 'users', { readOnly: true }),
  ],
  crm_contacts: [
    choice('newsletter_opt_in_source', 'How they said yes to news', [['form', 'Ticked the box on a form'], ['staff', 'Said yes to staff (recorded)']], { readOnly: true }),
    ref('newsletter_opt_in_by', 'Spoken yes recorded by', 'users', { readOnly: true }),
  ],
  inquiries: [
    when('archived_at', 'Archived', { readOnly: true, help: 'Archive and Unarchive on Inquiries → Messages.' }),
    ref('archived_by', 'Archived by', 'users', { readOnly: true }),
    bool('project_updates_opt_in', 'Asked for updates on the project', { readOnly: true }),
  ],
  crm_notes: [bool('board_only', 'About a University board decision (only for people who may open the board)', { readOnly: true })],
};
const STAMP_COLUMNS = new Set(['created_at', 'updated_at']);
T.push(
  ...CRM_TABLES.map((t) =>
    CRM_ADDED[t.name] && !t.columns.some((c) => c.name === CRM_ADDED[t.name][0].name)
      ? { ...t, columns: [...t.columns.filter((c) => !STAMP_COLUMNS.has(c.name)), ...CRM_ADDED[t.name], ...t.columns.filter((c) => STAMP_COLUMNS.has(c.name))] }
      : t,
  ),
);

// --- University board (§5.2, §9.10). The board's own screens arrive in phase 7.

T.push({
  name: 'open_problems',
  label: 'Open problems',
  one: 'open problem',
  group: 'board',
  about: 'Problems posted for university student teams to solve.',
  key: ['id'],
  title: ['title'],
  actions: { create: true, update: true, delete: true },
  columns: [
    idKey(),
    text('slug', 'Web address', 80, { required: true, help: 'Lower-case letters, numbers and hyphens.' }),
    text('title', 'Title', 160, { required: true }),
    longtext('summary', 'Summary', 1000, { required: true }),
    longtext('details', 'Details', 10000, { required: true }),
    ref('pillar_id', 'Pillar', 'pillars', { required: true }),
    longtext('skills_wanted', 'Skills wanted', 1000),
    dec('funding_available_usd', 'Funding available (US$)'),
    when('applications_open_at', 'Applications open'),
    when('applications_close_at', 'Applications close'),
    choice('status', 'Status', [['draft', 'Draft'], ['open', 'Open'], ['closed', 'Closed'], ['archived', 'Archived']], { help: 'Open needs both application dates.' }),
    example(),
    ...stamps(),
  ],
});

T.push({
  name: 'rubric_criteria',
  label: 'Scoring criteria',
  one: 'scoring criterion',
  group: 'board',
  about: 'How applications to each problem are scored.',
  key: ['id'],
  title: ['name'],
  actions: { create: true, update: true, delete: true },
  columns: [
    idKey(),
    ref('problem_id', 'Open problem', 'open_problems', { required: true, fixed: true }),
    text('name', 'Name', 120, { required: true }),
    longtext('description', 'Description', 1000),
    dec('weight', 'Weight', { required: true, help: 'More than 0, e.g. 1.5.' }),
    int('max_score', 'Highest score', 1, 100),
    int('sort_order', 'Position', -32768, 32767),
    ...stamps(),
  ],
});

T.push({
  name: 'applications',
  label: 'Applications',
  one: 'application',
  group: 'board',
  about: 'Applications from university teams. Each team follows its application through a private link.',
  key: ['id'],
  title: ['team_name', 'university_name'],
  actions: {
    create: 'Applications arrive through the public application form, which creates the team’s private link and emails it to them.',
    update: true,
    delete: true,
  },
  deleteHow: 'The application is deleted for good with its reviews, scores, milestones and progress reports. Its files are removed with it (kept for the record). This can’t be undone.',
  columns: [
    idKey(),
    ref('problem_id', 'Open problem', 'open_problems', { required: true, fixed: true }),
    choice('kind', 'Kind', [['application', 'Application for funding'], ['submission', 'Submission of finished work']], { required: true, fixed: true }),
    ref('record_id', 'CRM record', 'crm_records', { required: true }),
    ref('contact_id', 'Lead contact', 'crm_contacts', { required: true, help: 'Must be a contact of the CRM record above.' }),
    text('team_name', 'Team name', 120, { required: true }),
    text('university_name', 'University', 200, { required: true }),
    text('program', 'Programme', 200, { required: true }),
    text('faculty_advisor', 'Faculty advisor', 200),
    int('team_size', 'Team size', 1, 100, { help: 'Applications only.' }),
    longtext('proposal_summary', 'Proposal summary, or what they made', 3000, { required: true }),
    text('work_link', 'Link to their work', 500, { help: 'Submissions: a web address starting with http:// or https://.' }),
    dec('requested_amount_usd', 'Amount asked for (US$)', { help: 'Applications only.' }),
    date('proposed_start', 'Proposed start', { help: 'Applications only.' }),
    date('proposed_end', 'Proposed end', { help: 'Applications only.' }),
    choice('status', 'Status', [['submitted', 'Submitted'], ['under_review', 'Under review'], ['approved', 'Approved'], ['declined', 'Declined'], ['withdrawn', 'Withdrawn'], ['completed', 'Completed']]),
    when('submitted_at', 'Submitted'),
    ref('decided_by', 'Decided by', 'users'),
    when('decided_at', 'Decided'),
    longtext('decision_note', 'Decision note', 4000),
    secret('access_token_hash', 'Private link fingerprint'),
    when('access_token_expires_at', 'Private link works until', { readOnly: true }),
    ref('project_id', 'Linked project', 'projects'),
    bool('is_published', 'Shown on the website'),
    example(),
    ...stamps(),
  ],
});

T.push({
  name: 'application_files',
  label: 'Application files',
  one: 'application file',
  group: 'board',
  about: 'Files attached to applications.',
  key: ['application_id', 'media_id'],
  title: ['application_id', 'media_id'],
  actions: { create: true, update: true, delete: true },
  columns: [ref('application_id', 'Application', 'applications', { required: true, fixed: true }), ref('media_id', 'File', 'media', { required: true }), createdAt()],
});

T.push({
  name: 'application_reviews',
  label: 'Application reviews',
  one: 'application review',
  group: 'board',
  about: 'Each reviewer’s recommendation on an application.',
  key: ['id'],
  title: ['application_id', 'reviewer_id'],
  actions: { create: true, update: true, delete: true },
  columns: [
    idKey(),
    ref('application_id', 'Application', 'applications', { required: true, fixed: true }),
    ref('reviewer_id', 'Reviewer', 'users', { required: true, fixed: true }),
    bool('conflict_of_interest', 'Has a conflict of interest', { help: 'A reviewer with a conflict can’t score or recommend.' }),
    choice('recommendation', 'Recommendation', [['fund', 'Fund'], ['fund_with_changes', 'Fund with changes'], ['decline', 'Decline']]),
    longtext('overall_comment', 'Comment', 4000),
    when('submitted_at', 'Submitted'),
    ...stamps(),
  ],
});

T.push({
  name: 'review_scores',
  label: 'Review scores',
  one: 'review score',
  group: 'board',
  about: 'The score a reviewer gave on each criterion.',
  key: ['review_id', 'criterion_id'],
  title: ['criterion_id', 'score'],
  actions: { create: true, update: true, delete: true },
  columns: [
    ref('review_id', 'Review', 'application_reviews', { required: true, fixed: true }),
    ref('criterion_id', 'Criterion', 'rubric_criteria', { required: true, fixed: true }),
    int('score', 'Score', 0, 100, { required: true, help: 'Up to the criterion’s highest score.' }),
    longtext('comment', 'Comment', 2000),
    ...stamps(),
  ],
});

T.push({
  name: 'milestones',
  label: 'Milestones',
  one: 'milestone',
  group: 'board',
  about: 'The steps of an approved team’s project, with the funds for each.',
  key: ['id'],
  title: ['title'],
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The milestone is deleted for good with its progress report. The report’s files are removed with it (kept for the record). This can’t be undone.',
  columns: [
    idKey(),
    ref('application_id', 'Application', 'applications', { required: true, fixed: true }),
    int('seq', 'Step number', 1, 32767, { required: true }),
    text('title', 'Title', 160, { required: true }),
    longtext('description', 'Description', 2000),
    date('due_date', 'Due', { required: true }),
    dec('amount_usd', 'Amount (US$)', { required: true }),
    choice('status', 'Status', [['planned', 'Planned'], ['report_due', 'Report due'], ['report_submitted', 'Report sent'], ['approved', 'Approved'], ['funds_released', 'Funds released'], ['cancelled', 'Cancelled']], {
      help: 'Funds released needs the date and a reference.',
    }),
    ref('approved_by', 'Approved by', 'users'),
    when('approved_at', 'Approved'),
    when('released_at', 'Funds released'),
    text('release_reference', 'Release reference', 200),
    ...stamps(),
  ],
});

T.push({
  name: 'progress_reports',
  label: 'Progress reports',
  one: 'progress report',
  group: 'board',
  about: 'What a team reports at each milestone.',
  key: ['id'],
  title: ['milestone_id', 'submitted_at'],
  actions: { create: true, update: true, delete: true },
  deleteHow: 'The report is deleted for good. Its files are removed with it (kept for the record). This can’t be undone.',
  columns: [
    idKey(),
    ref('milestone_id', 'Milestone', 'milestones', { required: true, fixed: true, help: 'One report per milestone.' }),
    when('submitted_at', 'Sent'),
    longtext('body', 'Report', 10000, { required: true }),
    choice('status', 'Status', [['submitted', 'Sent'], ['accepted', 'Accepted'], ['changes_requested', 'Changes asked for']]),
    ref('reviewer_id', 'Reviewed by', 'users'),
    when('reviewed_at', 'Reviewed'),
    longtext('reviewer_comment', 'Reviewer’s comment', 4000),
    ...stamps(),
  ],
});

T.push({
  name: 'progress_report_files',
  label: 'Progress report files',
  one: 'progress report file',
  group: 'board',
  about: 'Files attached to progress reports.',
  key: ['progress_report_id', 'media_id'],
  title: ['progress_report_id', 'media_id'],
  actions: { create: true, update: true, delete: true },
  columns: [ref('progress_report_id', 'Progress report', 'progress_reports', { required: true, fixed: true }), ref('media_id', 'File', 'media', { required: true }), createdAt()],
});

// --- System records (§15)

T.push({
  // The activity history: read here, never changed. The app's database role has no UPDATE
  // or DELETE on audit_log (db/schema.sql), so even a bug here couldn't. ip_hash is secret.
  name: 'audit_log',
  // Not just "Activity history": that is the screen this row page links to, and the
  // row page's back link names this table.
  label: 'Activity history (stored entries)',
  one: 'activity entry',
  group: 'system',
  about: 'Who changed what, and when. It can only be added to, never changed.',
  key: ['id'],
  title: ['action', 'at'],
  // Each entry has its own page there, in plain words (the Before / After table).
  mainScreen: { label: 'Activity history', href: '/admin/activity', rowHref: '/admin/activity/:key' },
  actions: {
    create: 'The activity history is written by the system as things happen.',
    update: 'The activity history can only be added to, never changed (the database itself refuses), so it can be trusted.',
    delete: 'The activity history can only be added to, never changed (the database itself refuses), so it can be trusted.',
  },
  columns: [
    idKey(),
    when('at', 'When', { readOnly: true }),
    ref('actor_user_id', 'Who', 'users', { readOnly: true }),
    text('actor_label', 'Who (not a staff account)', 120, { readOnly: true }),
    text('action', 'What happened', 120, { readOnly: true }),
    text('entity_type', 'Kind of item', 60, { readOnly: true }),
    text('entity_id', 'Item', 120, { readOnly: true }),
    json('before', 'Before', { readOnly: true }),
    json('after', 'After', { readOnly: true }),
    longtext('reason', 'Reason', 1000, { readOnly: true }),
    secret('ip_hash', 'Network fingerprint'),
    text('request_id', 'Request reference', 100, { readOnly: true }),
    createdAt('Recorded'),
  ],
});

T.push({
  name: 'email_log',
  label: 'Emails sent',
  one: 'email record',
  group: 'system',
  about: 'Every email the system sent or tried to send. Rows older than 180 days are removed weekly.',
  key: ['id'],
  title: ['subject', 'to_email'],
  actions: {
    create: 'This is a record of emails the system sent, so only the system writes it.',
    update: 'This is a record of emails the system sent, so it can’t be changed.',
    delete: true,
  },
  deleteHow: 'This record of an email is deleted for good (the email itself was already sent or not).',
  columns: [
    idKey(),
    col('to_email', 'To', 'email', { readOnly: true }),
    text('template_key', 'Kind of email', 120, { readOnly: true }),
    text('subject', 'Subject', 500, { readOnly: true }),
    choice(
      'status',
      'Status',
      [
        ['logged', 'Written to the log (not sent)'],
        ['sent', 'Sent'],
        ['failed', 'Could not be sent'],
        ['suppressed', 'Not sent: the person unsubscribed'],
        ['held', 'Held: email not ready yet, tried again later'],
      ],
      { readOnly: true },
    ),
    text('provider_message_id', 'Email service reference', 200, { readOnly: true }),
    longtext('error', 'Problem', 2000, { readOnly: true }),
    text('related_type', 'About', 60, { readOnly: true }),
    text('related_id', 'About item', 120, { readOnly: true }),
    ...stamps(),
  ],
});

T.push({
  name: 'page_view_counts',
  label: 'Page views',
  one: 'page view count',
  group: 'system',
  about: 'How many times each public page was opened each day. Only the address and the day are kept: no cookie, address or device.',
  key: ['path', 'day'],
  title: ['path', 'day'],
  mainScreen: { label: 'Data', href: '/admin/data' },
  actions: {
    view: 'The counts are read in this list, on Data and on Spending & traffic; a single day’s count has no page of its own.',
    create: 'The website counts its own page views.',
    update: 'The website counts its own page views, so the counts can’t be changed.',
    delete: 'The counts hold no personal details, so there is nothing to delete for privacy; old days are simply not shown.',
  },
  columns: [
    text('path', 'Page', 200, { readOnly: true }),
    date('day', 'Day', { readOnly: true }),
    int('views', 'Views', 0, 2147483647, { readOnly: true }),
    createdAt(),
  ],
});

T.push({
  name: 'aws_cost_cache',
  label: 'Hosting costs',
  one: 'hosting cost',
  group: 'system',
  about: 'What Amazon Web Services charged each month, by service, copied once a day.',
  key: ['month', 'service'],
  title: ['month', 'service'],
  mainScreen: { label: 'Spending & traffic', href: '/admin/spending' },
  actions: {
    view: 'The costs are read in this list and on Spending & traffic; a single cost has no page of its own.',
    create: 'The costs are copied from Amazon Web Services once a day.',
    update: 'The costs are copied from Amazon Web Services, so they can’t be changed here.',
    delete: 'The costs are copied from Amazon Web Services every day, so a deleted one would come straight back.',
  },
  columns: [
    date('month', 'Month', { readOnly: true }),
    text('service', 'Service', 200, { readOnly: true }),
    dec('amount', 'Amount', { readOnly: true }),
    text('currency', 'Currency', 3, { readOnly: true }),
    bool('is_estimated', 'Estimate (month not finished)', { readOnly: true }),
    when('fetched_at', 'Copied', { readOnly: true }),
    createdAt(),
  ],
});

T.push({
  name: 'aws_cost_fetches',
  label: 'Hosting cost checks',
  one: 'hosting cost check',
  group: 'system',
  about: 'Every attempt to read the costs from Amazon Web Services, and what happened.',
  key: ['id'],
  title: ['attempted_at', 'outcome'],
  mainScreen: { label: 'Spending & traffic', href: '/admin/spending' },
  actions: {
    create: 'Checks are made by the daily job or the Check now button.',
    update: 'This is a record of what happened, so it can’t be changed.',
    delete: true,
  },
  deleteHow: 'This record of a check is deleted for good.',
  columns: [
    idKey(),
    when('attempted_at', 'Tried', { readOnly: true }),
    choice('kind', 'Started by', [['scheduled', 'The daily job'], ['manual', 'Check now']], { readOnly: true }),
    choice('outcome', 'Result', [['ok', 'Read'], ['not_connected', 'Not connected yet'], ['failed', 'Failed']], { readOnly: true }),
    longtext('detail', 'Details', 300, { readOnly: true }),
    createdAt(),
  ],
});

// ---------------------------------------------------------------------------------
// Added (final polish D10): email out, the quarterly report and sharing. Read-only here:
// each records a person's choice or what the system did, so changing a row here would
// undo someone's choice or falsify a record. Each reason names where to go instead.

const FOLLOWS_ELSEWHERE = 'Follows are started by the person ticking “Email me updates” on a project form, and stopped by them or on their contact’s page (Inquiries → Contacts). Changing one here would undo their choice.';
T.push({
  name: 'project_followers',
  label: 'Project followers',
  one: 'project follower',
  group: 'crm',
  about: 'People who asked for update emails about a project, and until when they were sent.',
  key: ['id'],
  title: ['project_id', 'contact_id'],
  mainScreen: { label: 'Inquiries → Contacts', href: '/admin/inquiries/contacts' },
  actions: { create: FOLLOWS_ELSEWHERE, update: FOLLOWS_ELSEWHERE, delete: FOLLOWS_ELSEWHERE },
  columns: [
    idKey(),
    ref('project_id', 'Project', 'projects', { readOnly: true }),
    ref('contact_id', 'Person', 'crm_contacts', { readOnly: true }),
    ref('inquiry_id', 'From the message', 'inquiries', { readOnly: true }),
    when('stopped_at', 'Stopped', { readOnly: true }),
    text('stop_reason', 'Why it stopped', 200, { readOnly: true }),
    when('last_sent_through', 'Updates sent up to', { readOnly: true, help: 'Entries approved after this go in the next update email.' }),
    ...stamps(),
  ],
});

const SUPPRESSIONS_ELSEWHERE = 'These record a person asking to stop emails. Staff record a request with Stop news or Record an unsubscribe request on the contact’s page (Inquiries → Contacts); removing one here would undo the person’s choice.';
T.push({
  name: 'email_suppressions',
  label: 'Unsubscribes',
  one: 'unsubscribe',
  group: 'crm',
  about: 'Addresses that asked to stop a kind of email, kept as a fingerprint of the address only.',
  key: ['id'],
  title: ['category', 'created_at'],
  mainScreen: { label: 'Inquiries → Contacts', href: '/admin/inquiries/contacts' },
  actions: { create: SUPPRESSIONS_ELSEWHERE, update: SUPPRESSIONS_ELSEWHERE, delete: SUPPRESSIONS_ELSEWHERE },
  columns: [
    idKey(),
    secret('email_hash', 'Address fingerprint'),
    choice('category', 'Stopped', [['all', 'All news and automatic emails'], ['news', 'News (quarterly reports)'], ['project_updates', 'Project updates'], ['automatic', 'Automatic replies']], { readOnly: true }),
    ref('project_id', 'Project (project updates only)', 'projects', { readOnly: true }),
    choice('source', 'How', [['link', 'The link in an email'], ['one_click', 'One click in their email program'], ['staff', 'Recorded by staff'], ['mailto', 'An “unsubscribe” reply, recorded by staff']], { readOnly: true }),
    createdAt(),
  ],
});

const REPORTS_ELSEWHERE = 'Quarterly reports are written, tested and sent on Inquiries → Quarterly reports, which keeps their sending record straight.';
T.push({
  name: 'quarterly_reports',
  label: 'Quarterly reports',
  one: 'quarterly report',
  group: 'crm',
  about: 'The quarterly reports emailed to people who asked for news, and how each send went.',
  key: ['id'],
  title: ['title'],
  mainScreen: { label: 'Inquiries → Quarterly reports', href: '/admin/inquiries/reports' },
  actions: { create: REPORTS_ELSEWHERE, update: REPORTS_ELSEWHERE, delete: REPORTS_ELSEWHERE },
  columns: [
    idKey(),
    date('period_start', 'Period from', { readOnly: true }),
    date('period_end', 'Period to', { readOnly: true }),
    text('title', 'Title', 200, { readOnly: true }),
    text('subject', 'Email subject', 300, { readOnly: true }),
    text('preview', 'Preview line', 300, { readOnly: true }),
    json('body', 'Text (introduction, sections, closing)', { readOnly: true }),
    choice('status', 'Status', [['draft', 'Draft'], ['drafting', 'Drafting with AI'], ['sending', 'Sending'], ['sent', 'Sent'], ['cancelled', 'Cancelled']], { readOnly: true }),
    choice('source', 'First draft from', [['template', 'The template'], ['ai', 'AI drafting'], ['written', 'Written by staff']], { readOnly: true }),
    text('model', 'AI model', 100, { readOnly: true }),
    text('prompt_version', 'AI instructions version', 40, { readOnly: true }),
    json('facts_snapshot', 'Public facts it was drafted from', { readOnly: true }),
    when('test_sent_at', 'Test sent', { readOnly: true }),
    ref('test_sent_to_user', 'Test sent to', 'users', { readOnly: true }),
    bool('edited_after_test', 'Changed since the test', { readOnly: true }),
    int('recipient_count', 'Recipients', 0, 2147483647, { readOnly: true }),
    int('sent_count', 'Sent', 0, 2147483647, { readOnly: true }),
    int('failed_count', 'Could not be sent', 0, 2147483647, { readOnly: true }),
    ref('created_by', 'Started by', 'users', { readOnly: true }),
    ref('updated_by', 'Last changed by', 'users', { readOnly: true }),
    ref('sent_by', 'Sent by', 'users', { readOnly: true }),
    when('started_at', 'Sending started', { readOnly: true }),
    when('finished_at', 'Sending finished', { readOnly: true }),
    ...stamps(),
  ],
});

const AI_ELSEWHERE = 'This is a record of each AI drafting request, which the daily and monthly limits count, so it can’t be changed here.';
T.push({
  name: 'ai_requests',
  label: 'AI drafting requests',
  one: 'AI drafting request',
  group: 'system',
  about: 'Every request to draft a quarterly report with AI: when, by whom, the result and the tokens used. Never the text.',
  key: ['id'],
  title: ['purpose', 'created_at'],
  mainScreen: { label: 'Inquiries → Quarterly reports', href: '/admin/inquiries/reports' },
  actions: { create: AI_ELSEWHERE, update: AI_ELSEWHERE, delete: AI_ELSEWHERE },
  columns: [
    idKey(),
    text('purpose', 'For', 60, { readOnly: true }),
    ref('report_id', 'Quarterly report', 'quarterly_reports', { readOnly: true }),
    text('model', 'AI model', 100, { readOnly: true }),
    choice('status', 'Result', [['queued', 'Waiting'], ['ok', 'Drafted'], ['refused', 'Declined by the AI'], ['failed', 'Failed'], ['fallback_used', 'Drafted (by a fallback model)']], { readOnly: true }),
    text('stop_reason', 'Why it stopped', 60, { readOnly: true }),
    text('refusal_category', 'Why it declined', 100, { readOnly: true }),
    int('input_tokens', 'Tokens sent', 0, 2147483647, { readOnly: true }),
    int('output_tokens', 'Tokens received', 0, 2147483647, { readOnly: true }),
    text('error_class', 'Problem', 100, { readOnly: true }),
    ref('created_by', 'Asked by', 'users', { readOnly: true }),
    createdAt('Asked'),
    when('finished_at', 'Finished', { readOnly: true }),
  ],
});

T.push({
  name: 'share_click_counts',
  label: 'Share button clicks',
  one: 'share button count',
  group: 'system',
  about: 'How many times each share button in the website’s footer was pressed each day. No personal details.',
  key: ['day', 'platform'],
  title: ['day', 'platform'],
  mainScreen: { label: 'Spending & traffic', href: '/admin/spending' },
  actions: {
    view: 'The counts are read in this list and on Spending & traffic; a single day’s count has no page of its own.',
    create: 'The website counts its own share button clicks.',
    update: 'The website counts its own share button clicks, so the counts can’t be changed.',
    delete: 'The counts hold no personal details, so there is nothing to delete for privacy; old days are simply not shown.',
  },
  columns: [
    date('day', 'Day', { readOnly: true }),
    choice('platform', 'Button', [['facebook', 'Facebook'], ['whatsapp', 'WhatsApp'], ['instagram', 'Instagram'], ['tiktok', 'TikTok'], ['x', 'X'], ['linkedin', 'LinkedIn'], ['copy_link', 'Copy link']], { readOnly: true }),
    int('clicks', 'Clicks', 0, 2147483647, { readOnly: true }),
    createdAt(),
  ],
});

// ---------------------------------------------------------------------------------
// Checks and indexes, done once at import so a typo fails at boot, not on a click

// Names must be plain SQL identifiers: services/data.js binds them as identifiers, and
// this keeps an odd character from ever reaching a query.
const IDENT = /^[a-z_][a-z0-9_]*$/;
const TYPES = new Set(['key', 'text', 'longtext', 'integer', 'decimal', 'boolean', 'date', 'datetime', 'email', 'url', 'uuid', 'choice', 'ref', 'json', 'secret']);
const ACTIONS = ['list', 'view', 'create', 'update', 'delete'];

for (const t of T) {
  if (!IDENT.test(t.name)) throw new Error(`tables.js: bad table name ${t.name}`);
  if (!GROUPS.some((g) => g.key === t.group)) throw new Error(`tables.js: ${t.name} has unknown group ${t.group}`);
  const names = new Set();
  for (const c of t.columns) {
    if (!IDENT.test(c.name) || names.has(c.name)) throw new Error(`tables.js: ${t.name}.${c.name} is not a valid, unique column name`);
    if (!TYPES.has(c.type)) throw new Error(`tables.js: ${t.name}.${c.name} has unknown type ${c.type}`);
    if (c.type === 'ref' && !c.ref) throw new Error(`tables.js: ${t.name}.${c.name} needs ref`);
    if (c.type === 'choice' && !c.options?.length) throw new Error(`tables.js: ${t.name}.${c.name} needs options`);
    names.add(c.name);
  }
  for (const k of [...t.key, ...t.title]) if (!names.has(k)) throw new Error(`tables.js: ${t.name} names unknown column ${k}`);
  if (t.hiddenRows) {
    if (!names.has(t.hiddenRows.column) || !t.hiddenRows.values?.length || !(t.hiddenRows.reason?.length > 20)) {
      throw new Error(`tables.js: ${t.name}.hiddenRows needs a known column, values and a reason`);
    }
    t.hiddenRows = Object.freeze({ ...t.hiddenRows, values: Object.freeze([...t.hiddenRows.values]) });
  }
  // Anything not marked otherwise is offered: list and view always are, except on the
  // two hidden tables.
  t.actions = Object.freeze(Object.fromEntries(ACTIONS.map((a) => [a, t.actions?.[a] ?? true])));
  t.columns = Object.freeze(t.columns.map((c) => Object.freeze(c)));
  t.columnsByName = new Map(t.columns.map((c) => [c.name, c]));
}

/** Every table, in the order the Data screen shows them. */
export const TABLES = Object.freeze(T.map((t) => Object.freeze(t)));

/** Table descriptor by name. */
export const TABLES_BY_NAME = new Map(TABLES.map((t) => [t.name, t]));

for (const t of TABLES) {
  for (const c of t.columns) {
    if (c.type === 'ref' && !TABLES_BY_NAME.has(c.ref)) throw new Error(`tables.js: ${t.name}.${c.name} refers to unknown table ${c.ref}`);
  }
  for (const name of [t.versions, t.versionOf?.table].filter(Boolean)) {
    if (!TABLES_BY_NAME.has(name)) throw new Error(`tables.js: ${t.name} names unknown table ${name}`);
  }
}

/** Is this action offered on this table? (true, or a reason string when it is not) */
// Used by the routes to choose between the real page and the not-offered page, and by
// services/data.js tableFor as the backstop.
export function allows(table, action) {
  return table.actions[action] === true;
}

/** The reason an action is not offered, or null when it is. */
export function reasonNot(table, action) {
  return table.actions[action] === true ? null : table.actions[action];
}

export default TABLES;
