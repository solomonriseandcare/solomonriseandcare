// Plain-language names for what the audit log records (§9.12, §2.9). The audit log
// stores dotted names such as "crm.export_csv" and item kinds such as "crm_record";
// the Activity history screen shows the words below instead, so the owner never reads
// a code name. tests/api/activity.test.js scans src/ and scripts/ for every action and
// item kind the code writes and fails until each one has a label here.
//
// This file is pure data and lookups: no database. A stored name with no label (an
// action from an older version, say) still shows, as "Other change" with the stored
// name in small print, and never breaks the screen.
//
// Who calls it: services/activity.js (the list, the filters and the entry page),
// routes/admin/activity.js (the chips' words), services/dashboard.js (the Dashboard's
// recent activity) and the label tests. Its only import is src/admin/tables.js, for the
// Data screen's own table and column names.
//
// Three groupings of actions, for three different uses (an action's "family" is its
// first dotted part, "crm" in "crm.export_csv"):
//   ACTIVITY_AREAS   "What happened" in More filters: every family in exactly one area,
//                    named as the sidebar names it.
//   FAMILY_LABELS    "Everything about …" choices inside an area with several families,
//                    and the older ?action=crm.* addresses.
//   ACTIVITY_GROUPS  the four chips after Everything (Website, Projects, Inquiries,
//                    Team); families not in a chip show under Everything only.
// Every list of actions handed to SQL is built from ACTION_LABELS' keys (exact names),
// never a pattern, so each filter can use the action index.

import { TABLES_BY_NAME } from '../admin/tables.js';

/**
 * The areas "What happened" can be narrowed to, in sidebar order (§9.1). An action
 * belongs to the area of its first dotted part ("crm.export_csv" → CRM).
 * @type {ReadonlyArray<Readonly<{key: string, label: string, prefixes: string[]}>>}
 */
export const ACTIVITY_AREAS = Object.freeze(
  [
    // Named as the sidebar and the list's chips name them (LC-9). The keys stay as they
    // were, so an address like ?what=area:crm still works.
    // Team (brief §2.6): accounts, sign-in and the field app's Contact us messages.
    { key: 'accounts', label: 'Team', prefixes: ['auth', 'mfa', 'user', 'field_help'] },
    // share: the Share kit's flyers (final polish R41).
    { key: 'website', label: 'Website', prefixes: ['content', 'document', 'share'] },
    // Projects (brief §2.3): its tabs (To review's entries, photos and consent, Stories,
    // Tags & indicators, business profiles), and the map pins and check-in plans from
    // before the redesign. "entry.baseline": a program's starting figures, entered as an
    // approved field entry by scripts/load-srca-projects.mjs (DECISIONS §47).
    {
      key: 'projects',
      label: 'Projects',
      prefixes: ['project', 'project_tag', 'metric', 'story', 'business', 'report', 'entry', 'media', 'consent', 'checkin', 'checkin_rule', 'checkin_template', 'checkin_plan', 'pin'],
    },
    { key: 'crm', label: 'Inquiries', prefixes: ['crm'] },
    // Final polish: unsubscribes (email) and Inquiries → Quarterly reports. An area of
    // their own, so "Anything in Inquiries" stays exactly the CRM's actions (crm.*).
    { key: 'email_out', label: 'Unsubscribes and quarterly reports', prefixes: ['email', 'quarterly_report'] },
    // Applicants' own actions (sending an application or a progress report) are board events.
    { key: 'board', label: 'University board', prefixes: ['board', 'application', 'progress_report'] },
    { key: 'data', label: 'Data', prefixes: ['data'] },
    { key: 'settings', label: 'Settings', prefixes: ['settings'] },
  ].map((a) => Object.freeze({ ...a, prefixes: Object.freeze(a.prefixes) })),
);

// Family → its area, for areaOfAction's one lookup.
const AREA_BY_PREFIX = new Map(ACTIVITY_AREAS.flatMap((a) => a.prefixes.map((p) => [p, a])));

/**
 * Every action the code writes, in past tense, as the owner would say it. The order is
 * the order of the "What happened" list inside each area. Removing a key here also
 * removes it from every filter that is built from this list (areas, families, chips), so
 * keep labels for actions that only old rows hold (see HISTORIC_ACTIONS).
 */
