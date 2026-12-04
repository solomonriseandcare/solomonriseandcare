// CMS registry declarations: each project's public page, /projects/:slug (§6.3). The
// heading and summary are the project's own publishable text (project_versions) and
// render with data-cms-source; these are the words shared by every project page.
//
// The goals, the check-in plan, recent check-ins, the stories heading and the business
// section left the page (DECISIONS §49); their declarations were removed from the
// registry (LC-1); their database rows are kept, as §49 keeps retired words.
//
// The map on a project page shows only the project's public, area-level location
// (projects.public_lat/public_lon on a coarse grid), never a field entry's exact GPS;
// only its heading is a word here.

import { heading } from './_page.js';

const PAGE = 'Project pages';

const text = (key, section, label, value, { maxLength = 80, help } = {}) => ({
  key,
  page: PAGE,
  section,
  label,
  type: 'text',
  default: value,
  maxLength,
  required: true,
  ...(help ? { help } : {}),
});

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

  heading({ key: 'project.progress.heading', page: PAGE, section: 'Progress', text: 'Progress' }),

  // --- Results, photos, stories -------------------------------------------------------
  heading({ key: 'project.results.heading', page: PAGE, section: 'Results', text: 'Results' }),
  text('project.results.empty', 'Results', 'Text shown while a project has no results to show', 'Results will appear here once SRCA publishes figures for this project.', { maxLength: 200 }),
  heading({ key: 'project.photos.heading', page: PAGE, section: 'Photos', text: 'Photos' }),
  text('project.photos.alt', 'Photos', 'Description read out for a photo that has none of its own', 'Photo from {project}', {
    maxLength: 120,
    help: '{project} is replaced by the project name. Better: give each photo its own description.',
  }),
  // The photo slider on the project dashboard (user request, 2026-12-01).
  text('project.photos.previous', 'Photos', 'Button to show the previous photo', 'Previous photo', { maxLength: 40 }),
  text('project.photos.next', 'Photos', 'Button to show the next photo', 'Next photo', { maxLength: 40 }),
  text('project.photos.count', 'Photos', 'Which photo is showing', '{n} of {total}', { maxLength: 40, help: '{n} is the photo showing and {total} how many there are.' }),
  heading({ key: 'project.location.heading', page: PAGE, section: 'Location', text: 'Location' }),
  // The carousel of approved field updates at the foot of the page (user request, 2026-12-01).
  heading({ key: 'project.updates.heading', page: PAGE, section: 'Field updates', text: 'Field updates' }),
  text('project.updates.type.visit', 'Field updates', 'Name of a site-visit update', 'Site visit', { maxLength: 40 }),
  text('project.updates.type.people_served', 'Field updates', 'Name of an update counting the people served', 'People served', { maxLength: 40 }),
  text('project.updates.type.business_metrics', 'Field updates', 'Name of an update with a business’s numbers', 'Business numbers', { maxLength: 40 }),
  text('project.updates.type.photos', 'Field updates', 'Name of an update with photos only', 'Photos', { maxLength: 40 }),
  text('project.updates.removed', 'Field updates', 'Word after a figure that was removed or lost (a field worker’s minus number)', 'Removed', { maxLength: 40 }),
  text('project.updates.date', 'Field updates', 'The date on each update', '{date}', { maxLength: 40, help: '{date} is the day of the visit, for example "Nov 30, 2026".' }),
  text('project.updates.previous', 'Field updates', 'Button to show earlier updates', 'Earlier updates', { maxLength: 40 }),
  text('project.updates.next', 'Field updates', 'Button to show later updates', 'Later updates', { maxLength: 40 }),
  // Used by every story on every page: the person is named only when their consent
  // allows it (§5.2); otherwise this line is left out.
  text('project.stories.name', 'Stories', 'Line naming the person a story is about (only when they agreed to be named)', '— {name}', {
    maxLength: 60,
    help: '{name} is replaced by the name the person agreed to show.',
  }),

  { key: 'project.help.label', page: PAGE, section: 'Help with this project', label: 'Button to offer help with this project', type: 'text', default: 'Help with this project', maxLength: 40, required: true },
];

export const lists = [];
