// CMS registry declarations: Our impact (§6.3), plus the wording every figure from
// field data carries wherever it appears (Our impact, Our work, project and business
// pages). The figures themselves come from approved field data (v_public_results,
// v_project_results, v_business_figures; §2.2) and are never text: editors change only
// the words around them, including the "As of" and "Based on" lines (§8.1).
//
// The figure wording is declared once here rather than per page so the owner changes
// "As of {date}" in one place and no page can drift into a different phrasing of the
// same rule. Those keys keep the impact.results.* names they had in phase 1 (other
// code and tests already use them); their editor page name says they are shared.

import { pageBasics, heading, SEED } from './_page.js';

const PAGE = 'Our impact';
const RESULTS = 'Results';
const FIGURES = 'Figures from field data (used on many pages)';

export const blocks = [
  ...pageBasics({
    prefix: 'impact',
    page: PAGE,
    title: 'Our impact',
    description: 'Results of SRCA’s work in the Solomon Islands, counted from field entries our team has reviewed.',
    heading: 'Our impact',
    intro: 'Every figure on this page is counted from field entries our team has reviewed, and shows the date it is current to.',
  }),

  // --- Headline results --------------------------------------------------------------
  heading({ key: 'impact.results.heading', page: PAGE, section: RESULTS, text: 'Results so far' }),
  {
    key: 'impact.results.empty',
    page: PAGE,
    section: RESULTS,
    label: 'Message when there are no results to show yet',
    type: 'text',
    // Reviewed entries alone don't make a figure: SRCA also approves the number for the
    // website (§9.6), so the sentence names that step rather than the review.
    default: 'Results will appear here once SRCA publishes figures from its field work.',
    maxLength: 200,
    required: true,
  },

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

  // --- Our work cards (the footer's "Our work" link lands here) ----------------------
  heading({ key: 'impact.our_work.heading', page: PAGE, section: 'Our work', text: 'Our work' }),
  {
    key: 'impact.our_work.intro',
    page: PAGE,
    section: 'Our work',
    label: 'Sentence under the Our work heading',
    type: 'text',
    default: 'SRCA works in three areas. Each has its own page with its projects, stories and results.',
    maxLength: 240,
    required: false,
    help: 'Each card below uses the heading and introduction of that area’s own page.',
  },

  // --- Our businesses ----------------------------------------------------------------
  heading({ key: 'impact.businesses.heading', page: PAGE, section: 'Our businesses', text: 'Our businesses' }),
  { key: 'impact.businesses.text', page: PAGE, section: 'Our businesses', label: 'Text about SRCA’s businesses', type: 'text', default: SEED.jobCreation, maxLength: 400, required: false },
  { key: 'impact.businesses.link', page: PAGE, section: 'Our businesses', label: 'Button to the Our businesses page', type: 'text', default: 'See our businesses', maxLength: 40, required: true },

  // --- Map tour ----------------------------------------------------------------------
  heading({ key: 'impact.map.heading', page: PAGE, section: 'Map', text: 'See our projects on the map' }),
  {
    key: 'impact.map.text',
    page: PAGE,
    section: 'Map',
    label: 'Text about the map tour',
    type: 'text',
    default: 'The map on our home page shows our featured projects, with locations shown at area level only.',
    maxLength: 240,
    required: false,
  },
  { key: 'impact.map.link', page: PAGE, section: 'Map', label: 'Button to the map tour on the home page', type: 'text', default: 'Explore the map', maxLength: 40, required: true },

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