export const ACTION_LABELS = Object.freeze({
  // Sign-in and accounts
  'auth.login_success': 'Signed in',
  'auth.login_failure': 'Sign-in refused',
  'auth.lockout': 'Account locked after too many wrong tries',
  'auth.logout': 'Signed out',
  'auth.unlock': 'Unlocked an account',
  'mfa.enrol': 'Set up a sign-in code app',
  'mfa.recovery_regenerate': 'Made new recovery codes',
  'mfa.recovery_used': 'Signed in with a recovery code',
  'mfa.reset': 'Reset sign-in codes',
  'user.invite': 'Invited someone to the team',
  'user.invite_accept': 'Accepted an invite and set up the account',
  'user.invite_expire': 'Sign-up link expired unused',
  'user.invite_withdraw': 'Withdrew an invite',
  'user.role_grant': 'Gave someone a role',
  'user.role_revoke': 'Took a role away',
  'user.disable': 'Disabled an account',
  'user.enable': 'Enabled an account',
  'user.sign_out_everywhere': 'Signed out all devices',
  // Also written by the field app's Contact us when it fills an empty phone number.
  'user.update': 'Changed someone’s name, email or phone',
  'user.password_change': 'Changed their password',
  'mfa.change_app': 'Moved their sign-in code app to a new phone',
  'field_help.reply': 'Replied to a field app help message',
  'field_help.status': 'Marked a field app help message as answered or new',

  // Website
  'content.publish': 'Published website text or an image',
  'content.restore': 'Restored an earlier version of website text',
  'content.request_approval': 'Sent a website change for approval',
  'content.approve': 'Approved a website change',
  'content.send_back': 'Sent a website change back with a note',
  'content.list_item_add': 'Added an item to a website list',
  'content.list_item_publish': 'Published an item in a website list',
  'content.list_item_remove': 'Removed an item from a website list',
  'content.list_item_restore': 'Put back an item in a website list',
  'content.list_reorder': 'Changed the order of a website list',
  'content.undo': 'Undid a website change',
  'document.create': 'Added a document',
  'document.update': 'Changed a document',
  'document.delete': 'Deleted a document',
  'document.publish': 'Put a document on the website',
  'document.unpublish': 'Took a document off the website',
  'document.reorder': 'Moved a document',
  'share.flyer_save': 'Saved a flyer for sharing',

  // Map
  'pin.create': 'Added a map pin',
  'pin.publish': 'Published a map pin',
  'pin.restore': 'Restored an earlier version of a map pin',
  'pin.request_approval': 'Sent a map pin for approval',
  'pin.send_back': 'Sent a map pin back with a note',
  'pin.cancel_approval': 'Cancelled the approval request for a map pin',
  'pin.set_draft': 'Set a map pin back to draft',
  'pin.unpublish': 'Took a map pin off the map',
  'pin.withdraw': 'Withdrew a map pin',
  'pin.delete': 'Removed a map pin',
  'pin.reorder': 'Changed the order of the map tour',

  // Projects and check-ins
  'project.create': 'Added a project',
  'project.update': 'Changed a project’s details',
  'project.publish': 'Published a project’s public text',
  // Written by versions.js for a version, and (final polish R18) by Restore in Projects →
  // Recently deleted: one name for both, so the label says both.
  'project.restore': 'Restored a project from Recently deleted, or an earlier version of its public text',
  'project.request_approval': 'Sent a project’s public text for approval',
  'project.assign': 'Added someone to a field team',
  'project.unassign': 'Took someone off a field team',
  // Final polish (R17-R19, R10-R12).
  'project.save_draft': 'Saved a project as a draft',
  'project.add_draft': 'Added a project from its draft',
  'project.delete': 'Moved a project to Recently deleted',
  'project.purge': 'Deleted a project for good',
  'project.follow': 'Someone asked for update emails about a project',
  'project.unfollow': 'Stopped someone’s update emails about a project',
  'project_tag.create': 'Added a project tag',
  'project_tag.update': 'Changed a project tag',
  'project_tag.delete': 'Deleted a project tag',
  'project_tag.retire': 'Removed a project tag (kept for past projects)',
  'project_tag.restore': 'Brought back a project tag',
  'checkin_rule.create': 'Added a check-in to a project’s plan',
  'checkin_rule.update': 'Changed a check-in in a project’s plan',
  'checkin_rule.delete': 'Removed a check-in from a project’s plan',
  'checkin_rule.delete_with_history': 'Removed a check-in from a project’s plan, with its unsent past check-ins',
  'checkin_template.create': 'Added a check-in to a plan template',
  'checkin_template.update': 'Changed a check-in in a plan template',
  'checkin_template.delete': 'Removed a check-in from a plan template',
  'checkin_plan.apply_template': 'Gave a project the check-in plan from its template',
  'checkin_plan.apply_template_with_history': 'Gave a project the check-in plan from its template, removing unsent past check-ins',
  'checkin.skip': 'Skipped a check-in',
  'checkin.unskip': 'Brought back a skipped check-in',
  'business.update': 'Changed a business profile’s details',
  'business.publish': 'Published a business profile',
  'business.restore': 'Restored an earlier version of a business profile',
  'business.request_approval': 'Sent a business profile for approval',
  'business.send_back': 'Sent a business profile back with a note',
  'business.cancel_approval': 'Cancelled the approval request for a business profile',
  'business.unpublish': 'Took a business profile off the website',
  'story.create': 'Started a story',
  'story.publish': 'Published a story',
  'story.restore': 'Restored an earlier version of a story',
  'story.request_approval': 'Sent a story for approval',
  'story.send_back': 'Sent a story back with a note',
  'story.cancel_approval': 'Cancelled the approval request for a story',
  'story.unpublish': 'Took a story off the website',
  'story.withdraw': 'Withdrew a story',
  'metric.create': 'Added an indicator',
  'metric.update': 'Changed an indicator',
  'metric.publish': 'Published the words for an indicator',
  'metric.restore': 'Restored earlier words for an indicator',
  'metric.approve': 'Approved an indicator for the public site',
  'metric.unapprove': 'Took back an indicator’s approval for the public site',
  'metric.retire': 'Removed an indicator (kept for past entries)',
  'metric.unretire': 'Brought back an indicator',
  'metric.delete': 'Deleted an unused indicator',
  'metric.show_on_website': 'Put an indicator on the website',
  'metric.hide_from_website': 'Took an indicator off the website',

  // Field entries
  'report.approve': 'Approved a field entry',
  'report.needs_changes': 'Sent a field entry back for changes',
  'report.reject': 'Rejected a field entry',
  'report.withdraw': 'Withdrew an approved field entry',
  'report.staff_edit': 'Corrected a field entry',
  'report.adjust': 'Adjusted an indicator for a project (sent for review)',
  'report.resolve_conflict': 'Chose between two versions of a field entry',
  'entry.baseline': 'Recorded a program’s starting figures from SRCA’s records',

  // Photos and documents (the files themselves; Photos & files the screen is gone)
  'media.upload': 'Uploaded a photo or file',
  'media.update': 'Changed the details of a photo or file',
  'media.replace': 'Replaced a photo or file',
  'media.review': 'Decided whether a field photo may be used on the website',
  'media.delete': 'Deleted a photo or file',

  // People and consent
  'consent.create': 'Added a consent record',
  'consent.link_media': 'Linked a photo to a consent record',
  'consent.unlink_media': 'Unlinked a photo from a consent record',
  'consent.withdraw': 'Recorded a consent withdrawal',

  // CRM
  'crm.record_create': 'Added a contact',
  'crm.record_update': 'Changed a contact',
  'crm.status_change': 'Changed a contact’s status',
  'crm.merge': 'Merged two contacts',
  'crm.record_delete': 'Deleted a contact and everything they sent',
  'crm.owner_change': 'Changed who looks after a CRM record',
  'crm.partner_update': 'Changed a website partner listing',
  'crm.contact_create': 'Added a person to a CRM record',
  'crm.contact_update': 'Changed a person on a CRM record',
  'crm.contact_primary': 'Made someone the main contact',
  'crm.contact_delete': 'Removed a contact',
  'crm.contact_move': 'Moved a contact to another record',
  'crm.suggestion_dismiss': 'Kept a contact separate from another record',
  'crm.note_update': 'Changed a note',
  'crm.reply_send': 'Sent a reply by email',
  'crm.inquiry_spam': 'Marked an inquiry as spam',
  'crm.inquiry_not_spam': 'Marked an inquiry as not spam',
  // Final polish (R6, R7, R15).
  'crm.inquiry_move': 'Moved a message to New, Replied or Spam',
  'crm.inquiry_archive': 'Archived a message',
  'crm.inquiry_unarchive': 'Unarchived a message',
  'crm.inquiry_delete': 'Deleted a message for good',
  'crm.record_archive': 'Archived a contact',
  'crm.record_unarchive': 'Unarchived a contact',
  'crm.news_consent': 'Recorded a person’s choice about news emails',
  // Email out and the quarterly report (final polish R11, R14).
  'email.unsubscribe': 'Someone unsubscribed from emails',
  'quarterly_report.create': 'Started a quarterly report',
  'quarterly_report.ai_draft': 'Drafted a quarterly report with AI',
  'quarterly_report.test_send': 'Sent a test of a quarterly report',
  'quarterly_report.send': 'Sent a quarterly report',
  'quarterly_report.stop': 'Stopped sending a quarterly report',
  'crm.export_csv': 'Downloaded CRM data as a spreadsheet',

  // University board
  'board.problem_create': 'Added an open problem',
  'board.problem_update': 'Changed an open problem',
  'board.criterion_create': 'Added a scoring criterion',
  'board.criterion_update': 'Changed a scoring criterion',
  'board.criterion_move': 'Moved a scoring criterion',
  'board.criterion_remove': 'Removed a scoring criterion',
  'board.review_save': 'Saved a review as a draft',
  'board.review_submit': 'Submitted a review',
  'board.review_conflict': 'Declared a conflict of interest',
  'board.review_conflict_withdraw': 'Withdrew a conflict of interest',
  'board.application_approve': 'Approved an application',
  'board.application_decline': 'Declined an application',
  'board.application_link_project': 'Linked an application to a project',
  'board.application_publish': 'Showed a team on the public site',
  'board.application_unpublish': 'Took a team off the public site',
  'board.application_complete': 'Marked a team’s work as completed',
  'board.milestone_create': 'Added a milestone',
  'board.milestone_update': 'Changed a milestone',
  'board.milestone_cancel': 'Cancelled a milestone',
  'board.milestone_report_due': 'A milestone’s progress report became due',
  'board.milestone_funds_release': 'Recorded a release of funds',
  'board.progress_report_accept': 'Accepted a progress report',
  'board.progress_report_changes': 'Asked for changes to a progress report',
  'application.submit': 'Sent a university application',
  'application.portal_link': 'A new link to an applicant’s private page was sent',
  'progress_report.submit': 'Sent a progress report',
  'progress_report.resubmit': 'Sent a progress report again',

  // Data screen
  'data.create': 'Added a row on the Data screen',
  'data.update': 'Changed a row on the Data screen',
  'data.delete': 'Deleted a row on the Data screen',
  // Data and Spending & traffic (brief 2.9, 2.10).
  'data.export_csv': 'Downloaded field entries, projects or hosting costs as a spreadsheet',
  'data.cost_refresh': 'Checked hosting costs with AWS',

  // Settings
  'settings.update': 'Changed a setting',
});

