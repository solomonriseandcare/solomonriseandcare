// Sidebar item 6: Team (brief §2.6). Owner: team-board-activity-settings.
// INTERIM values (admin-shell): Field app help is not built yet, so Team has no tabs
// and its help builders open the People list. The guide anchor is the invite topic the
// Team screen has always opened; the owner switches it to `team` with its rewrite.

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'team',
  label: 'Team',
  href: '/admin/team',
  icon: 'i-team',
  group: 'main',
  capabilities: ['team.manage'],
  badges: ['help'],
  guide: 'adding-a-team-member',
  tabs: [],
};

export const links = {
  home: () => '/admin/team',
  person: () => '/admin/team',
  help: () => '/admin/team',
  helpMessage: () => '/admin/team',
  invite: () => '/admin/team/invite',
};
