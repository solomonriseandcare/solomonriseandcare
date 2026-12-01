// CMS registry declarations: Donate and its three audience pages (§6.3). There is no
// online payment (§2.4): every path ends at the inquiry form, and the only exception,
// the "Give online" button, takes its address from Settings, not from here. Ways to
// give are listed without amounts, as the spec gives them. Giving examples ("what your
// support makes possible") are SRCA's to supply, so they start as placeholders (§8.8).

import { pageBasics, placeholderRich, heading } from './_page.js';

const PAGE = 'Donate';

const AUDIENCES = [
  {
    key: 'individuals',
    page: 'Donate – Individuals',
    title: 'Give as an individual',
    description: 'Support Solomon Rise & Care Association (SRCA) as an individual. Tell us how you would like to help.',
    heading: 'Give as an individual',
  },
  {
    key: 'businesses',
    page: 'Donate – Businesses',
    title: 'Give as a business',
    description: 'Support Solomon Rise & Care Association (SRCA) as a business. Tell us how your company would like to help.',
    heading: 'Give as a business',
  },
  {
    key: 'nonprofits',
    page: 'Donate – Nonprofits',
    title: 'Fund our work as a nonprofit',
    description: 'Fund the work of Solomon Rise & Care Association (SRCA) as a nonprofit or other institution.',
    heading: 'Fund our work as a nonprofit',
  },
];

export const blocks = [
  ...pageBasics({
    prefix: 'donate',
    page: PAGE,
    title: 'Donate',
    description: 'Support the work of Solomon Rise & Care Association (SRCA). Tell us how you would like to help and our team will reply with giving options.',
    heading: 'Donate',
    intro: 'Your support helps SRCA’s work in education, basic human needs and job creation in the Solomon Islands.',
  }),

  heading({ key: 'donate.why.heading', page: PAGE, section: 'Why give', text: 'Why give' }),
  {
    key: 'donate.why.body',
    page: PAGE,
    section: 'Why give',
    label: 'Why give',
    type: 'rich_text',
    default:
      '<p>SRCA works in three areas in the Solomon Islands: education; basic human needs such as clean water and shelter; and job creation. The results we publish are counted from field entries our team has reviewed.</p>',
    maxLength: 3000,
    required: true,
  },

  heading({ key: 'donate.ways.heading', page: PAGE, section: 'Ways to give', text: 'Ways to give' }),

  {
    key: 'donate.note.body',
    page: PAGE,
    section: 'How giving works',
    label: 'Note that the website does not take payments',
    type: 'text',
    default: "We don't take payments on this website. Tell us how you'd like to help and our team will reply with giving options.",
    maxLength: 300,
    required: true,
    help: 'Keep this note: visitors should never think they can pay on this website.',
  },
  {
    key: 'donate.give_online.label',
    page: PAGE,
    section: 'How giving works',
    label: 'Text on the "Give online" button',
    type: 'text',
    default: 'Give online',
    maxLength: 40,
    required: true,
    help: 'The button only appears when an online giving link is set in Settings.',
  },
  {
    key: 'donate.give_online.external_hint',
    page: PAGE,
    section: 'How giving works',
    label: 'Hidden hint read out by screen readers on the "Give online" button',
    type: 'text',
    default: '(opens another website)',
    maxLength: 60,
    required: true,
  },

  ...AUDIENCES.flatMap((a) => {
    const prefix = `donate.${a.key}`;
    return [
      ...pageBasics({
        prefix,
        page: a.page,
        title: a.title,
        description: a.description,
        heading: a.heading,
        intro: "Tell us how you'd like to help, and our team will reply with giving options.",
      }),
      heading({ key: `${prefix}.possible.heading`, page: a.page, section: 'What your support makes possible', text: 'What your support makes possible' }),
      placeholderRich({
        key: `${prefix}.possible.body`,
        page: a.page,
        section: 'What your support makes possible',
        label: 'Giving examples',
        sentence: 'Examples of what support makes possible will be published here soon.',
        help: 'Describe what support makes possible in words. Leave out amounts and figures: results on this site come from field data.',
      }),
      heading({ key: `${prefix}.faq.heading`, page: a.page, section: 'Questions and answers', text: 'Questions and answers' }),
    ];
  }),
];

export const lists = [
  {
    key: 'donate.ways.items',
    page: PAGE,
    label: 'Ways to give',
    maxItems: 8,
    fields: [
      { name: 'title', label: 'Name of this way to give', type: 'text', maxLength: 80, required: true },
      { name: 'text', label: 'Short explanation', type: 'text', maxLength: 240, help: 'Optional. No amounts: staff reply with giving options.' },
    ],
    defaultItems: [{ title: 'One-time gift' }, { title: 'Monthly support' }, { title: 'Sponsor a project' }, { title: 'In-kind or skills' }],
  },
  ...AUDIENCES.map((a) => ({
    key: `donate.${a.key}.faq.items`,
    page: a.page,
    label: 'Questions and answers',
    maxItems: 20,
    fields: [
      { name: 'question', label: 'Question', type: 'text', maxLength: 200, required: true },
      { name: 'answer', label: 'Answer', type: 'rich_text', maxLength: 2000, required: true },
    ],
  })),
];
