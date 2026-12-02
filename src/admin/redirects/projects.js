// Every old Projects address (brief 2.13: "Redirect their old addresses to the new place
// (301) so bookmarks work"), in the MASTER_PLAN §3.2 row shape: Check-in plans, Check-ins
// due and overdue, plan templates, Progress, a project's Public text / Plan / Team /
// Progress / Stories pages, Map & featured projects, Field entries, People & consent,
// Numbers we count and Project tags. Specific rows come before `:id` rows; `when` keeps
// a word (/admin/projects/new, /review…) from being read as a project id.
//
// The central table (src/admin/redirects.js + src/routes/admin/_redirects.js, admin
// shell) imports this file as the Projects area's rows. Until it is in the tree,
// src/routes/admin/_projects-redirects.js serves these rows itself (and steps aside
// once the central router exists).

const numeric = (name) => (req) => /^\d{1,15}$/.test(String(req.params?.[name] ?? ''));

/** /admin/entries?show=… → To review with the matching status (and the project kept). */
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

/** @type {Array<{ from: string, to: string | ((req: import('express').Request) => string), keepQuery?: true|string[], when?: (req: import('express').Request) => boolean, why: string }>} */
export default [
  { from: '/admin/projects/plans', to: '/admin/projects', why: 'Check-in plans overview removed (brief 2.13): each project has one check-in line.' },
  { from: '/admin/projects/progress', to: '/admin/projects', why: 'Progress overview removed (brief 2.13): All projects shows each project’s progress.' },
  { from: '/admin/projects/templates{/*rest}', to: '/admin/projects', why: 'Check-in plan templates removed (brief 2.13).' },
  { from: '/admin/projects/checkins{/*rest}', to: '/admin/projects', why: 'Check-ins due and overdue removed (brief 2.13): the field app’s To do list shows them.' },
  { from: '/admin/projects/numbers', to: '/admin/projects/tags#indicators', why: 'Numbers we count is now Tags & indicators (brief 2.13).' },
  { from: '/admin/projects/numbers/new', to: '/admin/projects/tags#indicators', why: 'New indicators are added in Tags & indicators (brief 2.3).' },
  { from: '/admin/projects/numbers/:id', to: '/admin/projects/indicators/:id', when: numeric('id'), why: 'An indicator has its own edit page (brief 2.3).' },
  { from: '/admin/projects/tags/:tagId/delete', to: '/admin/projects/tags', why: 'Tags are removed from Tags & indicators (brief 2.3).' },
  { from: '/admin/projects/:id/text', to: '/admin/projects/:id#basics', when: numeric('id'), why: 'Public text is the Basics and Website sections of the project page.' },
  { from: '/admin/projects/:id/plan{/*rest}', to: '/admin/projects/:id#checkins', when: numeric('id'), why: 'The check-in plan is the Check-ins section of the project page.' },
  { from: '/admin/projects/:id/team', to: '/admin/projects/:id#team', when: numeric('id'), why: 'Field team is a section of the project page.' },
  { from: '/admin/projects/:id/progress', to: '/admin/projects/:id#progress', when: numeric('id'), why: 'Progress is a section of the project page.' },
  { from: '/admin/projects/:id/stories', to: '/admin/projects/:id#stories', when: numeric('id'), why: 'A project’s stories are a section of its page (brief 2.3).' },
  { from: '/admin/projects/:id/stories/:storyId/unpublish', to: '/admin/projects/:id/stories/:storyId', when: numeric('id'), why: 'Taking a story off the website is a switch now (brief 2.3 Stories).' },
  { from: '/admin/entries', to: reviewFromEntries, why: 'Field entries is now Projects → To review (brief 2.13).' },
  { from: '/admin/entries/:id/needs-changes', to: '/admin/entries/:id', why: 'Send back is on the entry’s review card (brief 2.3.6).' },
  { from: '/admin/consent', to: '/admin/projects/stories', why: 'People & consent is folded into To review and Stories (brief 2.3.6).' },
  { from: '/admin/consent/new', to: '/admin/projects/stories', why: 'Consents are recorded on review cards and stories (brief 2.3.6).' },
  { from: '/admin/consent/:id/photos{/*rest}', to: '/admin/consent/:id', why: 'Photos are linked to consents on the review card (brief 2.3.6).' },
  { from: '/admin/map', to: '/admin/website?page=projects', why: 'Map & featured projects removed (brief 2.13): Featured is in each project’s Website section and the tour order in Website → Projects on the website.' },
];

/**
 * Where a row sends this request: `:param`s substituted (URL-encoded), its own query
 * and hash kept, and the request's query carried over for `keepQuery` keys. The same
 * result as the central table's legacyLocation (src/admin/redirects.js).
 * @param {{to: string|Function, keepQuery?: true|string[]}} row
 * @param {import('express').Request} req
 */
export function projectsLegacyLocation(row, req) {
  const raw = typeof row.to === 'function' ? row.to(req) : row.to;
  const [beforeHash, hash = ''] = raw.split('#');
  const [path, query = ''] = beforeHash.split('?');
  const target = path.replace(/:(\w+)/g, (m, name) => encodeURIComponent(req.params?.[name] ?? ''));
  const params = new URLSearchParams(query);
  if (row.keepQuery) {
    const keys = row.keepQuery === true ? Object.keys(req.query ?? {}) : row.keepQuery;
    for (const k of keys) {
      const v = req.query?.[k];
      if (typeof v === 'string' && v !== '' && !params.has(k)) params.set(k, v);
    }
  }
  const qs = params.toString();
  return `${target}${qs ? `?${qs}` : ''}${hash ? `#${hash}` : ''}`;
}
