// CMS registry declarations: partnering as a nonprofit, /get-involved/nonprofits
// (§6.3). Separate from Donate → Nonprofits, which is for nonprofits that fund work.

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
  heading({ key: 'nonprofits.form.heading', page: PAGE, section: 'Partnership form', text: 'Tell us about your organization' }),
];

export const lists = [];
