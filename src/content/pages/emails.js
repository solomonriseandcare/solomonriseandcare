// CMS registry declarations: the subject and message of every email template (§13),
// edited in Inquiries → Automatic emails (brief 2.5). Every email also ends with the
// team signature (settings email_signature, services/email.js signatureFor).
// Shape: see src/content/registry.js and docs/CONVENTIONS.md.
//
// Each template is declared once below and turned into two blocks:
//   emails.<template>.subject   one line
//   emails.<template>.body      plain text; a blank line starts a new paragraph
// plus one shared footer. Bodies are plain `text` rather than formatted text on
// purpose: every email is sent as plain text with a simple HTML copy (§13), so what
// the owner types is exactly what arrives, and there is no formatting that the plain
// text copy would silently drop.
//
// Default copy is neutral (§2.1): it states only that SRCA received something or that
// a link exists, never response times, people or commitments SRCA has not approved.
// Messages carry as little personal data as possible (§15 "minimal data in emails"):
// staff notifications point to the admin instead of repeating what a visitor wrote.
//
// Tokens such as {name} are filled when the email is sent. `tokens` lists, per
// template, what each token means in plain words, so the Emails screen can show them
// as chips (§8.6). A token marked `url` becomes a clickable link in the HTML copy;
// only those (and addresses typed into the template itself) are ever linked, so text
// a visitor typed, such as their name, can never turn into a link we send for them.
//
// Who reads it: src/content/registry.js (collects `blocks` from every page file; the
// boot-time sync creates any block the database lacks, with these defaults as version
// 1); services/email.js (templates, categories, the digest and unsubscribe line keys);
// services/email-wording.js (the Automatic emails screen); services/notify.js and
// project-follow.js (the line keys of the weekly summary and the project updates);
// services/crm.js (the reply starting texts); services/board.js (decision words).
// The defaults here are what an email says until someone saves new words, and what it
// falls back to if the CMS cannot be read (services/email.js liveTexts).
//
// The categories below decide the line after the footer, the List-Unsubscribe headers
// and whether the suppression list applies (news, project_updates, automatic only).
// Changing a template's category changes who can stop it, so it is a decision, not a
// wording change.

/**
 * @typedef {object} EmailToken
 * @property {string} label        plain-language meaning, shown to editors as a chip
 * @property {boolean} [url]       the value is a web address made by the app; link it
 * @property {boolean} [multiline] the value may span several lines (e.g. a list)
 */

/**
 * @typedef {object} EmailTemplate
 * @property {string} key          used by sendEmail({ templateKey })
 * @property {EmailCategory} category which unsubscribe line and headers it gets (below)
 * @property {string} label        plain name on the Emails screen
 * @property {string} sentTo       who receives it, in plain words
 * @property {Record<string, EmailToken>} tokens
 * @property {string} subject      default subject line
 * @property {string} body         default message
 */

// Email categories (final polish, design D5). Every template has one; it decides the
// line after the footer and whether the email carries List-Unsubscribe headers:
//   news             the quarterly report: one-click unsubscribe link and headers
//   project_updates  updates on a project the person asked to follow: the same, and the
//                    link can stop that project or everything
//   automatic        public automatic emails (thank-you replies, university receipts):
//                    the same
//   service          emails about the person's own University board application: sent
//                    even after "stop all"; the line says to reply to stop them
//   staff            staff alerts: a link that turns off that one alert, and Settings
//   personal         a typed reply from staff: "Stop automatic emails from SRCA", never
//                    blocking a person's reply
//   account          invites and security alerts: no unsubscribe; the line says why
// The link and the headers are built in code (src/services/email.js); the CMS blocks
// (UNSUBSCRIBE_LINES below) hold only the words around the link.
/** @typedef {'news'|'project_updates'|'automatic'|'service'|'staff'|'personal'|'account'} EmailCategory */
export const EMAIL_CATEGORIES = Object.freeze(['news', 'project_updates', 'automatic', 'service', 'staff', 'personal', 'account']);
/** Categories whose emails carry a one-click unsubscribe link and List-Unsubscribe headers. */
export const ONE_CLICK_CATEGORIES = Object.freeze(['news', 'project_updates', 'automatic']);

// The usual {link} token: a web address the app builds (an invite, a portal page, the
// staff site), linked in the HTML copy.
const LINK = { label: 'the link', url: true };

