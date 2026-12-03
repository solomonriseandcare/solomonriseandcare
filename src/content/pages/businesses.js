// CMS registry declarations: Our businesses, the list (/our-businesses) and each
// business's page (/our-businesses/:slug) (§6.3). A business's name, description and
// photo are its own publishable record (business_profiles, §5.2), and its figures come
// only from approved metric values (v_business_figures); this file holds the words
// around them. The "As of {date}" line is the shared impact.results.as_of (impact.js).

import { pageBasics, heading, heroImage } from './_page.js';

const PAGE = 'Our businesses';
// Must match the 'Business pages' entry in PAGE_ORDER (src/services/approvals-website.js)
// and the registryPages of the 'business-page' view in src/services/website-editor.js,
// or the business pages drop out of the Website editor.
const PROFILE = 'Business pages';

const stage = (key, text) => ({
  key: `businesses.stage.${key}`,
  page: PROFILE,
  section: 'Details',
  label: `Stage: ${text}`,
  type: 'text',
  default: text,
  maxLength: 40,
  required: true,
});

export const blocks = [
  ...pageBasics({
    prefix: 'businesses',
    page: PAGE,
    title: 'Our businesses',
    description: 'The small businesses Solomon Rise & Care Association (SRCA) has started in the Solomon Islands.',
    heading: 'Our businesses',
    image: heroImage('businesses'),
  }),
  { key: 'businesses.empty', page: PAGE, section: 'List of businesses', label: 'Message when no businesses are published yet', type: 'text', default: 'SRCA’s first businesses, a café and shave ice shop and a farm, are being planned now. Each will be listed here when it opens.', maxLength: 160, required: true },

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
  heading({ key: 'businesses.profile.figures_heading', page: PROFILE, section: 'Figures', text: 'How the business is doing' }),
  { key: 'businesses.profile.people_employed', page: PROFILE, section: 'Figures', label: 'Label for the number of people employed', type: 'text', default: 'People employed', maxLength: 60, required: true },
  { key: 'businesses.profile.self_sustaining', page: PROFILE, section: 'Figures', label: 'Label for progress toward self-sustaining', type: 'text', default: 'Progress toward self-sustaining', maxLength: 60, required: true },
  { key: 'businesses.profile.not_reported', page: PROFILE, section: 'Figures', label: 'Text shown when a figure has not been reported', type: 'text', default: 'Not reported yet', maxLength: 60, required: true },
  {
    key: 'businesses.profile.started_on',
    page: PROFILE,
    section: 'Details',
    label: 'Line with the date the business started',
    type: 'text',
    default: 'Started {date}',
    maxLength: 40,
    required: true,
    help: '{date} is replaced by the start date.',
  },
  { key: 'businesses.profile.stage', page: PROFILE, section: 'Details', label: 'Label before the business stage', type: 'text', default: 'Stage:', maxLength: 40, required: true },
  stage('training', 'Training'),
  stage('operating', 'Operating'),
  stage('community_run', 'Run by the community'),
  heading({ key: 'businesses.profile.photos_heading', page: PROFILE, section: 'Photos', text: 'Photos' }),
  heading({ key: 'businesses.profile.stories_heading', page: PROFILE, section: 'Stories', text: 'Stories' }),
  { key: 'businesses.profile.project_link', page: PROFILE, section: 'Links', label: 'Link to the business’s project page', type: 'text', default: 'See the project’s progress', maxLength: 40, required: true },
  { key: 'businesses.profile.help', page: PROFILE, section: 'Links', label: 'Button to offer help with a business', type: 'text', default: 'Help with this business', maxLength: 40, required: true },
];

export const lists = [];
