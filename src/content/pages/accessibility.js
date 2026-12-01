// CMS registry declarations: the Accessibility statement (§6.3), marked "Draft for SRCA
// review". It states the website's own target (WCAG 2.2 AA, §2.8, §16) and how to
// report a problem; the measured results go in docs/ACCESSIBILITY.md (§20).

import { pageBasics } from './_page.js';

const PAGE = 'Accessibility';

export const blocks = [
  ...pageBasics({
    prefix: 'accessibility',
    page: PAGE,
    title: 'Accessibility',
    description: 'How this website is built so that everyone can use it, and how to tell us about a problem.',
    heading: 'Accessibility',
    intro: 'We want everyone to be able to use this website.',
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
    default:
      '<p>We aim for this website to meet the Web Content Accessibility Guidelines (WCAG) 2.2 at level AA. It is built to work with a keyboard and with screen readers, to respect your device’s reduced-motion setting, and to stay usable on slow connections.</p>' +
      '<p>If something on this website is hard to use, please tell us using the form on our <a href="/contact">Contact page</a> so we can look into it.</p>',
    maxLength: 8000,
    required: true,
  },
];

export const lists = [];