/** What an action with no label is called (§9.12: never crash on an unknown name). */
export const UNKNOWN_ACTION_LABEL = 'Other change';

/** The area an action belongs to, or null for one outside every area. */
export function areaOfAction(action) {
  return AREA_BY_PREFIX.get(String(action ?? '').split('.')[0]) ?? null;
}

/**
 * The plain name of a stored action.
 * @param {string} action e.g. 'crm.export_csv'
 * @returns {{label: string, known: boolean, area: {key: string, label: string}|null}}
 */
export function actionLabel(action) {
  const label = Object.hasOwn(ACTION_LABELS, action) ? ACTION_LABELS[action] : null;
  const area = areaOfAction(action);
  return { label: label ?? UNKNOWN_ACTION_LABEL, known: Boolean(label), area: area ? { key: area.key, label: area.label } : null };
}

/**
 * The labelled actions of an area, in the order above: what "Anything in <area>" asks
 * the database for.
 * @param {string} areaKey
 * @returns {string[]}
 */
export function actionsInArea(areaKey) {
  return Object.keys(ACTION_LABELS).filter((a) => areaOfAction(a)?.key === areaKey);
}

/** An area by key ('crm', 'accounts' …), or null for a key no area has. */
export function areaByKey(key) {
  return ACTIVITY_AREAS.find((a) => a.key === key) ?? null;
}

