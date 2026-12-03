// Sidebar item 11: Settings (brief §2.11). Owner: team-board-activity-settings.
// Tabs Your account, Notifications, Display (everyone) and Organization (admins).
//
// src/admin/nav.js imports one such file per area: `item` becomes the sidebar entry
// and its tabs (each shown only to people holding one of its capabilities), and `links`
// become adminLinks.settings.*, the one place other code gets these addresses from (the
// redirect table beside this file uses them). The routes themselves, with their own
// guards, are in src/routes/admin/settings.js; hiding a tab here is not the security check.

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'settings',
  label: 'Settings',
  href: '/admin/settings',
  icon: 'i-settings',
  group: 'more',
  capabilities: ['admin.home'],
  guide: 'settings',
  tabs: [
    { key: 'account', label: 'Your account', href: '/admin/settings', capabilities: ['admin.home'] },
    { key: 'notifications', label: 'Notifications', href: '/admin/settings/notifications', capabilities: ['admin.home'] },
    { key: 'display', label: 'Display', href: '/admin/settings/display', capabilities: ['admin.home'] },
    { key: 'organization', label: 'Organization', href: '/admin/settings/organization', capabilities: ['settings.manage'] },
  ],
};

export const links = {
  home: () => '/admin/settings',
  account: () => '/admin/settings',
  notifications: () => '/admin/settings/notifications',
  display: () => '/admin/settings/display',
  organization: () => '/admin/settings/organization',
  recoveryCodes: () => '/admin/settings/account/recovery-codes',
};
