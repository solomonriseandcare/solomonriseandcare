// The Dashboard (brief §2.2; admin-shell.md §7, MASTER_PLAN §2.3): seven cards, each
// linking to its area. The loaders read the tables directly (so no area's service has
// to change for the Dashboard), using the same predicates as the sidebar badges
// (services/badges.js BADGE_SOURCES), so a card's count, the badge and the area's own
// list agree. Links go through the area link builders (src/admin/nav.js adminLinks),
// so they follow each area to its final address.
//
// Tables the redesign migration adds (page_view_counts, aws_cost_cache,
// aws_cost_fetches, field_help_messages) may be missing on an older database: the
// card then shows its "not yet" state instead of failing.

import db from '../db.js';
import logger from '../logger.js';
import { can } from '../middleware/roles.js';
import { adminLinks, canOpen, navItem, initials } from '../admin/nav.js';
import { BADGE_SOURCES, tableExists } from './badges.js';
import { responseOverdueCutoff } from './holidays.js';
import { actionLabel } from './activity-labels.js';
import { staffTimeZone } from './activity.js';

/** Monthly budget alert (brief §2.10), in US dollars. */
export const COST_BUDGET_USD = 70;

const SHOW = (alias) => `(srca_show_example_data() or not ${alias}.is_example)`;

/**
 * @typedef {object} DashboardCard
 * @property {string} key
 * @property {string} title
 * @property {string} icon       symbol id in partials/admin/icons.ejs
 * @property {string} capability who sees the card
 * @property {'list'|'cost'|'views'} kind
 * @property {boolean} [wide]
 * @property {(user) => ({label: string, href: string}|null)} more
 */

/** @type {ReadonlyArray<Readonly<DashboardCard>>} */
export const DASHBOARD_CARDS = Object.freeze([
  { key: 'inquiries', title: 'Inquiries', icon: 'i-inquiries', capability: 'crm.view', kind: 'list', more: () => ({ label: 'All inquiries', href: adminLinks.inquiries.home() }) },
  {
    key: 'entries',
    title: 'Field entries to review',
    icon: 'i-projects',
    capability: 'entries.view',
    kind: 'list',
    // A viewer can open the list but not review, so the link says what they can do.
    more: (user) => ({ label: can(user, 'entries.review') ? 'Review entries' : 'See the entries', href: adminLinks.projects.review() }),
  },
  { key: 'applications', title: 'University board', icon: 'i-board', capability: 'board.view', kind: 'list', more: () => ({ label: 'Open the board', href: adminLinks.board.home() }) },
  { key: 'cost', title: 'This month’s hosting cost', icon: 'i-spending', capability: 'spending.view', kind: 'cost', more: () => ({ label: 'See spending', href: adminLinks.spending.home() }) },
  {
    key: 'views',
    title: 'Website visits, last 7 days',
    icon: 'i-website',
    capability: 'insights.view',
    kind: 'views',
    more: (user) => {
      if (canOpen(user, navItem('spending'))) return { label: 'See traffic', href: adminLinks.spending.home() };
      if (canOpen(user, navItem('data'))) return { label: 'See traffic', href: adminLinks.data.home() };
      return null;
    },
  },
  { key: 'help', title: 'Team', icon: 'i-team', capability: 'team.manage', kind: 'list', more: () => ({ label: 'Answer them', href: adminLinks.team.help() }) },
  {
    key: 'changes',
    title: 'Latest website changes',
    icon: 'i-activity',
    capability: 'website.view',
    kind: 'list',
    wide: true,
    more: (user) =>
      canOpen(user, navItem('activity'))
        ? { label: 'All website changes', href: adminLinks.activity.websiteChanges() }
        : { label: 'Open the website editor', href: adminLinks.website.home() },
  },
].map((c) => Object.freeze(c)));

// ---------------------------------------------------------------------------------
// Dates in the staff time zone

function dayIn(tz, d) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const weekday = (iso) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' }).format(new Date(`${iso}T00:00:00Z`));
const isoDay = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

// ---------------------------------------------------------------------------------
// Loaders (each returns the card's data; a throw becomes that card's error state)

/** Inquiries nobody has answered yet, newest first (the Inquiries badge's rule). */
export async function dashboardInquiries({ limit = 4, now = new Date() } = {}) {
  const where = `not i.is_spam and i.first_staff_response_at is null and ${SHOW('i')}`;
  const cut = await responseOverdueCutoff({ now });
  const [counts] = (
    await db.raw(
      `select count(*)::int as count, (count(*) filter (where i.submitted_at < ?))::int as overdue from inquiries i where ${where}`,
      [cut.submittedBefore],
    )
  ).rows;
  const rows = await db('inquiries as i')
    .join('crm_contacts as c', 'c.id', 'i.contact_id')
    .join('inquiry_types as t', 't.id', 'i.inquiry_type_id')
    .whereRaw(where)
    .orderBy([{ column: 'i.submitted_at', order: 'desc' }, { column: 'i.id', order: 'desc' }])
    .limit(limit)
    .select('i.id', 'i.record_id', 'i.submitted_at', 'c.name', 't.label as kind_label');
  return {
    count: counts.count,
    overdue: counts.overdue,
    items: rows.map((r) => ({
      id: r.id,
      name: r.name,
      kindLabel: r.kind_label,
      receivedAt: r.submitted_at,
      overdue: r.submitted_at < cut.submittedBefore,
      href: adminLinks.inquiries.message({ id: r.id, recordId: r.record_id }),
    })),
  };
}