/**
 * Plain names for the first part of an action ("crm" in "crm.status_change"), from
 * the first Activity history built on main (DECISIONS §59, §61). An area with several
 * of these offers each one whole in the "What happened" list ("Everything about
 * Check-in plans"), and the address form `?action=crm.*` from that version still works.
 */
export const FAMILY_LABELS = Object.freeze({
  auth: 'Signing in',
  mfa: 'Sign-in codes',
  user: 'Team members',
  field_help: 'Field app help',
  content: 'Website text and images',
  document: 'Website documents',
  share: 'Share kit',
  project: 'Projects',
  project_tag: 'Project tags',
  metric: 'Indicators',
  story: 'Stories',
  business: 'Business profiles',
  report: 'Field entries (To review)',
  entry: 'Starting figures',
  media: 'Photos',
  consent: 'Consent',
  checkin: 'Check-ins',
  // Kept for entries written before the redesign (map pins and check-in plans went).
  checkin_rule: 'Check-in plans (before the redesign)',
  checkin_template: 'Check-in plan templates (before the redesign)',
  checkin_plan: 'Applying check-in plan templates (before the redesign)',
  pin: 'Map pins (before the redesign)',
  crm: 'Contacts and messages',
  email: 'Unsubscribes',
  quarterly_report: 'Quarterly reports',
  board: 'University board',
  application: 'University applications',
  progress_report: 'University progress reports',
  data: 'Data → Tables and downloads',
  settings: 'Settings',
});

/**
 * The labelled actions of one family ("crm" → every "crm.…" action), in the order
 * above. An action only old rows hold keeps its label, so it stays findable.
 * @param {string} family
 * @returns {string[]}
 */
export function actionsInFamily(family) {
  return Object.keys(ACTION_LABELS).filter((a) => a.split('.')[0] === family);
}

