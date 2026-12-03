// Counts one view of a public page after it is sent (brief 2.10; DECISIONS "Page views
// counted by the site itself"). Mounted in app.js immediately before the site routers,
// so /admin, /api, sign-in, /media and static files (all answered earlier) never reach
// it. It changes nothing in the response: no header, no cookie, nothing written to the
// session. What is counted, and what is stored, is explained in services/pageViews.js.

import { recordPageView, countablePath, isLikelyBot } from '../services/pageViews.js';

/**
 * Decide now whether this request could be a counted view (a visitor's GET of a public
 * page, not an editor preview, a prefetch or a bot), and if so count it once the answer
 * has gone out and shows it was a page. Counting happens in memory (recordPageView);
 * services/pageViews.js writes the totals to page_view_counts later, so the page itself
 * never waits on a database write.
 * @type {import('express').RequestHandler}
 */
export function countPageViews(req, res, next) {
  if (req.method !== 'GET') return next(); // HEAD, POST… never
  if (req.user) return next(); // signed-in people: staff, field staff, the editor's preview
  const path = countablePath(req.path); // null unless a public page address
  if (!path) return next();
  const q = req.query ?? {};
  if (Object.hasOwn(q, 'edit') || Object.hasOwn(q, 'preview')) return next();
  const purpose = `${req.get('Sec-Purpose') ?? ''} ${req.get('Purpose') ?? ''} ${req.get('X-Purpose') ?? ''}`;
  if (/prefetch|prerender|preview/i.test(purpose)) return next(); // link prefetch, speculation rules
  if (isLikelyBot(req.get('User-Agent'))) return next(); // also an empty user agent
  res.on('finish', () => {
    // 200: the page was rendered. 304: the browser's copy was revalidated and shown
    // (Express drops Content-Type on a 304, so the address list is what proves it is a
    // page). Redirects, 404s and errors are not views.
    if (res.statusCode === 200 && !/^text\/html/.test(String(res.get('Content-Type') ?? ''))) return;
    if (res.statusCode === 200 || res.statusCode === 304) recordPageView(path);
  });
  return next();
}

export default countPageViews;