/** Field entries waiting for review, newest first (the Projects badge's entries rule). */
export async function dashboardEntries({ limit = 4 } = {}) {
  const [{ count }] = (await db.raw(`select ${BADGE_SOURCES.entries.sql()} as count`)).rows;
  const rows = await db('field_reports as fr')
    .join('projects as p', 'p.id', 'fr.project_id')
    .leftJoin('users as u', 'u.id', 'fr.submitted_by')
    .whereRaw(
      `${SHOW('fr')} and fr.entry_type <> 'story' and ((fr.status = 'pending_review') or (fr.status = 'approved' and exists (select 1 from media m where m.report_id = fr.id and m.kind = 'field_photo' and m.deleted_at is null and m.review_status = 'pending')))`,
    )
    .orderBy([{ column: 'fr.received_at', order: 'desc' }, { column: 'fr.id', order: 'desc' }])
    .limit(limit)
    .select(
      'fr.id',
      'fr.visit_date',
      'p.name as project_name',
      'u.display_name',
      'u.email',
      db.raw(
        `(select m.id from media m where m.report_id = fr.id and m.kind = 'field_photo' and m.deleted_at is null order by m.created_at, m.id limit 1) as photo_id`,
      ),
    );
  return {
    count: Number(count),
    items: rows.map((r) => ({
      id: r.id,
      projectName: r.project_name,
      workerName: r.display_name || r.email || 'Field staff',
      entryDate: isoDay(r.visit_date),
      thumbUrl: r.photo_id ? `/media/${r.photo_id}?size=thumb` : null,
      href: adminLinks.projects.entry(r.id),
    })),
  };
}

/** New (submitted) university applications, newest first (the board badge's rule). */
export async function dashboardApplications(user, { limit = 4 } = {}) {
  const where = `a.status = 'submitted' and ${SHOW('a')}`;
  const [{ count }] = (await db.raw(`select count(*)::int as count from applications a where ${where}`)).rows;
  const rows = await db('applications as a')
    .join('open_problems as op', 'op.id', 'a.problem_id')
    .whereRaw(where)
    .orderBy([{ column: 'a.submitted_at', order: 'desc' }, { column: 'a.id', order: 'desc' }])
    .limit(limit)
    .select('a.id', 'a.team_name', 'a.university_name', 'a.submitted_at', 'op.title as problem_title');
  return {
    count,
    items: rows.map((r) => ({
      id: r.id,
      teamName: r.team_name,
      universityName: r.university_name,
      problemTitle: r.problem_title,
      submittedAt: r.submitted_at,
      href: adminLinks.board.application(r.id),
    })),
  };
}

/**
 * This month's AWS cost from the daily Cost Explorer copy. Not connected (no figures,
 * the card says so) until a fetch has succeeded or the cache holds this month.
 */
export async function dashboardCost({ now = new Date() } = {}) {
  const tz = await staffTimeZone();
  const today = dayIn(tz, now);
  const monthStart = `${today.slice(0, 7)}-01`;
  const out = { connected: false, monthToDate: null, estimate: null, budget: COST_BUDGET_USD, currency: 'USD', monthStart, asOf: null };
  if (!(await tableExists('aws_cost_cache'))) return out;
  const [row] = (
    await db.raw('select count(*)::int as n, coalesce(sum(amount), 0)::float8 as total, max(fetched_at) as as_of from aws_cost_cache where month = ?', [monthStart])
  ).rows;
  let ok = row.n > 0;
  if (!ok && (await tableExists('aws_cost_fetches'))) {
    const [f] = (await db.raw("select count(*)::int as n from aws_cost_fetches where outcome = 'ok'")).rows;
    ok = f.n > 0;
  }
  if (!ok) return out;
  const day = Number(today.slice(8, 10));
  const [y, m] = today.slice(0, 7).split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const monthToDate = Math.round(row.total * 100) / 100;
  return {
    ...out,
    connected: true,
    monthToDate,
    estimate: Math.round((monthToDate / Math.max(day, 1)) * daysInMonth * 100) / 100,
    asOf: row.as_of ?? null,
  };
}

