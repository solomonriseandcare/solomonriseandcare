// CMS registry declarations: the three Our work pages, /our-work/:pillar (§6.3).
// Keys use the pillar's database key (education, basic_needs, jobs; §5.2 seed) so a
// template can build them from the pillar row: `our_work.${pillar.key}.hero.title`.
// Each pillar's goals are SRCA's to set, so they ship as placeholders (§8.8).

import { pageBasics, placeholderRich, heading, SEED } from './_page.js';

const PILLARS = [
  {
    key: 'education',
    name: 'Education',
    description: 'SRCA’s work in education in the Solomon Islands.',
    intro: 'Education is one of the three areas SRCA works in.',
  },
  {
    key: 'basic_needs',
    name: 'Basic human needs',
    description: 'SRCA’s work on basic human needs, such as clean water and shelter, in the Solomon Islands.',
    intro: 'Basic human needs, such as clean water and shelter, are one of the three areas SRCA works in.',
  },
  {
    key: 'jobs',
    name: 'Job creation',
    description: 'SRCA’s work creating jobs in the Solomon Islands through small businesses.',
    intro: SEED.jobCreation,
  },
];

export const blocks = PILLARS.flatMap((p) => {
  const page = `Our work – ${p.name}`;
  const prefix = `our_work.${p.key}`;
  return [
    ...pageBasics({ prefix, page, title: p.name, description: p.description, heading: p.name, intro: p.intro }),
    heading({ key: `${prefix}.goals.heading`, page, section: 'Goals', text: 'Our goals' }),
    placeholderRich({
      key: `${prefix}.goals.body`,
      page,
      section: 'Goals',
      label: `Goals for ${p.name.toLowerCase()}`,
      sentence: 'Our goals for this area of work will be published here soon.',
      help: 'What SRCA aims to achieve in this area. Numbers about results come from field data, so leave them out here.',
    }),
    heading({ key: `${prefix}.projects.heading`, page, section: 'Projects', text: 'Projects' }),
    heading({ key: `${prefix}.stories.heading`, page, section: 'Stories', text: 'Stories' }),
    heading({ key: `${prefix}.results.heading`, page, section: 'Results', text: 'Results' }),
  ];
});

export const lists = [];
