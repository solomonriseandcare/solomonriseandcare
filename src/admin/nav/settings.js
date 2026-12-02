// Sidebar item 11: Settings (brief §2.11). Owner: team-board-activity-settings.
// Tabs Your account, Notifications, Display (everyone) and Organization (admins).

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
