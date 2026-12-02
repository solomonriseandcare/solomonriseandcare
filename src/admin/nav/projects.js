// Sidebar item 3: Projects (brief §2.3). Owner: projects.
// INTERIM values (admin-shell): the old screens (Field entries, Numbers we count) are
// still where the new tabs will be. The owner switches `tabs`, `aliases` and the
// builders to the final addresses (MASTER_PLAN §3.1) when it builds the new area.

/** @type {import('../nav.js').NavItem} */
export const item = {
  key: 'projects',
  label: 'Projects',
  href: '/admin/projects',
  icon: 'i-projects',
  group: 'main',
  capabilities: ['projects.view'],
  // The entry page keeps its address (/admin/entries/:id) and belongs to Projects.
  aliases: ['/admin/entries', '/admin/consent'],
  badges: ['entries', 'stories'],
  guide: 'projects',
  tabs: [
    { key: 'all', label: 'All projects', href: '/admin/projects', capabilities: ['projects.view'] },
    { key: 'review', label: 'To review', href: '/admin/entries', capabilities: ['entries.view'], badge: 'entries' },
    { key: 'tags', label: 'Tags & indicators', href: '/admin/projects/tags', capabilities: ['projects.view'] },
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
  project: (id) => `/admin/projects/${id}`,
  review: ({ project, status } = {}) => `/admin/entries${query({ project, show: status === 'sent_back' ? 'needs_changes' : status })}`,
  entry: (id) => `/admin/entries/${id}`,
  stories: () => '/admin/projects',
  storyConfirm: (reportId) => `/admin/entries/${reportId}`,
  story: (projectId, storyId) => `/admin/projects/${projectId}/stories/${storyId}`,
  tags: () => '/admin/projects/tags',
  indicators: () => '/admin/projects/numbers',
  indicator: (id) => `/admin/projects/numbers/${id}`,
  numberSources: (id) => `/admin/projects/numbers/${id}/sources`,
  consent: (id) => `/admin/consent/${id}`,
};
