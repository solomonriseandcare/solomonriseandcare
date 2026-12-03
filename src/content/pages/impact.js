// CMS registry declarations: Our impact, plus the wording every figure from field data
// carries wherever it appears (Our work, project and business pages, Home).
//
// Our impact itself is three headline figures in the header (user decision, 2026-12-01:
// the "Results so far" table was removed; since final polish R32 an admin chooses which
// indicator each figure shows, so they are no longer fixed to one area each), every published
// project with its tags and a filter by tag, 12 to a page with page numbers under them
// (DECISIONS §151), then recent stories. The figures are
// counted from data (v_public_results), never typed; staff change only their words.
//
// The shared figure wording is declared once here rather than per page so the owner
// changes "As of {date}" in one place and no page can drift into a different phrasing
// of the same rule. Those keys keep the impact.results.* names they had in phase 1
// (other code and tests already use them); their editor page name says they are shared.

import { pageBasics, heading, heroImage } from './_page.js';

const PAGE = 'Our impact';
const TOP = 'Top of page';
const PROJECTS = 'Our projects';
const FIGURES = 'Figures from field data (used on many pages)';

export const blocks = [
  ...pageBasics({
    prefix: 'impact',
    page: PAGE,
    title: 'Our impact',
    description: 'The people SRCA reaches and the projects it runs across the Solomon Islands.',
    heading: 'Our impact',
    image: heroImage('impact'),
  }),
  // The three headline figures in the header (their words are declared with Home's,
  // in home.js, as one wording serves both pages).
  { key: 'impact.figures.label', page: PAGE, section: TOP, label: 'Name of the headline figures for screen readers', type: 'text', default: 'Our impact in numbers', maxLength: 60, required: true },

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
    help: '{count} is replaced by the number of projects shown. Used when they all fit on one page.',
  },
  // The list shows 12 projects a page (Julian, 2026-12-03; DECISIONS §151). When the
  // filter's projects take more than one page, the count line says which of them this
  // page shows, and a pager under the cards leads to the others.
  {
    key: 'impact.projects.range',
    page: PAGE,
    section: PROJECTS,
    label: 'Line saying which projects this page shows, when they take more than one page',
    type: 'text',
    default: 'Showing {from}–{to} of {count} projects',
    maxLength: 80,
    required: true,
    help: '{from} and {to} are replaced by the first and last project on this page, {count} by how many the filter shows in all.',
  },
  { key: 'impact.projects.pages_label', page: PAGE, section: PROJECTS, label: 'Name of the page numbers under the projects, for screen readers', type: 'text', default: 'Project pages', maxLength: 60, required: true },
  { key: 'impact.projects.previous', page: PAGE, section: PROJECTS, label: 'Link to the previous page of projects', type: 'text', default: 'Previous', maxLength: 30, required: true },
  { key: 'impact.projects.next', page: PAGE, section: PROJECTS, label: 'Link to the next page of projects', type: 'text', default: 'Next', maxLength: 30, required: true },
  {
    key: 'impact.projects.page',
    page: PAGE,
    section: PROJECTS,
    label: 'Name of each page number, for screen readers',
    type: 'text',
    default: 'Page {page}',
    maxLength: 40,
    required: true,
    help: '{page} is replaced by the page’s number, which is what the button shows.',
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
  { key: 'impact.projects.open', page: PAGE, section: PROJECTS, label: 'Link on each project card', type: 'text', default: 'See project', maxLength: 30, required: true },

  // --- Wording around every figure (shared) ------------------------------------------
  {
    key: 'impact.results.as_of',
    page: FIGURES,
    section: 'Date line',
    label: 'Date line under each figure (the three headline figures too)',
    type: 'text',
    default: 'As of {date}',
    maxLength: 60,
    required: true,
    // Final polish R32: the three headline figures on Home and Our impact carry this
    // line too, as the brand guide asks for every result ("show current, approved
    // results with an as-of date").
    help: '{date} is replaced by the date of the newest reviewed entry counted.',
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