/** A family's plain name, or null when no labelled action has that first part. */
export function familyLabel(family) {
  return Object.hasOwn(FAMILY_LABELS, family) && actionsInFamily(family).length ? FAMILY_LABELS[family] : null;
}

// ---------------------------------------------------------------------------------
// Items (audit_log.entity_type)

/**
 * Every item kind the main screens write, with the Data-screen table holding it (or
 * null when there is none). The Data screen writes the table name itself
 * (data.update on "crm_records"), so a filter for one finds both.
 */
export const ENTITY_KINDS = Object.freeze({
  user: { label: 'Staff account', table: 'users' },
  application: { label: 'University application', table: 'applications' },
  project: { label: 'Project', table: 'projects' },
  media: { label: 'Photo or file', table: 'media' },
  map_pin: { label: 'Map pin', table: 'map_pins' },
  field_report: { label: 'Field entry', table: 'field_reports' },
  story: { label: 'Story', table: 'stories' },
  crm_record: { label: 'Contact', table: 'crm_records' },
  crm_contact: { label: 'Person who wrote in', table: 'crm_contacts' },
  crm_contact_email: { label: 'Contact email', table: 'crm_contact_emails' },
  crm_contact_phone: { label: 'Contact phone', table: 'crm_contact_phones' },
  crm_note: { label: 'CRM note', table: 'crm_notes' },
  crm_export: { label: 'CRM download', table: null },
  data_export: { label: 'Data download', table: null },
  aws_costs: { label: 'Hosting costs', table: null },
  inquiry: { label: 'Inquiry', table: 'inquiries' },
  milestone: { label: 'Milestone', table: 'milestones' },
  progress_report: { label: 'Progress report', table: 'progress_reports' },
  open_problem: { label: 'Open problem', table: 'open_problems' },
  rubric_criterion: { label: 'Scoring criterion', table: 'rubric_criteria' },
  business_profile: { label: 'Business profile', table: 'business_profiles' },
  public_document: { label: 'Report or document', table: 'public_documents' },
  metric_definition: { label: 'Indicator', table: 'metric_definitions' },
  content_block: { label: 'Website text or image', table: 'content_blocks' },
  content_list: { label: 'Website list', table: 'content_lists' },
  content_list_item: { label: 'Website list item', table: 'content_list_items' },
  consent_record: { label: 'Consent record', table: 'consent_records' },
  project_tag: { label: 'Project tag', table: 'project_tags' },
  checkin_rule: { label: 'Check-in in a project’s plan', table: 'project_checkin_rules' },
  checkin_template_rule: { label: 'Check-in in a plan template', table: 'checkin_template_rules' },
  checkin: { label: 'Check-in', table: 'checkins' },
  setting: { label: 'Setting', table: 'settings' },
  // Team → Field app help (brief §2.6).
  field_help_message: { label: 'Field app help message', table: 'field_help_messages' },
  // Final polish: email out and the quarterly report.
  project_follower: { label: 'Project follower', table: 'project_followers' },
  email_suppression: { label: 'Unsubscribe', table: 'email_suppressions' },
  quarterly_report: { label: 'Quarterly report', table: 'quarterly_reports' },
  ai_request: { label: 'AI drafting request', table: 'ai_requests' },
});

// Data-screen table name → the main-screen kind stored for it ('crm_records' →
// 'crm_record'), so a filter for either spelling finds both.
const KIND_BY_TABLE = new Map(Object.entries(ENTITY_KINDS).filter(([, k]) => k.table).map(([kind, k]) => [k.table, kind]));

// First letter in capitals, the rest as it is.
const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * The main-screen kind for a stored entity type: itself when it is a kind, the kind
 * that lives in that table when it is a Data-screen table name, else null.
 */
export function kindForType(type) {
  if (Object.hasOwn(ENTITY_KINDS, type)) return type;
  return KIND_BY_TABLE.get(type) ?? null;
}

/** The Data-screen table behind a stored entity type, or null. */
export function tableForType(type) {
  if (Object.hasOwn(ENTITY_KINDS, type)) return ENTITY_KINDS[type].table;
  return TABLES_BY_NAME.has(type) ? type : null;
}

/** Every stored entity type a filter on `type` should match: the kind and its table. */
export function typesMatching(type) {
  const kind = kindForType(type);
  if (!kind) return [type];
  const table = ENTITY_KINDS[kind].table;
  return table ? [kind, table] : [kind];
}

/**
 * The plain name of a stored item kind: a main-screen kind, a Data-screen table (its
 * own singular name, "CRM record"), or "Other item".
 * @param {string|null} type
 * @returns {{label: string, known: boolean}}
 */
export function entityLabel(type) {
  if (!type) return { label: '', known: true };
  if (Object.hasOwn(ENTITY_KINDS, type)) return { label: ENTITY_KINDS[type].label, known: true };
  const table = TABLES_BY_NAME.get(type);
  if (table) return { label: capital(table.one), known: true };
  return { label: 'Other item', known: false };
}

