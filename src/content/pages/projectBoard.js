// CMS registry declarations: the public Project board, /get-involved/project-board
// (§6.3). Every project's figures and dates come from data; the labels around them,
// with their {count}, {month} and {date} tokens, are text.
//
// The project card is one template (src/views/partials/public/data/project-card.ejs)
// shown on the board and on the three Our work pages, and the status words also label
// project pages, so the owner words a card, a status or a progress line once, here.

import { pageBasics } from './_page.js';

const PAGE = 'Project board';
const FILTERS = 'Filters';
const CARD = 'Project cards (also on the Our work pages)';
const STATUS = 'Project status words (used on every project)';

const status = (key, text) => ({
  key: `project_board.status.${key}`,
  page: PAGE,
  section: STATUS,
  label: `Status: ${text}`,
  type: 'text',
  default: text,
  maxLength: 30,
  required: true,
});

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

  // --- Filter chips (work as plain links without JavaScript) --------------------------
  { key: 'project_board.filters.label', page: PAGE, section: FILTERS, label: 'Name of the filters, read out by screen readers', type: 'text', default: 'Filter projects', maxLength: 60, required: true },
  { key: 'project_board.filters.pillar', page: PAGE, section: FILTERS, label: 'Label for the area-of-work filter', type: 'text', default: 'Area of work', maxLength: 40, required: true },
  { key: 'project_board.filters.status', page: PAGE, section: FILTERS, label: 'Label for the status filter', type: 'text', default: 'Status', maxLength: 40, required: true },
  { key: 'project_board.filters.province', page: PAGE, section: FILTERS, label: 'Label for the province filter', type: 'text', default: 'Province', maxLength: 40, required: true },
  { key: 'project_board.filters.all', page: PAGE, section: FILTERS, label: 'Filter choice that shows everything', type: 'text', default: 'All', maxLength: 20, required: true },
  {
    key: 'project_board.filters.count',
    page: PAGE,
    section: FILTERS,
    label: 'How many projects the filters show',
    type: 'text',
    default: 'Projects shown: {count}',
    maxLength: 60,
    required: true,
    help: '{count} is replaced by the number of projects shown.',
  },
  { key: 'project_board.filters.no_match', page: PAGE, section: FILTERS, label: 'Message when no project matches the filters', type: 'text', default: 'No projects match these filters.', maxLength: 160, required: true },
  { key: 'project_board.filters.clear', page: PAGE, section: FILTERS, label: 'Link that removes every filter', type: 'text', default: 'Show all projects', maxLength: 40, required: true },

  // --- Each card ----------------------------------------------------------------------
  { key: 'project_board.card.featured', page: PAGE, section: CARD, label: 'Star label on projects featured on the home page map', type: 'text', default: 'Featured on the map', maxLength: 40, required: true },
  {
    key: 'project_board.card.progress_completion',
    page: PAGE,
    section: CARD,
    label: 'Progress line for projects measured by completion',
    type: 'text',
    default: '{count}% complete',
    maxLength: 60,
    required: true,
    help: '{count} is replaced by the percentage, worked out from reviewed check-ins.',
  },
  {
    key: 'project_board.card.progress_on_schedule',
    page: PAGE,
    section: CARD,
    label: 'Progress line for ongoing projects, measured by check-ins sent and approved',
    type: 'text',
    default: '{count}% of check-ins on schedule',
    maxLength: 60,
    required: true,
    // The public bar counts approved check-ins only (§2.2, public_progress_pct), so the
    // help says so: an owner rewording the line from "sent" would mislead visitors.
    help: '{count} is replaced by the percentage of check-ins due in the last 12 months that were sent and approved by our team.',
  },
  { key: 'project_board.card.progress_none', page: PAGE, section: CARD, label: 'Progress line before anything can be measured', type: 'text', default: 'Progress not measured yet', maxLength: 60, required: true },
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

  status('planned', 'Planned'),
  status('active', 'Active'),
  status('completed', 'Completed'),
  status('paused', 'Paused'),
];

export const lists = [];
