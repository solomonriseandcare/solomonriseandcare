// Sidebar item 10: Spending & traffic (brief §2.10). Owner: data-spending.
// INTERIM (admin-shell): answered by the "arrives later" placeholder
// (src/routes/admin/placeholders.js) until the owner builds the screen and removes
// `placeholder` here.

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'spending',
  label: 'Spending & traffic',
  href: '/admin/spending',
  icon: 'i-spending',
  group: 'more',
  capabilities: ['spending.view'],
  guide: 'spending-and-traffic',
  placeholder: { soon: 'See what hosting costs each month and how many people visit the website.' },
};

export const links = {
  home: () => '/admin/spending',
};
