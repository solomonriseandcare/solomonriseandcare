// Old addresses of the Projects pages the review/stories/catalog half of the projects
// lane removed (brief 2.13: Field entries, People & consent, Numbers we count, Project
// tags), as 301 rows in the shape of MASTER_PLAN §3.2. The central table
// (src/admin/redirects.js) imports this file next to redirects/projects.js; until it
// exists the three projects-* routers register these rows themselves
// (src/admin/review-helpers.js registerLegacyRows), behind the admin role guard.

/** /admin/entries?show=… → To review with the matching status (and project kept). */
function reviewFromEntries(req) {
  const show = String(req.query?.show ?? '');
  const status = show === 'needs_changes' ? 'sent_back' : show === 'approved' ? 'approved' : null;
  const q = new URLSearchParams();
  if (status) q.set('status', status);
  const project = String(req.query?.projectId ?? req.query?.project ?? '');
  if (/^\d{1,15}$/.test(project)) q.set('project', project);
  const s = q.toString();
  return `/admin/projects/review${s ? `?${s}` : ''}`;
}

const numeric = (name) => (req) => /^\d{1,15}$/.test(String(req.params?.[name] ?? ''));

/** @type {Array<{ from: string, to: string | ((req) => string), keepQuery?: true|string[], when?: (req) => boolean, why: string }>} */
export default [
  { from: '/admin/entries', to: reviewFromEntries, why: 'Field entries is now Projects → To review (brief 2.13)' },
  { from: '/admin/entries/:id/needs-changes', to: '/admin/entries/:id', why: 'Send back is on the entry card (brief 2.3.6)' },
  { from: '/admin/consent', to: '/admin/projects/stories', why: 'People & consent is folded into To review and Stories (brief 2.3.6)' },
  { from: '/admin/consent/new', to: '/admin/projects/stories', why: 'Consents are recorded on review cards and stories (brief 2.3.6)' },
  { from: '/admin/consent/:id/photos{/*rest}', to: '/admin/consent/:id', why: 'Photos are linked to consents on the review card (brief 2.3.6)' },
  { from: '/admin/projects/numbers', to: '/admin/projects/tags#indicators', why: 'Numbers we count is now Tags & indicators (brief 2.13)' },
  { from: '/admin/projects/numbers/new', to: '/admin/projects/tags#indicators', why: 'New indicators are added in Tags & indicators (brief 2.3)' },
  { from: '/admin/projects/numbers/:id', to: '/admin/projects/indicators/:id', when: numeric('id'), why: 'An indicator has its own edit page (brief 2.3)' },
  { from: '/admin/projects/tags/:tagId/delete', to: '/admin/projects/tags', why: 'Tags are removed from Tags & indicators (brief 2.3)' },
  { from: '/admin/projects/:id/stories', to: '/admin/projects/:id#stories', when: numeric('id'), why: 'A project’s stories are a section of its page (brief 2.3)' },
  { from: '/admin/projects/:id/stories/:storyId/unpublish', to: '/admin/projects/:id/stories/:storyId', when: numeric('id'), why: 'Take off the website is a switch now (brief 2.3 Stories)' },
];
