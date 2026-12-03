// CMS registry declarations: the Accessibility statement (§6.3), marked "Draft for SRCA
// review". The body is seeded from the "Statement text" section of
// docs/ACCESSIBILITY.md, which also holds the §16 measurements; a test keeps the two
// texts in step. It states the website's own target (WCAG 2.2 AA, §2.8, §16), what is
// built for it, its known limits and how to report a problem.
//
// Formatted text allows only p, strong, em, a, ul, ol, li and br (§8.2), so each
// paragraph opens with its topic in bold instead of a heading.
//
// The page also hosts the Website editor's Header & footer view (it is short, so the
// header and footer fill the frame; services/website-editor.js).

import { pageBasics, heroImage } from './_page.js';

const PAGE = 'Accessibility';

const STATEMENT = [
  '<p><strong>Our aim.</strong> We aim for this website to meet the Web Content Accessibility Guidelines (WCAG) 2.2 at level AA.</p>',
  '<p><strong>What we have done.</strong></p>',
  '<ul>' +
    '<li>Every page works with a keyboard alone, starts with a “Skip to main content” link and shows a clear outline around whatever has focus.</li>' +
    '<li>Pages use headings, landmarks and labels that screen readers announce.</li>' +
    '<li>Text and buttons have strong color contrast, and links and buttons are large enough to tap.</li>' +
    '<li>Images that carry meaning have a text description.</li>' +
    '<li>Forms work without JavaScript, and each error message is tied to its field.</li>' +
    '<li>Menus open with a click, a tap or the keyboard as well as on hover, and close with the Escape key.</li>' +
    '<li>The map on the home page follows your device’s reduced-motion setting and has its own switch to reduce motion. The projects it shows are also listed as text below the map and on the Our impact page.</li>' +
    '<li>Pages are kept small so they load on slow and costly connections.</li>' +
    '</ul>',
  '<p><strong>Known limitations.</strong> The map tour on the home page is visual: everything it shows is also available as text on each project’s page and on the <a href="/about/impact#our-work">Our impact</a> page. Some documents on our Accountability page are PDF files that may not be fully accessible. If you need one in another format, please ask us.</p>',
  '<p><strong>Tell us about a problem.</strong> If something on this website is hard to use, or you need information in another format, please tell us using the form on our <a href="/contact">Contact page</a>. Let us know which page it was and what went wrong.</p>',
  '<p><strong>How we check.</strong> We test pages with automated accessibility checks and by using them with a keyboard only.</p>',
].join('');

export const blocks = [
  ...pageBasics({
    prefix: 'accessibility',
    page: PAGE,
    title: 'Accessibility',
    description: 'How this website is built so that everyone can use it, and how to tell us about a problem.',
    heading: 'Accessibility',
    image: heroImage('accessibility'),
  }),
  {
    key: 'accessibility.draft_notice',
    page: PAGE,
    section: 'Top of page',
    label: 'Notice that this statement is still a draft',
    type: 'text',
    default: 'Draft for SRCA review',
    maxLength: 80,
    help: 'Remove this text once SRCA has reviewed and approved the statement.',
  },
  {
    key: 'accessibility.body',
    page: PAGE,
    section: 'Statement',
    label: 'Accessibility statement text',
    type: 'rich_text',
    default: STATEMENT,
    maxLength: 8000,
    required: true,
  },
];

export const lists = [];
