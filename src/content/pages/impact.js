// CMS registry declarations: Our impact, plus the wording every figure from field data
// carries wherever it appears (Our work, project and business pages, Home).
//
// Our impact itself is three headline figures (people reached, projects, and a third
// the team will choose later), every published project with its tags and a filter by
// tag, then recent stories. The figures are counted from data (v_public_results and
// the published projects), never typed; editors change only the words around them.
//
// The shared figure wording is declared once here rather than per page so the owner
// changes "As of {date}" in one place and no page can drift into a different phrasing
// of the same rule. Those keys keep the impact.results.* names they had in phase 1
// (other code and tests already use them); their editor page name says they are shared.

import { pageBasics, heading } from './_page.js';

const PAGE = 'Our impact';
const TOP = 'Top of page';
const KEY_FIGURES = 'Key figures';
const PROJECTS = 'Our projects';
const FIGURES = 'Figures from field data (used on many pages)';

export const blocks = [
  ...pageBasics({
    prefix: 'impact',
    page: PAGE,
    title: 'Our impact',
    description: 'The people SRCA reaches and the projects it runs across the Solomon Islands.',
    heading: 'Our impact',
  }),
  // Shown behind the heading under a dark wash, so the white heading always reads. The
  // default is a village waterfront with no identifiable people (§2.5).
  {
    key: 'impact.hero.image',
    page: PAGE,
    section: TOP,
    label: 'Picture behind the heading',
    type: 'image',
    default: { src: '/img/impact-hero.jpg', alt: '', width: 1600, height: 1200, decorative: true },
    help: 'A wide photo works best; it is darkened so the heading stays readable. Use a photo the people in it agreed to share.',
  },

  // --- Key figures -------------------------------------------------------------------
  { key: 'impact.figures.label', page: PAGE, section: KEY_FIGURES, label: 'Name of the figures for screen readers', type: 'text', default: 'Our impact in numbers', maxLength: 60, required: true },
  {
    key: 'impact.figures.people',
    page: PAGE,
    section: KEY_FIGURES,
    label: 'Words under the number of people reached',
    type: 'text',
    default: 'People reached',
    maxLength: 40,
    required: true,
    help: 'The number is the approved “people served” figure from field entries.',
  },
  {
    key: 'impact.figures.projects',
    page: PAGE,
    section: KEY_FIGURES,
    label: 'Words under the number of projects',
    type: 'text',
    default: 'Projects',
    maxLength: 40,
    required: true,
    help: 'The number counts the projects shown on the website.',
  },
  {
    key: 'impact.figures.provinces',
    page: PAGE,
    section: KEY_FIGURES,
    label: 'Words under the third number',
    type: 'text',
    default: 'Provinces reached',
    maxLength: 40,
    required: true,
    help: 'For now the number counts the provinces that have a project on the website.',
  },

  // --- Our projects (the footer's "Our work" link lands here) ------------------------
  heading({ key: 'impact.projects.heading', page: PAGE, section: PROJECTS, text: 'Our projects' }),
  { key: 'impact.projects.filter_label', page: PAGE, section: PROJECTS, label: 'Name of the tag filter for screen readers', type: 'text', default: 'Filter projects by tag', maxLength: 60, required: true },
  { key: 'impact.projects.all', page: PAGE, section: PROJECTS, label: 'Filter button that shows every project', type: 'text', default: 'All projects', maxLength: 30, required: true },
  {
    key: 'impact.projects.count',
    page: PAGE,
    section: PROJECTS,
    label: 'Line saying how many projects the filter shows',
    type: 'text',
    default: 'Projects shown: {count}',
    maxLength: 60,
    required: true,
    help: '{count} is replaced by the number of projects shown.',
  },
  {
    key: 'impact.projects.no_match',
    page: PAGE,
    section: PROJECTS,
    label: 'Message when no project has the chosen tag',
    type: 'text',
    default: 'No projects have this tag yet.',
    maxLength: 120,
    required: true,
  },
  {
    key: 'impact.projects.empty',
    page: PAGE,
    section: PROJECTS,
    label: 'Message when no projects are published yet',
    type: 'text',
    default: 'Our projects will appear here once they are published.',
    maxLength: 200,
    required: true,
  },
  { key: 'impact.projects.open', page: PAGE, section: PROJECTS, label: 'Link on each project card', type: 'text', default: 'See the project', maxLength: 30, required: true },

  // --- Wording around every figure (shared) ------------------------------------------
  {
    key: 'impact.results.as_of',
    page: FIGURES,
    section: 'Date line',
    label: 'Date line under each figure',
    type: 'text',
    default: 'As of {date}',
    maxLength: 60,
    required: true,
    help: '{date} is replaced by the date of the newest reviewed entry counted.',
  },
  {
    key: 'impact.results.how_we_count',
    page: FIGURES,
    section: 'How we count this',
    label: 'Button that opens the explanation of a figure',
    type: 'text',
    default: 'How we count this',
    maxLength: 60,
    required: true,
  },
  {
    key: 'impact.results.definition_label',
    page: FIGURES,
    section: 'How we count this',
    label: 'Heading for what a figure means',
    type: 'text',
    default: 'What this number means',
    maxLength: 60,
    required: true,
  },
  {
    key: 'impact.results.counting_rule_label',
    page: FIGURES,
    section: 'How we count this',
    label: 'Heading for how a figure avoids counting twice',
    type: 'text',
    default: 'How we avoid counting twice',
    maxLength: 60,
    required: true,
  },
  {
    key: 'impact.results.based_on',
    page: FIGURES,
    section: 'How we count this',
    label: 'Line saying how many entries a figure comes from',
    type: 'text',
    default: 'Based on {n} reviewed field entries',
    maxLength: 80,
    required: true,
    help: '{n} is replaced by the number of entries.',
  },
  {
    key: 'impact.results.based_on_one',
    page: FIGURES,
    section: 'How we count this',
    label: 'The same line when a figure comes from a single entry',
    type: 'text',
    default: 'Based on 1 reviewed field entry',
    maxLength: 80,
    required: true,
  },
  {
    // Shown only to signed-in staff (§9.7 provenance), never to visitors.
    key: 'impact.results.source_link',
    page: FIGURES,
    section: 'How we count this',
    label: 'Staff-only link under each figure to the entries it comes from',
    type: 'text',
    default: 'Where does this number come from?',
    maxLength: 80,
    required: true,
  },

  // --- Recent stories ----------------------------------------------------------------
  heading({ key: 'impact.stories.heading', page: PAGE, section: 'Stories', text: 'Recent stories' }),
  {
    key: 'impact.stories.empty',
    page: PAGE,
    section: 'Stories',
    label: 'Message when no stories are published yet',
    type: 'text',
    default: 'Stories from our projects will appear here once they are published.',
    maxLength: 200,
    required: true,
  },
];

export const lists = [];
