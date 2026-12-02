// Sidebar item 4: Website (brief §2.4). Owner: website-editor.
// FINAL values (MASTER_PLAN §3.1, §3.21): one editor screen at /admin/website, a page
// of it by ?page=<view id> ('home', 'about', … 'header-footer', 'projects',
// 'accountability'), and the view that edits one block by ?block=<key>. Photos & files,
// Map & featured projects and Documents are gone (their old addresses are 301 rows in
// src/admin/redirects/website.js and projects.js).

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'website',
  label: 'Website',
  href: '/admin/website',
  icon: 'i-website',
  group: 'main',
  capabilities: ['website.view'],
  guide: 'website',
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
};