/** @type {EmailTemplate[]} Every §13 template, in the order the Emails screen lists them. */
export const templates = [
  {
    key: 'inquiry_auto_reply',
    category: 'automatic',
    label: 'Thank-you reply to a form',
    sentTo: 'the person who sent a form on the website',
    tokens: { name: { label: 'their name' } },
    subject: 'Thank you for contacting SRCA',
    body: [
      'Hello {name},',
      'Thank you for getting in touch with Solomon Rise & Care Association (SRCA). We have received your message, and a member of our team will reply by email.',
      'You do not need to do anything else for now.',
    ].join('\n\n'),
  },
  {
    key: 'inquiry_notification',
    category: 'staff',
    label: 'New inquiry for staff',
    sentTo: 'the team inbox and staff who get new-inquiry emails',
    tokens: { inquiry_type: { label: 'kind of inquiry' }, link: LINK },
    subject: 'New inquiry: {inquiry_type}',
    body: [
      'Hello,',
      'A new inquiry ({inquiry_type}) has arrived from the website.',
      'Open it in the staff site to read it and reply:\n{link}',
      'For privacy, the message itself is not copied into this email.',
    ].join('\n\n'),
  },
  {
    // Sent on Mondays at 08:00 (services/notify.js sendWeeklySummary, §12). {summary} is
    // assembled by the app because it repeats per item (inquiry numbers, project names,
    // dates), but its wording is the owner's: see DIGEST_LINES below. The counts are
    // separate tokens so the subject can mention them.
    key: 'overdue_digest',
    category: 'staff',
    label: 'Weekly summary (to staff)',
    sentTo: 'staff who get the weekly summary, on Mondays, when something is waiting',
    tokens: {
      name: { label: 'their name' },
      summary: { label: 'the list of overdue items', multiline: true },
      inquiry_count: { label: 'how many inquiries are waiting for a reply' },
      checkin_count: { label: 'how many check-ins are overdue' },
      link: LINK,
    },
    subject: 'SRCA: items waiting for you',
    body: ['Hello {name},', 'These items are waiting for you:', '{summary}', 'Open the staff site to follow up:\n{link}'].join(
      '\n\n',
    ),
  },
  {
    // §9.4 "Reply by email: pick a template, edit the text, send via SES". Not one of
    // §13's nine, but the same kind of thing: the wrapper (greeting, sign-off, subject)
    // is editable here like every other email, while {message} is what staff write in
    // the CRM, starting from the starting texts declared below (crm.replyStarters reads
    // them). No link token: a reply is a personal
    // message, and the person answers it from their own mail program.
    key: 'crm_reply',
    category: 'personal',
    label: 'Reply from staff',
    sentTo: 'someone who contacted SRCA, when staff reply from Inquiries',
    tokens: {
      name: { label: 'their name' },
      message: { label: 'the reply staff write in Inquiries', multiline: true },
      sender: { label: 'the staff member replying (the signature already names them)' },
    },
    subject: 'Your message to Solomon Rise & Care Association (SRCA)',
    // The sign-off is the team signature now, signed with the sender's name.
    body: ['Hello {name},', '{message}'].join('\n\n'),
  },
  {
    key: 'staff_invite',
    category: 'account',
    label: 'Team invite',
    sentTo: 'a new team member',
    tokens: {
      inviter: { label: 'who sent the invite' },
      roles: { label: 'what they will be able to do' },
      link: LINK,
      expires: { label: 'when the link stops working' },
    },
    subject: "You're invited to the SRCA staff site",
    body: [
      'Hello,',
      '{inviter} has invited you to the Solomon Rise & Care Association (SRCA) staff site as: {roles}.',
      'To accept, open this link, choose your name and password, and set up a sign-in code app on your phone:\n{link}',
      "The link works until {expires}. If you weren't expecting this invitation, you can ignore this email.",
    ].join('\n\n'),
  },
  // University board emails. The receipts (applicant_confirmation,
  // submission_confirmation) are `automatic`, so "stop automatic emails" stops them; the
  // emails about an application already under way (decision, milestone due, report
  // reviewed, new portal link) are `service` and are always sent (design D5).
  {
    key: 'applicant_confirmation',
    category: 'automatic',
    label: 'University application received',
    sentTo: 'the lead contact of a university team that applied',
    tokens: { name: { label: 'their name' }, problem: { label: 'the open problem they applied for' }, link: LINK },
    subject: 'We received your application: {problem}',
    body: [
      'Hello {name},',
      'Thank you for applying to work on "{problem}" with Solomon Rise & Care Association (SRCA). We have received your application.',
      'You can check its progress on your private page:\n{link}',
      'Each email we send you has a new link, and the links in our earlier emails stop working. Keep this link private: anyone who has it can see your application.',
    ].join('\n\n'),
  },
  {
    key: 'submission_confirmation',
    category: 'automatic',
    label: 'University submission received',
    sentTo: 'the lead contact of a university team that submitted finished work on a problem with no funding',
    tokens: { name: { label: 'their name' }, problem: { label: 'the open problem they worked on' }, link: LINK },
    subject: 'We received your project: {problem}',
    body: [
      'Hello {name},',
      'Thank you for sending your team’s work on "{problem}" to Solomon Rise & Care Association (SRCA). We have received it.',
      'You can check its progress on your private page:\n{link}',
      'Each email we send you has a new link, and the links in our earlier emails stop working. Keep this link private: anyone who has it can see your submission.',
    ].join('\n\n'),
  },
  {
    key: 'applicant_decision',
    category: 'service',
    label: 'Decision on a university application',
    sentTo: 'the lead contact of a university team',
    tokens: {
      name: { label: 'their name' },
      problem: { label: 'the open problem they applied for' },
      decision: { label: 'the decision' },
      link: LINK,
    },
    subject: 'A decision on your application: {problem}',
    body: [
      'Hello {name},',
      'There is a decision on your application for "{problem}": {decision}.',
      'Read the details on your private page:\n{link}',
      'Each email we send you has a new link, and the links in our earlier emails stop working. Keep this link private: anyone who has it can see your application.',
    ].join('\n\n'),
  },
  {
    key: 'milestone_report_due',
    category: 'service',
    label: 'Progress report due',
    sentTo: 'the lead contact of a funded university team',
    tokens: {
      name: { label: 'their name' },
      milestone: { label: 'the milestone' },
      due_date: { label: 'the due date' },
      link: LINK,
    },
    subject: 'Progress report due: {milestone}',
    body: [
      'Hello {name},',
      'A progress report for the milestone "{milestone}" is due on {due_date}.',
      'Send it from your private page:\n{link}',
      'Each email we send you has a new link, and the links in our earlier emails stop working. Keep this link private: anyone who has it can see your application.',
    ].join('\n\n'),
  },
  {
    key: 'progress_report_reviewed',
    category: 'service',
    label: 'Progress report reviewed',
    sentTo: 'the lead contact of a funded university team',
    tokens: {
      name: { label: 'their name' },
      milestone: { label: 'the milestone' },
      result: { label: 'the outcome of the review' },
      link: LINK,
    },
    subject: 'Your progress report was reviewed: {milestone}',
    body: [
      'Hello {name},',
      'Your progress report for "{milestone}" has been reviewed: {result}.',
      "See the reviewer's comments on your private page:\n{link}",
      'Each email we send you has a new link, and the links in our earlier emails stop working. Keep this link private: anyone who has it can see your application.',
    ].join('\n\n'),
  },
  {
    key: 'portal_link',
    category: 'service',
    label: 'New link to an application page',
    sentTo: 'a university applicant who asked for a new link',
    tokens: { name: { label: 'their name' }, link: LINK },
    subject: 'Your new link to your SRCA application',
    body: [
      'Hello {name},',
      'Here is a new link to your private application page:\n{link}',
      "Keep this link private: anyone who has it can see your application. If you didn't ask for a new link, you can ignore this email.",
    ].join('\n\n'),
  },
  // Admin and field app redesign (2026-12). Staff alerts point to the staff site and
  // never copy what someone wrote (§15 minimal data); the field worker's name is staff
  // information. Sent through services/notify.js (staffRecipients), except
  // field_help_reply, which staff send from Team → Field app help with their name as
  // the signature's signer.
  {
    key: 'field_help_notification',
    category: 'staff',
    label: 'Field app help message (to staff)',
    sentTo: 'the team inbox and staff who get field app help emails',
    tokens: { name: { label: 'the field worker' }, link: LINK },
    subject: 'Field app help: a message from {name}',
    body: [
      'Hello,',
      '{name} sent a message from Contact us in Rise OnTheGo.',
      'Read it and reply in the staff site:\n{link}',
      'For privacy, the message itself is not copied into this email.',
    ].join('\n\n'),
  },
  {
    key: 'field_help_reply',
    category: 'personal',
    label: 'Reply to a field app help message',
    sentTo: 'a field worker who used Contact us in Rise OnTheGo, when staff reply',
    tokens: {
      name: { label: 'their name' },
      message: { label: 'the reply staff write', multiline: true },
    },
    subject: 'Your message to SRCA',
    body: ['Hello {name},', '{message}'].join('\n\n'),
  },
  {
    key: 'entries_to_review',
    category: 'staff',
    label: 'Field entries to review (to staff)',
    sentTo: 'staff who get entries-to-review emails, at most one every 15 minutes',
    tokens: { count: { label: 'how many new entries are waiting' }, link: LINK },
    subject: 'Field entries to review: {count}',
    body: [
      'Hello,',
      'New field entries are waiting for review: {count}.',
      'Open To review in the staff site:\n{link}',
    ].join('\n\n'),
  },
  {
    key: 'application_notification',
    category: 'staff',
    label: 'New university application (to staff)',
    sentTo: 'the team inbox and staff who get university board emails',
    tokens: {
      problem: { label: 'the open problem' },
      kind_label: { label: 'application or finished work' },
      link: LINK,
    },
    subject: 'New university {kind_label}: {problem}',
    body: [
      'Hello,',
      'A university team sent a new {kind_label} for “{problem}”.',
      'Read and score it in the staff site:\n{link}',
      "For privacy, the team's details are not copied into this email.",
    ].join('\n\n'),
  },
  // Verification item 7: an account reached the account-wide ceiling on wrong passwords
  // (services/users.js alertPasswordCeiling). Sent to every active admin, at most once
  // per account per day, or again after the account signs in and is guessed at again.
  {
    key: 'sign_in_alert',
    category: 'account',
    label: 'Many wrong passwords for one account (to admins)',
    sentTo: 'every active admin, at most once a day for each account (again if it signs in and the guessing starts over)',
    tokens: {
      name: { label: 'the account’s name' },
      count: { label: 'how many wrong passwords' },
      hours: { label: 'over how many hours' },
      link: LINK,
    },
    subject: 'Sign-in alert: many wrong passwords for {name}',
    body: [
      'Hello,',
      'At least {count} wrong passwords were tried for {name}’s account in the last {hours} hours.',
      'Until {name} signs in again, their password only works from places they have signed in from before. If they cannot sign in, send them a new invite from Team, which also sets a new password:\n{link}',
      'Activity shows when the tries happened.',
    ].join('\n\n'),
  },
  // Final polish R27: security alerts on a lockout (too many wrong passwords or sign-in
  // codes) and on a wrong sign-in code after the right password, to the account's owner
  // and to every admin. Category account: never suppressed, at most 3 an hour per
  // account (src/services/emailCaps.js). {reason} is filled with the template's own
  // word_password / word_code block (SECURITY_REASON_WORDS below).
  {
    key: 'lockout_alert',
    category: 'account',
    label: 'Your account is locked (security alert to the person)',
    sentTo: 'a staff member whose account was locked after too many wrong passwords or sign-in codes',
    tokens: {
      name: { label: 'their name' },
      reason: { label: 'what was wrong: wrong passwords or wrong sign-in codes' },
      until: { label: 'when the account unlocks by itself' },
      link: LINK,
    },
    subject: 'Security alert: your SRCA staff account is locked for now',
    body: [
      'Hello {name},',
      'Your SRCA staff account was locked after too many {reason}. It unlocks by itself at {until}, or an admin can unlock it sooner.',
      'If this was you, wait until then and sign in again:\n{link}',
      'If it wasn’t you, someone may be trying to get into your account. Tell an admin straight away, and change your password in Settings → Your account once you are signed in.',
    ].join('\n\n'),
  },
  {
    key: 'lockout_alert_admin',
    category: 'account',
    label: 'An account is locked (security alert to admins)',
    sentTo: 'every active admin, when a staff account is locked after too many wrong passwords or sign-in codes',
    tokens: {
      name: { label: 'the account’s name' },
      reason: { label: 'what was wrong: wrong passwords or wrong sign-in codes' },
      until: { label: 'when the account unlocks by itself' },
      link: LINK,
    },
    subject: 'Security alert: {name}’s account is locked',
    body: [
      'Hello,',
      '{name}’s SRCA staff account was locked after too many {reason}. It unlocks by itself at {until}.',
      'If {name} was the one trying, you can unlock it now from Team:\n{link}',
      'If not, someone may be trying to get into the account. Activity shows when the tries happened.',
    ].join('\n\n'),
  },
  {
    key: 'wrong_code_alert',
    category: 'account',
    label: 'A wrong sign-in code after the right password (security alert to the person)',
    sentTo: 'a staff member, when someone typed their password correctly and then a wrong sign-in code',
    tokens: {
      name: { label: 'their name' },
      when: { label: 'when it happened' },
      link: LINK,
    },
    subject: 'Security alert: a wrong sign-in code for your SRCA account',
    body: [
      'Hello {name},',
      'Someone typed the right password for your SRCA staff account, then a wrong sign-in code ({when}).',
      'If this was you, there is nothing to do.',
      'If it wasn’t you, someone knows your password. Change it now and tell an admin:\n{link}',
    ].join('\n\n'),
  },
  {
    key: 'wrong_code_alert_admin',
    category: 'account',
    label: 'A wrong sign-in code after the right password (security alert to admins)',
    sentTo: 'every active admin, when someone typed a staff member’s password correctly and then a wrong sign-in code',
    tokens: {
      name: { label: 'the account’s name' },
      when: { label: 'when it happened' },
      link: LINK,
    },
    subject: 'Security alert: a wrong sign-in code for {name}',
    body: [
      'Hello,',
      'Someone typed the right password for {name}’s SRCA staff account, then a wrong sign-in code ({when}).',
      'If {name} doesn’t know about it, someone else may know their password. Ask them to change it. Activity shows when the tries happened:\n{link}',
    ].join('\n\n'),
  },
  // Final polish R12: one email per follower per project per run, listing the entries
  // approved since the last one, through the public-safe projection (never a note, GPS
  // or a private figure). {updates} is built line by line from PROJECT_UPDATE_LINES
  // below; the first email a follower gets for a project starts with its first_note.
  // The unsubscribe line (stop this project or everything) follows the footer, as on
  // every email.
  {
    key: 'project_update',
    category: 'project_updates',
    label: 'Updates on a project (to people who asked for them)',
    sentTo: 'people who ticked “Email me updates on” a project on a form, at most once a day for each project',
    tokens: {
      name: { label: 'their name' },
      project: { label: 'the project' },
      updates: { label: 'the list of new updates', multiline: true },
      project_link: { label: 'the project’s page', url: true },
    },
    subject: 'News from {project}',
    body: [
      'Hello {name},',
      'There is news from {project}, the project you asked to hear about. Our team recorded:',
      '{updates}',
      'See the photos and more on the project’s page:\n{project_link}',
    ].join('\n\n'),
  },
  // Final polish R14: the quarterly report an admin writes (or drafts with AI) in
  // Inquiries → Quarterly reports, sent to people who asked for news. {subject} and
  // {report} are that report's own words, edited on its page; this template holds only
  // what goes around them.
  {
    key: 'quarterly_report',
    category: 'news',
    label: 'Quarterly report (news)',
    sentTo: 'people who asked for occasional news from SRCA, when an admin sends a quarterly report',
    tokens: {
      name: { label: 'their name' },
      subject: { label: 'the report’s subject line, written on the report' },
      report: { label: 'the report itself: introduction, sections and closing', multiline: true },
      website_link: { label: 'SRCA’s website', url: true },
    },
    subject: '{subject}',
    body: ['Hello {name},', '{report}', 'See more of our work on our website:\n{website_link}'].join('\n\n'),
  },
];

