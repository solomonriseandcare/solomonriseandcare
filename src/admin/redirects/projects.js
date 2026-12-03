// Every old Projects address (brief 2.13: "Redirect their old addresses to the new place
// (301) so bookmarks work"), in the MASTER_PLAN §3.2 row shape: Check-in plans, Check-ins
// due and overdue, plan templates, Progress, a project's Public text / Plan / Team /
// Progress / Stories pages, Map & featured projects, Field entries, People & consent,
// Numbers we count and Project tags. Specific rows come before `:id` rows; `when` keeps
// a word (/admin/projects/new, /review…) from being read as a project id.
//
// Two old sub-pages of pages that stay (an entry's "needs changes" page, a story's
// "take it off the website" question) are answered by their own routers (entries.js,
// stories.js), next to the page they belong to, not here.
//
// The central table (src/admin/redirects.js + src/routes/admin/_redirects.js, admin
// shell) imports this file as the Projects area's rows and serves them.
//
// Row fields: `from` is an Express path (":id" a parameter, "{/*rest}" any tail);
// `to` is the new path (":id" filled from the request) or a function of the request;
// `when` must be true for the row to apply; `keepQuery` passes the query string on
// (true) or only the keys it lists (none of these rows uses it);
// `why` is for people reading the table. The router answers 301 (moved for good), so
// browsers and bookmarks learn the new address. Data only: no database, no audit.

// A `when` test: the named route parameter is a plain number (a project id), so the
// words "new", "review", "tags" and so on are never read as an id.
const numeric = (name) => (req) => /^\d{1,15}$/.test(String(req.params?.[name] ?? ''));

/**
 * /admin/entries?show=… → To review with the matching status (and the project kept).
 * The old Field entries list used show=needs_changes|approved and projectId=; To review
 * calls them status=sent_back|approved and project=. Only a numeric project id is
 * copied, so nothing a visitor typed reaches the new address unchecked.
 */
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
  { from: '/admin/projects/plans', to: '/admin/projects', why: 'Check-in plans overview removed (brief 2.13): each project page lists its check-ins.' },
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
  { from: '/admin/entries', to: reviewFromEntries, why: 'Field entries is now Projects → To review (brief 2.13).' },
  { from: '/admin/consent', to: '/admin/projects/stories', why: 'People & consent is folded into To review and Stories (brief 2.3.6).' },
  { from: '/admin/consent/new', to: '/admin/projects/stories', why: 'Consents are recorded on review cards and stories (brief 2.3.6).' },
  { from: '/admin/consent/:id/photos{/*rest}', to: '/admin/consent/:id', why: 'Photos are linked to consents on the review card (brief 2.3.6).' },
  { from: '/admin/map', to: '/admin/website?page=projects', why: 'Map & featured projects removed (brief 2.13): Featured is in each project’s Website section and the tour order in Website → Projects on the website.' },
];
