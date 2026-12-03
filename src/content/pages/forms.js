// CMS registry declarations: the one shared inquiry form used on Contact, Get involved,
// Donate and the University project board (§6.3 "One shared inquiry form"). Every word
// the form shows is here (§8.1): labels, help, the drop-down prompts, validation
// messages and the thank-you message. The pages own their own section heading above
// the form (e.g. 'contact.form.heading'), so the form itself has none; Donate's step
// headings and its "Where it's needed most" choice are Donate's (donate.js).
//
// Values from the database are not here: the kinds of inquiry, the three areas of
// work, the support types and the giving ranges are rows (§5.2) edited on the Data
// screen, and countries and US states come from src/data/countries.js. The form marks
// them with data-cms-source instead.
//
// The partial (src/views/partials/public/inquiry-form.ejs) and public/js/site/forms.js
// read the error messages by field name: 'forms.inquiry.errors.<field>'. Keep the
// names in step with FIELD_NAMES in src/routes/site/inquiries.js.
//
// How a declaration becomes words on the page: src/content/registry.js collects every
// page file's `blocks`; the CMS (services/cms.js) serves the published value of each key,
// or its `default` until someone edits it in the Website editor. Each entry says where
// the editor files it (`page`, `section`), what the editor's box is called (`label`),
// its `type`, length limit and whether it may be left empty (`required`). `help` is
// guidance for the editor, never shown to visitors. Data only: nothing here runs on a
// request.

const PAGE = 'Message form (used on many pages)';
const FORM = 'Form';
const FIELDS = 'Field labels';
const HELP = 'Help under the fields';
const CHOICES = 'Drop-down lists';
const ERRORS = 'Messages when something is missing';
const HIDDEN = 'Hidden from visitors';

// Builders for the three repeated shapes: a field's label, the help line under a field,
// and the message shown when a field needs fixing. Each makes the key from the field's
// name, which is how the partial and forms.js find it.
const label = (name, text, help) => ({
  key: `forms.inquiry.${name}`,
  page: PAGE,
  section: FIELDS,
  label: `Label: ${text}`,
  type: 'text',
  default: text,
  maxLength: 80,
  required: true,
  ...(help ? { help } : {}),
});

const helpText = (name, field, text) => ({
  key: `forms.inquiry.help.${name}`,
  page: PAGE,
  section: HELP,
  label: `Help under "${field}"`,
  type: 'text',
  default: text,
  maxLength: 200,
});

const error = (name, field, text) => ({
  key: `forms.inquiry.errors.${name}`,
  page: PAGE,
  section: ERRORS,
  label: `When "${field}" needs fixing`,
  type: 'text',
  default: text,
  maxLength: 160,
  required: true,
  help: 'Shown next to the field, and in the list at the top of the form, when the form is sent with this field missing or wrong.',
});

