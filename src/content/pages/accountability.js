// CMS registry declarations: Accountability (§6.3). "Where the money goes" and
// governance are placeholders until SRCA approves real figures and text (§2.1, §8.8).
// The documents themselves come from public_documents; only their headings, notes and
// empty-state sentence are text. The data-and-consent section describes what this
// website enforces (§2.5, §2.7), not a claim about SRCA's wider practices.
// The legal-status blocks (about.legal.*) are declared in about.js but belong to this
// page; their keys kept the about. prefix when they moved, so edited words stayed.

import { pageBasics, placeholderRich, heading, heroImage } from './_page.js';
import { DOCUMENT_BLOCKS } from './reports.js';

const PAGE = 'Accountability';

/**
 * The document sections (R-DOCS: one list, in src/content/pages/reports.js, with the
 * seven keys, their public order, the yearly flag and the default headings). Re-exported
 * for today's importers. Every document is listed in this page's "Reports and
 * documents" section (DECISIONS §152, amending §138: no separate page), so the words of
 * that section (DOCUMENT_BLOCKS, keys kept: accountability.documents.category_<key>,
 * reports.*) are declared here, in the page's order.
 */
export { DOCUMENT_SECTIONS as DOCUMENT_CATEGORIES, DOCUMENT_SECTION_KEYS } from './reports.js';

export const blocks = [
  ...pageBasics({
    prefix: 'accountability',
    page: PAGE,
    title: 'Accountability',
    description: 'How Solomon Rise & Care Association (SRCA) reports on its money, its governance and the way it handles data.',
    heading: 'Accountability',
    image: heroImage('accountability'),
  }),

  heading({ key: 'accountability.money.heading', page: PAGE, section: 'Where the money goes', text: 'Where the money goes' }),
  placeholderRich({
    key: 'accountability.money.body',
    page: PAGE,
    section: 'Where the money goes',
    label: 'Where the money goes',
    sentence: 'Information about how SRCA uses its funds will be published here once the figures are approved.',
    help: 'Only figures SRCA has approved. You can also upload a report under Website → Reports & documents.',
  }),

  heading({ key: 'accountability.documents.heading', page: PAGE, section: 'Reports and documents', text: 'Reports and documents' }),
  {
    // One formatted-text block with its link to Contact, so the sentence and the link
    // are edited together and the link can never be repeated by a reworded sentence.
    // (It replaced a text block followed by a separate link block.)
    key: 'accountability.documents.empty_note',
    page: PAGE,
    section: 'Reports and documents',
    label: 'Sentence shown when no documents are published',
    type: 'rich_text',
    default: '<p>SRCA reports to its donors every month on how their money is spent. To ask for a copy of a report, <a href="/contact">contact us</a>.</p>',
    maxLength: 400,
    required: true,
  },
  // accountability.documents.all_link ("See all reports and documents", the link to the
  // separate page) is retired with that page (DECISIONS §152); its row stays.
  {
    key: 'accountability.documents.file_type',
    page: PAGE,
    section: 'Reports and documents',
    label: 'Note after each document saying it is a PDF file',
    type: 'text',
    default: 'PDF',
    maxLength: 20,
    required: true,
  },
  // The rest of the section: Last updated, the latest annual report, the jump list, the
  // seven kinds' headings, each document's notes and "Asking for a document".
  ...DOCUMENT_BLOCKS,

  heading({ key: 'accountability.governance.heading', page: PAGE, section: 'Governance', text: 'Governance' }),
  placeholderRich({
    key: 'accountability.governance.body',
    page: PAGE,
    section: 'Governance',
    label: 'Governance',
    sentence: 'Information about how SRCA is governed will be published here soon.',
    help: 'For example, who oversees SRCA and how decisions are made.',
  }),

  heading({ key: 'accountability.data.heading', page: PAGE, section: 'Data and consent', text: 'How we handle data and consent' }),
  {
    key: 'accountability.data.body',
    page: PAGE,
    section: 'Data and consent',
    label: 'How we handle data and consent',
    type: 'rich_text',
    default:
      '<p>Photos of people and personal stories appear on this website only when everyone shown has given consent. For a child, a parent or guardian gives consent. If consent is withdrawn, the photo or story is removed from the website.</p>' +
      '<p>Project locations are shown at area level only, never at a household or village point.</p>' +
      '<p>Every number on this website comes from SRCA’s own records or from field entries our team has reviewed.</p>',
    maxLength: 3000,
    required: true,
  },
  {
    key: 'accountability.data.privacy_link',
    page: PAGE,
    section: 'Data and consent',
    label: 'Link to the privacy policy',
    type: 'link',
    default: { label: 'Read our privacy policy', href: '/privacy' },
    maxLength: 60,
    required: true,
  },
];

export const lists = [];