/** key → template */
export const TEMPLATES_BY_KEY = new Map(templates.map((t) => [t.key, t]));

// Length limits the editor enforces (maxlength on the boxes, and saveWording on the
// server). A subject is further cut to 200 characters when sent (services/email.js).
const SUBJECT_MAX = 150;
const BODY_MAX = 4000;
const LINE_MAX = 150;

// The overdue digest's {summary} (§12) is built line by line from data, yet every word
// around the data is still the owner's to change (§8.1 "templates never hard-code
// visible text", §13 "all editable"). Each phrase repeats once per item, so it is its
// own block rather than part of the message; they share the digest's section so "All
// text & images" shows them beside its subject and message. A one (a one-day reply
// limit, one project, one check-in) gets its own wording, the `_one` keys as on Home,
// because "1 business days" reads as a mistake and English plurals can't be left to a
// token. services/email.js reads them through DIGEST_LINES.
const DIGEST = 'overdue_digest';
/** A long backlog would bury the oldest items in a wall of lines; the staff site has the full list. */
export const DIGEST_MAX_LINES = 20;
const DIGEST_LINE_DECLS = [
  {
    name: 'sharedInboxGreeting',
    key: 'shared_inbox_greeting',
    label: 'Name in the greeting when the summary goes to a shared inbox',
    default: 'team',
    maxLength: 40,
    help: 'The team inbox may be a shared mailbox with no person\'s name, so the message greets it with this word instead of {name} ("Hello team,").',
  },
  {
    name: 'inquiriesHeading',
    key: 'inquiries_heading',
    label: 'Heading above the inquiries waiting for a reply',
    default: 'Inquiries with no reply after {days} working days: {count}',
    help: '{days} is the reply limit set in Settings → Organization; {count} is how many inquiries are listed.',
  },
  {
    name: 'inquiriesHeadingOne',
    key: 'inquiries_heading_one',
    label: 'Heading above the inquiries waiting for a reply, when the reply limit is one business day',
    default: 'Inquiries with no reply after 1 working day: {count}',
    help: '{count} is how many inquiries are listed.',
  },
  {
    name: 'inquiryLine',
    key: 'inquiry_line',
    label: 'Line for each inquiry waiting for a reply',
    default: '- Inquiry #{inquiry_number} ({inquiry_kind}): received {received_on}; a reply was due by {reply_due}',
    help: 'For privacy the summary never names the person who wrote in: only the inquiry\'s number, its kind and its dates.',
  },
  {
    name: 'exampleInquiryKind',
    key: 'example_inquiry_kind',
    label: 'Kind of inquiry, when the inquiry is sample data',
    default: '{inquiry_kind}, example',
    help: 'Sample inquiries are listed while sample data is shown on the website, marked like this.',
  },
  {
    name: 'checkinsHeading',
    key: 'checkins_heading',
    label: 'Heading above the overdue check-ins',
    default: 'Overdue check-ins: {count}, in {projects} projects',
    help: '{count} is how many check-ins are overdue; {projects} is how many projects they belong to.',
  },
  {
    name: 'checkinsHeadingOne',
    key: 'checkins_heading_one',
    label: 'Heading above the overdue check-ins, when they are all in one project',
    default: 'Overdue check-ins: {count}, in 1 project',
    help: '{count} is how many check-ins are overdue.',
  },
  {
    name: 'checkinLine',
    key: 'checkin_line',
    label: 'Line for each project with overdue check-ins',
    default: '- {project}: {count} overdue, the oldest due {date}',
    help: '{count} is how many of the project\'s check-ins are overdue; {date} is when the oldest one was due.',
  },
  {
    name: 'checkinLineOne',
    key: 'checkin_line_one',
    label: 'Line for a project with one overdue check-in',
    default: '- {project}: 1 overdue, due {date}',
    help: '{date} is when the check-in was due.',
  },
  {
    name: 'exampleProject',
    key: 'example_project',
    label: 'Project name, when the project is sample data',
    default: '{project} (example)',
    help: 'Sample projects are listed while sample data is shown on the website, marked like this.',
  },
  {
    name: 'inquiriesWaitingLine',
    key: 'inquiries_waiting_line',
    label: 'Line counting the inquiries waiting for a reply',
    default: 'Inquiries waiting for a reply: {count}',
    help: '{count} is how many inquiries nobody has answered yet (the late ones are listed below it).',
  },
  {
    name: 'entriesLine',
    key: 'entries_line',
    label: 'Line counting the field entries waiting for review',
    default: 'Field entries waiting for review: {count}',
    help: '{count} is how many field entries are waiting in To review.',
  },
  {
    name: 'fieldHelpLine',
    key: 'field_help_line',
    label: 'Line counting the field app help messages not answered yet',
    default: 'Field app help messages not answered yet: {count}',
    help: '{count} is how many field app help messages are still new.',
  },
  {
    name: 'applicationsLine',
    key: 'applications_line',
    label: 'Line counting the university applications waiting for a decision',
    default: 'University applications waiting for a decision: {count}',
    help: '{count} is how many applications are new on the University board.',
  },
  {
    name: 'moreLine',
    key: 'more_line',
    label: 'Last line of a list too long to show in full',
    default: '- …and {count} more in the staff site.',
    help: `A list stops after ${DIGEST_MAX_LINES} lines; {count} is how many more there are.`,
  },
];

