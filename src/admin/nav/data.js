// Sidebar item 9: Data (brief §2.9). Owner: data-spending.
// INTERIM values (admin-shell): only the table editor exists (data.manage); the owner
// adds Insights (insights.view) and the two tabs (MASTER_PLAN §3.1).

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'data',
  label: 'Data',
  href: '/admin/data',
  icon: 'i-data',
  group: 'more',
  capabilities: ['data.manage'],
  guide: 'data-charts-and-downloads',
  tabs: [],
};

export const links = {
  home: () => '/admin/data',
  downloads: () => '/admin/data',
  tables: () => '/admin/data',
  table: (name) => `/admin/data/${encodeURIComponent(name)}`,
  tableRow: '/admin/data/:name/:key',
};
