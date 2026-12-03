// CMS registry declarations: the three Our work pages, /our-work/:pillar (§6.3).
// Keys use the pillar's database key (education, basic_needs, jobs; §5.2 seed) so a
// template can build them from the pillar row: `our_work.${pillar.key}.hero.title`.
// Each pillar's goals are SRCA's to set, so they ship as placeholders (§8.8).
//
// The registry page names ("Our work – Education") must match the pillar names in the
// database: the Website editor builds each Our work view from the pillars table as
// "Our work – <pillar name>" (services/website-editor.js), so renaming a pillar on the
// Data screen without renaming it here detaches its page's words from its view.
//
// Only what differs per pillar (heading, introduction, goals) is declared three times.
// The section headings and empty-state sentences are one set shared by the three
// pages: the owner words "Projects" once, and a pillar added later through the Data
// screen still gets a complete page.

import { pageBasics, placeholderRich, heading, heroImage } from './_page.js';

const PILLARS = [
  {
    key: 'education',
    name: 'Education',
    description: 'SRCA’s work in education in the Solomon Islands.',
    image: 'education',
  },
  {
    key: 'basic_needs',
    name: 'Basic human needs',
    description: 'SRCA’s work on basic human needs, such as clean water and shelter, in the Solomon Islands.',
    image: 'basic-needs',
  },
  {
    key: 'jobs',
    name: 'Job creation',
    description: 'SRCA’s work creating jobs in the Solomon Islands through small businesses.',
    image: 'job-creation',
  },
];

const SHARED = 'Our work (all three pages)';

const perPillar = PILLARS.flatMap((p) => {
  const page = `Our work – ${p.name}`;
  const prefix = `our_work.${p.key}`;
  return [
    ...pageBasics({ prefix, page, title: p.name, description: p.description, heading: p.name, image: heroImage(p.image) }),
    placeholderRich({
      key: `${prefix}.goals.body`,
      page,
      section: 'Goals',
      label: `Goals for ${p.name.toLowerCase()}`,
      sentence: 'Our goals for this area of work will be published here soon.',
      help: 'What SRCA aims to achieve in this area. Numbers about results come from field data, so leave them out here.',
    }),
  ];
});

export const blocks = [
  ...perPillar,
  heading({ key: 'our_work.common.goals_heading', page: SHARED, section: 'Goals', text: 'Our goals' }),
  heading({ key: 'our_work.common.projects_heading', page: SHARED, section: 'Projects', text: 'Projects' }),
  {
    key: 'our_work.common.projects_empty',
    page: SHARED,
    section: 'Projects',
    label: 'Message when an area has no published projects yet',
    type: 'text',
    default: 'Projects in this area will appear here once they are published.',
    maxLength: 200,
    required: true,
  },
  heading({ key: 'our_work.common.stories_heading', page: SHARED, section: 'Stories', text: 'Stories' }),
  {
    key: 'our_work.common.stories_empty',
    page: SHARED,
    section: 'Stories',
    label: 'Message when an area has no published stories yet',
    type: 'text',
    default: 'Stories from this area will appear here once they are published.',
    maxLength: 200,
    required: true,
  },
  heading({ key: 'our_work.common.results_heading', page: SHARED, section: 'Results', text: 'Results' }),
  {
    key: 'our_work.common.results_empty',
    page: SHARED,
    section: 'Results',
    label: 'Message when an area has no results to show yet',
    type: 'text',
    // Not "once field entries have been reviewed": an area can have reviewed entries and
    // still no figure, until SRCA approves a number for the website (§9.6).
    default: 'Results for this area will appear here once SRCA publishes figures for it.',
    maxLength: 200,
    required: true,
  },
];

export const lists = [];
