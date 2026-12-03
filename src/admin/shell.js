// The admin shell's server side (admin-shell.md §4; MASTER_PLAN §3.3):
//
//   adminShellLocals    sync middleware app.js mounts on /admin BEFORE the role guard, so
//                       every admin page (and the guard's own 403 for a field-only
//                       account) gets the sidebar, whatever order the area files load in.
//   prepareAdminLayout  called by res.renderPage for the admin layout, just before the
//                       view renders: adds the count badges (one SQL statement, at most
//                       once per request, only for pages that succeed). Never rejects.
//   displayPrefs        a first value for the person's display choices (text size, high
//                       contrast, reduce motion) on the <html> element. The stored choices
//                       live in the user_preferences table and are read by
//                       services/preferences.js adminDisplayLocals, which app.js mounts
//                       AFTER the role guard and which overwrites this value. So in
//                       practice this file's value is only used by pages drawn before that
//                       middleware runs (the guard's own 403 page, an early error page).
//
// How a request flows through the shell (app.js order):
//   1. adminShellLocals (here): res.locals.adminShell = nav.js adminShellFor(user, path),
//      the sidebar items, the current area and its tabs, and the signed-in person.
//   2. requireRole(...ADMIN_SITE_ROLES): visitors go to /login, field-only accounts get 403.
//   3. adminDisplayLocals: the stored display choices.
//   4. The area routers (src/routes/admin/*.js, alphabetical) answer the page and call
//      res.renderPage(view, locals, { layout: 'admin' }).
//   5. renderPage calls prepareAdminLayout (here) first, which fills in the count badges,
//      then renders the view and wraps it in layouts/admin.ejs.
//
// Tables: none directly. The badge counts come from services/badges.js, which reads
// inquiries, field_reports, media, stories, projects and field_help_messages.
//
// Nothing here decides permissions on its own: every check is roles.js can(), the one
// copy of the §4 capability table.

import { can } from '../middleware/roles.js';
import { adminShellFor, applyBadges } from './nav.js';
import { badgesFor } from '../services/badges.js';

// The defaults every admin page starts from: normal text, normal contrast, motion on.
const DEFAULT_DISPLAY = Object.freeze({ textSize: 'normal', highContrast: false, reduceMotion: false });
// The only text sizes the layout knows (admin.css html[data-text-size]); anything else
// falls back to 'normal' so a bad stored value can never break the page's CSS.
const TEXT_SIZES = new Set(['small', 'normal', 'large']);

/**
 * The display choices for a person, cleaned to the three known settings. Reads
 * `user.preferences.display` when a caller passes a user object that carries it; the
 * signed-in req.user does not (loadUser does not attach preferences), so for real
 * requests this returns the defaults and services/preferences.js supplies the stored
 * values later in the chain. Pure: no database, no side effects.
 * @param {{preferences?: {display?: object}}|null} user
 * @returns {{textSize: 'small'|'normal'|'large', highContrast: boolean, reduceMotion: boolean}}
 */
export function displayPrefs(user) {
  const d = user?.preferences?.display;
  if (!d) return { ...DEFAULT_DISPLAY };
  return {
    textSize: TEXT_SIZES.has(d.textSize) ? d.textSize : 'normal',
    highContrast: Boolean(d.highContrast),
    reduceMotion: Boolean(d.reduceMotion),
  };
}

/**
 * Express middleware on every /admin request (app.js, before the role guard). Builds
 * res.locals.adminShell, the sidebar model the admin layout draws, and a first
 * res.locals.adminDisplay. Synchronous and pure (no database), so it can never fail a
 * request. Runs for everyone, signed in or not: adminShellFor gives an empty sidebar to
 * someone who cannot use the admin, so a visitor or a field-only account never sees the
 * list of areas, even on the 403 page.
 * Path: req.baseUrl is '/admin' here (the mount point) and req.path is the rest, so the
 * pair is the full address the current area and tab are worked out from.
 * @type {import('express').RequestHandler}
 */
export function adminShellLocals(req, res, next) {
  // A route that already built its own shell keeps it.
  if (!res.locals.adminShell) res.locals.adminShell = adminShellFor(req.user, req.baseUrl + req.path);
  // ??= so a value set earlier is kept; adminDisplayLocals overwrites it after the guard.
  res.locals.adminDisplay ??= displayPrefs(req.user);
  next();
}

/**
 * Badges for a page about to be drawn in the admin layout. Only for GET pages that
 * succeed (MASTER_PLAN §3.3): skipped for error pages (status >= 400), a form posted
 * back with its errors, people who cannot use the admin, and requests that never
 * built a shell. On a slow or failing count the page is drawn without badges.
 *
 * Called by res.renderPage (app.js) for layout 'admin' only, before the view renders,
 * so the page header's tab counts (inside the view) and the sidebar badges (in the
 * layout) show the same numbers. Side effects: sets res.locals.adminBadges (the raw
 * counts, which a screen may reuse instead of counting again) and replaces
 * res.locals.adminShell with a copy that carries the badges. One read-only SQL
 * statement (services/badges.js badgesFor), memoised per request and cut off after
 * 800 ms, so a slow database never holds up the page.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @returns {Promise<void>}
 */
export async function prepareAdminLayout(req, res) {
  try {
    // A POST that draws a page is a form shown again with its errors: no badges, no query.
    if (req.method !== 'GET' && req.method !== 'HEAD') return;
    // Error pages and people without the admin get the shell as it is (no counts).
    if (!res.locals.adminShell || !req.user || res.statusCode >= 400 || !can(req.user, 'admin.home')) return;
    const counts = await badgesFor(req);
    res.locals.adminBadges = counts;
    // null means the count timed out or failed: the page is drawn without badges.
    if (counts) res.locals.adminShell = applyBadges(res.locals.adminShell, counts);
  } catch {
    // badgesFor already logs; the page is drawn without badges.
  }
}