export const blocks = [
  { key: 'forms.inquiry.type_label', page: PAGE, section: FORM, label: 'Words before the kind of inquiry', type: 'text', default: "I'm getting in touch as:", maxLength: 60, required: true },
  { key: 'forms.inquiry.type_change', page: PAGE, section: FORM, label: 'Link to change the kind of inquiry', type: 'text', default: 'Change', maxLength: 30, required: true },
  // §6.3 writes the line as "Donor · Change". The dot is its own block so it is on the
  // page even before any stylesheet loads, and screen readers skip it (aria-hidden).
  {
    key: 'forms.inquiry.type_separator',
    page: PAGE,
    section: FORM,
    label: 'Mark between the kind of inquiry and "Change"',
    type: 'text',
    default: '·',
    maxLength: 5,
    help: 'A small dot by default. Screen readers skip it.',
  },
  {
    key: 'forms.inquiry.type_legend',
    page: PAGE,
    section: FORM,
    label: 'Question above the list of kinds of inquiry',
    type: 'text',
    default: 'Which best describes you?',
    maxLength: 80,
    required: true,
    help: 'Shown when a visitor opens "Change", and above the choices on Get involved, where they are all shown at once. The choices themselves come from the list of inquiry types.',
  },
  { key: 'forms.inquiry.required_hint', page: PAGE, section: FORM, label: 'Marker after a required field', type: 'text', default: '(required)', maxLength: 30, required: true },

  label('name', 'Name'),
  label('email', 'Email'),
  label('phone', 'Phone'),
  label('organization', 'Organization'),
  label('role', 'Your role'),
  label('university', 'University'),
  label('program', 'Program or department'),
  label('country', 'Country'),
  label('state', 'State'),
  label('pillars', 'Areas you are interested in'),
  label('support', 'Type of support'),
  label('giving_range', 'Giving range'),
  // The project list (team request, 2026-12-01): a visitor can say which project they
  // are writing about; "Help with this project" on a project page picks it for them.
  label('project', 'Which project is this about?'),
  label('message', 'Message'),
  label('newsletter', 'Send me occasional news from SRCA'),
  // Final polish R10 (Julian: "there should be one specifically for receive updates on
  // that project"): a second box, never ticked to start with, shown only when the form
  // is about one project.
  {
    key: 'forms.inquiry.project_updates',
    page: PAGE,
    section: FIELDS,
    label: 'Label: Email me updates on the project',
    type: 'text',
    default: 'Email me updates on {project}',
    maxLength: 120,
    required: true,
    help: '{project} is the project the form is about. The box shows only when a project is chosen, and starts unticked.',
  },
  helpText('project_updates', 'Email me updates on the project', 'We’ll email you when new updates on this project are published. Each email has a link to stop them.'),
  label('consent', 'You may contact me about this', 'Every form has this box, and visitors must tick it before sending.'),
  {
    key: 'forms.inquiry.privacy_link',
    page: PAGE,
    section: FIELDS,
    label: 'Link to the privacy policy next to the consent box',
    type: 'link',
    default: { label: 'How we use your information', href: '/privacy' },
    maxLength: 60,
    required: true,
  },
  {
    key: 'forms.inquiry.placeholder.email',
    page: PAGE,
    section: FIELDS,
    label: 'Example shown inside the empty email box',
    type: 'text',
    default: 'name@example.org',
    maxLength: 60,
    help: 'Disappears as soon as the visitor starts typing, so the label and help carry anything important.',
  },

  helpText('email', 'Email', 'We use this only to reply to you.'),
  helpText('phone', 'Phone', 'Include your country code.'),
  helpText('organization', 'Organization', 'Not needed if you are getting in touch as a donor, or as a volunteer or mentor.'),
  helpText('role', 'Your role', 'For example, program officer or owner. Not needed for donors, volunteers or mentors.'),
  helpText('university', 'University', 'Only for university partnerships.'),
  helpText('state', 'State', 'Only for the United States.'),
  helpText('pillars', 'Areas you are interested in', 'Choose one or more.'),
  helpText('support', 'Type of support', 'Choose one or more.'),
  helpText('giving_range', 'Giving range', 'Only for donors and funders. “Prefer not to say” is fine.'),
  helpText('project', 'Which project is this about?', 'Optional.'),
  helpText('message', 'Message', 'Up to 4,000 characters.'),

  { key: 'forms.inquiry.choose_type', page: PAGE, section: CHOICES, label: 'First line of the "getting in touch as" list (Get involved)', type: 'text', default: 'Choose one', maxLength: 40, required: true },
  { key: 'forms.inquiry.choose_country', page: PAGE, section: CHOICES, label: 'First line of the country list', type: 'text', default: 'Choose a country', maxLength: 40, required: true },
  { key: 'forms.inquiry.choose_state', page: PAGE, section: CHOICES, label: 'First line of the state list', type: 'text', default: 'Choose a state', maxLength: 40, required: true },
  { key: 'forms.inquiry.choose_giving_range', page: PAGE, section: CHOICES, label: 'First line of the giving range list', type: 'text', default: 'Choose a range', maxLength: 40, required: true },
  { key: 'forms.inquiry.project_none', page: PAGE, section: CHOICES, label: 'First line of the project list (no particular project)', type: 'text', default: 'Not about a particular project', maxLength: 60, required: true },

  { key: 'forms.inquiry.submit', page: PAGE, section: FORM, label: 'Send button', type: 'text', default: 'Send message', maxLength: 40, required: true },
  {
    key: 'forms.inquiry.success',
    page: PAGE,
    section: FORM,
    label: 'Message shown after the form is sent',
    type: 'text',
    default: 'Thank you. Your message has been sent, and our team will reply by email.',
    maxLength: 240,
    required: true,
  },

  {
    key: 'forms.inquiry.errors.summary',
    page: PAGE,
    section: ERRORS,
    label: 'Heading of the list of things to fix',
    type: 'text',
    default: 'Please check the form. Some answers need fixing:',
    maxLength: 120,
    required: true,
    help: 'Appears at the top of the form when it is sent with something missing, followed by a link to each field.',
  },
  // Donate's two steps (project, then ways to give) come first on that page.
  error('project', 'Sponsor a project', 'Choose a project, or "Where it\'s needed most".'),
  error('ways', 'Ways to give', 'Choose at least one way to give.'),
  error('type', 'I\'m getting in touch as', 'Choose what best describes you.'),
  error('name', 'Name', 'Enter your name.'),
  error('email', 'Email', 'Enter your email address, like name@example.org.'),
  error('phone', 'Phone', 'Enter a phone number using only digits, spaces and + ( ) -.'),
  error('organization', 'Organization', 'Enter the name of your organization.'),
  error('role', 'Your role', 'Enter your role.'),
  error('university', 'University', 'Enter the name of your university.'),
  error('program', 'Program or department', 'Enter your program or department.'),
  error('country', 'Country', 'Choose your country.'),
  error('state', 'State', 'Choose your state.'),
  error('pillars', 'Areas you are interested in', 'Choose at least one area.'),
  error('support', 'Type of support', 'Choose at least one type of support.'),
  error('giving_range', 'Giving range', 'Choose a giving range, or “Prefer not to say.”'),
  error('message', 'Message', 'Write a message.'),
  error('message_long', 'Message (too long)', 'Your message is too long. Please keep it under 4,000 characters.'),
  error('consent', 'You may contact me about this', 'Tick this box so we can reply to you.'),
  error('too_long', 'any text box (too long)', 'This answer is too long. Please shorten it.'),

  // Visitors never see these two as part of the form: the honeypot box is hidden from
  // sight and from screen readers, and the greeting word appears only in the emailed
  // auto-reply.

  {
    key: 'forms.inquiry.honeypot',
    page: PAGE,
    section: HIDDEN,
    label: 'Label of the hidden anti-spam box',
    type: 'text',
    default: 'Leave this box empty',
    maxLength: 60,
    required: true,
    help: 'Visitors never see this box; automated spam fills it in, which is how it is caught. Screen readers skip it too.',
  },
  // Here rather than with the email templates because it is about what the Name box
  // may hold: services/crm.js greetingName() keeps links and the like out of email.
  {
    key: 'forms.inquiry.reply_greeting_fallback',
    page: PAGE,
    section: HIDDEN,
    label: 'Greeting word in the automatic reply when the name can\'t be used',
    type: 'text',
    default: 'there',
    maxLength: 40,
    required: true,
    help: 'The automatic reply starts with "Hello" and the visitor\'s name. When the Name box holds something that isn\'t a name, such as a web address or numbers, this word is used instead ("Hello there,"), so nobody can make SRCA email their text to someone else.',
  },
];

// The form has no editable lists of its own (its choices are database rows).
export const lists = [];
