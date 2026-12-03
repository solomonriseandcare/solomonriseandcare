// Sidebar item 1: Dashboard (brief §2.2). The admin's first page after sign-in for those
// who may see it (dashboard.view: admins and View only; final polish D4). A Website
// editor's /admin goes to the Website instead (src/routes/admin/dashboard.js).
// Area module contract: MASTER_PLAN §3.1 (src/admin/nav.js reads `item` and `links`).

/**
 * The sidebar entry. `capabilities` decides who sees the link (src/admin/nav.js shows
 * an item to anyone holding one of them); `exact` keeps it from looking "current" on
 * every /admin/... page, since every admin address starts with /admin; `guide` is the
 * Admin guide section the page's help link opens.
 * @type {import('../nav.js').NavItem}
 */
export const item = {
  key: 'dashboard',
  label: 'Dashboard',
  href: '/admin',
  icon: 'i-dashboard',
  group: 'main',
  capabilities: ['dashboard.view'],
  exact: true,
  guide: 'dashboard',
};

// Link builders (adminLinks.dashboard.home()): other screens link here through these,
// so an address change is made in one place.
export const links = {
  home: () => '/admin',
};
