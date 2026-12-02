// Admin Home (§9.2): what needs attention today, as counts that link to their lists.
//
// Navigation redesign (DECISIONS §59): the cards are in two tiers. "Do these first"
// holds the three kinds of work that go stale: inquiry replies past the limit, field
// entries waiting for review and overdue check-ins. "Also waiting" holds the rest. A
// line above both counts what waits in Needs review for this person, from the same
// sources that screen draws. Every card keeps its count, its rule and its link.
//
// Only cards whose numbers are already meaningful are built; the rest are listed in
// home.ejs as slots for the phase that owns their data, because a card showing a
// made-up or always-zero number would teach the owner to ignore the page (§2.2 spirit:
// numbers come from data or are not shown).
//
// Phase 3 adds "Check-ins on schedule" (the key metric's second figure) and Project
// progress. Both read v_project_progress / v_checkins through services/progress.js, so
// Home, the project pages and the field app always show the same percentages.
//
// Phase 6 adds the CRM's two inquiry cards and the key metric's first figure (median
// first staff response time, and "% answered within N business days"). Their numbers
// come from services/crm.js, which applies the one overdue rule of services/holidays.js,
// so the red card, the CRM's "Awaiting response" filter and the 08:00 digest flag the
// same inquiries.
//
// Phase 9 adds Recent activity (§9.2): the newest entries of the activity history, for
// the people who may open it (admins, §4), each linking to its own entry page.
//
// Example data (§2.3) on Home follows the staff-side rule in docs/CONVENTIONS.md: the
// cards and the key metric ask for attention, so they leave example rows out while
// show_example_data is off, exactly as the 08:00 digest does; the lists they open keep
// showing example rows, labelled, and a card says how many of those it left out.

import { Router } from 'express';
import db from '../../db.js';
import config from '../../config.js';
import { can } from '../../middleware/roles.js';
import { requireCan } from '../../middleware/auth.js';
import { REGISTRY } from '../../content/registry.js';
import { getSetting } from '../../services/settings.js';
import { listNeedsContent } from '../../services/cms.js';
import { editorPages } from '../../services/approvals-website.js';
import { settingsScreenFor } from './website-settings.js';
import { overallOnSchedule, progressFor } from '../../services/progress.js';
import { countWaiting } from '../../services/reports.js';
import { formatDay, staffToday } from '../../services/checkins.js';
import { inquiryCounts, responseTimes } from '../../services/crm.js';
import { waitingCounts } from '../../services/board.js';
import { approvalCounts } from '../../services/approvals.js';
import { recentActivity, staffTimeZone, timeFormatters } from '../../services/activity.js';

const router = Router();

/** How many entries Home's "Recent activity" lists; the rest are a click away. */
const RECENT_ACTIVITY_ROWS = 8;

/** count(*) arrives as a number (db.js parses bigint), but be explicit about 0 rows. */
async function countOf(query) {
  const row = await query.count({ n: '*' }).first();
  return Number(row?.n ?? 0);
}

/** "Good morning" etc. in the staff time zone, where the office actually is (§9.13). */
async function greetingWord(now = new Date()) {
  let tz = config.staffTz;
  try {
    tz = (await getSetting('staff_time_zone')) || tz;
  } catch {
    // Settings unreadable is not worth failing Home over; the configured zone is fine.
  }
  const hour = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(now));
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/**
 * Where to fix one placeholder: the Navigation, Brand or Emails screen for the words
 * those screens own, otherwise "All text & images" for its page, searched for the
 * block's own label so the list opens on it.
 */
function placeholderHref({ key, page, label }) {
  return settingsScreenFor(key) ?? `/admin/website/text?page=${encodeURIComponent(page)}&q=${encodeURIComponent(label)}`;
}

