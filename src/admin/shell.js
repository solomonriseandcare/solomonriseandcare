// The admin shell's server side (admin-shell.md §4; MASTER_PLAN §3.3):
//
//   adminShellLocals    sync middleware app.js mounts on /admin BEFORE the role guard, so
//                       every admin page (and the guard's own 403 for a field-only
//                       account) gets the sidebar, whatever order the area files load in.
//   prepareAdminLayout  called by res.renderPage for the admin layout, just before the
//                       view renders: adds the count badges (one SQL statement, at most
//                       once per request, only for pages that succeed). Never rejects.
//   displayPrefs        the person's display choices (text size, high contrast, reduce
//                       motion) for the <html> element; defaults until Settings stores them.

import { can } from '../middleware/roles.js';
import { adminShellFor, applyBadges } from './nav.js';
import { badgesFor } from '../services/badges.js';

const DEFAULT_DISPLAY = Object.freeze({ textSize: 'normal', highContrast: false, reduceMotion: false });
const TEXT_SIZES = new Set(['small', 'normal', 'large']);

/**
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

/** @type {import('express').RequestHandler} */
export function adminShellLocals(req, res, next) {
  if (!res.locals.adminShell) res.locals.adminShell = adminShellFor(req.user, req.baseUrl + req.path);
  res.locals.adminDisplay ??= displayPrefs(req.user);
  next();
}

/**
 * Badges for a page about to be drawn in the admin layout. Only for GET pages that
 * succeed (MASTER_PLAN §3.3): skipped for error pages (status >= 400), a form posted
 * back with its errors, people who cannot use the admin, and requests that never
 * built a shell. On a slow or failing count the page is drawn without badges.
 * @returns {Promise<void>}
 */
export async function prepareAdminLayout(req, res) {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') return;
    if (!res.locals.adminShell || !req.user || res.statusCode >= 400 || !can(req.user, 'admin.home')) return;
    const counts = await badgesFor(req);
    res.locals.adminBadges = counts;
    if (counts) res.locals.adminShell = applyBadges(res.locals.adminShell, counts);
  } catch {
    // badgesFor already logs; the page is drawn without badges.
  }
}
