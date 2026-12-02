// Sidebar item 11: Settings (brief §2.11). Owner: team-board-activity-settings.
// INTERIM values (admin-shell): everyone's own settings are still "Your account" at
// /admin/account, and the organisation settings (admins) at /admin/settings. The owner
// switches the href to /admin/settings, adds the four tabs and the final builders.

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'settings',
  label: 'Settings',
  href: '/admin/account',
  icon: 'i-settings',
  group: 'more',
  capabilities: ['admin.home'],
  aliases: ['/admin/settings'],
  guide: 'your-account',
  tabs: [],
};

export const links = {
  home: () => '/admin/account',
  account: () => '/admin/account',
  notifications: () => '/admin/account',
  display: () => '/admin/account',
  organization: () => '/admin/settings',
  recoveryCodes: () => '/admin/account/recovery-codes',
};