/**
 * Sections still showing an honest "needs SRCA content" placeholder (§8.8), grouped by
 * page and section because that is how the owner finds them, each placeholder with its
 * own link. listNeedsContent() is the CMS's one definition of the checklist: a list's
 * empty-state sentence stops counting once the list has a published item, and a block
 * no page declares any more is left out, so the count can actually reach zero. Before
 * the CMS has synced the registry at boot (an empty table) the registry's own flags
 * say the same thing, so the checklist never wrongly reports "nothing left to do".
 * @returns {Promise<Array<{page: string, section: string, href: string, labels: string[],
 *   items: Array<{key: string, label: string, href: string}>}>>}
 */
async function sectionsNeedingContent() {
  const synced = await db('content_blocks').first('id');
  const rows = synced
    ? await listNeedsContent()
    : REGISTRY.filter((b) => b.placeholder).map((b) => ({ key: b.key, page: b.page, section: b.section, label: b.label }));

  const groups = new Map();
  for (const r of rows) {
    const id = `${r.page}\u0000${r.section}`;
    if (!groups.has(id)) groups.set(id, { page: r.page, section: r.section, labels: [], items: [] });
    const g = groups.get(id);
    g.labels.push(r.label);
    g.items.push({ key: r.key, label: r.label, href: placeholderHref(r) });
  }
  return [...groups.values()].map((g) => {
    // A section whose words all live on one settings screen opens that screen; any
    // other section opens its page's list (website.js turns ?page= into that list).
    const screens = new Set(g.items.map((it) => settingsScreenFor(it.key)?.split('#')[0] ?? null));
    const only = screens.size === 1 ? [...screens][0] : null;
    return { ...g, href: only ?? `/admin/website?page=${encodeURIComponent(g.page)}` };
  });
}

/**
 * Website words saved as drafts and not published yet, across every page (the
 * editor's own per-page counts, so Home and Website → Pages agree).
 */
async function unpublishedWebsiteChanges() {
  const pages = await editorPages();
  return pages.reduce((n, p) => n + p.drafts, 0);
}

/**
 * Everything sent for approval under the shared publishing pattern (§5.1, §8.5):
 * each publishable table records the request the same way.
 */
async function websiteChangesWaiting() {
  const tables = ['content_blocks', 'map_pins', 'stories', 'business_profiles', 'projects', 'metric_definitions'];
  const counts = await Promise.all(tables.map((t) => countOf(db(t).whereNotNull('approval_requested_at'))));
  return counts.reduce((a, b) => a + b, 0);
}

/**
 * §9.2 "the 5 most recently updated active projects, with their bars and next due
 * dates". A project counts as updated when its own record changes or one of its field
 * entries does (arrives, is revised or is reviewed): that is the work the owner follows
 * here, and a project edited once at set-up would otherwise never rise to the top.
 * @returns {Promise<Array<{id: number, name: string, isExample: boolean, progress: object|null, nextDueText: string|null}>>}
 */
async function recentlyUpdatedProjects(limit = 5) {
  const rows = await db('projects as p')
    .leftJoin('field_reports as fr', 'fr.project_id', 'p.id')
    .where('p.status', 'active')
    .groupBy('p.id')
    .orderByRaw('greatest(p.updated_at, max(fr.updated_at)) desc, p.id desc')
    .limit(limit)
    .select('p.id', 'p.name', 'p.is_example');
  if (!rows.length) return [];
  const [progress, today] = await Promise.all([progressFor(rows.map((r) => r.id)), staffToday()]);
  return rows.map((r) => {
    const p = progress.get(r.id) ?? null;
    return { id: r.id, name: r.name, isExample: r.is_example, progress: p, nextDueText: p?.nextDue ? formatDay(p.nextDue, { today }) : null };
  });
}

