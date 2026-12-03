// Sidebar item 1: Dashboard (brief §2.2). The admin's first page after sign-in for those
// who may see it (dashboard.view: admins and View only; final polish D4). A Website
// editor's /admin goes to the Website instead (src/routes/admin/dashboard.js).
// Area module contract: MASTER_PLAN §3.1 (src/admin/nav.js reads `item` and `links`).

/** @type {import('../nav.js').NavItem} */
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

export const links = {
  home: () => '/admin',
};
