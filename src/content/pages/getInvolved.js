// CMS registry declarations: Get involved (§6.3). Its cards (Donate, Universities,
// Nonprofits, Project board, Volunteer or mentor) are added with the page in phase 4.

import { pageBasics } from './_page.js';

export const blocks = [
  ...pageBasics({
    prefix: 'get_involved',
    page: 'Get involved',
    title: 'Get involved',
    description: 'Ways to work with Solomon Rise & Care Association (SRCA): give, partner as a university or nonprofit, or volunteer.',
    heading: 'Get involved',
    intro: 'There are several ways to work with SRCA. Choose the one that fits you best.',
  }),
];

export const lists = [];
