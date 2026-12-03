// The Dashboard (brief §2.2; admin-shell.md §7, MASTER_PLAN §2.3): eight cards, each
// linking to its area. The brief's seven, plus "Key figures": spec §9.2's key metric
// (IS 403's meaningful logged-in metric), kept from the old Admin Home.
//
// Final polish (R34): the University board card is gone with the Applications page
// (R28); "Check-ins overdue" (spec §9.2's own card, LE C.1 #6) takes its place, for
// admins. Archived messages are not waiting (D2); drafts and projects in Recently
// deleted are left out of every card (D8). The loaders read the tables directly (so no area's service has
// to change for the Dashboard), using the same predicates as the sidebar badges
// (services/badges.js BADGE_SOURCES), so a card's count, the badge and the area's own
// list agree. Links go through the area link builders (src/admin/nav.js adminLinks),
// so they follow each area to its final address.
//
// Failure handling: every card loads on its own (loadDashboard uses Promise.allSettled),
// so a card whose query fails (a missing table on an older database, a slow AWS copy,
// a bad setting) is drawn in its error state with its link, and the rest of the page
// still opens. The cost and views cards have their own "not connected" and "no views
// yet" states for an empty table; a missing table is an error like any other.
//
// Who calls it: src/routes/admin/dashboard.js (GET /admin) calls loadDashboard(user)
// and renders src/views/admin/dashboard/index.ejs, which picks one partial per card
// kind (_list-card, _metric-card, _cost-card, _views-card).
//
// Who sees which card: each card names one capability (src/middleware/roles.js). Admins
// see all eight; a View only account sees six (not Check-ins overdue, not Team);
// Website editors never reach the Dashboard (the route sends them to the Website).
//
// Tables read (never written): inquiries, crm_contacts, inquiry_types, field_reports,
// media, users, projects, v_checkins (the check-in states view), field_help_messages,
// audit_log, and through other services aws_cost_cache, aws_cost_fetches and
// page_view_counts.

import db from '../db.js';
import logger from '../logger.js';
import { can } from '../middleware/roles.js';
import { adminLinks, canOpen, navItem, initials } from '../admin/nav.js';
import { BADGE_SOURCES, ENTRIES_WAITING_WHERE, INQUIRIES_WAITING_WHERE } from './badges.js';
import { liveProjectSql } from './project-state.js';
import { responseOverdueCutoff } from './holidays.js';
import { actionLabel } from './activity-labels.js';

// The example rule on a table alias: example rows count only while the "show example
// data" switch is on (srca_show_example_data() reads that setting in the database).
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

/**
 * The cards, in the order the page shows them (left to right, top to bottom in the
 * three-column grid). `more` is a function of the user because the link must point at
 * a screen that person can open; it returns null when there is none (the card then has
 * no link). `kind` picks the partial view.
 * @type {ReadonlyArray<Readonly<DashboardCard>>}
 */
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
  // Admins only (plan R34): projects.delete is the projects capability only admins hold,
  // whatever the Website editor narrowing (D4) does to projects.edit.
  { key: 'checkins', title: 'Check-ins overdue', icon: 'i-calendar', capability: 'projects.delete', kind: 'list', more: () => ({ label: 'All projects', href: adminLinks.projects.home() }) },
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

// A `date` column (visit_date) as 'YYYY-MM-DD'. src/db.js makes the pg driver hand
// date columns over as strings, so the string branch is the normal one; the Date branch
// only guards a caller that passes one.
const isoDay = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

// ---------------------------------------------------------------------------------
// Loaders (each returns the card's data; a throw becomes that card's error state)

/**
 * Inquiries nobody has answered yet, newest first (the Inquiries badge's rule).
 * Shape: { count, overdue, items: [{ id, name, kindLabel, receivedAt, overdue, href }] }.
 * "Late" means past the reply limit in business days (Settings → Inquiry response
 * limit, Solomon Islands public holidays skipped): services/holidays.js turns that rule
 * into one instant, so SQL can count the late ones with `submitted_at < ?`.
 * Card capability: crm.view (admins and View only). Contact names reach only those
 * staff; nothing here is public.
 */
export async function dashboardInquiries({ limit = 4, now = new Date() } = {}) {
  const where = INQUIRIES_WAITING_WHERE;
  const cut = await responseOverdueCutoff({ now });
  // INQUIRIES_WAITING_WHERE is a code constant (no request data), so pasting it into raw
  // SQL is safe; the cut-off instant goes in as a bound parameter.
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
  // Imported when needed rather than at the top, as for costs.js and pageViews.js below:
  // it keeps the Dashboard's module graph light and avoids import cycles between the
  // services (insights.js already refers back to this file).
  const [{ rangeWindow, replySpeed }, { overallOnSchedule }] = await Promise.all([import('./insights.js'), import('./progress.js')]);
  const win = await rangeWindow('30d', { now });
  const [reply, onSchedule] = await Promise.all([replySpeed(win), overallOnSchedule()]);
  return { reply, onSchedule, from: win.from, to: win.to };
}

