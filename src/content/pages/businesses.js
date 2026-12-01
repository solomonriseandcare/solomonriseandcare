// CMS registry declarations: Our businesses, the list (/our-businesses) and each
// business's page (/our-businesses/:slug) (§6.3). A business's name, description and
// photo are its own publishable record (business_profiles, §5.2), and its figures come
// only from approved metric values; this file holds the words around them.

import { pageBasics, heading, SEED } from './_page.js';

const PAGE = 'Our businesses';
const PROFILE = 'Business pages';

export const blocks = [
  ...pageBasics({
    prefix: 'businesses',
    page: PAGE,
    title: 'Our businesses',
    description: 'The small businesses Solomon Rise & Care Association (SRCA) has started in the Solomon Islands.',
    heading: 'Our businesses',
    intro: SEED.jobCreation,
  }),
  { key: 'businesses.empty', page: PAGE, section: 'List of businesses', label: 'Message when no businesses are published yet', type: 'text', default: 'No published businesses yet.', maxLength: 160, required: true },

  {
    key: 'businesses.profile.meta_title',
    page: PROFILE,
    section: 'Search results and browser tab',
    label: 'Page title in the browser tab',
    type: 'text',
    default: '{name}',
    maxLength: 60,
    required: true,
    help: '{name} is replaced by the business name.',
  },
  {
    key: 'businesses.profile.meta_description',
    page: PROFILE,
    section: 'Search results and browser tab',
    label: 'Short description shown in search results',
    type: 'text',
    default: '{name}: a business started by Solomon Rise & Care Association (SRCA).',
    maxLength: 160,
    required: true,
    help: '{name} is replaced by the business name.',
  },
  { key: 'businesses.profile.people_employed', page: PROFILE, section: 'Figures', label: 'Label for the number of people employed', type: 'text', default: 'People employed', maxLength: 60, required: true },
  { key: 'businesses.profile.self_sustaining', page: PROFILE, section: 'Figures', label: 'Label for progress toward self-sustaining', type: 'text', default: 'Progress toward self-sustaining', maxLength: 60, required: true },
  { key: 'businesses.profile.not_reported', page: PROFILE, section: 'Figures', label: 'Text shown when a figure has not been reported', type: 'text', default: 'Not reported yet', maxLength: 60, required: true },
  { key: 'businesses.profile.started_on', page: PROFILE, section: 'Details', label: 'Label for the start date', type: 'text', default: 'Started', maxLength: 40, required: true },
  { key: 'businesses.profile.stage', page: PROFILE, section: 'Details', label: 'Label for the business stage', type: 'text', default: 'Stage', maxLength: 40, required: true },
  heading({ key: 'businesses.profile.stories_heading', page: PROFILE, section: 'Stories', text: 'Stories' }),
];

export const lists = [];
