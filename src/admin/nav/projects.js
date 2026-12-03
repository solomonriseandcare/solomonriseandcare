// Sidebar item 3: Projects (brief §2.3). Owner: projects.
// FINAL values (MASTER_PLAN §3.1, §3.21): the tabs All projects, To review (entries
// badge), Stories (stories badge) and Tags & indicators, and the link builders at the
// addresses the projects lane built. The entry page (/admin/entries/:id) and a consent
// record (/admin/consent/:id) keep their addresses and belong to Projects.
// Final polish: Drafts (R19, projects.edit) after All projects and Recently deleted
// (R18, admins: projects.delete) at the end, at the addresses the projects lane builds.
//
// How it is used: src/admin/nav.js collects one such file per sidebar item and the admin
// shell (src/admin/shell.js) draws the sidebar and each page's tab row from it. A
// sidebar item or tab shows only to someone holding one of its `capabilities`
// (middleware/roles.js), so a View only person sees Projects but not Drafts or Recently
// deleted. `aliases` keep the Projects item highlighted on the entry and consent pages,
// which live at other addresses. `badges` names the counts (services/badges.js) the
// sidebar shows beside the item. Nothing here grants access: every route checks its own
// capability again (requireCan).

/**
 * The Projects sidebar item and its tabs. Data only, read by src/admin/nav.js.
 * @type {import('../nav.js').NavItem}
 */
export const item = {
  key: 'projects',
  label: 'Projects',
  href: '/admin/projects',
  icon: 'i-projects',
  group: 'main',
  capabilities: ['projects.view'],
  aliases: ['/admin/entries', '/admin/consent'],
  badges: ['entries', 'stories'],
  guide: 'projects',
  tabs: [
    { key: 'all', label: 'All projects', href: '/admin/projects', capabilities: ['projects.view'] },
    { key: 'drafts', label: 'Drafts', href: '/admin/projects/drafts', capabilities: ['projects.edit'] },
    { key: 'review', label: 'To review', href: '/admin/projects/review', capabilities: ['entries.view'], badge: 'entries' },
    { key: 'stories', label: 'Stories', href: '/admin/projects/stories', capabilities: ['projects.view'], badge: 'stories' },
    { key: 'tags', label: 'Tags & indicators', href: '/admin/projects/tags', capabilities: ['projects.view'] },
    { key: 'deleted', label: 'Recently deleted', href: '/admin/projects/deleted', capabilities: ['projects.delete'] },
  ],
};

// "?a=1&b=2" from an object, leaving out empty values, or '' when nothing is left, so a
// link never ends in a bare "?".
const query = (params) => {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== ''));
  const s = q.toString();
  return s ? `?${s}` : '';
};

/**
 * Link builders for the Projects area. src/admin/nav.js publishes them as
 * `adminLinks.projects` (for example adminLinks.projects.project(12, 'checkins')), so
 * other areas and the redirect table link into Projects without writing the addresses
 * by hand, and an address that moves changes in one place. Each returns a path under
 * /admin.
 */
export const links = {
  home: () => '/admin/projects',
  newProject: () => '/admin/projects/new',
  drafts: () => '/admin/projects/drafts',
  deleted: () => '/admin/projects/deleted',
  project: (id, section) => `/admin/projects/${id}${section ? `#${section}` : ''}`,
  // To review's filters: ?status=sent_back|approved (waiting is the default) and ?project=.
  review: ({ project, status } = {}) => `/admin/projects/review${query({ status: status && status !== 'waiting' ? status : undefined, project })}`,
  entry: (id) => `/admin/entries/${id}`,
  stories: () => '/admin/projects/stories',
  storyConfirm: (reportId) => `/admin/projects/stories/confirm/${reportId}`,
  story: (projectId, storyId) => `/admin/projects/${projectId}/stories/${storyId}`,
  tags: () => '/admin/projects/tags',
  indicators: () => '/admin/projects/tags#indicators',
  indicator: (id) => `/admin/projects/indicators/${id}`,
  numberSources: (id) => `/admin/projects/numbers/${id}/sources`,
  consent: (id) => `/admin/consent/${id}`,
};
