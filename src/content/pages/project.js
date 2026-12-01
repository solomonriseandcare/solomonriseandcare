// CMS registry declarations: each project's public page, /projects/:slug (§6.3). The
// heading and summary are the project's own publishable text (project_versions) and
// render with data-cms-source; these are the words shared by every project page.

import { heading } from './_page.js';

const PAGE = 'Project pages';

export const blocks = [
  {
    key: 'project.meta.title',
    page: PAGE,
    section: 'Search results and browser tab',
    label: 'Page title in the browser tab',
    type: 'text',
    default: '{name}',
    maxLength: 60,
    required: true,
    help: '{name} is replaced by the project name.',
  },
  {
    key: 'project.meta.description',
    page: PAGE,
    section: 'Search results and browser tab',
    label: 'Short description shown in search results',
    type: 'text',
    default: '{name}, {area}: a project of Solomon Rise & Care Association (SRCA).',
    maxLength: 160,
    required: true,
    help: '{name} is replaced by the project name and {area} by its area.',
  },
  heading({ key: 'project.goals.heading', page: PAGE, section: 'Goals', text: 'Goals' }),
  heading({ key: 'project.plan.heading', page: PAGE, section: 'Check-in plan', text: 'How we check in' }),
  heading({ key: 'project.results.heading', page: PAGE, section: 'Results', text: 'Results' }),
  heading({ key: 'project.photos.heading', page: PAGE, section: 'Photos', text: 'Photos' }),
  heading({ key: 'project.stories.heading', page: PAGE, section: 'Stories', text: 'Stories' }),
  { key: 'project.help.label', page: PAGE, section: 'Help with this project', label: 'Button to offer help with this project', type: 'text', default: 'Help with this project', maxLength: 40, required: true },
];

export const lists = [];