// ---------------------------------------------------------------------------------
// Who (audit_log.actor_label, for rows with no staff account)

// The labels services/audit.js and its callers write for someone who is not a staff
// account: 'system' (jobs and scripts), 'anonymous' (a web request with nobody signed
// in), 'sign-in attempt' (services/users.js authenticate). An applicant's own actions
// are 'applicant #<id>'; a command-line script writes its own words.
const ACTOR_LABELS = Object.freeze({
  system: 'System',
  anonymous: 'Visitor (not signed in)',
  'sign-in attempt': 'Someone trying to sign in',
});

/**
 * A stored actor label in plain words: "applicant #12" → "University applicant #12";
 * a label with no rule is shown with a capital first letter.
 * @param {string|null} label audit_log.actor_label
 * @returns {string}
 */
export function actorText(label) {
  if (label == null) return '';
  if (Object.hasOwn(ACTOR_LABELS, label)) return ACTOR_LABELS[label];
  const applicant = /^applicant #(\d+)$/.exec(label);
  if (applicant) return `University applicant #${applicant[1]}`;
  return capital(String(label));
}

// ---------------------------------------------------------------------------------
// Fields in the before and after snapshots

/**
 * Settings keys as Settings names them (src/routes/admin/settings.js). Used for a
 * settings.update row's item ("Setting: Staff time zone") and its Before / After keys.
 */
const SETTING_LABELS = Object.freeze({
  show_example_data: 'Show example data on the website',
  require_publish_approval: 'Require approval before publishing',
  online_giving_link: 'Online giving link',
  staff_time_zone: 'Staff time zone',
  business_days: 'Business days',
  inquiry_response_business_days: 'Inquiry response limit, in business days',
  auto_reply_enabled: 'Send an automatic reply to each inquiry',
  notification_email: 'Team inbox',
  field_photo_max_px: 'Maximum photo size, in pixels',
  field_photo_quality: 'Photo quality',
  field_wifi_only_default: 'Send photos on Wi-Fi only',
  field_upcoming_days: 'How far ahead to show upcoming check-ins, in days',
  require_mfa_for_field: 'Require sign-in codes for field accounts',
  // Final polish (D5, D7, R14, R32, R41).
  show_example_projects: 'Show example projects on the website',
  label_example_projects: 'Mark example projects with an Example label',
  key_figures: 'The three impact numbers',
  share_kit: 'Share kit',
  news_sending_enabled: 'Send news (quarterly reports)',
  project_updates_enabled: 'Send project updates',
  ai_features_enabled: 'AI drafting',
});

/**
 * Snapshot keys the main screens write often, where splitting the name reads badly.
 * Any key not here is still readable: fieldLabel splits it into words.
 */
const FIELD_LABELS = Object.freeze({
  ...SETTING_LABELS,
  status: 'Status',
  roles: 'Roles',
  role: 'Role',
  method: 'How',
  mfaEnabled: 'Sign-in code app set up',
  recoveryCodes: 'Recovery codes',
  remaining: 'Recovery codes left',
  sessionsEnded: 'Places signed out',
  // The account-wide password ceiling's auth.lockout row (services/users.js).
  adminsEmailed: 'Admins emailed',
  emailsHeld: 'Admin emails held back (over the hourly limit; sent on a later try)',
  replyId: 'Reply',
  emailLogId: 'Email record',
  displayName: 'Name',
  phone: 'Phone',
  existingAccount: 'Already had an account',
  expiresAt: 'Link works until',
  expiredAt: 'Link expired',
  inviteId: 'Invite',
  invites: 'Invites',
  viaInvite: 'From invite',
  versionId: 'Version',
  versionNo: 'Version number',
  draftVersionId: 'Draft version',
  publishedVersionId: 'Published version',
  restoredVersionNo: 'Restored version number',
  textValue: 'Text',
  mediaId: 'Image',
  altText: 'Image description',
  decorative: 'Decorative image',
  href: 'Link',
  order: 'Order',
  tourOrder: 'Place in the tour',
  ownerId: 'Looked after by',
  recordId: 'CRM record',
  targetRecordId: 'Other CRM record',
  relationshipType: 'Type',
  recordKind: 'Person or organization',
  withContact: 'With a contact',
  export: 'Download',
  filter: 'Filter',
  rowCount: 'Rows',
  removedCheckins: 'Check-ins removed',
  checkinsAdded: 'Check-ins added',
  checkinsChanged: 'Check-ins changed',
  checkinsRemoved: 'Check-ins taken out of the plan',
  keptCheckins: 'Check-ins kept',
  removedPast: 'Past check-ins removed',
  fileIds: 'Files',
  keptFiles: 'Files kept',
  reviewStatus: 'Photo decision',
  reportId: 'Field entry',
  recordsChanged: 'Records changed',
  needsAttention: 'Needs attention',
  partial: 'Only partly saved',
  kept: 'Kept (hidden, not deleted)',
  textNotSaved: 'Public text not saved',
  version: 'Public text',
  key: 'Name in the system',
  list: 'List',
  email: 'Email',
  // The CRM screens and the Data screen list the columns that changed (by name only,
  // services/crm.js auditableChange); the view shows each column's own label.
  changed: 'Fields changed',
  approvedBy: 'Approved by',
  userId: 'Person',
  // Final polish (D9): ids and counts only.
  ownEntry: 'An entry they sent themselves (approved as an admin)',
  wasPublished: 'Was on the website',
  recipientCount: 'Recipients',
  sentCount: 'Sent',
  failedCount: 'Could not be sent',
  inputTokens: 'Tokens sent',
  outputTokens: 'Tokens received',
});

