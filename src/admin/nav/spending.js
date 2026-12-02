// Sidebar item 10: Spending & traffic (brief §2.10). Owner: data-spending.
// Final values: the screen is src/routes/admin/spending.js (admin and view-only; only
// an admin may ask AWS again with "Check now", spending.refresh). No placeholder.

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'spending',
  label: 'Spending & traffic',
  href: '/admin/spending',
  icon: 'i-spending',
  group: 'more',
  capabilities: ['spending.view'],
  guide: 'spending-and-traffic',
};

export const links = {
  home: () => '/admin/spending',
};
