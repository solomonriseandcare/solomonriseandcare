// CMS registry declarations: Donate and its three audience pages (§6.3). There is no
// online payment (§2.4): every path ends at the inquiry form, and the only exception,
// the "Give online" button, takes its address from Settings, not from here. Ways to
// give are listed without amounts, as the spec gives them. Giving examples ("what your
// support makes possible") are SRCA's to supply, so they start as placeholders (§8.8).
//
// SRCA has no giving process yet, and tax deductibility for US donors is complicated
// (client guidance, 2026-11-30). So no default here promises or implies that a gift is
// tax-deductible; the copy only invites visitors to ask, in their message, about
// giving options, tax questions included, and says the team will reply.

import { pageBasics, placeholderRich, heading } from './_page.js';

const PAGE = 'Donate';

// Answers shared by more than one audience, so the three pages say the same thing.
const ANSWER = {
  noPayments:
    "<p>No. We don't take payments on this website. Use the form on this page to tell us how you'd like to help, and our team will reply with giving options.</p>",
  questions: '<p>Write your question in the message box of the form on this page. Our team will reply by email.</p>',
  results:
    '<p>Every result on this website is counted from field entries our team has reviewed, and shows the date it was last updated. See <a href="/about/impact">Our impact</a>.</p>',
};

const AUDIENCES = [
  {
    key: 'individuals',
    page: 'Donate – Individuals',
    title: 'Give as an individual',
    description: 'Support Solomon Rise & Care Association (SRCA) as an individual. Tell us how you would like to help.',
    heading: 'Give as an individual',
    faq: [
      { question: 'Can I give on this website?', answer: ANSWER.noPayments },
      { question: 'I have a question about giving or about tax. Who can I ask?', answer: ANSWER.questions },
      { question: 'How will I know what my support does?', answer: ANSWER.results },
    ],
  },
  {
    key: 'businesses',
    page: 'Donate – Businesses',
    title: 'Give as a business',
    description: 'Support Solomon Rise & Care Association (SRCA) as a business. Tell us how your company would like to help.',
    heading: 'Give as a business',
    faq: [
      { question: 'Can our business give on this website?', answer: ANSWER.noPayments },
      {
        question: 'Can we give goods or skills instead of money?',
        answer: '<p>In-kind gifts and skills are one of the ways to give. Tell us what you have in mind in the form on this page, and our team will reply to talk it through.</p>',
      },
      { question: 'We have a question about giving or about tax. Who can we ask?', answer: ANSWER.questions },
      { question: 'How will we know what our support does?', answer: ANSWER.results },
    ],
  },
  {
    key: 'nonprofits',
    page: 'Donate – Nonprofits',
    title: 'Fund our work as a nonprofit',
    description: 'Fund the work of Solomon Rise & Care Association (SRCA) as a nonprofit or other institution.',
    heading: 'Fund our work as a nonprofit',
    faq: [
      {
        question: 'How do we send a proposal?',
        answer: '<p>Use the form on this page to tell us about your organization and the work you would like to fund. Our team will reply by email to talk about next steps.</p>',
      },
      {
        question: 'Where can we review SRCA’s reports and governance?',
        answer: '<p>Reports and governance documents are published on our <a href="/about/accountability">Accountability</a> page as they are approved.</p>',
      },
      { question: 'How are results reported?', answer: ANSWER.results },
      { question: 'We have a question about giving or about tax. Who can we ask?', answer: ANSWER.questions },
    ],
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
    // Programme descriptions SRCA itself gave (team inputs §3a), worded plainly: what
    // each area covers, never how much or how many (§2.1, §2.2).
    default:
      '<p>SRCA works in three areas in the Solomon Islands: education; basic human needs such as clean water and shelter; and job creation.</p>' +
      '<ul>' +
      '<li><strong>Education:</strong> help with school fees, uniforms and books, and mentoring.</li>' +
      '<li><strong>Clean water and shelter:</strong> water and washing facilities for family homes, home repairs, and making homes stronger against cyclones.</li>' +
      '<li><strong>Job creation:</strong> we start small businesses and hire people from the community, so they learn to hold a job before running a business of their own.</li>' +
      '</ul>' +
      '<p>The results we publish are counted from field entries our team has reviewed.</p>',
    maxLength: 3000,
    required: true,
  },

  heading({ key: 'donate.ways.heading', page: PAGE, section: 'Ways to give', text: 'Ways to give' }),

  heading({ key: 'donate.paths.heading', page: PAGE, section: 'Choose how you give', text: 'Choose how you give' }),

  {
    key: 'donate.note.body',
    page: PAGE,
    section: 'How giving works',
    label: 'Note that the website does not take payments',
    type: 'text',
    // §6.3 gives this note word for word.
    default: "We don't take payments on this website. Tell us how you'd like to help and our team will reply with giving options.",
    maxLength: 300,
    required: true,
    help: 'Keep this note: visitors should never think they can pay on this website.',
  },
  {
    key: 'donate.note.questions',
    page: PAGE,
    section: 'How giving works',
    label: 'Line inviting questions about giving',
    type: 'text',
    default: 'Questions about giving, including about tax? Ask in your message and our team will reply.',
    maxLength: 240,
    help: 'Please don’t promise that gifts are tax-deductible here unless SRCA has confirmed it.',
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
      heading({ key: `${prefix}.form.heading`, page: a.page, section: 'Message form', text: "Tell us how you'd like to help" }),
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
  {
    key: 'donate.paths.items',
    page: PAGE,
    label: 'Cards for each kind of giver',
    maxItems: 6,
    fields: [
      { name: 'title', label: 'Card heading', type: 'text', maxLength: 60, required: true },
      { name: 'text', label: 'Short explanation', type: 'text', maxLength: 240 },
      { name: 'link', label: 'Button and where it goes', type: 'link', maxLength: 40, required: true },
    ],
    defaultItems: [
      {
        title: 'Individuals',
        text: 'Give on your own or with your family.',
        link: { label: 'Give as an individual', href: '/get-involved/donate/individuals' },
      },
      {
        title: 'Businesses',
        text: 'Support our work as a company, with funds, goods or skills.',
        link: { label: 'Give as a business', href: '/get-involved/donate/businesses' },
      },
      {
        title: 'Nonprofits',
        text: 'Foundations and other organizations that fund the work of others.',
        link: { label: 'Fund our work as a nonprofit', href: '/get-involved/donate/nonprofits' },
      },
    ],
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
    defaultItems: a.faq,
  })),
];
