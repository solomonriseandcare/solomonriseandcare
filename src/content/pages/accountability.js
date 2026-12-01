// CMS registry declarations: Accountability (§6.3). "Where the money goes" and
// governance are placeholders until SRCA approves real figures and text (§2.1, §8.8).
// The documents themselves come from public_documents; only their headings and
// empty-state sentence are text. The data-and-consent section describes what this
// website enforces (§2.5, §2.7), not a claim about SRCA's wider practices.

import { pageBasics, placeholderRich, heading, heroImage } from './_page.js';

const PAGE = 'Accountability';

/**
 * One heading per public_documents.category (§5.2), in the order the page lists them:
 * money first, because that is what funders check first (§1.1 "review governance").
 * Exported so the route groups documents in the same order the editor sees them.
 */
export const DOCUMENT_CATEGORIES = Object.freeze([
  { category: 'where_the_money_goes', text: 'Where the money goes' },
  { category: 'annual_report', text: 'Annual reports' },
  { category: 'governance', text: 'Governance' },
  { category: 'legal', text: 'Legal documents' },
  { category: 'policy', text: 'Policies' },
]);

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
    help: 'Only figures SRCA has approved. You can also upload a report under Website → Documents.',
  }),

  heading({ key: 'accountability.documents.heading', page: PAGE, section: 'Reports and documents', text: 'Reports and documents' }),
  {
    key: 'accountability.documents.empty',
    page: PAGE,
    section: 'Reports and documents',
    label: 'Sentence shown when no documents are published',
    type: 'text',
    default: 'SRCA reports to its donors every month on how their money is spent. To ask for a copy of a report,',
    maxLength: 200,
    required: true,
    help: 'The link to the Contact page follows these words.',
  },
  {
    key: 'accountability.documents.contact_link',
    page: PAGE,
    section: 'Reports and documents',
    label: 'Link to the Contact page after that sentence',
    type: 'link',
    default: { label: 'contact us.', href: '/contact' },
    maxLength: 40,
    required: true,
  },
  ...DOCUMENT_CATEGORIES.map(({ category, text }) => ({
    key: `accountability.documents.category_${category}`,
    page: PAGE,
    section: 'Reports and documents',
    label: `Heading above the "${text}" documents`,
    type: 'text',
    default: text,
    maxLength: 60,
    required: true,
    help: 'Shown only when at least one document of this kind is published.',
  })),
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
