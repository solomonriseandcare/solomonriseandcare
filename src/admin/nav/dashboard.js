// Sidebar item 1: Dashboard (brief §2.2). The admin's first page after sign-in.
// Area module contract: MASTER_PLAN §3.1 (src/admin/nav.js reads `item` and `links`).
// Owner: admin-shell (final values).

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'dashboard',
  label: 'Dashboard',
  href: '/admin',
  icon: 'i-dashboard',
  group: 'main',
  capabilities: ['admin.home'],
  exact: true,
  guide: 'dashboard',
};

export const links = {
  home: () => '/admin',
};
