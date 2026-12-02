// Sidebar item 12: Admin guide (brief §2.12). Owner: admin-shell (final values).

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'guide',
  label: 'Admin guide',
  href: '/admin/guide',
  icon: 'i-guide',
  group: 'more',
  capabilities: ['admin.home'],
  guide: null,
};

export const links = {
  home: () => '/admin/guide',
  anchor: (id) => `/admin/guide#${id}`,
};
