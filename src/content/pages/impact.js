// CMS registry declarations: Our impact (§6.3). The figures themselves come from
// approved field data (v_public_results, §2.2) and are never text; editors change only
// the words around them, including the "As of" and "Based on" lines (§8.1).

import { pageBasics, heading } from './_page.js';

const PAGE = 'Our impact';
const RESULTS = 'Results';

export const blocks = [
  ...pageBasics({
    prefix: 'impact',
    page: PAGE,
    title: 'Our impact',
    description: 'Results of SRCA’s work in the Solomon Islands, counted from field entries our team has reviewed.',
    heading: 'Our impact',
    intro: 'Every figure on this page is counted from field entries our team has reviewed, and shows the date it is current to.',
  }),

  heading({ key: 'impact.results.heading', page: PAGE, section: RESULTS, text: 'Results so far' }),
  {
    key: 'impact.results.as_of',
    page: PAGE,
    section: RESULTS,
    label: 'Date line under each figure',
    type: 'text',
    default: 'As of {date}',
    maxLength: 60,
    required: true,
    help: '{date} is replaced by the date of the newest reviewed entry counted.',
  },
  { key: 'impact.results.how_we_count', page: PAGE, section: RESULTS, label: 'Heading of the explanation under each figure', type: 'text', default: 'How we count this', maxLength: 60, required: true },
  {
    key: 'impact.results.based_on',
    page: PAGE,
    section: RESULTS,
    label: 'Line saying how many entries a figure comes from',
    type: 'text',
    default: 'Based on {n} reviewed field entries',
    maxLength: 80,
    required: true,
    help: '{n} is replaced by the number of entries.',
  },
  {
    key: 'impact.results.empty',
    page: PAGE,
    section: RESULTS,
    label: 'Message when there are no results to show yet',
    type: 'text',
    default: 'Results will appear here once field entries have been reviewed.',
    maxLength: 200,
    required: true,
  },
];

export const lists = [];
