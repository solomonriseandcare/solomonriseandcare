// CMS registry declarations: Get involved (§6.3). The page is a short introduction and
// the shared inquiry form with every kind of inquiry in a drop-down and none chosen, so visitors pick the one that
// describes them (team request, 2026-12-01: it replaces the "Ways to get involved"
// cards). The form's own words are in forms.js; the kinds of inquiry are data (the
// inquiry_types table, edited on Admin → Data).

import { pageBasics, heroImage } from './_page.js';

const PAGE = 'Get involved';

export const blocks = [
  ...pageBasics({
    prefix: 'get_involved',
    page: PAGE,
    title: 'Get involved',
    description: 'Work with Solomon Rise & Care Association (SRCA): give, partner as a business, university or nonprofit, or volunteer.',
    heading: 'Get involved',
    image: heroImage('get-involved'),
  }),
  {
    key: 'get_involved.form.label',
    page: PAGE,
    section: 'Message form',
    label: 'Name of the form, read out by screen readers',
    type: 'text',
    default: 'Get in touch',
    maxLength: 60,
    required: true,
    help: 'The form has no heading on the page; screen readers announce this name for it.',
  },
  // A short introduction above the form, so it doesn't start abruptly: the ways to get
  // involved and what to do (user request, 2026-12-01).
  {
    key: 'get_involved.form.intro',
    page: PAGE,
    section: 'Message form',
    label: 'Introduction above the form',
    type: 'rich_text',
    default:
      '<p>There are many ways to support SRCA’s work in the Solomon Islands. You can give as an individual donor, fund a program through a foundation or business, partner with us as a university or nonprofit, or share your time and skills as a volunteer or mentor.</p>' +
      '<p>Choose the option that best describes you, tell us a little about yourself and what you have in mind, and send the form. Our team will reply by email.</p>',
    maxLength: 1200,
    help: 'Leave it empty to start the page with the form.',
  },
];

export const lists = [];
