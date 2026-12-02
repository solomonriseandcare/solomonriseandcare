// CMS registry declarations: each project's public page, /projects/:slug (§6.3). The
// heading, summary and goals are the project's own publishable text (project_versions)
// and render with data-cms-source; these are the words shared by every project page.
//
// The check-in plan is written in plain words ("Checks in monthly with a photo and
// attendance", §6.3). Its sentence is assembled from the pieces below plus data (the
// plan's schedule and the numbers' labels from the metric definitions), so the owner
// can reword every fixed part without the sentence ever stating a number by hand.

import { heading } from './_page.js';

const PAGE = 'Project pages';
const PLAN = 'Check-in plan';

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

const COUNT_HELP = '{count} is filled in from the plan.';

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
  text('project.goals.empty', 'Goals', 'Text shown while a project has no goals written', 'Goals for this project will be published here soon.', { maxLength: 200 }),

  heading({ key: 'project.progress.heading', page: PAGE, section: 'Progress', text: 'Progress' }),

  // --- Check-in plan in plain words ---------------------------------------------------
  heading({ key: 'project.plan.heading', page: PAGE, section: PLAN, text: 'How we check in' }),
  text(
    'project.plan.intro',
    PLAN,
    'Sentence under the check-in plan heading',
    'Our field team reports on this project on a regular plan. Each report is reviewed by our team before it counts on this page.',
    { maxLength: 300 },
  ),
  text('project.plan.empty', PLAN, 'Text shown while a project has no check-in plan', 'The check-in plan for this project will be shown here soon.', { maxLength: 200 }),
  text('project.plan.once_start', PLAN, 'A one-time check-in when the project starts', 'Checks in once, when the project starts'),
  text('project.plan.once_after', PLAN, 'A one-time check-in some days after the project starts', 'Checks in once, {count} days after the project starts', { help: COUNT_HELP }),
  text('project.plan.weekly', PLAN, 'A check-in every week', 'Checks in weekly'),
  text('project.plan.weekly_n', PLAN, 'A check-in every few weeks', 'Checks in every {count} weeks', { help: COUNT_HELP }),
  text('project.plan.monthly', PLAN, 'A check-in every month', 'Checks in monthly'),
  text('project.plan.monthly_n', PLAN, 'A check-in every few months (also every 3 months)', 'Checks in every {count} months', { help: COUNT_HELP }),
  text('project.plan.yearly', PLAN, 'A check-in every year', 'Checks in yearly'),
  text('project.plan.yearly_n', PLAN, 'A check-in every few years', 'Checks in every {count} years', { help: COUNT_HELP }),
  text('project.plan.with', PLAN, 'Word before what each check-in includes', 'with', { maxLength: 20 }),
  text('project.plan.and', PLAN, 'Word before the last thing in a list', 'and', { maxLength: 20 }),
  text('project.plan.photo', PLAN, 'One photo, inside the sentence', 'a photo', { maxLength: 40 }),
  text('project.plan.photos', PLAN, 'Several photos, inside the sentence', '{count} photos', { maxLength: 40, help: COUNT_HELP }),
  text('project.plan.report', PLAN, 'A written report, inside the sentence', 'a written report', { maxLength: 40 }),

  // --- Recent check-ins (no names, §6.3) ----------------------------------------------
  heading({ key: 'project.checkins.heading', page: PAGE, section: 'Recent check-ins', text: 'Recent check-ins' }),
  text('project.checkins.due', 'Recent check-ins', 'When a check-in was due', 'Due {date}', { maxLength: 40, help: '{date} is replaced by the due date.' }),
  text('project.checkins.done', 'Recent check-ins', 'Label on a check-in that was done', 'Done', { maxLength: 30 }),
  text('project.checkins.overdue', 'Recent check-ins', 'Label on a check-in that was missed', 'Overdue', { maxLength: 30 }),
  // Only done and overdue check-ins are listed, so "none due yet" could be untrue while
  // one is due now or waiting for review.
  text('project.checkins.empty', 'Recent check-ins', 'Text shown while no check-in is done or overdue', 'No check-ins to show yet.', { maxLength: 200 }),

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
  // A field app entry with photos only (brief 1.4); shown only with a photo the website
  // may use (loadUpdates in src/routes/public.js).
  text('project.updates.type.photos', 'Field updates', 'Name of an update with photos only', 'Photos', { maxLength: 40 }),
  text('project.updates.date', 'Field updates', 'The date on each update', '{date}', { maxLength: 40, help: '{date} is the day of the visit, for example "Nov 30, 2026".' }),
  text('project.updates.previous', 'Field updates', 'Button to show earlier updates', 'Earlier updates', { maxLength: 40 }),
  text('project.updates.next', 'Field updates', 'Button to show later updates', 'Later updates', { maxLength: 40 }),
  heading({ key: 'project.stories.heading', page: PAGE, section: 'Stories', text: 'Stories' }),
  // Used by every story on every page: the person is named only when their consent
  // allows it (§5.2); otherwise this line is left out.
  text('project.stories.name', 'Stories', 'Line naming the person a story is about (only when they agreed to be named)', '— {name}', {
    maxLength: 60,
    help: '{name} is replaced by the name the person agreed to show.',
  }),

  // --- The business, for job-creation projects ----------------------------------------
  heading({ key: 'project.business.heading', page: PAGE, section: 'Business', text: 'The business' }),
  text('project.business.link', 'Business', 'Link to the business’s own page', 'See the business page', { maxLength: 40 }),

  { key: 'project.help.label', page: PAGE, section: 'Help with this project', label: 'Button to offer help with this project', type: 'text', default: 'Help with this project', maxLength: 40, required: true },
];

export const lists = [];
