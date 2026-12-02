// Sidebar item 6: Team (brief §2.6). Owner: team-board-activity-settings.
// Tabs People and Field app help (count of new messages); final addresses.

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'team',
  label: 'Team',
  href: '/admin/team',
  icon: 'i-team',
  group: 'main',
  capabilities: ['team.manage'],
  badges: ['help'],
  guide: 'team',
  tabs: [
    { key: 'people', label: 'People', href: '/admin/team', capabilities: ['team.manage'] },
    { key: 'help', label: 'Field app help', href: '/admin/team/help', capabilities: ['team.manage'], badge: 'help' },
  ],
};

export const links = {
  home: () => '/admin/team',
  person: (id) => `/admin/team?person=${id}#person`,
  help: () => '/admin/team/help',
  helpMessage: (id) => `/admin/team/help?message=${id}#message`,
  invite: () => '/admin/team#invite',
};
