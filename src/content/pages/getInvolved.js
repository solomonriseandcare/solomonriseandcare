// CMS registry declarations: Get involved (§6.3). The five cards (Donate, Universities,
// Nonprofits, Project board, Volunteer or mentor) are a list, so the owner can reword,
// reorder or add one without a developer. Unlike menu labels (global.js), each card's
// button is a full link: a card is page content, and a destination picker with "Warn
// on links to unknown pages" (§8.7) guards it.
//
// "Volunteer or mentor" goes to the Contact page's form with that type chosen (§6.3):
// the Contact route reads ?type= and #message-form is that form's section.

import { pageBasics, heading } from './_page.js';

const PAGE = 'Get involved';

export const blocks = [
  ...pageBasics({
    prefix: 'get_involved',
    page: PAGE,
    title: 'Get involved',
    description: 'Ways to work with Solomon Rise & Care Association (SRCA): give, partner as a university or nonprofit, or volunteer.',
    heading: 'Get involved',
    intro: 'There are several ways to work with SRCA. Choose the one that fits you best.',
  }),
  heading({ key: 'get_involved.cards.heading', page: PAGE, section: 'Ways to get involved', text: 'Ways to get involved' }),
];

export const lists = [
  {
    key: 'get_involved.cards.items',
    page: PAGE,
    label: 'Ways to get involved',
    maxItems: 8,
    fields: [
      { name: 'title', label: 'Card heading', type: 'text', maxLength: 60, required: true },
      { name: 'text', label: 'Short explanation', type: 'text', maxLength: 240 },
      { name: 'link', label: 'Button and where it goes', type: 'link', maxLength: 40, required: true },
    ],
    defaultItems: [
      {
        title: 'Donate',
        text: "Give as an individual, a business or a nonprofit. Tell us how you'd like to help and our team will reply with giving options.",
        link: { label: 'Ways to give', href: '/get-involved/donate' },
      },
      {
        title: 'Universities',
        text: 'Student teams can apply to work on open problems with SRCA.',
        link: { label: 'See the project board for universities', href: '/get-involved/universities' },
      },
      {
        title: 'Nonprofits',
        text: 'Work with us as a nonprofit or NGO.',
        link: { label: 'Partner with us', href: '/get-involved/nonprofits' },
      },
      {
        title: 'Project board',
        text: 'See every published project, how it is going and where you could help.',
        link: { label: 'See the project board', href: '/get-involved/project-board' },
      },
      {
        title: 'Volunteer or mentor',
        text: 'Share your time, skills or experience.',
        link: { label: 'Offer your help', href: '/contact?type=volunteer_mentor#message-form' },
      },
    ],
  },
];
