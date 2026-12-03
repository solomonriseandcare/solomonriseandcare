// Sidebar item 10: Spending & traffic (brief §2.10). Owner: data-spending.
// Final values: the screen is src/routes/admin/spending.js (admin and view-only; only
// an admin may ask AWS again with "Check now", spending.refresh). No placeholder.

/**
 * The sidebar entry, in the "more" group lower in the sidebar. spending.view is held by
 * admins and View only accounts, so Website editors never see the link (and the route
 * refuses them too).
 * @type {import('../nav.js').NavItem}
 */
export const item = {
  key: 'spending',
  label: 'Spending & traffic',
  href: '/admin/spending',
  icon: 'i-spending',
  group: 'more',
  capabilities: ['spending.view'],
  guide: 'spending-and-traffic',
};

// Link builders (adminLinks.spending.home()), used by the Dashboard's cost and visits cards.
export const links = {
  home: () => '/admin/spending',
};
