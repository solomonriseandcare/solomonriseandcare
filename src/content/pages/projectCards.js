// CMS registry declarations: the words on a project card and the project status words.
// Every project's figures and dates come from data; the labels around them, with their
// {count}, {target}, {what}, {month}, {year} and {date} tokens, are text.
//
// The project card is one template (src/views/partials/public/data/project-card.ejs)
// shown on the three Our work pages; its progress line is also on Our impact's cards and
// a project page's Progress card, and the status words label project pages too, so the
// owner words a card, a status or a progress line once, here. (These used to live
// with the public Project board page, removed at the team's request on 2026-12-01.)

// "Project cards" is shared by several editor views (Our impact and each Our work
// page list it in their registryPages), and its changes are counted on none of them
// alone (website-editor.js websiteViews), so the same draft is not shown three times.
const PAGE = 'Project cards';
const CARD = 'Project cards (Our work and Our impact pages, a project’s Progress)';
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
  // A project's progress (brief 2.3.5; DECISIONS "Project progress: a goal or
  // ongoing"): a goal reads "105 of 150 wash stations built" with a bar, optionally
  // "by December 2027"; without a goal the line follows the project's status. The old
  // check-in percentages (project_card.progress_completion, progress_on_schedule) and
  // the next check-in month (project_card.next_due) are gone: their stored rows stay,
  // undeclared, like any retired key.
  {
    key: 'project_card.progress_goal',
    page: PAGE,
    section: CARD,
    label: 'Progress line for projects working toward a goal',
    type: 'text',
    default: '{count} of {target} {what}',
    maxLength: 80,
    required: true,
    help: '{count} is the approved total so far, {target} the goal and {what} the name of the number counted, for example "105 of 150 wash stations built". The goal is set in Projects → the project → Progress.',
  },
  {
    key: 'project_card.progress_goal_by',
    page: PAGE,
    section: CARD,
    label: 'When a goal should be reached (after the progress line)',
    type: 'text',
    default: 'by {month}',
    maxLength: 40,
    required: true,
    help: '{month} is the goal’s target month, for example "December 2027". Shown only when the project has a target date.',
  },
  {
    key: 'project_card.progress_ongoing',
    page: PAGE,
    section: CARD,
    label: 'Progress line for ongoing projects',
    type: 'text',
    default: 'Ongoing since {year}',
    maxLength: 60,
    required: true,
    help: '{year} is the year the project started. Shown for active and paused projects without a goal.',
  },
  { key: 'project_card.progress_none', page: PAGE, section: CARD, label: 'Progress line for planned projects (no goal set)', type: 'text', default: 'Progress not measured yet', maxLength: 60, required: true },
  {
    key: 'project_card.last_update',
    page: PAGE,
    section: CARD,
    label: 'When the project last had an approved update',
    type: 'text',
    default: 'Last approved update {date}',
    maxLength: 60,
    required: true,
    help: '{date} is replaced by the date of the latest approved field entry. Also shown under an ongoing project’s progress on Our impact and the project page.',
  },
  { key: 'project_card.help', page: PAGE, section: CARD, label: 'Button to offer help with a project', type: 'text', default: 'Help with this project', maxLength: 40, required: true },

  status('planned', 'Planned'),
  status('active', 'Active'),
  status('completed', 'Completed'),
  status('paused', 'Paused'),
];

export const lists = [];
