// Sidebar item 9: Data (brief §2.9). Owner: data-spending.
// Final values (MASTER_PLAN §3.1): Insights for everyone with staff access who could
// read the figures before (insights.view: admin, editor, viewer), Tables, the advanced
// table editor, for admins only (data.manage; overnight decision "Keep the generic
// Data table editor as an advanced area under Data → Tables").

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'data',
  label: 'Data',
  href: '/admin/data',
  icon: 'i-data',
  group: 'more',
  capabilities: ['insights.view', 'data.manage'],
  guide: 'data-charts-and-downloads',
  tabs: [
    { key: 'insights', label: 'Insights', href: '/admin/data', capabilities: ['insights.view'] },
    { key: 'tables', label: 'Tables', href: '/admin/data/tables', capabilities: ['data.manage'] },
  ],
};

export const links = {
  home: () => '/admin/data',
  downloads: () => '/admin/data#downloads',
  tables: () => '/admin/data/tables',
  table: (name) => `/admin/data/${encodeURIComponent(name)}`,
  tableRow: '/admin/data/:name/:key',
};
