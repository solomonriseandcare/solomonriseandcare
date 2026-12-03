// Sidebar count badges (brief §2.1; MASTER_PLAN §3.7, admin-shell.md §5).
//
// Each area that needs action shows how many things wait there: Inquiries (inquiries
// nobody has answered), Projects (field entries to review + field stories waiting for
// consent), Team (unanswered field app help). A badge shows only to people who can act
// on it (D3), so viewers see none.
//
// Final polish: the University board's applications count is gone with its
// Applications page (R28, R34; each problem lists its own applications). Archived
// messages are not waiting on anyone (D2), and entries of drafts and projects in
// Recently deleted are left out (D8, services/project-state.js).
//
// One statement per page: one scalar subquery per badge the person sees, computed at
// most once per request and only when an admin page is drawn (prepareAdminLayout). No
// cross-request cache, so approving an entry drops the badge on the very next page.
// Every list or tab that shows the same number must use the same predicate: import
// BADGE_SOURCES (or read res.locals.adminBadges).
//
// Who uses what:
//   * src/admin/shell.js (prepareAdminLayout) calls badgesFor(req) and puts the counts
//     in res.locals.adminBadges for the sidebar.
//   * src/services/dashboard.js reuses INQUIRIES_WAITING_WHERE, ENTRIES_WAITING_WHERE and
//     BADGE_SOURCES.entries so the Dashboard's cards count the same rows.
//   * src/services/review.js (Projects → To review), stories.js (Stories → Confirm),
//     projects.js (All projects) and notify.js (the staff summary emails) import the
//     same WHERE strings.
//
// Tables read (never written): inquiries, field_reports, media, stories, projects,
// field_help_messages. The SQL fragments are constants built from code only (no request
// data reaches them), which is why they can be pasted into raw SQL safely.
//
// The example rule: srca_show_example_data() is a database function that reads the
// "show example data" setting, so example rows count only while that switch is on.

import db from '../db.js';
import logger from '../logger.js';
import { can } from '../middleware/roles.js';
import { liveProjectSql } from './project-state.js';

/**
 * SQL: the entry `fr` belongs to a live project (D8): not a draft, not in Recently
 * deleted. Its own alias (lp), so it fits any query that has `field_reports as fr`.
 */
export const ENTRY_ON_LIVE_PROJECT = `exists (select 1 from projects lp where lp.id = fr.project_id and ${liveProjectSql('lp')})`;

/**
 * Field entries waiting on a reviewer (LE C.1 #10, LC-2): new entries, and approved
 * ones whose photos nobody has decided yet; never stories (they wait for consent, below),
 * with the example rule and on live projects only (D8). A condition on `field_reports
 * as fr`. The Projects badge, To review, All projects and the entries email all count
 * with exactly this text.
 */
export const ENTRIES_WAITING_WHERE = `(srca_show_example_data() or not fr.is_example) and fr.entry_type <> 'story' and ((fr.status = 'pending_review') or (fr.status = 'approved' and exists (select 1 from media m where m.report_id = fr.id and m.kind = 'field_photo' and m.deleted_at is null and m.review_status = 'pending'))) and ${ENTRY_ON_LIVE_PROJECT}`;

/**
 * Field stories waiting for consent (Stories → Confirm): a story entry not yet confirmed
 * as a story, with the example rule, on a live project (D8). A condition on
 * `field_reports as fr`.
 */
export const STORIES_WAITING_WHERE = `fr.entry_type = 'story' and fr.status = 'pending_review' and not exists (select 1 from stories s where s.report_id = fr.id) and (srca_show_example_data() or not fr.is_example) and ${ENTRY_ON_LIVE_PROJECT}`;

/**
 * Inquiries waiting for a first reply: real (not suspected spam), not archived (D2),
 * not answered, with the example rule. A condition on `inquiries as i`. The Inquiries
 * badge, the Dashboard's card and the weekly summary's late list count with it.
 */
