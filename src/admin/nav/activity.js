// Sidebar item 8 (after the divider): Activity history (brief §2.8).
// Owner: team-board-activity-settings. INTERIM: audit.view only, until the Activity
// rewrite opens website changes to activity.website (MASTER_PLAN §3.1).

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'activity',
  label: 'Activity history',
  href: '/admin/activity',
  icon: 'i-activity',
  group: 'more',
  capabilities: ['audit.view'],
  guide: 'activity-history',
};

export const links = {
  home: () => '/admin/activity',
  entry: (id) => `/admin/activity/${id}`,
  websiteChanges: () => '/admin/activity',
};
