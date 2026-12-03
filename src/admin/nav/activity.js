// Sidebar item 8 (after the divider): Activity history (brief §2.8).
// Owner: team-board-activity-settings. Admins see everything (audit.view). The item is
// shown to anyone holding either capability; activity.website (website changes only, with
// Undo) was the Website editor's until DECISIONS §113 and is admin-only now, so in
// practice only admins see the item. Someone without either sees it locked.
//
// src/admin/nav.js reads `item` (the sidebar entry: key, label, address, icon, which
// group it sits in, the capabilities that open it, and the Admin guide page its help
// link opens) and `links` (adminLinks.activity.*, the one place other screens build
// Activity addresses from).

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

// Addresses into Activity history: the list, one entry's own page, and the list on the
// Website chip.
export const links = {
  home: () => '/admin/activity',
  entry: (id) => `/admin/activity/${id}`,
  websiteChanges: () => '/admin/activity?group=website',
};