/**
 * Field entries waiting for review, newest first (the Projects badge's entries rule).
 * Shape: { count, items: [{ id, projectName, workerName, entryDate, thumbUrl, href }] }.
 * The thumbnail is the entry's first field photo by upload order, served through
 * /media/:id?size=thumb, which decides for itself who may see a photo not yet approved
 * (src/routes/media.js: reviewers, entries.view). Card capability: entries.view
 * (admins and View only).
 */
export async function dashboardEntries({ limit = 4 } = {}) {
  const [{ count }] = (await db.raw(`select ${BADGE_SOURCES.entries.sql()} as count`)).rows;
  const rows = await db('field_reports as fr')
    .join('projects as p', 'p.id', 'fr.project_id')
    .leftJoin('users as u', 'u.id', 'fr.submitted_by')
    .whereRaw(ENTRIES_WAITING_WHERE)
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

/**
 * Check-ins overdue (spec §9.2; LE C.1 #6): check-ins whose window has passed with no
 * entry, on active live projects, tracked (the weekly summary's own rule), with the
 * example rule. The count, and the projects with the oldest overdue check-in first.
 * Shape: { count, projects, items: [{ id, projectName, overdue, oldestDue, href }] }.
 */
export async function dashboardCheckins({ limit = 4 } = {}) {
  // v_checkins works out each check-in's state on every read (skipped, done, submitted,
  // overdue, due, upcoming), from the plan, the entries that cover it and today in the
  // staff time zone; nothing is stored. 'overdue' means the due date plus the rule's
  // window has passed with no approved or waiting entry. The same filters build both the
  // totals and the list, so the two agree.
  const base = () =>
    db('v_checkins as c')
      .join('projects as p', 'p.id', 'c.project_id')
      .where({ 'c.state': 'overdue', 'c.is_tracked': true, 'c.project_status': 'active' })
      .whereRaw(liveProjectSql('p'))
      .whereRaw(SHOW('p'));
  const [totals, rows] = await Promise.all([
    base().first(db.raw('count(*)::int as count'), db.raw('count(distinct c.project_id)::int as projects')),
    base()
      .groupBy('c.project_id', 'c.project_name')
      .select('c.project_id', 'c.project_name', db.raw('count(*)::int as overdue'), db.raw('min(c.due_date)::text as oldest_due'))
      .orderByRaw('min(c.due_date), c.project_name, c.project_id')
      .limit(limit),
  ]);
  return {
    count: totals?.count ?? 0,
    projects: totals?.projects ?? 0,
    items: rows.map((r) => ({
      id: Number(r.project_id),
      projectName: r.project_name,
      overdue: r.overdue,
      oldestDue: r.oldest_due,
      href: adminLinks.projects.project(r.project_id, 'checkins'),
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

/**
 * Field app help messages nobody has answered, newest first (the Team badge's rule).
 * Shape: { count, items: [{ id, name, initials, excerpt, receivedAt, href }] }; the
 * excerpt is the message on one line, cut at 80 characters. Card capability:
 * team.manage (admins).
 */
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

// Audit actions that count as a website change: CMS blocks (content.*) and public
// documents (document.*).
const WEBSITE_ACTIONS_SQL = "(a.action like 'content.%' or a.action like 'document.%')";

/**
 * The latest website changes people made (not the system), one item per request (a
 * publish of several blocks is one change).
 *
 * The inner query groups audit_log rows by who and by request id (rows written by one
 * request share it; an old row without one stands alone), keeps the newest six groups,
 * and the outer query adds the person's name. Rows with no actor (jobs, the system) are
 * left out. Each item reads like "Mary published a block (3 changes)", and links to the
 * newest audit row of its group only for people who may open Activity.
 * Card capability: website.view (admins and View only on the Dashboard).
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

// The loader for each card key. Tests replace some of them through loadDashboard's
// `loaders` option (to force an error state, for example).
export const DEFAULT_LOADERS = Object.freeze({
  inquiries: ({ now }) => dashboardInquiries({ now }),
  metric: ({ now }) => dashboardMetric({ now }),
  entries: () => dashboardEntries(),
  checkins: () => dashboardCheckins(),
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
  // Promise.resolve().then(...) turns a loader that throws synchronously into a
  // rejection too, so allSettled catches every failure and no card can break the page.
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
