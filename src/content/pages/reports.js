// CMS registry declarations: Reports and documents (/about/reports; final polish R-DOCS,
// Julian's item 34, 2026-12-02). The documents themselves come from public_documents;
// only the page's headings, notes and the sentence around each file are text.
//
// The one list of document sections lives here (R-DOCS "One list of sections"): the
// seven public_documents.category keys in public order, whether a section is grouped by
// year, and each heading's default. accountability.js re-exports it for today's
// importers; the admin form, the zod enum, the public page and the database CHECK
// (db/migrations/2026-12-04-final-polish.sql) name the same seven keys.
//
// The heading blocks keep their old keys (accountability.documents.category_<key>), so
// wording SRCA already edited on production stays; they moved here from Accountability.
// Two defaults changed (annual_report: "Annual reports" -> "Annual and impact reports";
// legal: "Legal documents" -> "Registration and legal filings"); syncRegistry changes a
// default only where nobody edited the block.
//
// Foundation (F7) wrote the words; the web/docs lane draws the page
// (src/views/public/reports.ejs, src/services/public-documents.js).
//
// Only published documents reach the public page; the admin list
// (src/views/admin/website/documents/index.ejs) shows every one with its state.

import { pageBasics, heroImage } from './_page.js';

const PAGE = 'Reports and documents';

/**
 * The document sections in public order (R-DOCS §1 "SRCA's sections").
 * `yearly`: grouped by year on the page (newest year first); otherwise one standing list.
 * `about`: what goes in it (the admin form's one-line hint).
 */
export const DOCUMENT_SECTIONS = Object.freeze(
  [
    { category: 'annual_report', text: 'Annual and impact reports', yearly: true, about: 'The yearly report on SRCA’s work.' },
    {
      category: 'financial_statement',
      text: 'Financial statements and audits',
      yearly: true,
      about: 'Financial statements SRCA’s board has approved, and audited accounts with the auditor’s report once SRCA is audited.',
    },
    { category: 'where_the_money_goes', text: 'Where the money goes', yearly: true, about: 'Budgets and spending summaries SRCA has approved.' },
    { category: 'donor_report', text: 'Donor and quarterly reports', yearly: true, about: 'Reports to donors, and the quarterly report as it was sent.' },
    {
      category: 'legal',
      text: 'Registration and legal filings',
      yearly: false,
      about: 'SRCA’s certificate of registration, annual returns to the registrar and tax letters.',
    },
    { category: 'governance', text: 'Governance', yearly: false, about: 'SRCA’s constitution, its board members and board minutes approved for publishing.' },
    { category: 'policy', text: 'Policies', yearly: false, about: 'Policies such as child safeguarding, privacy, complaints, fraud and corruption, and buying.' },
  ].map((s) => Object.freeze(s)),
);

/** The seven category keys, in public order. */
export const DOCUMENT_SECTION_KEYS = Object.freeze(DOCUMENT_SECTIONS.map((s) => s.category));

export const blocks = [
  ...pageBasics({
    prefix: 'reports',
    page: PAGE,
    title: 'Reports and documents',
    description: 'Solomon Rise & Care Association’s (SRCA) annual reports, financial statements, registration papers and policies.',
    heading: 'Reports and documents',
    image: heroImage('accountability'),
  }).map((b) =>
    b.key === 'reports.hero.intro'
      ? {
          ...b,
          default: 'SRCA publishes its reports and official papers here, so donors, partners and communities can see how it is run and how its money is used.',
        }
      : b,
  ),

  {
    key: 'reports.updated',
    page: PAGE,
    section: 'Top of page',
    label: 'Line saying when a document was last added',
    type: 'text',
    default: 'Last updated {date}',
    maxLength: 60,
    required: true,
    help: 'Keep {date}: it becomes the day the newest document went on the website.',
  },
  {
    key: 'reports.glance.heading',
    page: PAGE,
    section: 'At a glance',
    label: 'Heading above the three key figures',
    type: 'text',
    default: 'At a glance',
    maxLength: 60,
    required: true,
  },
  {
    key: 'reports.latest.heading',
    page: PAGE,
    section: 'Latest annual report',
    label: 'Heading above the newest annual report',
    type: 'text',
    default: 'Latest annual report',
    maxLength: 60,
    required: true,
    help: 'Shown only when an annual report is on the website.',
  },
  {
    key: 'reports.jump.heading',
    page: PAGE,
    section: 'Sections',
    label: 'Heading of the list of links to each section',
    type: 'text',
    default: 'On this page',
    maxLength: 60,
    required: true,
  },

  // One heading per section, in public order (keys kept from Accountability).
  ...DOCUMENT_SECTIONS.map(({ category, text }) => ({
    key: `accountability.documents.category_${category}`,
    page: PAGE,
    section: 'Sections',
    label: `Heading above the "${text}" documents`,
    type: 'text',
    default: text,
    maxLength: 60,
    required: true,
    help: 'Shown only when at least one document of this kind is on the website.',
  })),
  ...DOCUMENT_SECTIONS.map(({ category, text }) => ({
    key: `reports.section.${category}.intro`,
    page: PAGE,
    section: 'Sections',
    label: `Optional sentence under the "${text}" heading`,
    type: 'text',
    default: '',
    maxLength: 200,
    required: false,
    help: 'Optional. Leave it empty to show the documents straight after the heading.',
  })),

  {
    key: 'reports.item.file',
    page: PAGE,
    section: 'Each document',
    label: 'Note after each document’s title: its file type and size',
    type: 'text',
    default: 'PDF, {size}',
    maxLength: 30,
    required: true,
    help: 'Keep {size}: it becomes the file’s size, such as 850 KB or 1.2 MB.',
  },
  {
    key: 'reports.item.date',
    page: PAGE,
    section: 'Each document',
    label: 'The date on each document',
    type: 'text',
    default: 'Dated {date}',
    maxLength: 40,
    required: true,
    help: 'Keep {date}: it becomes the date on the document, or the day it went on the website.',
  },

  {
    // One formatted-text block with its link to Contact (as accountability.documents.empty_note).
    key: 'reports.empty_note',
    page: PAGE,
    section: 'Sections',
    label: 'Sentence shown when no documents are on the website',
    type: 'rich_text',
    default: '<p>SRCA’s reports and documents will be published here. To ask for a copy of a report now, <a href="/contact">contact us</a>.</p>',
    maxLength: 400,
    required: true,
  },
  {
    key: 'reports.request.heading',
    page: PAGE,
    section: 'Asking for a document',
    label: 'Heading of the part about asking for a document',
    type: 'text',
    default: 'Asking for a document',
    maxLength: 60,
    required: true,
  },
  {
    key: 'reports.request.body',
    page: PAGE,
    section: 'Asking for a document',
    label: 'How to ask for a document that is not listed',
    type: 'rich_text',
    default: '<p>Older reports and other documents are available on request. To ask for one, <a href="/contact">contact us</a>.</p>',
    maxLength: 600,
    required: true,
  },
];

export const lists = [];