/** @type {Readonly<Record<string, string>>} the digest's line phrases: name → CMS key */
export const DIGEST_LINES = Object.freeze(Object.fromEntries(DIGEST_LINE_DECLS.map((d) => [d.name, `emails.${DIGEST}.${d.key}`])));

// The starting texts staff pick from when they reply from the CRM (§9.4 "pick a
// template, edit the text"). They are the owner's words like every other email
// (§13 "all editable"), so SRCA's giving options are written once, here, instead of in
// every reply. Neutral on purpose (§2.1): they promise nothing SRCA has not decided,
// and [square brackets] mark what the person replying must write themselves (the CRM
// refuses to send a reply that still holds one). Declared here, the one place the
// words live; services/crm.js builds its REPLY_STARTERS (plus "blank") from this list.
const REPLY = 'crm_reply';
/** @type {ReadonlyArray<{key: string, label: string, body: string}>} */
export const REPLY_STARTER_TEXTS = Object.freeze([
  {
    key: 'thank_you',
    label: 'Thank you, and an answer',
    body: 'Thank you for getting in touch with Solomon Rise & Care Association (SRCA), and for your interest in our work.\n\n[Write your answer here.]',
  },
  {
    key: 'giving_options',
    label: 'Ways to give',
    body: 'Thank you for wanting to support Solomon Rise & Care Association (SRCA). We don’t take payments on our website, so here are the ways you can give:\n\n[Describe the giving options here.]\n\nPlease reply to this email with any questions.',
  },
  {
    key: 'arrange_call',
    label: 'Arrange a call',
    body: 'Thank you for your message. Could we arrange a short call to talk about it? Please reply with a few days and times that suit you, and your time zone.',
  },
]);
/** The CMS key holding one starting text's words. */
export const replyStarterKey = (key) => `emails.${REPLY}.starter_${key}`;

