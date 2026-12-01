// CMS registry declarations: the one shared inquiry form used on Contact, Donate,
// Universities, Nonprofits and project pages (§6.3 "One shared inquiry form"). Labels
// follow the spec's field table; validation messages are added with the form itself.

const PAGE = 'Message form (used on many pages)';
const FORM = 'Form';
const FIELDS = 'Field labels';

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

export const blocks = [
  { key: 'forms.inquiry.heading', page: PAGE, section: FORM, label: 'Heading above the form', type: 'text', default: 'Get in touch', maxLength: 90, required: true },
  { key: 'forms.inquiry.intro', page: PAGE, section: FORM, label: 'Introduction above the form', type: 'text', default: 'Tell us a little about yourself and how you would like to help.', maxLength: 300 },
  { key: 'forms.inquiry.type_label', page: PAGE, section: FORM, label: 'Words before the kind of inquiry', type: 'text', default: "I'm getting in touch as:", maxLength: 60, required: true },
  { key: 'forms.inquiry.type_change', page: PAGE, section: FORM, label: 'Link to change the kind of inquiry', type: 'text', default: 'Change', maxLength: 30, required: true },
  { key: 'forms.inquiry.required_hint', page: PAGE, section: FORM, label: 'Marker after a required field', type: 'text', default: '(required)', maxLength: 30, required: true },

  label('name', 'Name'),
  label('email', 'Email'),
  label('phone', 'Phone'),
  label('organization', 'Organization and role'),
  label('country', 'Country'),
  label('state', 'State'),
  label('pillars', 'Areas you are interested in'),
  label('support', 'Type of support'),
  label('giving_range', 'Giving range'),
  label('university', 'University'),
  label('program', 'Program'),
  label('message', 'Message'),
  label('newsletter', 'Send me occasional news from SRCA'),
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
];

export const lists = [];