/** Public page views per day, the last `days` days (staff zone), and the days before. */
export async function dashboardViews({ days = 7, now = new Date() } = {}) {
  const tz = await staffTimeZone();
  const today = dayIn(tz, now);
  const first = addDays(today, -(days - 1));
  const list = Array.from({ length: days }, (_, i) => {
    const day = addDays(first, i);
    return { day, label: weekday(day), views: 0 };
  });
  if (!(await tableExists('page_view_counts'))) return { available: false, total: 0, previous: 0, days: list };
  const rows = (
    await db.raw('select day::text as day, sum(views)::int as views from page_view_counts where day between ? and ? group by day', [addDays(first, -days), today])
  ).rows;
  const byDay = new Map(rows.map((r) => [isoDay(r.day), Number(r.views)]));
  for (const d of list) d.views = byDay.get(d.day) ?? 0;
  let previous = 0;
  for (let i = 1; i <= days; i += 1) previous += byDay.get(addDays(first, -i)) ?? 0;
  return { available: true, total: list.reduce((s, d) => s + d.views, 0), previous, days: list };
}

/** Field app help messages nobody has answered, newest first (the Team badge's rule). */
export async function dashboardHelp({ limit = 3 } = {}) {
  if (!(await tableExists('field_help_messages'))) return { count: 0, items: [] };
  const where = `h.status = 'new' and ${SHOW('h')}`;
  const [{ count }] = (await db.raw(`select count(*)::int as count from field_help_messages h where ${where}`)).rows;
  const rows = await db('field_help_messages as h')
    .join('users as u', 'u.id', 'h.user_id')
    .whereRaw(where)
    .orderBy([{ column: 'h.received_at', order: 'desc' }])
    .limit(limit)
    .select('h.id', 'h.message', 'h.received_at', 'u.display_name', 'u.email');
  return {
    count,
    items: rows.map((r) => {
      const text = String(r.message).replace(/\s+/g, ' ').trim();
      const name = r.display_name || r.email;
      return {
        id: r.id,
        name,
        initials: initials(name),
        excerpt: text.length > 80 ? `${text.slice(0, 79)}…` : text,
        receivedAt: r.received_at,
        href: adminLinks.team.helpMessage(r.id),
      };
    }),
  };
}

const WEBSITE_ACTIONS_SQL = "(a.action like 'content.%' or a.action like 'document.%')";

/**
 * The latest website changes people made (not the system), one item per request (a
 * publish of several blocks is one change).
 */
export async function latestWebsiteChanges({ limit = 6, user = null } = {}) {
  const rows = (
    await db.raw(
      `select g.id, g.at, g.action, g.n, u.display_name, u.email
         from (select max(a.id) as id, max(a.at) as at, min(a.action) as action, count(*)::int as n, min(a.actor_user_id) as actor
                 from audit_log a
                where ${WEBSITE_ACTIONS_SQL} and a.actor_user_id is not null
                group by a.actor_user_id, coalesce(a.request_id, a.id::text)
                order by max(a.at) desc
                limit ?) g
         join users u on u.id = g.actor
        order by g.at desc, g.id desc`,
      [limit],
    )
  ).rows;
  const linkable = Boolean(user && canOpen(user, navItem('activity')));
  return {
    items: rows.map((r) => {
      const name = r.display_name || r.email;
      const { label, known } = actionLabel(r.action);
      const what = known ? label : 'Changed the website';
      const words = what.charAt(0).toLowerCase() + what.slice(1);
      return {
        id: r.id,
        at: r.at,
        actorName: name,
        actorInitials: initials(name),
        sentence: `${name} ${words}${r.n > 1 ? ` (${r.n} changes)` : ''}`,
        href: linkable ? adminLinks.activity.entry(r.id) : null,
      };
    }),
  };
}

export const DEFAULT_LOADERS = Object.freeze({
  inquiries: ({ now }) => dashboardInquiries({ now }),
  entries: () => dashboardEntries(),
  applications: ({ user }) => dashboardApplications(user),
  cost: ({ now }) => dashboardCost({ now }),
  views: ({ now }) => dashboardViews({ now }),
  help: () => dashboardHelp(),
  changes: ({ user }) => latestWebsiteChanges({ user }),
});

/**
 * The cards this person sees, in order, each loaded (in parallel). A card whose loader
 * fails is drawn in its error state (logged); the page still opens.
 * @returns {Promise<Array<{key, title, icon, kind, wide: boolean, more: {label, href}|null, state: 'ok'|'error', data: unknown}>>}
 */
export async function loadDashboard(user, { now = new Date(), loaders = {} } = {}) {
  const all = { ...DEFAULT_LOADERS, ...loaders };
  const cards = DASHBOARD_CARDS.filter((c) => can(user, c.capability));
  const results = await Promise.allSettled(cards.map((c) => Promise.resolve().then(() => all[c.key]({ user, now }))));
  return cards.map((c, i) => {
    const r = results[i];
    if (r.status === 'rejected') logger.warn({ card: c.key, err: r.reason?.message }, 'a dashboard card could not be loaded');
    return {
      key: c.key,
      title: c.title,
      icon: c.icon,
      kind: c.kind,
      wide: Boolean(c.wide),
      more: c.more(user),
      state: r.status === 'fulfilled' ? 'ok' : 'error',
      data: r.status === 'fulfilled' ? r.value : null,
    };
  });
}