// The words that fill {decision} and {result} in the university board's emails (§9.10,
// §13), and {reason} in the security alerts (final polish R27). They are chosen by what
// staff decided (or what happened), so they can't live in the message itself, yet they
// are still the owner's words (§13 "all editable"): each is its own block in its
// template's section. services/board.js reads the board's words by key.
const OUTCOME_MAX = 60;
const OUTCOME_WORD_DECLS = [
  {
    template: 'applicant_decision',
    token: 'decision',
    key: 'word_approved',
    label: 'Word for {decision} when the application is approved',
    default: 'approved',
  },
  {
    template: 'applicant_decision',
    token: 'decision',
    key: 'word_declined',
    label: 'Word for {decision} when the application is declined',
    default: 'not approved this time',
  },
  {
    template: 'progress_report_reviewed',
    token: 'result',
    key: 'word_accepted',
    label: 'Word for {result} when the report is accepted',
    default: 'accepted',
  },
  {
    template: 'progress_report_reviewed',
    token: 'result',
    key: 'word_changes',
    label: 'Word for {result} when changes are requested',
    default: 'changes requested',
  },
  // Final polish R27: what locked the account, in the security alerts' {reason}.
  ...['lockout_alert', 'lockout_alert_admin'].flatMap((template) => [
    {
      template,
      token: 'reason',
      key: 'word_password',
      label: 'Words for {reason} when wrong passwords locked the account',
      default: 'wrong passwords',
    },
    {
      template,
      token: 'reason',
      key: 'word_code',
      label: 'Words for {reason} when wrong sign-in codes locked the account',
      default: 'wrong sign-in codes',
    },
  ]),
];

