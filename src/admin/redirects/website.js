// Old Website sub-pages (brief §2.4, §2.13; MASTER_PLAN §3.2). Owner: website-editor.
// Rows stay inactive while the old screen still answers (src/routes/admin/_redirects.js).
// Navigation & footer and Brand are Inquiries' rows (MASTER_PLAN §3.2), next to Emails.
//
// Each row: `from` an old admin path (Express 5 path syntax: {/*rest} matches the path
// and anything below it), `to` the new address (a function, so adminLinks is read at
// request time), `keepQuery` the query parameters carried over, and `why` a sentence
// kept for the team. The redirect is a 301 (permanent), so browsers remember it.
import { adminLinks } from '../nav.js';

export default [
  { from: '/admin/website/shared', to: () => adminLinks.website.home(), why: 'Shared content is in the Website editor’s page list (Header & footer, Other words).' },
  { from: '/admin/website/data-driven', to: () => adminLinks.website.home(), why: 'Data-driven content is marked "From projects" in the Website editor.' },
  { from: '/admin/website/retired', to: () => adminLinks.website.home(), why: 'Retired pages were removed.' },
  { from: '/admin/website/edit', keepQuery: ['page'], to: () => adminLinks.website.home(), why: 'The visual editor is the Website screen.' },
  { from: '/admin/website/text', keepQuery: ['page'], to: () => adminLinks.website.home(), why: 'All text & images is the Website screen.' },
  { from: '/admin/website/review', keepQuery: ['page'], to: () => adminLinks.website.home(), why: 'Changes to approve: there is no approval queue any more.' },
  // /admin/website/documents is a live screen again (Website → Reports & documents, final
  // polish R-DOCS): its old row is gone, and an old /admin/website/documents/<id> link
  // answers 303 to that document's row (src/routes/admin/website-documents.js).
  { from: '/admin/media{/*rest}', to: () => adminLinks.website.home(), why: 'Photos & files became the picture picker.' },
];
