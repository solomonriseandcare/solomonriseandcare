// Sidebar item 6: Team (brief §2.6). Owner: team-board-activity-settings.
// Tabs People and Field app help (count of new messages); final addresses.
//
// src/admin/nav.js reads `item` for the sidebar (admins only: team.manage) and the tabs
// at the top of Team; `badges: ['help']` puts the count of New field app help messages
// on the sidebar item and the Field app help tab. `links` (adminLinks.team.*) is how
// other screens link into Team: Activity history's "Who" link, a help message's "See …
// in People", the redirect table below.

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

// person(id) and helpMessage(id) open the dialog on arrival (detail-dialog.js reads
// ?person= and ?message=); #person / #message also scroll there without JavaScript.
export const links = {
  home: () => '/admin/team',
  person: (id) => `/admin/team?person=${id}#person`,
  help: () => '/admin/team/help',
  helpMessage: (id) => `/admin/team/help?message=${id}#message`,
  invite: () => '/admin/team#invite',
};