// Final polish R12: the lines of a project update's {updates}, one block each so every
// word stays the owner's (as the weekly summary's lines). The email lane fills them for
// each approved entry the public site shows; {kind} is the project page's own name for
// the kind of update (project.updates.type.<kind>, src/content/pages/project.js).
const PROJECT_UPDATE = 'project_update';
const PROJECT_UPDATE_LINE_DECLS = [
  {
    name: 'firstNote',
    key: 'first_note',
    label: 'Line above the updates in the first email a person gets for a project',
    default: 'You asked for updates on {project}. Not you? Stop with one click.',
    help: '{project} is the project. The link to stop these emails is at the bottom of every update.',
  },
  {
    name: 'updateLine',
    key: 'update_line',
    label: 'Line for each new update',
    default: '{date}: {kind}',
    help: '{date} is the day of the update and {kind} what kind of update it is, named as on the project’s page (for example “Site visit”).',
  },
  {
    name: 'figureLine',
    key: 'figure_line',
    label: 'Line for each figure in an update',
    default: '- {label}: {value}',
    help: '{label} is what was counted and {value} the figure, as the project’s page shows them. Only figures shown on the website are listed.',
  },
  {
    name: 'removedFigureLine',
    key: 'removed_figure_line',
    label: 'Line for each figure an update took off (removed or lost)',
    default: '- {label}: {value} removed',
    help: '{label} is what was counted and {value} how many were removed or lost (written without a minus sign), as the project’s page shows them.',
  },
  {
    name: 'photosLine',
    key: 'photos_line',
    label: 'Line counting the photos of an update',
    default: '- {count} new photos on the project’s page',
    help: '{count} is how many photos of this update the website shows.',
  },
  {
    name: 'photosLineOne',
    key: 'photos_line_one',
    label: 'Line for an update with one photo',
    default: '- 1 new photo on the project’s page',
    help: 'Used instead of the line above when there is one photo.',
  },
  {
    name: 'moreLine',
    key: 'more_line',
    label: 'Line after the updates when there are too many to list',
    default: 'And more updates on the project’s page.',
    help: 'An email lists at most 50 updates (the newest). When there are more, this line follows them, above the link to the project’s page.',
  },
];
/** @type {Readonly<Record<string, string>>} a project update's line phrases: name → CMS key */
export const PROJECT_UPDATE_LINES = Object.freeze(
  Object.fromEntries(PROJECT_UPDATE_LINE_DECLS.map((d) => [d.name, `emails.${PROJECT_UPDATE}.${d.key}`])),
);