/**
 * A snapshot key in plain words. For a Data-screen row (`table` given), the column's
 * own label from src/admin/tables.js; otherwise a known name, else the key split into
 * words ("projectId" → "Project", "card_title" → "Card title").
 * @param {string} key
 * @param {{table?: string|null}} [opts]
 */
export function fieldLabel(key, { table = null } = {}) {
  const column = table ? TABLES_BY_NAME.get(table)?.columnsByName.get(key) : null;
  if (column) return column.label;
  if (Object.hasOwn(FIELD_LABELS, key)) return FIELD_LABELS[key];
  const words = String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()
    .split(/\s+/);
  if (words.length > 1 && words.at(-1) === 'id') words.pop();
  else if (words.length > 1 && words.at(-1) === 'ids') words.splice(-2, 2, `${words.at(-2)}s`);
  return capital(words.join(' ')) || String(key);
}

/**
 * Stored values of a few snapshot keys in plain words. Statuses share one list: the
 * same word means the same thing on every kind of item (db/schema.sql's CHECKs).
 * (VALUE_LABELS below; valueLabel reads it.)
 */
// The Team screen's names (brief §2.6): editors are "Website editor", viewers "View only".
const ROLE_VALUES = Object.freeze({ admin: 'Admin', editor: 'Website editor', viewer: 'View only', field: 'Field staff' });

// Snapshot key → {stored value → words}. role and roles share the Team screen's names.
const VALUE_LABELS = Object.freeze({
  // db/seed.sql's role labels, as the Team screen shows them.
  role: ROLE_VALUES,
  roles: ROLE_VALUES,
  // The spreadsheet downloads (Data → Download a spreadsheet, src/routes/admin/data.js;
  // records is the old CRM download's name, kept for its rows).
  export: { records: 'Records', contacts: 'Contacts', inquiries: 'Inquiries', entries: 'Field entries', projects: 'Projects', 'hosting-costs': 'Hosting costs' },
  method: {
    password: 'Password',
    'password+code': 'Password and sign-in code',
    'password+recovery_code': 'Password and a recovery code',
    invite: 'Sign-up link',
    'invite+code': 'Sign-up link and sign-in code',
  },
  status: {
    draft: 'Draft',
    in_review: 'Waiting for approval',
    published: 'On the website',
    withdrawn: 'Withdrawn',
    removed: 'Removed',
    pending_review: 'Waiting for review',
    needs_changes: 'Needs changes',
    approved: 'Approved',
    rejected: 'Rejected',
    pending: 'Waiting',
    new: 'New',
    contacted: 'Contacted',
    in_conversation: 'In conversation',
    partner_donor: 'Partner/Donor',
    closed: 'Closed',
    invited: 'Invited',
    active: 'Active',
    disabled: 'Disabled',
    planned: 'Planned',
    completed: 'Completed',
    paused: 'Paused',
    report_due: 'Report due',
    report_submitted: 'Report sent',
    funds_released: 'Funds released',
    cancelled: 'Cancelled',
    submitted: 'Sent',
    accepted: 'Accepted',
    changes_requested: 'Changes requested',
    under_review: 'Being reviewed',
    declined: 'Declined',
    open: 'Open for applications',
    archived: 'Archived',
  },
  reviewStatus: { pending: 'Not decided yet', approved: 'May be used on the website', rejected: 'Kept internal only' },
});

// Main-screen snapshot keys that hold a CRM record's choices: read with the Data
// screen's own words for that column (src/admin/tables.js).
const CHOICE_COLUMNS = Object.freeze({
  relationshipType: ['crm_records', 'relationship_type'],
  recordKind: ['crm_records', 'record_kind'],
});

/**
 * A stored value of a main-screen snapshot key in plain words, or null when there is
 * none (the caller then shows the value as it is). Object.hasOwn guards against keys
 * such as "constructor" reaching Object.prototype.
 * @param {string|null} key snapshot key ('status', 'roles', 'method' …)
 * @param {unknown} value
 * @returns {string|null}
 */
