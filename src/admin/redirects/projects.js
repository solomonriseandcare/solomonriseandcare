// Old Projects addresses (brief 2.13: "Redirect their old addresses to the new place
// (301) so bookmarks work"), in the MASTER_PLAN §3.2 row shape. Specific rows come
// before `:id` rows; `when` keeps a word (/admin/projects/new, /review…) from being
// read as a project id.
//
// Until the shell's central table (src/admin/redirects.js + routes/admin/_redirects.js)
// is in the tree, routes/admin/projects.js registers these rows itself; once both
// are there the central router answers first and the rows are simply matched twice.

const numericId = (req) => /^\d+$/.test(req.params.id ?? '');

/** @type {Array<{ from: string, to: string | ((req: import('express').Request) => string), keepQuery?: true|string[], when?: (req: import('express').Request) => boolean, why: string }>} */
export default [
  { from: '/admin/projects/plans', to: '/admin/projects', why: 'Check-in plans overview removed (brief 2.13): each project has one check-in line.' },
  { from: '/admin/projects/progress', to: '/admin/projects', why: 'Progress overview removed (brief 2.13): All projects shows each project’s progress.' },
  { from: '/admin/projects/templates{/*rest}', to: '/admin/projects', why: 'Check-in plan templates removed (brief 2.13).' },
  { from: '/admin/projects/checkins{/*rest}', to: '/admin/projects', why: 'Check-ins due and overdue removed (brief 2.13): the field app’s To do list shows them.' },
  { from: '/admin/projects/:id/text', to: '/admin/projects/:id#basics', when: numericId, why: 'Public text is the Basics and Website sections of the project page.' },
  { from: '/admin/projects/:id/plan{/*rest}', to: '/admin/projects/:id#checkins', when: numericId, why: 'The check-in plan is the Check-ins section of the project page.' },
  { from: '/admin/projects/:id/team', to: '/admin/projects/:id#team', when: numericId, why: 'Field team is a section of the project page.' },
  { from: '/admin/projects/:id/progress', to: '/admin/projects/:id#progress', when: numericId, why: 'Progress is a section of the project page.' },
  { from: '/admin/map', to: '/admin/website?page=projects', why: 'Map & featured projects removed (brief 2.13): Featured is in each project’s Website section and the tour order in Website → Projects on the website.' },
];

/**
 * Where a row sends this request: `:param`s substituted (URL-encoded), its own query
 * and hash kept, and the request's query carried over for `keepQuery` keys.
 * @param {{to: string|Function, keepQuery?: true|string[]}} row
 * @param {import('express').Request} req
 */
export function projectsLegacyLocation(row, req) {
  const raw = typeof row.to === 'function' ? row.to(req) : row.to;
  const [beforeHash, hash = ''] = raw.split('#');
  const [path, query = ''] = beforeHash.split('?');
  const target = path.replace(/:(\w+)/g, (m, name) => encodeURIComponent(req.params[name] ?? ''));
  const params = new URLSearchParams(query);
  if (row.keepQuery) {
    const keys = row.keepQuery === true ? Object.keys(req.query ?? {}) : row.keepQuery;
    for (const k of keys) {
      const v = req.query?.[k];
      if (typeof v === 'string' && v !== '') params.set(k, v);
    }
  }
  const qs = params.toString();
  return `${target}${qs ? `?${qs}` : ''}${hash ? `#${hash}` : ''}`;
}