// Final polish R14: a test send of a quarterly report goes to the admin first, its
// subject marked so it can't be mistaken for the real one.
/** The CMS key of the mark in front of a quarterly report's test subject. */
export const QUARTERLY_TEST_PREFIX_KEY = 'emails.quarterly_report.test_prefix';

// Final polish D5: the line after the footer of every email, by category. Only the
// words are here: src/services/email.js builds the link (an opaque token) and the
// List-Unsubscribe headers, and adds the link itself whenever an edited line has lost
// {unsubscribe_link}, so no change of wording can remove a way to stop the emails.
// Lines with no {unsubscribe_link} (service, account, the team inbox) get no link.
const COMMON_SECTION = 'Every email';
const STOP_LINK = '{unsubscribe_link} is the link to stop these emails. If it is taken out, the website adds it at the end, so it is never lost.';
const UNSUBSCRIBE_LINE_DECLS = [
  {
    name: 'automatic',
    key: 'unsubscribe',
    label: 'Last line of automatic emails to the public (thank-you replies, university receipts)',
    default: 'Don’t want emails like this one? Stop them here: {unsubscribe_link}',
    help: STOP_LINK,
  },
  {
    name: 'news',
    key: 'unsubscribe_news',
    label: 'Last line of news emails (the quarterly report)',
    default: 'You get news from SRCA because you asked for it. To stop it, use this link: {unsubscribe_link}',
    help: STOP_LINK,
  },
  {
    name: 'project_updates',
    key: 'unsubscribe_project_updates',
    label: 'Last line of updates on a project',
    default: 'To stop updates on {project}, or every email like this from SRCA, use this link: {unsubscribe_link}',
    help: `{project} is the project. ${STOP_LINK}`,
  },
  {
    name: 'service',
    key: 'unsubscribe_service',
    label: 'Last line of emails about a University board application',
    // Design D5, word for word: "stop all" never silently stops a team's decision or
    // milestone emails.
    default: 'This email is about your application to SRCA’s University board, so it is sent even if you stopped other emails. To stop it, reply to this email.',
    help: 'These emails are about a team’s own application, so they are still sent after someone stops other emails from SRCA. There is no link to stop them.',
  },
  {
    name: 'staff',
    key: 'unsubscribe_staff',
    label: 'Last line of alerts to a staff member (new inquiries, entries to review, the weekly summary)',
    default: 'Turn off this kind of alert: {unsubscribe_link}\nChoose which emails you get in Settings → Notifications: {settings_link}',
    help: `{unsubscribe_link} turns off this one kind of alert for this person. {settings_link} opens their Settings → Notifications. ${STOP_LINK}`,
  },
  {
    name: 'team_inbox',
    key: 'unsubscribe_team_inbox',
    label: 'Last line of alerts to the team inbox',
    default: 'This alert went to SRCA’s team inbox. To change which alerts it gets, sign in and go to Settings → Organization: {settings_link}',
    help: '{settings_link} opens Settings → Organization (staff must sign in). A shared mailbox has no link to stop alerts, because anyone who opens it could use one.',
  },
  {
    name: 'personal',
    key: 'unsubscribe_personal',
    label: 'Last line of replies written by staff',
    default: 'Stop automatic emails from SRCA: {unsubscribe_link}',
    help: `The link stops automatic emails only: staff can still reply to this person. ${STOP_LINK}`,
  },
  {
    name: 'account',
    key: 'unsubscribe_account',
    label: 'Last line of staff invites and security alerts',
    default: 'This is a security email for SRCA staff and can’t be turned off.',
    help: 'Invites and security alerts protect staff accounts, so they can’t be stopped and have no link.',
  },
];
/**
 * The CMS key of the line after the footer, by category (plus `team_inbox`, a staff
 * alert sent to the shared notification address).
 * @type {Readonly<Record<EmailCategory|'team_inbox', string>>}
 */
