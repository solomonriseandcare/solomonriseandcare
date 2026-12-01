// CMS registry declarations: the Home page (§6.3 row 1), including the scroll-map
// tour's text (§7.1, default copy from §7.13). The tour's headline is two words that
// fly apart as the visitor scrolls, so instead of one hero.title it has two.

import { SEED } from './_page.js';

const PAGE = 'Home';
const TOP = 'Top of page (map tour)';
const TOUR = 'Map tour controls';

export const blocks = [
  {
    key: 'home.meta.title',
    page: PAGE,
    section: 'Search results and browser tab',
    label: 'Page title in the browser tab',
    type: 'text',
    default: 'Home',
    maxLength: 60,
    required: true,
    help: 'Short, so it fits in a browser tab. The site name is added after it.',
  },
  {
    key: 'home.meta.description',
    page: PAGE,
    section: 'Search results and browser tab',
    label: 'Short description shown in search results',
    type: 'text',
    default: 'Solomon Rise & Care Association (SRCA) is a nonprofit charitable association in the Solomon Islands working in education, basic human needs and job creation.',
    maxLength: 160,
    required: true,
  },
  { key: 'home.hero.kicker', page: PAGE, section: TOP, label: 'Small line above the big headline', type: 'text', default: 'Solomon Rise & Care Association', maxLength: 60, required: true },
  { key: 'home.hero.title_word_1', page: PAGE, section: TOP, label: 'Big headline, first word', type: 'text', default: 'Solomon', maxLength: 20, required: true, help: 'The two headline words move apart as visitors scroll, so keep each one short.' },
  { key: 'home.hero.title_word_2', page: PAGE, section: TOP, label: 'Big headline, second word', type: 'text', default: 'Islands', maxLength: 20, required: true },
  { key: 'home.hero.intro', page: PAGE, section: TOP, label: 'Mission sentence under the headline', type: 'text', default: SEED.mission, maxLength: 400, required: true },
  // §21.2's owner flow changes "the Home headline and hero image". No picture by
  // default: §6.4 allows only consented photos, and the six illustrations arrive with
  // the map tour (phase 5), so the hero shows nothing until the owner chooses one.
  {
    key: 'home.hero.image',
    page: PAGE,
    section: TOP,
    label: 'Picture at the top of the page',
    type: 'image',
    default: { src: null, alt: '' },
    help: 'A photo the people in it agreed to share. Leave it empty to show no picture.',
  },
  { key: 'home.hero.loading', page: PAGE, section: TOP, label: 'Message while the projects load', type: 'text', default: 'Loading projects…', maxLength: 60, required: true },
  { key: 'home.hero.pill_education', page: PAGE, section: TOP, label: 'Education button', type: 'link', default: { label: 'Education', href: '/our-work/education' }, maxLength: 30, required: true },
  { key: 'home.hero.pill_basic_needs', page: PAGE, section: TOP, label: 'Clean water and shelter button', type: 'link', default: { label: 'Clean water & shelter', href: '/our-work/basic-needs' }, maxLength: 30, required: true },
  { key: 'home.hero.pill_jobs', page: PAGE, section: TOP, label: 'Job creation button', type: 'link', default: { label: 'Job creation', href: '/our-work/job-creation' }, maxLength: 30, required: true },
  { key: 'home.hero.example_chip', page: PAGE, section: TOP, label: 'Label shown while example projects are on the map', type: 'text', default: 'Example data', maxLength: 30, required: true },

  { key: 'home.tour.skip_link', page: PAGE, section: TOUR, label: 'Link that skips past the map tour', type: 'text', default: 'Skip the map tour', maxLength: 40, required: true },
  { key: 'home.tour.cue', page: PAGE, section: TOUR, label: 'Hint telling visitors to scroll', type: 'text', default: 'Scroll to explore', maxLength: 40, required: true },
  { key: 'home.tour.region_label', page: PAGE, section: TOUR, label: 'Name of the tour for screen readers', type: 'text', default: 'Scroll tour of projects', maxLength: 80, required: true },
  { key: 'home.tour.map_label', page: PAGE, section: TOUR, label: 'Description of the map for screen readers', type: 'text', default: 'Map of the Solomon Islands with project locations', maxLength: 120, required: true },
  { key: 'home.tour.rail_label', page: PAGE, section: TOUR, label: 'Name of the list of stops for screen readers', type: 'text', default: 'Project stops', maxLength: 60, required: true },
  { key: 'home.tour.previous', page: PAGE, section: TOUR, label: 'Button to go to the previous project', type: 'text', default: 'Previous project', maxLength: 40, required: true },
  { key: 'home.tour.next', page: PAGE, section: TOUR, label: 'Button to go to the next project', type: 'text', default: 'Next project', maxLength: 40, required: true },
  { key: 'home.tour.finish', page: PAGE, section: TOUR, label: 'Button to finish the tour', type: 'text', default: 'Finish the tour', maxLength: 40, required: true },

  { key: 'home.outro.text', page: PAGE, section: 'End of the map tour', label: 'Closing text at the end of the tour', type: 'text', default: 'Each pin is a project our team has recorded and reviewed. Locations are shown at area level only.', maxLength: 240, required: true },
  { key: 'home.outro.text_example', page: PAGE, section: 'End of the map tour', label: 'Closing text while example projects are shown', type: 'text', default: 'These are example projects, not real SRCA work. Locations are kept at area level only.', maxLength: 240, required: true },

  { key: 'home.results.heading', page: PAGE, section: 'Results', label: 'Heading above the results', type: 'text', default: "What we've achieved so far", maxLength: 90, required: true },
  { key: 'home.results.more_link', page: PAGE, section: 'Results', label: 'Link to the Our impact page', type: 'link', default: { label: 'See our impact', href: '/about/impact' }, maxLength: 40, required: true },

  { key: 'home.featured.heading', page: PAGE, section: 'Featured projects', label: 'Heading above the featured projects', type: 'text', default: 'Featured projects', maxLength: 90, required: true },
  { key: 'home.featured.example_note', page: PAGE, section: 'Featured projects', label: 'Note shown while example projects are listed', type: 'text', default: 'Example data: sample projects, not real SRCA work. Locations are shown at area level, never at a household or village point.', maxLength: 240, required: true },
  { key: 'home.featured.empty', page: PAGE, section: 'Featured projects', label: 'Message when there are no projects to show', type: 'text', default: 'No published projects yet.', maxLength: 160, required: true },
  { key: 'home.featured.show_on_map', page: PAGE, section: 'Featured projects', label: 'Button that shows a project on the map', type: 'text', default: 'Show on map', maxLength: 30, required: true },
  { key: 'home.featured.see_project', page: PAGE, section: 'Featured projects', label: 'Button that opens a project', type: 'text', default: 'See project', maxLength: 30, required: true },
];

export const lists = [];
