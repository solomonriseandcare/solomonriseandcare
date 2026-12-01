// CMS registry declarations: the About page (§6.3). History, board and leadership,
// and legal status are facts only SRCA can supply, so they ship as honest placeholders
// (§2.1, §8.8). Current partners come from the CRM (records with show_as_partner),
// not from here; only their heading and empty-state sentence are text.

import { pageBasics, placeholderRich, heading, SEED } from './_page.js';

const PAGE = 'About';

export const blocks = [
  ...pageBasics({
    prefix: 'about',
    page: PAGE,
    title: 'About',
    description: 'About Solomon Rise & Care Association (SRCA), a nonprofit charitable association in the Solomon Islands established in 2025.',
    heading: 'About SRCA',
    intro: SEED.mission,
  }),

  heading({ key: 'about.history.heading', page: PAGE, section: 'Our history', text: 'Our history' }),
  placeholderRich({
    key: 'about.history.body',
    page: PAGE,
    section: 'Our history',
    label: 'Our history',
    sentence: 'The story of how SRCA began will be published here soon.',
    help: 'How and why SRCA started. Mention the founders only if they have agreed to it.',
  }),

  heading({ key: 'about.board.heading', page: PAGE, section: 'Board and leadership', text: 'Board and leadership' }),
  {
    key: 'about.board.empty',
    page: PAGE,
    section: 'Board and leadership',
    label: 'Sentence shown until board and leadership members are added',
    type: 'text',
    default: 'Information about our board and leadership will be published here soon.',
    maxLength: 200,
    placeholder: true,
    help: 'Visitors see this only while the list of board and leadership members is empty.',
  },

  heading({ key: 'about.legal.heading', page: PAGE, section: 'Legal status', text: 'Legal status' }),
  placeholderRich({
    key: 'about.legal.body',
    page: PAGE,
    section: 'Legal status',
    label: 'Legal status',
    sentence: 'Details of SRCA’s legal status will be published here soon.',
    help: 'For example, where SRCA is registered and its registration details.',
  }),

  heading({ key: 'about.partners.heading', page: PAGE, section: 'Current partners', text: 'Current partners' }),
  {
    key: 'about.partners.empty',
    page: PAGE,
    section: 'Current partners',
    label: 'Sentence shown when no partners are listed',
    type: 'text',
    default: 'Partners will be listed here once they agree to be named.',
    maxLength: 200,
    required: true,
    help: 'Partners appear here only after they give permission, from their record in Contacts.',
  },

  {
    key: 'about.team.size',
    page: PAGE,
    section: 'Our team',
    label: 'Sentence about the size of the team',
    type: 'text',
    default: 'About 115 people work with SRCA.',
    maxLength: 160,
    required: true,
  },
];

export const lists = [
  {
    key: 'about.board.members',
    page: PAGE,
    label: 'Board and leadership members',
    maxItems: 30,
    emptyKey: 'about.board.empty',
    fields: [
      { name: 'name', label: 'Name', type: 'text', maxLength: 120, required: true },
      { name: 'role', label: 'Role', type: 'text', maxLength: 120, required: true, help: 'For example, "Board chair".' },
      { name: 'photo', label: 'Photo', type: 'image', help: 'Optional. Use a photo the person has agreed to share.' },
    ],
  },
];