router.get('/', requireCan('admin.home'), async (req, res) => {
  const user = req.user;
  const cards = [];

  // Each card is shown only to people who can open the list it links to, so a click
  // never ends on "You do not have permission".
  const jobs = [];
  let responseMetric = null;
  if (can(user, 'crm.view')) {
    // "New" = not yet answered by staff and not spam; the red card is the part of those
    // past the response limit (§9.4). Both count records, as the CRM list they open
    // does (one person who wrote twice is one conversation), so the number on the card
    // is the number of rows behind it. The one exception, once example data is hidden
    // (§2.3), is said on the card itself.
    const examplesNote = (n, href) =>
      n > 0 ? { text: `The list also shows ${n} example ${n === 1 ? 'record' : 'records'}, not counted here because example data is hidden.`, href } : null;
    jobs.push(
      inquiryCounts().then(({ waiting, overdue, examplesLeftOut, days }) => {
        cards.push({
          order: 4,
          tier: 'also',
          key: 'new-inquiries',
          label: 'Inquiries waiting for a reply',
          hint: 'People and organizations waiting for a first reply from staff.',
          href: '/admin/crm?filter=1&waiting=1',
          linkText: 'Open the CRM',
          count: waiting,
          extra: examplesNote(examplesLeftOut.waiting, '/admin/crm?filter=1&waiting=1'),
        });
        cards.push({
          order: 1,
          tier: 'urgent',
          key: 'inquiries-overdue',
          label: 'Inquiry replies overdue',
          hint: `Waiting over ${days} business ${days === 1 ? 'day' : 'days'} with no reply, call or meeting. Reply to these first.`,
          href: '/admin/crm?filter=1&awaiting=1',
          linkText: 'Reply in the CRM',
          count: overdue,
          warn: overdue > 0,
          extra: examplesNote(examplesLeftOut.overdue, '/admin/crm?filter=1&awaiting=1'),
        });
      }),
      responseTimes().then((metric) => {
        responseMetric = metric;
      }),
    );
  }
  if (can(user, 'entries.view')) {
    jobs.push(
      // The queue's default list, so the card and the list it opens agree: new entries
      // and approved ones whose photos arrived after the decision (reports.js WAITING_SQL).
      countWaiting().then((count) =>
        cards.push({
          order: 2,
          tier: 'urgent',
          key: 'entries-to-review',
          label: 'Field entries to review',
          hint: 'Sent from phones and waiting for a decision, including photos that arrived after approval.',
          href: '/admin/entries',
          linkText: 'Review field entries',
          count,
        }),
      ),
    );
  }
  if (can(user, 'projects.view')) {
    // Only check-ins that can still be acted on: active projects, and tracked check-ins
    // (v_checkins.is_tracked), which include the past ones an edit kept on an earlier
    // version of a rule, so this count, the overdue list and v_project_progress agree.
    // The 08:00 digest lists the same rows, so example projects drop out of both once
    // example data is hidden; the list still shows them, and the card says so.
    jobs.push(
      db('v_checkins')
        .where({ state: 'overdue', is_tracked: true, project_status: 'active' })
        .first(
          db.raw('count(*)::int as listed'),
          db.raw('(count(*) filter (where srca_show_example_data() or not project_is_example))::int as counted'),
        )
        .then((row) => {
          const count = row?.counted ?? 0;
          const leftOut = (row?.listed ?? 0) - count;
          const href = '/admin/projects/checkins?show=overdue';
          cards.push({
            order: 3,
            tier: 'urgent',
            key: 'checkins-overdue',
            label: 'Check-ins overdue',
            hint: 'Planned updates that have not arrived on time.',
            // The cross-project list filtered the same way, so the count and the list agree.
            href,
            linkText: 'Follow up overdue check-ins',
            count,
            warn: count > 0,
            extra:
              leftOut > 0
                ? { text: `The list also shows ${leftOut} overdue ${leftOut === 1 ? 'check-in' : 'check-ins'} of example projects, not counted here because example data is hidden.`, href }
                : null,
          });
        }),
    );
  }
  if (can(user, 'website.approve')) {
    // The count is what Approvals lists, so the card and the inbox it opens agree. With
    // approval switched off (the default) nothing is ever sent, so the card also says
    // why it is empty and points at drafts nobody has published yet, the other way a
    // change can sit waiting.
    jobs.push(
      Promise.all([websiteChangesWaiting(), unpublishedWebsiteChanges(), getSetting('require_publish_approval')]).then(([count, drafts, approvalOn]) =>
        cards.push({
          order: 5,
          tier: 'also',
          key: 'website-changes',
          label: 'Website changes waiting',
          hint: 'Sent by editors for your approval before they go live.',
          idleHint: approvalOn
            ? 'Nothing waiting right now.'
            : 'Nothing waiting. Approval before publishing is off in Settings, so editors publish their own changes.',
          href: '/admin/review?need=decide',
          linkText: 'Open Needs review',
          count,
          extra: drafts
            ? { text: `${drafts} saved ${drafts === 1 ? 'change isn’t' : 'changes aren’t'} published yet`, href: '/admin/website' }
            : null,
        }),
      ),
    );
  }
  if (can(user, 'board.score')) {
    // The board's one "waiting for you" rule (services/board.js waitingCondition), so the
    // card, the list it opens and the Approvals section agree: admins count every
    // undecided application (each needs their decision), editors the ones they have not
    // reviewed yet. Admins also hear about progress reports, which wait on them alone.
    const decides = can(user, 'board.manage');
    jobs.push(
      waitingCounts(user).then(({ applications, examplesLeftOut, progressReports }) =>
        cards.push({
          order: 6,
          tier: 'also',
          key: 'applications-to-review',
          label: 'University applications to review',
          hint: decides ? 'Sent by university teams and waiting for your decision.' : 'Sent by university teams and waiting for your review.',
          href: '/admin/board?waiting=1',
          linkText: 'Open the university board',
          count: applications,
          extra: [
            examplesLeftOut > 0
              ? {
                  text: `The list also shows ${examplesLeftOut} example ${examplesLeftOut === 1 ? 'application' : 'applications'}, not counted here because example data is hidden.`,
                  href: '/admin/board?waiting=1',
                }
              : null,
            progressReports
              ? { text: `${progressReports} progress ${progressReports === 1 ? 'report is' : 'reports are'} waiting for your review`, href: '/admin/review?type=university_progress_reports' }
              : null,
          ].filter(Boolean),
        }),
      ),
    );
  }

  // One line pointing at Needs review: the same per-section counts the queue shows
  // (services/approvals.js), for the people who can act on them.
  let review = null;
  if (can(user, 'entries.review')) {
    jobs.push(
      approvalCounts(user).then((sections) => {
        review = sections.reduce((t, s) => ({ ...t, all: t.all + s.count, [s.need]: t[s.need] + s.count }), { all: 0, reply: 0, decide: 0 });
      }),
    );
  }

  let onSchedule = null;
  let projects = null;
  if (can(user, 'projects.view')) {
    jobs.push(
      overallOnSchedule().then((v) => {
        onSchedule = v;
      }),
      recentlyUpdatedProjects().then((list) => {
        projects = list;
      }),
    );
  }

  let needsContent = null;
  if (can(user, 'website.view')) {
    jobs.push(
      sectionsNeedingContent().then((sections) => {
        needsContent = sections;
        cards.push({
          order: 7,
          tier: 'also',
          key: 'needs-content',
          label: 'Sections that need content',
          hint: 'Website sections still waiting for SRCA’s own words.',
          href: '#needs-content',
          linkText: 'See the list below',
          count: sections.length,
        });
      }),
    );
  }

  let recent = null;
  if (can(user, 'audit.view')) {
    jobs.push(
      Promise.all([recentActivity(RECENT_ACTIVITY_ROWS), staffTimeZone()]).then(([rows, tz]) => {
        const fmt = timeFormatters(tz);
        recent = rows.map((r) => ({ ...r, href: `/admin/activity/${r.id}`, whenText: fmt.short(r.at) }));
      }),
    );
  }

  await Promise.all(jobs);
  cards.sort((a, b) => a.order - b.order);
  const urgent = cards.filter((c) => c.tier === 'urgent');
  const also = cards.filter((c) => c.tier !== 'urgent');

  const name = user.displayName?.trim() || '';
  return res.renderPage(
    'admin/home',
    { title: 'Home', greeting: `${await greetingWord()}${name ? `, ${name}` : ''}`, cards, urgent, also, review, needsContent, onSchedule, projects, responseMetric, recent },
    { layout: 'admin' },
  );
});

export default router;
