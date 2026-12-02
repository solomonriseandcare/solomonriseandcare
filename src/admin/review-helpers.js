// Helpers shared by the Projects → To review, Stories and Tags & indicators routers
// (src/routes/admin/projects-review.js, projects-stories.js, projects-tags.js). Not a
// router: src/routes/admin only holds routers (app.js loadRouterDir).

import { ZodError } from 'zod';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { projectsAttention } from '../services/review.js';
import { BADGE_TEXT, tabPending } from './nav.js';
import { item as projectsArea } from './nav/projects.js';
import db from '../db.js';

/** How many drafts and deleted projects there are (the tabs' counts, R18-R19). */
async function stateCounts() {
  const { rows } = await db.raw(
    `select count(*) filter (where is_draft and deleted_at is null)::int as drafts,
            count(*) filter (where deleted_at is not null)::int as deleted
       from projects`,
  );
  return rows[0];
}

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
 * indicators; final polish: Drafts (n) after All projects for people who can edit
 * projects, R19, and Recently deleted (n) at the end for admins, R18), for
 * page-header's `tabs` local or the views' own markup. countText is the whole of what a
 * screen reader hears for the (aria-hidden) count, as the shell's page-header partial
 * reads it, so it carries the number.
 * @param {{entries?: number, stories?: number, drafts?: number, deleted?: number}} counts
 * @param {{showReview?: boolean, showDrafts?: boolean, showDeleted?: boolean}} [opts]
 */
export function projectTabs(counts = {}, { showReview = true, showDrafts = false, showDeleted = false } = {}) {
  const entries = counts.entries || 0;
  const stories = counts.stories || 0;
  const drafts = counts.drafts || 0;
  const deleted = counts.deleted || 0;
  return [
    { key: 'all', label: 'All projects', href: '/admin/projects' },
    ...(showDrafts ? [{ key: 'drafts', label: 'Drafts', href: '/admin/projects/drafts', count: drafts, countText: `${drafts} ${drafts === 1 ? 'draft' : 'drafts'}` }] : []),
    ...(showReview ? [{ key: 'review', label: 'To review', href: '/admin/projects/review', count: entries, countText: BADGE_TEXT.entries(entries) }] : []),
    { key: 'stories', label: 'Stories', href: '/admin/projects/stories', count: stories, countText: BADGE_TEXT.stories(stories) }, // the sidebar's words (FA-14)
    { key: 'tags', label: 'Tags & indicators', href: '/admin/projects/tags' },
    ...(showDeleted ? [{ key: 'deleted', label: 'Recently deleted', href: '/admin/projects/deleted', count: deleted, countText: `${deleted} recently deleted` }] : []),
  ];
}

/**
 * The tabs for this person: counts are the sidebar badge's (MASTER_PLAN §3.7: only
 * what they can act on; viewers see none). The shell's res.locals.adminBadges wins
 * once it is set; until then services/review.js projectsAttention (same predicates).
 * Drafts and Recently deleted counts come from the projects lane: `extra`, or
 * res.locals.projectTabCounts ({drafts, deleted}); none shows until one is given.
 * @param {{drafts?: number, deleted?: number}} [extra]
 */
export async function projectTabsFor(req, res, extra = {}) {
  const b = res.locals?.adminBadges;
  const counts = b && typeof b === 'object' ? { entries: b.entries ?? 0, stories: b.stories ?? 0 } : await projectsAttention(req.user);
  let more = { ...(res.locals?.projectTabCounts ?? {}), ...extra };
  // A tab whose screen is not built yet stays hidden (nav/projects.js `pending`).
  const showDrafts = can(req.user, 'projects.edit') && !tabPending(projectsArea, 'drafts');
  const showDeleted = can(req.user, 'projects.delete') && !tabPending(projectsArea, 'deleted');
  if ((showDrafts && more.drafts == null) || (showDeleted && more.deleted == null)) more = { ...(await stateCounts()), ...more };
  return projectTabs({ ...counts, drafts: more.drafts ?? 0, deleted: more.deleted ?? 0 }, { showReview: can(req.user, 'entries.view'), showDrafts, showDeleted });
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
