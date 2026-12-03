// The words of Accountability's "Reports and documents" section and the one list of
// document sections (final polish R-DOCS, Julian's item 34, 2026-12-02; DECISIONS §138).
// The documents themselves come from public_documents; only the headings, notes and the
// sentence around each file are text.
//
// Since 2026-12-03 (Julian: "reports and documents wasn't supposed to be its own tab, it
// is supposed to be where this screenshot is in the accountability section"; DECISIONS
// §152) the full list is a section of Accountability, not a page of its own:
// /about/reports answers 301 to /about/accountability#reports-and-documents. So these
// blocks are filed under the registry page "Accountability" (the Website editor edits
// them there) and accountability.js declares them in the page's order, at the
// "Reports and documents" section; this file only builds them (DOCUMENT_BLOCKS) and
// exports no `blocks` of its own. Every key is the one it had before (syncRegistry
// moves a stored row to its new page and section at boot, keeping its words).
//
// Retired with the separate page (their rows and history stay in content_blocks, as
// for any retired key, §49): reports.meta.title, reports.meta.description,
// reports.hero.title, reports.hero.intro, reports.hero.image (the page's own top),
// reports.glance.heading (the three impact numbers stay on Home and Our impact) and
// reports.empty_note (Accountability's own accountability.documents.empty_note is the
// empty state).
//
// The one list of document sections lives here (R-DOCS "One list of sections"): the
// seven public_documents.category keys in public order, whether a section is grouped by
// year, and each heading's default. accountability.js re-exports it for today's
// importers; the admin form, the zod enum, Accountability's section and the database
// CHECK (db/migrations/2026-12-04-final-polish.sql) name the same seven keys.
//
// The heading blocks keep their old keys (accountability.documents.category_<key>), so
// wording SRCA already edited on production stays. Two defaults changed in R-DOCS
// (annual_report: "Annual reports" -> "Annual and impact reports"; legal: "Legal
// documents" -> "Registration and legal filings"), and two in §152 when the list moved
// under Accountability's own h2s (where_the_money_goes: "Where the money goes" ->
// "Budgets and spending summaries"; governance: "Governance" -> "Governance
// documents"); syncRegistry changes a default only where nobody edited the block.
//
// Drawn by src/views/public/accountability.ejs (data: accountabilityDocuments in
// src/services/public-documents.js). Only published documents reach the public page;
// the admin list (src/views/admin/website/documents/index.ejs) shows every one with its
// state.

const PAGE = 'Accountability';
// The parts of Accountability these blocks belong to. The first is the section the
// page's own heading and empty sentence are in (accountability.js), so the Website
// editor shows the documents summary beside these words (editor.js isDocs).
const PART = 'Reports and documents';
const KINDS = 'Kinds of document';
const ASK = 'Asking for a document';

/**
 * The document sections in public order (R-DOCS §1 "SRCA's sections").
 * `text`: the kind's name (the admin form, the admin list, the API).
 * `heading`: the default of its heading on Accountability, when it differs from `text`.
 *   Two kinds share their name with a section of Accountability itself ("Where the
 *   money goes" and "Governance" are the page's own h2s), so on the page they are headed
 *   differently: a screen reader's list of headings would otherwise name each twice, and
 *   the jump link "Where the money goes" would lead to the documents, not to the section
 *   of that name (DECISIONS §152).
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
    {
      category: 'where_the_money_goes',
      text: 'Where the money goes',
      heading: 'Budgets and spending summaries',
      yearly: true,
      about: 'Budgets and spending summaries SRCA has approved.',
    },
    { category: 'donor_report', text: 'Donor and quarterly reports', yearly: true, about: 'Reports to donors, and the quarterly report as it was sent.' },
    {
      category: 'legal',
      text: 'Registration and legal filings',
      yearly: false,
      about: 'SRCA’s certificate of registration, annual returns to the registrar and tax letters.',
    },
    {
      category: 'governance',
      text: 'Governance',
      heading: 'Governance documents',
      yearly: false,
      about: 'SRCA’s constitution, its board members and board minutes approved for publishing.',
    },
    { category: 'policy', text: 'Policies', yearly: false, about: 'Policies such as child safeguarding, privacy, complaints, fraud and corruption, and buying.' },
  ].map((s) => Object.freeze(s)),
);

/** The seven category keys, in public order. */
export const DOCUMENT_SECTION_KEYS = Object.freeze(DOCUMENT_SECTIONS.map((s) => s.category));

/**
 * The section's blocks after its heading and empty sentence, in the page's order;
 * accountability.js spreads them into its own `blocks`.
 */
export const DOCUMENT_BLOCKS = Object.freeze([
  {
    key: 'reports.updated',
    page: PAGE,
    section: PART,
    label: 'Line saying when a document was last added',
    type: 'text',
    default: 'Last updated {date}',
    maxLength: 60,
    required: true,
    help: 'Keep {date}: it becomes the day the newest document went on the website. Shown only when a document is on the website.',
  },
  {
    key: 'reports.latest.heading',
    page: PAGE,
    section: PART,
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
    section: PART,
    label: 'Heading of the list of links to each kind of document',
    type: 'text',
    // Was "On this page" on the separate page; inside one section of Accountability the
    // links only reach this section's kinds.
    default: 'In this section',
    maxLength: 60,
    required: true,
    help: 'Shown when documents of three or more kinds are on the website.',
  },
  {
    key: 'reports.item.file',
    page: PAGE,
    section: PART,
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
    section: PART,
    label: 'The date on each document',
    type: 'text',
    default: 'Dated {date}',
    maxLength: 40,
    required: true,
    help: 'Keep {date}: it becomes the date on the document, or the day it went on the website.',
  },

  // One heading per kind, in public order (keys kept from Accountability), then the
  // optional sentence under each.
  ...DOCUMENT_SECTIONS.map(({ category, text, heading }) => ({
    key: `accountability.documents.category_${category}`,
    page: PAGE,
    section: KINDS,
    label: `Heading above the "${text}" documents`,
    type: 'text',
    default: heading ?? text,
    maxLength: 60,
    required: true,
    help: 'Shown only when at least one document of this kind is on the website.',
  })),
  ...DOCUMENT_SECTIONS.map(({ category, text }) => ({
    key: `reports.section.${category}.intro`,
    page: PAGE,
    section: KINDS,
    label: `Optional sentence under the "${text}" heading`,
    type: 'text',
    default: '',
    maxLength: 200,
    required: false,
    help: 'Optional. Leave it empty to show the documents straight after the heading.',
  })),

  {
    key: 'reports.request.heading',
    page: PAGE,
    section: ASK,
    label: 'Heading of the part about asking for a document',
    type: 'text',
    default: 'Asking for a document',
    maxLength: 60,
    required: true,
    help: 'Shown after the documents once one is on the website.',
  },
  {
    key: 'reports.request.body',
    page: PAGE,
    section: ASK,
    label: 'How to ask for a document that is not listed',
    type: 'rich_text',
    default: '<p>Older reports and other documents are available on request. To ask for one, <a href="/contact">contact us</a>.</p>',
    maxLength: 600,
    required: true,
  },
].map((b) => Object.freeze(b)));
