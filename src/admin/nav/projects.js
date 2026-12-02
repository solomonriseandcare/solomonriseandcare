// Sidebar item 3: Projects (brief §2.3). Owner: projects.
// FINAL values (MASTER_PLAN §3.1, §3.21): the tabs All projects, To review (entries
// badge), Stories (stories badge) and Tags & indicators, and the link builders at the
// addresses the projects lane built. The entry page (/admin/entries/:id) and a consent
// record (/admin/consent/:id) keep their addresses and belong to Projects.
// Final polish: Drafts (R19, projects.edit) after All projects and Recently deleted
// (R18, admins: projects.delete) at the end, at the addresses the projects lane builds.

/** @type {import('../nav.js').NavItem} */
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
    // pending: hidden until the projects lane mounts the screen (R19), then it deletes the flag.
    { key: 'drafts', label: 'Drafts', href: '/admin/projects/drafts', capabilities: ['projects.edit'], pending: true },
    { key: 'review', label: 'To review', href: '/admin/projects/review', capabilities: ['entries.view'], badge: 'entries' },
    { key: 'stories', label: 'Stories', href: '/admin/projects/stories', capabilities: ['projects.view'], badge: 'stories' },
    { key: 'tags', label: 'Tags & indicators', href: '/admin/projects/tags', capabilities: ['projects.view'] },
    // pending: hidden until the projects lane mounts the screen (R18), then it deletes the flag.
    { key: 'deleted', label: 'Recently deleted', href: '/admin/projects/deleted', capabilities: ['projects.delete'], pending: true },
  ],
};

const query = (params) => {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== ''));
  const s = q.toString();
  return s ? `?${s}` : '';
};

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
