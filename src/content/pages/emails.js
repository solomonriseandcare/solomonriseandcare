// CMS registry declarations: the subject and message of every email template (§13),
// edited in Website → Emails (§8.6). Owned by the email engineer.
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

/**
 * @typedef {object} EmailToken
 * @property {string} label        plain-language meaning, shown to editors as a chip
 * @property {boolean} [url]       the value is a web address made by the app; link it
 * @property {boolean} [multiline] the value may span several lines (e.g. a list)
 */

/**
 * @typedef {object} EmailTemplate
 * @property {string} key          used by sendEmail({ templateKey })
 * @property {string} label        plain name on the Emails screen
 * @property {string} sentTo       who receives it, in plain words
 * @property {Record<string, EmailToken>} tokens
 * @property {string} subject      default subject line
 * @property {string} body         default message
 */

const LINK = { label: 'the link', url: true };

/** @type {EmailTemplate[]} Every §13 template, in the order the Emails screen lists them. */
export const templates = [
  {
    key: 'inquiry_auto_reply',
    label: 'Automatic reply to an inquiry',
    sentTo: 'the person who sent an inquiry from the website',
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
    label: 'New inquiry (to staff)',
    sentTo: 'the staff member who looks after that kind of inquiry, or every admin',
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
    key: 'overdue_digest',
    label: 'Daily summary of overdue work (to staff)',
    sentTo: 'staff who own inquiries or projects that are overdue',
    tokens: {
      name: { label: 'their name' },
      summary: { label: 'the list of overdue items', multiline: true },
      link: LINK,
    },
    subject: 'SRCA: items waiting for you',
    body: ['Hello {name},', 'These items are waiting for you:', '{summary}', 'Open the staff site to follow up:\n{link}'].join(
      '\n\n',
    ),
  },
  {
    key: 'staff_invite',
    label: 'Invitation to join the staff site',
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
  {
    key: 'applicant_confirmation',
    label: 'University application received',
    sentTo: 'the lead contact of a university team that applied',
    tokens: { name: { label: 'their name' }, problem: { label: 'the open problem they applied for' }, link: LINK },
    subject: 'We received your application: {problem}',
    body: [
      'Hello {name},',
      'Thank you for applying to work on "{problem}" with Solomon Rise & Care Association (SRCA). We have received your application.',
      'You can check its progress on your private page:\n{link}',
      'Keep this link private: anyone who has it can see your application.',
    ].join('\n\n'),
  },
  {
    key: 'applicant_decision',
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
    ].join('\n\n'),
  },
  {
    key: 'milestone_report_due',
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
    ].join('\n\n'),
  },
  {
    key: 'progress_report_reviewed',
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
    ].join('\n\n'),
  },
  {
    key: 'portal_link',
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
];

/** key → template */
export const TEMPLATES_BY_KEY = new Map(templates.map((t) => [t.key, t]));

const SUBJECT_MAX = 150;
const BODY_MAX = 4000;

/** "You can use: {name} (their name), {link} (the link)." for the editor's help line. */
function tokenHelp(tokens) {
  const parts = Object.entries(tokens).map(([name, t]) => `{${name}} (${t.label})`);
  return `You can use: ${parts.join(', ')}.`;
}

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
  {
    key: 'emails.common.footer',
    page: 'Emails',
    section: 'Every email',
    label: 'Line at the bottom of every email',
    type: 'text',
    default: 'This email was sent by Solomon Rise & Care Association (SRCA).',
    maxLength: 300,
    required: true,
    help: 'Shown under the message in every email SRCA sends.',
  },
];

export const lists = [];