export const UNSUBSCRIBE_LINES = Object.freeze(Object.fromEntries(UNSUBSCRIBE_LINE_DECLS.map((d) => [d.name, `emails.common.${d.key}`])));

/** "You can use: {name} (their name), {link} (the link)." for the editor's help line. */
function tokenHelp(tokens) {
  // Built from the template's own token list, so the help can never name a token the
  // email does not fill.
  const parts = Object.entries(tokens).map(([name, t]) => `{${name}} (${t.label})`);
  return `You can use: ${parts.join(', ')}.`;
}

// Every CMS block this page declares, in the order "All text & images" lists them:
// each template's subject and message, the reply starting texts, the summary's lines,
// the decision and reason words, the project update lines, the test prefix, the footer
// and the lines after it. All are plain `text` (no formatting), all required.
export const blocks = [
  ...templates.flatMap((t) => [
    {
      key: `emails.${t.key}.subject`,
      page: 'Emails',
      section: t.label,
      label: 'Subject line',
      type: 'text',
      default: t.subject,
      maxLength: SUBJECT_MAX,
      required: true,
      help: `Sent to ${t.sentTo}. ${tokenHelp(t.tokens)}`,
    },
    {
      key: `emails.${t.key}.body`,
      page: 'Emails',
      section: t.label,
      label: 'Message',
      type: 'text',
      default: t.body,
      maxLength: BODY_MAX,
      required: true,
      help: `${tokenHelp(t.tokens)} Leave a blank line to start a new paragraph.`,
    },
  ]),
  ...REPLY_STARTER_TEXTS.map((t) => ({
    key: replyStarterKey(t.key),
    page: 'Emails',
    section: TEMPLATES_BY_KEY.get(REPLY).label,
    label: `Starting text: ${t.label}`,
    type: 'text',
    default: t.body,
    maxLength: BODY_MAX,
    required: true,
    help: 'Offered when staff reply from the CRM; they edit it before sending. Words in [square brackets] must be replaced before the email can be sent.',
  })),
  ...DIGEST_LINE_DECLS.map((d) => ({
    key: DIGEST_LINES[d.name],
    page: 'Emails',
    section: TEMPLATES_BY_KEY.get(DIGEST).label,
    label: d.label,
    type: 'text',
    default: d.default,
    maxLength: d.maxLength ?? LINE_MAX,
    required: true,
    help: d.help,
  })),
  ...OUTCOME_WORD_DECLS.map((d) => ({
    key: `emails.${d.template}.${d.key}`,
    page: 'Emails',
    section: TEMPLATES_BY_KEY.get(d.template).label,
    label: d.label,
    type: 'text',
    default: d.default,
    maxLength: OUTCOME_MAX,
    required: true,
    help: `Put into the message wherever {${d.token}} appears, so keep it short and in lower case.`,
  })),
  ...PROJECT_UPDATE_LINE_DECLS.map((d) => ({
    key: PROJECT_UPDATE_LINES[d.name],
    page: 'Emails',
    section: TEMPLATES_BY_KEY.get(PROJECT_UPDATE).label,
    label: d.label,
    type: 'text',
    default: d.default,
    maxLength: LINE_MAX,
    required: true,
    help: d.help,
  })),
  {
    key: QUARTERLY_TEST_PREFIX_KEY,
    page: 'Emails',
    section: TEMPLATES_BY_KEY.get('quarterly_report').label,
    label: 'Mark in front of the subject of a test send',
    type: 'text',
    default: '[Test]',
    maxLength: 20,
    required: true,
    help: 'Only the admin who sends a test to themselves sees it, so the test can’t be mistaken for the real report.',
  },
  {
    key: 'emails.common.footer',
    page: 'Emails',
    section: COMMON_SECTION,
    label: 'Line at the bottom of every email',
    type: 'text',
    default: 'This email was sent by Solomon Rise & Care Association (SRCA).',
    maxLength: 300,
    required: true,
    help: 'Shown under the message in every email SRCA sends.',
  },
  ...UNSUBSCRIBE_LINE_DECLS.map((d) => ({
    key: UNSUBSCRIBE_LINES[d.name],
    page: 'Emails',
    section: COMMON_SECTION,
    label: d.label,
    type: 'text',
    default: d.default,
    maxLength: 300,
    required: true,
    help: `Shown after the line at the bottom. ${d.help}`,
  })),
];

// No repeatable lists on this page (an empty export, like the other page files).
export const lists = [];