export const INQUIRIES_WAITING_WHERE =
  'not i.is_spam and i.archived_at is null and i.first_staff_response_at is null and (srca_show_example_data() or not i.is_example)';

/** @typedef {'inquiries'|'entries'|'stories'|'help'} BadgeKey */

// The order here is the order the counts are computed in, not where they show: each
// sidebar item names its badges (src/admin/nav/*.js `badges`), so Projects shows entries
// and stories (To review and Stories tabs), Inquiries shows inquiries, Team shows help.

export const BADGE_KEYS = Object.freeze(['inquiries', 'entries', 'stories', 'help']);

/**
 * Each source: the capability that sees it and a scalar SQL expression (code-owned, no
 * request data) for one person.
 *
 * The capability is the one that can act on the waiting thing, not the one that can
 * merely see the area (D3): crm.edit answers inquiries, entries.review reviews entries,
 * consent.manage confirms a story's consent, team.manage answers help messages. A
 * View only account therefore sees no badges at all.
 */
export const BADGE_SOURCES = {
  inquiries: {
    capability: 'crm.edit',
    sql: () => `(select count(*)::int from inquiries i where ${INQUIRIES_WAITING_WHERE})`,
  },
  entries: {
    capability: 'entries.review',
    sql: () =>
      `(select count(*)::int from field_reports fr where ${ENTRIES_WAITING_WHERE})`,
  },
  stories: {
    capability: 'consent.manage',
    sql: () =>
      `(select count(*)::int from field_reports fr where ${STORIES_WAITING_WHERE})`,
  },
  help: {
    capability: 'team.manage',
    sql: () => `(select count(*)::int from field_help_messages h where h.status = 'new' and (srca_show_example_data() or not h.is_example))`,
  },
};

/**
 * The badge counts this person sees: a number for each badge they may see, null for
 * the others. One statement.
 * @param {{roles?: string[]}|null} user
 * @returns {Promise<Record<BadgeKey, number|null>>}
 */
export async function badgeCounts(user, { conn = db } = {}) {
  const out = Object.fromEntries(BADGE_KEYS.map((k) => [k, null]));
  const active = [];
  for (const key of BADGE_KEYS) {
    const src = BADGE_SOURCES[key];
    if (!can(user, src.capability)) continue;
    active.push([key, src.sql(user)]);
  }
  if (!active.length) return out;
  // One round trip: `select (count…) as "inquiries", (count…) as "entries", …`. The
  // /* admin-badges */ marker makes the statement easy to find in slow-query logs.
  // `conn` lets a test or a transaction pass its own connection.
  const sql = `select /* admin-badges */ ${active.map(([key, expr]) => `${expr} as "${key}"`).join(', ')}`;
  const { rows } = await conn.raw(sql);
  for (const [key] of active) out[key] = Number(rows[0]?.[key] ?? 0);
  return out;
}

// One promise per request object. A WeakMap lets the entry disappear with the request,
// so nothing leaks and nothing is shared between requests (or people).
const memo = new WeakMap();
const BADGE_TIMEOUT_MS = 800;

/**
 * Once per request: the counts for req.user, or null after 800 ms or on an error
 * (logged with the request id), so a slow count never holds up or breaks a page.
 * @returns {Promise<Record<BadgeKey, number|null>|null>}
 */
export function badgesFor(req) {
  if (memo.has(req)) return memo.get(req);
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      logger.warn({ reqId: req.id }, 'admin badges took too long; page drawn without them');
      resolve(null);
    }, BADGE_TIMEOUT_MS);
    timer.unref?.();
  });
  const counted = badgeCounts(req.user).catch((err) => {
    logger.warn({ reqId: req.id, err: err?.message }, 'admin badges could not be counted; page drawn without them');
    return null;
  });
  // Whichever settles first wins. A late count still finishes in the background (its
  // query is not cancelled) but nobody waits for it; the page simply shows no badges.
  const p = Promise.race([counted, timeout]).finally(() => clearTimeout(timer));
  memo.set(req, p);
  return p;
}
