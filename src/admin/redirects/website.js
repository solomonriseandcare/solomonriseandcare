// Old Website sub-pages (brief §2.4, §2.13; MASTER_PLAN §3.2). Owner: website-editor.
// Rows stay inactive while the old screen still answers (src/routes/admin/_redirects.js).
import { adminLinks } from '../nav.js';

export default [
  { from: '/admin/website/shared', to: () => adminLinks.website.view('header-footer'), why: 'Shared content is the Header & footer page.' },
  { from: '/admin/website/data-driven', to: () => adminLinks.website.view('projects'), why: 'Data-driven content is marked "From projects".' },
  { from: '/admin/website/retired', to: () => adminLinks.website.home(), why: 'Retired pages were removed.' },
  { from: '/admin/website/edit', keepQuery: ['page'], to: () => adminLinks.website.home(), why: 'The visual editor is the Website screen.' },
  { from: '/admin/website/text', keepQuery: ['page'], to: () => adminLinks.website.home(), why: 'All text & images is the Website screen.' },
  { from: '/admin/website/review', keepQuery: ['page'], to: () => adminLinks.website.home(), why: 'Changes to approve: there is no approval queue any more.' },
  { from: '/admin/website/navigation', to: () => adminLinks.website.view('header-footer'), why: 'Navigation & footer is the Header & footer page.' },
  { from: '/admin/website/brand', to: () => adminLinks.website.view('header-footer'), why: 'Brand is on the Header & footer page.' },
  { from: '/admin/website/documents{/*rest}', to: () => adminLinks.website.accountability(), why: 'Documents are managed on the Accountability page.' },
  { from: '/admin/media{/*rest}', to: () => adminLinks.website.home(), why: 'Photos & files became the picture picker.' },
];
