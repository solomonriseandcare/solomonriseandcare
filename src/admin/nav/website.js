// Sidebar item 4: Website (brief §2.4). Owner: website-editor.
// FINAL values (MASTER_PLAN §3.1, §3.21): one editor screen at /admin/website, a page
// of it by ?page=<view id> ('home', 'about', … 'header-footer', 'projects',
// 'accountability'), and the view that edits one block by ?block=<key>. Photos & files
// and Map & featured projects are gone (their old addresses are 301 rows in
// src/admin/redirects/website.js and projects.js). Documents came back as the
// Reports & documents tab (final polish R-DOCS, below).
//
// Read by src/admin/nav.js, which builds the admin sidebar and shows an item or tab
// only to someone holding one of its `capabilities`, and which exposes `links` as
// adminLinks.website.* so other screens link here without spelling out addresses.

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'website',
  label: 'Website',
  href: '/admin/website',
  icon: 'i-website',
  group: 'main',
  capabilities: ['website.view'],
  guide: 'website',
  // Final polish R-DOCS (Julian's item 34): two tabs, the pages editor and the
  // Reports & documents screen the web/docs lane builds at /admin/website/documents.
  tabs: [
    { key: 'pages', label: 'Pages', href: '/admin/website', capabilities: ['website.view'] },
    { key: 'documents', label: 'Reports & documents', href: '/admin/website/documents', capabilities: ['website.view'] },
  ],
};

const view = (id) => `/admin/website?page=${encodeURIComponent(id)}`;

export const links = {
  home: () => '/admin/website',
  /** One page of the editor: 'home', 'about', … 'header-footer', 'projects'. */
  view,
  /** The editor page that edits this content block. */
  block: (key) => `/admin/website?block=${encodeURIComponent(key)}`,
  projectsOnWebsite: () => view('projects'),
  accountability: () => view('accountability'),
  /** Website → Reports & documents (R-DOCS); `id` lands on that document's row. */
  documents: (id) => `/admin/website/documents${id != null ? `#doc-${id}` : ''}`,
};
