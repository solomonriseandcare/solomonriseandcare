// Sidebar count badges (brief §2.1; MASTER_PLAN §3.7, admin-shell.md §5).
//
// Each area that needs action shows how many things wait there: Inquiries (inquiries
// nobody has answered), Projects (field entries to review + field stories waiting for
// consent), University board (submitted applications, and for admins progress reports
// to review), Team (unanswered field app help). A badge shows only to people who can
// act on it (D3), so viewers see none.
//
// One statement per page: one scalar subquery per badge the person sees, computed at
// most once per request and only when an admin page is drawn (prepareAdminLayout). No
// cross-request cache, so approving an entry drops the badge on the very next page.
// Every list or tab that shows the same number must use the same predicate: import
// BADGE_SOURCES (or read res.locals.adminBadges).

import db from '../db.js';
import logger from '../logger.js';
import { can } from '../middleware/roles.js';

/** @typedef {'inquiries'|'entries'|'stories'|'applications'|'help'} BadgeKey */

export const BADGE_KEYS = Object.freeze(['inquiries', 'entries', 'stories', 'applications', 'help']);

/**
 * Each source: the capability that sees it and a scalar SQL expression (code-owned, no
 * request data) for one person. `needs` names a table that may not exist yet on an
 * older database (the redesign migration adds it); the badge is 0 until it does.
 */
export const BADGE_SOURCES = {
  inquiries: {
    capability: 'crm.edit',
    sql: () =>
      `(select count(*)::int from inquiries i where not i.is_spam and i.first_staff_response_at is null and (srca_show_example_data() or not i.is_example))`,
  },
  entries: {
    capability: 'entries.review',
    sql: () =>
      `(select count(*)::int from field_reports fr where (srca_show_example_data() or not fr.is_example) and fr.entry_type <> 'story' and ((fr.status = 'pending_review') or (fr.status = 'approved' and exists (select 1 from media m where m.report_id = fr.id and m.kind = 'field_photo' and m.deleted_at is null and m.review_status = 'pending'))))`,
  },
  stories: {
    capability: 'consent.manage',
    sql: () =>
      `(select count(*)::int from field_reports fr where fr.entry_type = 'story' and fr.status = 'pending_review' and not exists (select 1 from stories s where s.report_id = fr.id) and (srca_show_example_data() or not fr.is_example))`,
  },
  applications: {
    capability: 'board.score',
    sql: (user) =>
      `(select count(*)::int from applications a where a.status = 'submitted' and (srca_show_example_data() or not a.is_example))` +
      (can(user, 'board.manage')
        ? ` + (select count(*)::int from progress_reports pr join milestones m on m.id = pr.milestone_id join applications a on a.id = m.application_id where pr.status = 'submitted' and m.status not in ('cancelled', 'funds_released') and (srca_show_example_data() or not a.is_example))`
        : ''),
  },
  help: {
    capability: 'team.manage',
    needs: 'field_help_messages',
    sql: () => `(select count(*)::int from field_help_messages h where h.status = 'new' and (srca_show_example_data() or not h.is_example))`,
  },
};

// Tables the redesign migration adds, once seen. A missing one is asked again a minute
// later (a database migrated while the app runs picks it up without a restart).
const seenTables = new Set();
const missingUntil = new Map();

/** Does this table exist (in the search path)? Cached once true. */
export async function tableExists(name, { conn = db } = {}) {
  if (seenTables.has(name)) return true;
  if ((missingUntil.get(name) ?? 0) > Date.now()) return false;
  const { rows } = await conn.raw('select to_regclass(?) is not null as ok', [name]);
  if (rows[0]?.ok) {
    seenTables.add(name);
    missingUntil.delete(name);
    return true;
  }
  missingUntil.set(name, Date.now() + 60_000);
  return false;
}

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
    if (src.needs && !(await tableExists(src.needs, { conn }))) {
      out[key] = 0;
      continue;
    }
    active.push([key, src.sql(user)]);
  }
  if (!active.length) return out;
  const sql = `select /* admin-badges */ ${active.map(([key, expr]) => `${expr} as "${key}"`).join(', ')}`;
  const { rows } = await conn.raw(sql);
  for (const [key] of active) out[key] = Number(rows[0]?.[key] ?? 0);
  return out;
}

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
  const p = Promise.race([counted, timeout]).finally(() => clearTimeout(timer));
  memo.set(req, p);
  return p;
}
