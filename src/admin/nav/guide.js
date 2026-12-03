// Sidebar item 12: Admin guide (brief §2.12). Owner: admin-shell (final values).
//
// One of the eleven per-area modules src/admin/nav.js puts in sidebar order. It says
// where the item points, its icon (a symbol id in partials/admin/icons.ejs), its group
// ('more': below the divider) and who may open it: 'admin.home', which every
// admin-site role holds, so the guide is never locked. The route itself is
// src/routes/admin/guide.js, which checks the same capability.

/**
 * The guide's sidebar item. `guide: null` because the guide page has no "Help with
 * this screen" link of its own (it is the help).
 * @type {import('../nav.js').NavItem}
 */
export const item = {
  key: 'guide',
  label: 'Admin guide',
  href: '/admin/guide',
  icon: 'i-guide',
  group: 'more',
  capabilities: ['admin.home'],
  guide: null,
};

/**
 * Link builders other areas use (adminLinks.guide.*): the guide page, or one heading
 * in it. `id` is a heading id made by guide.js slugify ("Approving a field entry" →
 * "approving-a-field-entry").
 */
export const links = {
  home: () => '/admin/guide',
  anchor: (id) => `/admin/guide#${id}`,
};
