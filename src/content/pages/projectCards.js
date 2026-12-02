// CMS registry declarations: the words on a project card and the project status words.
// Every project's figures and dates come from data; the labels around them, with their
// {count}, {month} and {date} tokens, are text.
//
// The project card is one template (src/views/partials/public/data/project-card.ejs)
// shown on the three Our work pages, and the status words also label project pages, so
// the owner words a card, a status or a progress line once, here. (These used to live
// with the public Project board page, removed at the team's request on 2026-12-01.)

const PAGE = 'Project cards';
const CARD = 'Project cards (on the Our work pages)';
const STATUS = 'Project status words (used on every project)';

const status = (key, text) => ({
  key: `project_card.status.${key}`,
  page: PAGE,
  section: STATUS,
  label: `Status: ${text}`,
  type: 'text',
  default: text,
  maxLength: 30,
  required: true,
});

export const blocks = [
  { key: 'project_card.featured', page: PAGE, section: CARD, label: 'Star label on projects featured on the home page map', type: 'text', default: 'Featured on the map', maxLength: 40, required: true },
  {
    key: 'project_card.progress_completion',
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
    key: 'project_card.progress_on_schedule',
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
  { key: 'project_card.progress_none', page: PAGE, section: CARD, label: 'Progress line before anything can be measured', type: 'text', default: 'Progress not measured yet', maxLength: 60, required: true },
  {
    key: 'project_card.next_due',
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
    key: 'project_card.last_update',
    page: PAGE,
    section: CARD,
    label: 'When the project last had an approved update',
    type: 'text',
    default: 'Last approved update {date}',
    maxLength: 60,
    required: true,
    help: '{date} is replaced by the date of the latest approved field entry.',
  },
  { key: 'project_card.help', page: PAGE, section: CARD, label: 'Button to offer help with a project', type: 'text', default: 'Help with this project', maxLength: 40, required: true },

  status('planned', 'Planned'),
  status('active', 'Active'),
  status('completed', 'Completed'),
  status('paused', 'Paused'),
];

export const lists = [];
