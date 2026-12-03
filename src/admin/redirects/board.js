// Old University board addresses that moved (MASTER_PLAN §3.2). Owner: board.
//
// Final polish R28 (call 14, "University Board/ applications, remove this page"): the
// Applications list at /admin/board is gone. Its address answers 301 to Open problems;
// a bookmark or email link that opened one application in the list's panel
// (?app=ID) goes to that application's own page, and the list filtered to one problem
// (?problem=ID) goes to that problem's page, which lists its applications.

// Collected by src/admin/redirects.js and served by src/routes/admin/_redirects.js
// (GET only, behind the admin role guard, as a 301). Only an id of digits is carried
// into the new address, so the query can't be used to build a redirect anywhere else.
const numeric = (v) => typeof v === 'string' && /^\d{1,15}$/.test(v);

/** /admin/board?app=… or ?problem=… → the page that shows it now. */
function fromApplicationsList(req) {
  const app = req.query?.app;
  const problem = req.query?.problem;
  if (numeric(app)) return `/admin/board/applications/${app}`;
  if (numeric(problem)) return `/admin/board/problems/${problem}#applications`;
  return '/admin/board/problems';
}

/** @type {Array<{ from: string, to: string | ((req: import('express').Request) => string), keepQuery?: true|string[], when?: (req: import('express').Request) => boolean, why: string }>} */
export default [
  {
    from: '/admin/board',
    to: fromApplicationsList,
    why: 'The Applications list was removed (final polish R28): the board opens on Open problems, each problem lists its applications, and every application keeps its own page.',
  },
];
