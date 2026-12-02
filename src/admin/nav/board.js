// Sidebar item 5: University board (brief §2.7). Owner: team-board-activity-settings.

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'board',
  label: 'University board',
  href: '/admin/board',
  icon: 'i-board',
  group: 'main',
  capabilities: ['board.view'],
  badges: ['applications'],
  guide: 'university-board',
  tabs: [
    { key: 'applications', label: 'Applications', href: '/admin/board', capabilities: ['board.view'], badge: 'applications' },
    { key: 'problems', label: 'Open problems', href: '/admin/board/problems', capabilities: ['board.view'] },
  ],
};

export const links = {
  home: () => '/admin/board',
  application: (id) => `/admin/board/applications/${id}`,
  applicationPanel: (id) => `/admin/board?app=${id}#application`,
  problems: () => '/admin/board/problems',
};