export function valueLabel(key, value) {
  if (Object.hasOwn(CHOICE_COLUMNS, key)) return choiceLabel(...CHOICE_COLUMNS[key], value);
  const labels = Object.hasOwn(VALUE_LABELS, key) ? VALUE_LABELS[key] : null;
  return labels && typeof value === 'string' && Object.hasOwn(labels, value) ? labels[value] : null;
}

/**
 * A Data-screen column's choice value in its own words ("in_review" → "Waiting for
 * approval"), or null when the column is not a choice or the value is not one of its
 * options (src/admin/tables.js `options`: [value, label] pairs).
 */
export function choiceLabel(table, key, value) {
  const column = table ? TABLES_BY_NAME.get(table)?.columnsByName.get(key) : null;
  if (column?.type !== 'choice') return null;
  return column.options.find(([v]) => v === value)?.[1] ?? null;
}

// ---------------------------------------------------------------------------------
// Activity history's chips (brief §2.8): Everything, Website, Projects, Inquiries, Team

/**
 * The four chips after Everything, each a fixed list of action families (the first
 * dotted part). Every family belongs to one chip or to EVERYTHING_ONLY_FAMILIES, which
 * show under Everything only (tests/api/activity.test.js keeps both lists complete).
 * @type {ReadonlyArray<Readonly<{key: string, label: string, families: readonly string[]}>>}
 */
export const ACTIVITY_GROUPS = Object.freeze(
  [
    { key: 'website', label: 'Website', families: ['content', 'document', 'share'] },
    {
      key: 'projects',
      label: 'Projects',
      families: ['project', 'project_tag', 'checkin', 'checkin_rule', 'checkin_template', 'checkin_plan', 'business', 'story', 'metric', 'pin', 'report', 'entry', 'media', 'consent'],
    },
    { key: 'inquiries', label: 'Inquiries', families: ['crm'] },
    { key: 'team', label: 'Team', families: ['user', 'mfa', 'field_help'] },
  ].map((g) => Object.freeze({ ...g, families: Object.freeze(g.families) })),
);

/** Families shown under Everything only: sign-ins, the university board, Data and Settings. */
// email (unsubscribes) and quarterly_report sit in the Inquiries area's "What happened"
// list, but the Inquiries chip stays the CRM's own actions.
export const EVERYTHING_ONLY_FAMILIES = Object.freeze(['auth', 'board', 'application', 'progress_report', 'data', 'settings', 'email', 'quarterly_report']);

/**
 * Routine sign-ins and sign-outs: most of the log, so Everything leaves them out; More
 * filters → What happened still finds them (DECISIONS "Activity history: chips").
 */
export const ROUTINE_ACTIONS = Object.freeze(['auth.login_success', 'auth.logout']);

/**
 * Actions the redesign stopped writing whose labels must stay so old rows still read in
 * words (overnight decision: "keep labels for every action that exists in historic audit
 * rows"). Every action labelled before the redesign is also kept, whether listed here
 * or not: tests/api/audit-actions-before-redesign.json is that frozen list, and the
 * label test fails if any of its names loses its label. List here the actions added
 * during the redesign and later retired, so the test knows they are retired on purpose.
 */
export const HISTORIC_ACTIONS = Object.freeze(new Set(['crm.merge']));

/**
 * Actions the final-polish foundation labelled before the lanes that write them were
 * built (FINAL_POLISH_PROMPT.md F6, D9), so every lane found its label already here.
 * tests/api/activity.test.js accepts a label in this list that nothing writes yet.
 * Empty since integration: every lane is merged and each name is written
 * (document.reorder by web/docs' Move up / Move down, the last one).
 */
export const PLANNED_ACTIONS = Object.freeze(new Set());

// Family → its chip, for groupOfAction's one lookup.
const GROUP_BY_FAMILY = new Map(ACTIVITY_GROUPS.flatMap((g) => g.families.map((f) => [f, g])));

/**
 * The chip an action belongs to, or null (Everything only). Also decides which entries
 * are website changes for Undo (services/activity.js undoStateFor) and the 'website'
 * scope.
 * @param {string} action
 */
export function groupOfAction(action) {
  return GROUP_BY_FAMILY.get(String(action ?? '').split('.')[0]) ?? null;
}

/** A chip by key, or null. */
export function groupByKey(key) {
  return ACTIVITY_GROUPS.find((g) => g.key === key) ?? null;
}

/** The labelled actions of a chip (historic ones included), for an index-friendly whereIn. */
export function actionsInGroup(key) {
  const group = groupByKey(key);
  if (!group) return [];
  return Object.keys(ACTION_LABELS).filter((a) => group.families.includes(a.split('.')[0]));
}
