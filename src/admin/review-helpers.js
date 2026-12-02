// Helpers shared by the Projects → To review, Stories and Tags & indicators routers
// (src/routes/admin/projects-review.js, projects-stories.js, projects-tags.js). Not a
// router: src/routes/admin only holds routers (app.js loadRouterDir).

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import { HttpError } from '../middleware/errors.js';
import { requireRole } from '../middleware/auth.js';

const VIEWS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'views');

/**
 * Whether the admin shell's page-header partial (MASTER_PLAN §3.3) is in this tree.
 * The views use it when it is, and draw the same markup themselves when it is not.
 */
export const hasPageHeader = existsSync(path.join(VIEWS, 'partials', 'admin', 'page-header.ejs'));

export function flash(req, type, message) {
  req.session.flash = { type, message };
}

const BACK = /^\/admin\/(projects|entries|consent)(\/[\w\-/]*)?(\?[\w=&%.-]*)?(#[\w-]+)?$/;

/**
 * Where a form goes back to: the posted `back` when it is one of this area's own
 * addresses (never another site, never `//`), else `fallback`.
 */
export function safeBack(value, fallback) {
  const v = typeof value === 'string' ? value : '';
  return v && BACK.test(v) && !v.includes('//') ? v : fallback;
}

/**
 * Field messages from a refused form: zod issues by their first path element, a
 * service's 4xx by its details.field. null when the error is not about the input.
 */
export function formErrors(err) {
  if (err instanceof ZodError) {
    const out = {};
    for (const issue of err.issues) out[String(issue.path[0] ?? '_form')] ??= issue.message;
    return out;
  }
  if (err instanceof HttpError && [403, 409, 422].includes(err.status)) return { [err.details?.field ?? '_form']: err.message };
  return null;
}

/** A refusal the person can act on (403 own entry, 409 stale or decided, 422 input). */
export function isUserFacing(err) {
  return err instanceof HttpError && [403, 409, 422].includes(err.status);
}

/** The first message of a refused form, for the status line. */
export function firstMessage(err, fallback = 'That did not work. Please try again.') {
  if (err instanceof ZodError) return err.issues[0]?.message ?? fallback;
  if (err instanceof HttpError) return err.message;
  return fallback;
}

/**
 * The Projects area tabs (brief 2.3: All projects, To review (count), Stories, Tags &
 * indicators), for page-header's `tabs` local or the views' own markup.
 * @param {{entries?: number, stories?: number}} counts
 * @param {{canReview?: boolean}} [opts]
 */
export function projectTabs(counts = {}, { showReview = true } = {}) {
  return [
    { key: 'all', label: 'All projects', href: '/admin/projects' },
    ...(showReview ? [{ key: 'review', label: 'To review', href: '/admin/projects/review', count: counts.entries || 0, countText: 'waiting' }] : []),
    { key: 'stories', label: 'Stories', href: '/admin/projects/stories', count: counts.stories || 0, countText: 'to confirm' },
    { key: 'tags', label: 'Tags & indicators', href: '/admin/projects/tags' },
  ];
}

/** What keeping a photo off the website did to the places that showed it. */
export function fallbackSentences(out) {
  const parts = [];
  if (out.recordsChanged) parts.push(`${out.recordsChanged === 1 ? 'One place' : `${out.recordsChanged} places`} on the website that showed it now ${out.recordsChanged === 1 ? 'shows' : 'show'} another picture.`);
  if (out.needsAttention) {
    parts.push(
      `${out.needsAttention === 1 ? 'One place' : `${out.needsAttention} places`} that used it could not be changed automatically. The public no longer sees the photo there, but please choose another picture for ${out.needsAttention === 1 ? 'it' : 'them'}.`,
    );
  }
  return parts;
}

function compile(from) {
  // Express 5 string paths only (route-guards test): the row's own pattern.
  return from.replace(/^\/admin/, '') || '/';
}

function fill(to, params) {
  return to.replace(/:(\w+)/g, (_, k) => encodeURIComponent(params[k] ?? ''));
}

/**
 * Register 301 rows (MASTER_PLAN §3.2 shape) on a router mounted at /admin. Used
 * until the central redirect table is in the tree; behind the admin role guard
 * because the router is.
 * @param {import('express').Router} router
 * @param {Array<{from: string, to: string|Function, when?: Function}>} rows
 */
export function registerLegacyRows(router, rows) {
  for (const row of rows) {
    router.get(compile(row.from), (req, res, next) => {
      if (row.when && !row.when(req)) return next();
      const to = typeof row.to === 'function' ? row.to(req) : fill(row.to, req.params);
      return res.redirect(301, to);
    });
  }
}

export { requireRole };
