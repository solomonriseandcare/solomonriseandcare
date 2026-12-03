// Sidebar item 5: University board (brief §2.7). Owner: board.
//
// Final polish R28 (call 14): the Applications list is gone. The item opens Open
// problems; each problem's page lists its applications, and an application keeps its
// own page under /admin/board/applications/:id (the alias keeps those pages, and the
// old /admin/board address that now redirects, in this area). No badge: the Dashboard
// card and the badge's count went with the list (data lane, R34).

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'board',
  label: 'University board',
  href: '/admin/board/problems',
  aliases: ['/admin/board'],
  icon: 'i-board',
  group: 'main',
  capabilities: ['board.view'],
  guide: 'university-board',
  tabs: [{ key: 'problems', label: 'Open problems', href: '/admin/board/problems', capabilities: ['board.view'] }],
};

export const links = {
  home: () => '/admin/board/problems',
  problems: () => '/admin/board/problems',
  archivedProblems: () => '/admin/board/problems?show=archived',
  problem: (id) => `/admin/board/problems/${id}`,
  /** A problem's own list of its applications (R28: where the Applications list went). */
  problemApplications: (id) => `/admin/board/problems/${id}#applications`,
  application: (id) => `/admin/board/applications/${id}`,
  /**
   * Kept for the callers that asked for "the application in the list's panel" (Activity
   * history, src/services/activity.js): the list and its panel are gone (R28), so it is
   * the application's own page now.
   */
  applicationPanel: (id) => `/admin/board/applications/${id}`,
};
