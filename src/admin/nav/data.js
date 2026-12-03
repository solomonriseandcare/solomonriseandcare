// Sidebar item 9: Data (brief §2.9). Owner: data-spending.
// Final values (MASTER_PLAN §3.1): Insights for everyone with staff access who could
// read the figures before (insights.view: admin and view-only since the 2026-12 redesign;
// a Website editor no longer has it, src/middleware/roles.js), Tables, the advanced
// table editor, for admins only (data.manage; overnight decision "Keep the generic
// Data table editor as an advanced area under Data → Tables").
//
// Read by src/admin/nav.js, which builds the sidebar and the tab row: an item shows when
// the person has any of its capabilities, and each tab when they have its own. Hiding a
// link is only convenience; the routes check the same capabilities again.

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

// Addresses other areas link to, so a moved page changes here only. tableRow is a
// pattern (":name", ":key") for a caller to fill in.
export const links = {
  home: () => '/admin/data',
  downloads: () => '/admin/data#downloads',
  tables: () => '/admin/data/tables',
  table: (name) => `/admin/data/${encodeURIComponent(name)}`,
  tableRow: '/admin/data/:name/:key',
};
