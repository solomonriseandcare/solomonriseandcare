// Sidebar item 4: Website (brief §2.4). Owner: website-editor.
// INTERIM values (admin-shell): the one-screen editor is not built yet, so every
// builder opens /admin/website (and the map editor / documents where they still live).
// The owner switches the builders to `?page=` / `?block=` (MASTER_PLAN §3.1).

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'website',
  label: 'Website',
  href: '/admin/website',
  icon: 'i-website',
  group: 'main',
  capabilities: ['website.view'],
  // Screens that belong to the Website area until the new editor replaces them.
  aliases: ['/admin/media', '/admin/map'],
  guide: 'website',
};

export const links = {
  home: () => '/admin/website',
  /** One page of the editor: 'home', 'about', … 'header-footer', 'projects'. */
  view: () => '/admin/website',
  block: () => '/admin/website',
  projectsOnWebsite: () => '/admin/map',
  accountability: () => '/admin/website/documents',
};
