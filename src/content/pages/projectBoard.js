// CMS registry declarations: the public Project board, /get-involved/project-board
// (§6.3). Every project's figures and dates come from data; the labels around them,
// with their {month} and {date} tokens, are text.

import { pageBasics } from './_page.js';

const PAGE = 'Project board';
const CARD = 'Project cards';

export const blocks = [
  ...pageBasics({
    prefix: 'project_board',
    page: PAGE,
    title: 'Project board',
    description: 'The current status of projects and businesses run by Solomon Rise & Care Association (SRCA).',
    heading: 'Project board',
    intro: 'The current status of SRCA’s published projects and businesses, updated from field entries our team has reviewed.',
  }),
  { key: 'project_board.empty', page: PAGE, section: CARD, label: 'Message when no projects are published', type: 'text', default: 'No published projects yet.', maxLength: 160, required: true },
  {
    key: 'project_board.card.next_due',
    page: PAGE,
    section: CARD,
    label: 'When the next check-in is due',
    type: 'text',
    default: 'Next check-in due {month}',
    maxLength: 60,
    required: true,
    help: '{month} is replaced by the month of the next check-in.',
  },
  {
    key: 'project_board.card.last_update',
    page: PAGE,
    section: CARD,
    label: 'When the project last had an approved update',
    type: 'text',
    default: 'Last approved update {date}',
    maxLength: 60,
    required: true,
    help: '{date} is replaced by the date of the latest approved field entry.',
  },
  { key: 'project_board.card.help', page: PAGE, section: CARD, label: 'Button to offer help with a project', type: 'text', default: 'Help with this project', maxLength: 40, required: true },
];

export const lists = [];
