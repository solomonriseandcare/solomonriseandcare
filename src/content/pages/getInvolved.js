// CMS registry declarations: Get involved (§6.3). The page is the shared inquiry form
// with every kind of inquiry laid out and none chosen, so visitors pick the one that
// describes them (team request, 2026-12-01: it replaces the "Ways to get involved"
// cards). The form's own words are in forms.js; the kinds of inquiry are data.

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
];

export const lists = [];
