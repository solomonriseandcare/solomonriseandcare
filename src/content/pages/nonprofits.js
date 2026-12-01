// CMS registry declarations: partnering as a nonprofit, /get-involved/nonprofits
// (§6.3). Separate from Donate → Nonprofits, which is for nonprofits that fund work
// (institutional funders), so the page points those visitors there. The kinds of
// partnership listed are the inquiry form's own types of support (§6.3: funding,
// student projects, mentoring, expertise, in-kind), not claims about past partners.

import { pageBasics, heading } from './_page.js';

const PAGE = 'Nonprofits';

export const blocks = [
  ...pageBasics({
    prefix: 'nonprofits',
    page: PAGE,
    title: 'Partner as a nonprofit',
    description: 'How Solomon Rise & Care Association (SRCA) works with other nonprofits and NGOs.',
    heading: 'Partner with us as a nonprofit',
    intro: 'Tell us about your organization and the work you have in mind, and our team will get back to you.',
  }),

  heading({ key: 'nonprofits.how.heading', page: PAGE, section: 'How we partner', text: 'How we partner with nonprofits' }),
  {
    key: 'nonprofits.how.body',
    page: PAGE,
    section: 'How we partner',
    label: 'How SRCA partners with other nonprofits and NGOs',
    type: 'rich_text',
    default:
      '<p>SRCA works in education, basic human needs such as clean water and shelter, and job creation in the Solomon Islands. We welcome conversations with nonprofits and NGOs whose work connects with these areas.</p>' +
      '<p>A partnership could include:</p>' +
      '<ul><li>sharing expertise or training</li><li>mentoring</li><li>student or volunteer projects</li><li>goods or services in kind</li></ul>' +
      '<p>Tell us what your organization does and what you have in mind, and our team will reply to talk it through.</p>',
    maxLength: 3000,
    required: true,
  },

  {
    key: 'nonprofits.funders.text',
    page: PAGE,
    section: 'How we partner',
    label: 'Note for nonprofits that want to fund SRCA’s work',
    type: 'text',
    default: 'Does your organization fund the work of others? Please use our page for funders instead.',
    maxLength: 200,
    required: true,
  },
  {
    key: 'nonprofits.funders.link',
    page: PAGE,
    section: 'How we partner',
    label: 'Link to the page for funders',
    type: 'link',
    default: { label: 'Fund our work as a nonprofit', href: '/get-involved/donate/nonprofits' },
    maxLength: 60,
    required: true,
  },

  heading({ key: 'nonprofits.form.heading', page: PAGE, section: 'Partnership form', text: 'Tell us about your organization' }),
];

export const lists = [];
