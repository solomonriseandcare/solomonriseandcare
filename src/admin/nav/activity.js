// Sidebar item 8 (after the divider): Activity history (brief §2.8).
// Owner: team-board-activity-settings. Admins see everything (audit.view); editors see
// website changes only, with Undo (activity.website).

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'activity',
  label: 'Activity history',
  href: '/admin/activity',
  icon: 'i-activity',
  group: 'more',
  capabilities: ['audit.view', 'activity.website'],
  guide: 'activity-history',
};

export const links = {
  home: () => '/admin/activity',
  entry: (id) => `/admin/activity/${id}`,
  websiteChanges: () => '/admin/activity?group=website',
};
