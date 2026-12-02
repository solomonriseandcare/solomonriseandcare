// The Dashboard (brief §2.2; admin-shell.md §7, MASTER_PLAN §2.3): eight cards, each
// linking to its area. The brief's seven, plus "Key figures": spec §9.2's key metric
// (IS 403's meaningful logged-in metric), kept from the old Admin Home. The loaders read the tables directly (so no area's service has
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
import { BADGE_SOURCES } from './badges.js';
import { responseOverdueCutoff } from './holidays.js';
import { actionLabel } from './activity-labels.js';

const SHOW = (alias) => `(srca_show_example_data() or not ${alias}.is_example)`;

/**
 * @typedef {object} DashboardCard
 * @property {string} key
 * @property {string} title
 * @property {string} icon       symbol id in partials/admin/icons.ejs
 * @property {string} capability who sees the card
 * @property {'list'|'cost'|'views'|'metric'} kind
 * @property {boolean} [wide]
 * @property {(user) => ({label: string, href: string}|null)} more
 */

/** @type {ReadonlyArray<Readonly<DashboardCard>>} */
export const DASHBOARD_CARDS = Object.freeze([
  { key: 'inquiries', title: 'Inquiries', icon: 'i-inquiries', capability: 'crm.view', kind: 'list', more: () => ({ label: 'All inquiries', href: adminLinks.inquiries.home() }) },
  {
    key: 'metric',
    title: 'Key figures',
    icon: 'i-data',
    capability: 'insights.view',
    kind: 'metric',
    more: (user) => (canOpen(user, navItem('data')) ? { label: 'See Data, last 30 days', href: `${adminLinks.data.home()}?range=30d` } : null),
  },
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

/**
 * Spec §9.2's key metric, as the old Admin Home showed it: the median working days
 * (Monday to Friday less the stored public holidays) from an inquiry's arrival to the
 * team's first reply, over the real inquiries that arrived in the last 30 days and
 * were answered, plus the share answered within the reply limit (5 working days);
 * and "Check-ins on schedule", the on-schedule share across active projects.
 * Data's "How fast the team replies" uses the same function (insights.js replySpeed)
 * and shows the brief's average for the chosen period.
 * Shape: { reply: replySpeed(), onSchedule: { pct, kept, overdue }, from, to }.
 */
export async function dashboardMetric({ now = new Date() } = {}) {
  const [{ rangeWindow, replySpeed }, { overallOnSchedule }] = await Promise.all([import('./insights.js'), import('./progress.js')]);
  const win = await rangeWindow('30d', { now });
  const [reply, onSchedule] = await Promise.all([replySpeed(win), overallOnSchedule()]);
  return { reply, onSchedule, from: win.from, to: win.to };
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
 * The hosting cost card: Spending & traffic's own figures and month-end estimate
 * (services/costs.js dashboardCost → costSummary's linear estimate over the days AWS
 * has reported, UTC billing month), so the two screens always say the same thing.
 * Shape: { connected, monthToDate, estimate, budget, currency, monthStart, asOf }.
 */
export async function dashboardCost({ now = new Date() } = {}) {
  return (await import('./costs.js')).dashboardCost({ now });
}

/**
 * Public page views per day, the last `days` days, and the days before: Spending &
 * traffic's own summary (services/pageViews.js dashboardViews, counted on the
 * counter's Solomon Islands days), so the two screens always say the same thing.
 * Shape: { available, total, previous, days: [{ day, label: 'Mon', views }] }.
 */
export async function dashboardViews({ days = 7, now = new Date() } = {}) {
  return (await import('./pageViews.js')).dashboardViews({ days, now });
}

/** Field app help messages nobody has answered, newest first (the Team badge's rule). */
export async function dashboardHelp({ limit = 3 } = {}) {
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
  metric: ({ now }) => dashboardMetric({ now }),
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
