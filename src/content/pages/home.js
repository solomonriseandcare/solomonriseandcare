// CMS registry declarations: the Home page (§6.3 row 1), including the scroll-map
// tour's text (§7.1, default copy from §7.13). The tour's headline is two words that
// fly apart as the visitor scrolls, so instead of one hero.title it has two.
//
// Home does not use pageBasics (_page.js): its top is the map tour, not a banner, so
// its meta and hero blocks are declared by hand below. The stops themselves (which
// projects, their card text and order) are data, edited in Website → Projects on the
// website; only the words around them live here. Tokens such as {name}, {area}, {n}
// and {total} are filled by the tour script and templates, never typed by editors.

import { SEED } from './_page.js';

const PAGE = 'Home';
const TOP = 'Top of page (map tour)';
const TOUR = 'Map tour controls';

const FIGURES = 'Headline figures';
const FIGURE_HELP =
  'Say what the number above counts. An admin chooses which indicator each figure shows (click the figure); if that changes, check these words still fit.';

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
  // §7.10 lede and outro counts. The number is spelled out ("six", §7.10 "Spell out
  // 0–12"), so its token is {how_many}: {count} would promise digits (§8.2 tokens).
  { key: 'home.hero.lede', page: PAGE, section: TOP, label: 'Line under the headline when there are projects', type: 'text', default: 'Scroll through featured projects.', maxLength: 120, required: true, help: 'You can include {how_many}: it is filled in with the number of projects on the map, written as a word ("six").' },
  { key: 'home.hero.lede_one', page: PAGE, section: TOP, label: 'Line under the headline when there is one project', type: 'text', default: 'Scroll through our featured project.', maxLength: 120, required: true, help: 'You can include {how_many}: it is filled in with "one".' },
  { key: 'home.hero.lede_none', page: PAGE, section: TOP, label: 'Line under the headline when no projects are published', type: 'text', default: 'No projects are published yet.', maxLength: 120, required: true },
  { key: 'home.hero.unreachable', page: PAGE, section: TOP, label: "Line under the headline when the projects can't be loaded", type: 'text', default: "Projects can't be reached right now.", maxLength: 120, required: true },
  { key: 'home.hero.example_chip', page: PAGE, section: TOP, label: 'Label shown while example projects are on the map', type: 'text', default: 'Example data', maxLength: 30, required: true },

  { key: 'home.tour.skip_link', page: PAGE, section: TOUR, label: 'Link that skips past the map tour', type: 'text', default: 'Skip the map tour', maxLength: 40, required: true },
  { key: 'home.tour.cue', page: PAGE, section: TOUR, label: 'Hint telling visitors to scroll', type: 'text', default: 'Scroll to explore', maxLength: 40, required: true },
  { key: 'home.tour.region_label', page: PAGE, section: TOUR, label: 'Name of the tour for screen readers', type: 'text', default: 'Scroll tour of projects', maxLength: 80, required: true },
  { key: 'home.tour.map_label', page: PAGE, section: TOUR, label: 'Description of the map for screen readers', type: 'text', default: 'Map of the Solomon Islands with project locations', maxLength: 120, required: true },
  // The cards' previous and next arrows, back at the user's request (2026-12-01).
  { key: 'home.tour.previous', page: PAGE, section: TOUR, label: 'Button to go to the previous project', type: 'text', default: 'Previous project', maxLength: 40, required: true },
  { key: 'home.tour.next', page: PAGE, section: TOUR, label: 'Button to go to the next project', type: 'text', default: 'Next project', maxLength: 40, required: true },
  { key: 'home.tour.finish', page: PAGE, section: TOUR, label: 'Button to finish the tour', type: 'text', default: 'Finish the tour', maxLength: 40, required: true },
  { key: 'home.tour.rail_label', page: PAGE, section: TOUR, label: 'Name of the list of stops for screen readers', type: 'text', default: 'Project stops', maxLength: 60, required: true },
  // The words around each stop (§7.7, §7.8). Screen readers hear the pin, rail and
  // live-region texts; the stop count and the figure line are shown on the card.
  { key: 'home.tour.pin_label', page: PAGE, section: TOUR, label: 'Name of each map pin for screen readers', type: 'text', default: 'Show {name}, {area}', maxLength: 80, required: true, help: '{name} is the project and {area} where it is.' },
  // Starts with {place}, the short place name the stop list shows, so what a screen
  // reader hears contains what a voice-control user sees and says (WCAG 2.5.3).
  { key: 'home.tour.rail_item', page: PAGE, section: TOUR, label: 'Name of each stop in the list of stops, for screen readers', type: 'text', default: '{place}: go to {name}', maxLength: 80, required: true, help: '{place} is the short place name shown beside the stop and {name} the project. Keep {place} first.' },
  { key: 'home.tour.stop_count', page: PAGE, section: TOUR, label: 'Stop number at the foot of each card', type: 'text', default: '{n} of {total}', maxLength: 40, required: true, help: '{n} is this stop and {total} the number of stops.' },
  { key: 'home.tour.live_stop', page: PAGE, section: TOUR, label: 'What screen readers announce at each stop', type: 'text', default: 'Stop {n} of {total}: {name}, {area}', maxLength: 120, required: true, help: '{n} is this stop, {total} the number of stops, {name} the project and {area} where it is.' },
  { key: 'home.tour.metric_line', page: PAGE, section: TOUR, label: 'Result line on each card', type: 'text', default: '{value} {unit} · As of {date}', maxLength: 80, required: true, help: "{value}, {unit} and {date} are the project's first published result and the date of the newest reviewed entry behind it. The number itself can't be typed here (it comes from field entries)." },
  { key: 'home.tour.reduce_motion', page: PAGE, section: TOUR, label: 'Button that turns off the map animation', type: 'text', default: 'Reduce motion', maxLength: 40, required: true },
  { key: 'home.tour.load_map', page: PAGE, section: TOUR, label: 'Button that loads the detailed map on slow connections', type: 'text', default: 'Load detailed map', maxLength: 40, required: true },

  // SRCA's own tagline (its Company Profile); the count of stops is on the tour's cards.
  { key: 'home.outro.heading', page: PAGE, section: 'End of the map tour', label: 'Closing heading when there are projects', type: 'text', default: 'Rising together, caring forever', maxLength: 80, required: true, help: 'You can include {how_many}: it is filled in with the number of projects on the map, written as a word ("Six").' },
  { key: 'home.outro.heading_one', page: PAGE, section: 'End of the map tour', label: 'Closing heading when there is one project', type: 'text', default: 'Rising together, caring forever', maxLength: 80, required: true, help: 'You can include {how_many}: it is filled in with "One".' },
  { key: 'home.outro.heading_none', page: PAGE, section: 'End of the map tour', label: 'Closing heading when no projects are published', type: 'text', default: 'No published projects yet', maxLength: 80, required: true },
  { key: 'home.outro.text', page: PAGE, section: 'End of the map tour', label: 'Closing text at the end of the tour', type: 'text', default: 'School fees, clean water, safe homes, and first jobs, one family at a time. Help the next family rise.', maxLength: 240, required: true },
  { key: 'home.outro.text_example', page: PAGE, section: 'End of the map tour', label: 'Closing text while only example projects are shown', type: 'text', default: 'These are example projects, not real SRCA work. Locations are kept at area level only.', maxLength: 240, required: true },
  // Final polish D7 (Julian: example projects "always on the live site"): example
  // projects show beside SRCA's own, each with its Example badge, so the end of the tour
  // says what the badge means.
  { key: 'home.outro.example_note', page: PAGE, section: 'End of the map tour', label: 'Note at the end of the tour while example projects are shown beside SRCA’s own', type: 'text', default: 'Projects marked Example are samples, not real SRCA work.', maxLength: 160, required: true },
  // §7.12 rule 8. The destinations are fixed in the template; only the words change.
  { key: 'home.outro.get_involved', page: PAGE, section: 'End of the map tour', label: 'Main button at the end of the tour (goes to Get involved)', type: 'text', default: 'Get involved', maxLength: 40, required: true },
  { key: 'home.outro.see_projects', page: PAGE, section: 'End of the map tour', label: 'Button that goes to the projects on Our impact', type: 'text', default: 'See all projects', maxLength: 40, required: true },
  { key: 'home.outro.back', page: PAGE, section: 'End of the map tour', label: 'Button that goes back to the start of the tour', type: 'text', default: 'Back to the start', maxLength: 40, required: true },

  // The section shows Our impact's three headline figures; their words are edited there.
  // The three headline figures (keyFigures in src/routes/public.js), shown on Home and in
  // Our impact's header, so they keep impact.figures.* names; one wording serves both
  // pages. Final polish R32 (Julian: "they should be able to select what they want to
  // show from all the indicators that are tracked"): an admin chooses each figure's
  // indicator (the key_figures setting), so the slots keep their first ids
  // (education, water, jobs) but the labels say only which figure they are. The date
  // line under each figure is the shared impact.results.as_of (impact.js).
  {
    key: 'impact.figures.education',
    page: PAGE,
    section: FIGURES,
    label: 'Words under figure 1',
    type: 'text',
    default: 'Children kept in school',
    maxLength: 40,
    required: true,
    help: FIGURE_HELP,
  },
  {
    key: 'impact.figures.water',
    page: PAGE,
    section: FIGURES,
    label: 'Words under figure 2',
    type: 'text',
    default: 'Wash stations built for families',
    maxLength: 40,
    required: true,
    help: FIGURE_HELP,
  },
  {
    key: 'impact.figures.jobs',
    page: PAGE,
    section: FIGURES,
    label: 'Words under figure 3',
    type: 'text',
    default: 'Local jobs created',
    maxLength: 40,
    required: true,
    help: FIGURE_HELP,
  },
  { key: 'home.results.heading', page: PAGE, section: 'Results', label: 'Heading above the three headline figures', type: 'text', default: 'What we’ve achieved so far', maxLength: 90, required: true },
  { key: 'home.results.more_link', page: PAGE, section: 'Results', label: 'Link to the Our impact page', type: 'link', default: { label: 'See our impact', href: '/about/impact' }, maxLength: 40, required: true },

  // Kept under its first name: the tour's cards and the pin editor's preview use it.
  { key: 'home.featured.see_project', page: PAGE, section: TOUR, label: 'Button on a tour card that opens the project', type: 'text', default: 'See project', maxLength: 30, required: true },
];

export const lists = [];
