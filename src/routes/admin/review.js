// Admin → Needs review (DECISIONS §59; was Approvals, §9.3): one queue of everything
// waiting for a reply or a decision, grouped by the action it needs. The sections come
// from the source registry in services/approvals.js, the one source of truth for "what
// waits on whom", so a later phase adds a kind of waiting item there without touching
// this screen. Each row opens the specialist screen where the work is done; nothing is
// decided here.
//
// The old address, /admin/approvals, opens the same screen (bookmarks, and the links
// earlier versions of the app sent people to), behind the same guard.
//
// The area needs entries.review (areas.js: admins and editors, the people who can
// empty it); each section also checks its own capability, so a section only admins
// may act on is shown only to admins.
//
// DECISIONS §62: this is the screen the admin opens on (/admin redirects here for
// admins and editors). Home's cards that are not a reply or a decision (overdue
// check-ins, unpublished website drafts, sections still needing SRCA content) are one
// quiet "Also needs attention" line under the heading, each linking to its list, and
// shown only when it is not zero.

import { Router } from 'express';
import { z } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { overdueCheckins, sectionsNeedingContent, unpublishedWebsiteDrafts } from '../../admin/attention.js';
import { approvalsFor, NEEDS, STATES } from '../../services/approvals.js';
import { countWaiting } from '../../services/reports.js';
import config from '../../config.js';
import { getSetting } from '../../services/settings.js';
import { buildContextMenu } from './areas.js';

const router = Router();

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The work that waits outside this queue, for the people who can see it (DECISIONS
 * §62): each counts what its list shows, by the rules in admin/attention.js.
 * @returns {Promise<Array<{key: string, text: string, href: string}>>}
 */
async function alsoWaiting(user) {
  const jobs = [];
  if (can(user, 'projects.view')) {
    // While example data is hidden, example projects' check-ins are left out of the
    // count (as the 08:00 digest does) but still listed; the line says so.
    jobs.push(
      overdueCheckins().then(
        ({ count, leftOut, href }) =>
          (count || leftOut) && { key: 'checkins-overdue', text: `${plural(count, 'check-in')} overdue${leftOut ? ` (the list also shows ${leftOut} from example projects)` : ''}`, href },
      ),
    );
  }
  if (can(user, 'website.publish')) {
    jobs.push(unpublishedWebsiteDrafts().then((n) => n && { key: 'website-drafts', text: `${plural(n, 'website change')} saved but not published`, href: '/admin/website' }));
  }
  if (can(user, 'website.view')) {
    jobs.push(
      sectionsNeedingContent().then((list) => list.length && { key: 'needs-content', text: `${plural(list.length, 'website section')} still ${list.length === 1 ? 'needs' : 'need'} SRCA’s own words`, href: '/admin/website#needs-content' }),
    );
  }
  return (await Promise.all(jobs)).filter(Boolean);
}

/** How long something has waited, in the words a busy person scans for. */
function waitingText(since, now = Date.now()) {
  if (!since) return '';
  const days = Math.floor((now - new Date(since).getTime()) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return '1 day';
  return `${days} days`;
}

// A filter that doesn't parse (an old bookmark) is dropped, never refused.
const filterSchema = z.object({
  need: z.enum(['reply', 'decide']).optional().catch(undefined),
  type: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,60}$/)
    .optional()
    .catch(undefined),
});

async function renderQueue(req, res) {
  const filters = filterSchema.parse({ need: req.query.need, type: req.query.type });
  let tz = config.staffTz;
  try {
    tz = (await getSetting('staff_time_zone')) || tz;
  } catch {
    // The configured zone is fine if settings can't be read.
  }
  const fmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz });
  const also = await alsoWaiting(req.user);
  const all = (await approvalsFor(req.user, { limit: 20 })).map((s) => ({
    ...s,
    items: s.items.map((i) => ({ ...i, waitingText: waitingText(i.waitingSince), sinceText: i.waitingSince ? fmt.format(new Date(i.waitingSince)) : '' })),
  }));

  // The field-entries section and the Field entries queue's default list use two
  // documented rules (services/approvals.js): this section leaves out entries the
  // person sent themselves (nobody approves their own) and adds entries with two
  // versions to choose from. When that makes the numbers differ, the section says why
  // rather than showing two counts that seem to disagree.
  const entries = all.find((s) => s.key === 'field_entries');
  if (entries) {
    const queue = Number(await countWaiting());
    if (queue !== entries.count) {
      entries.note = `The Field entries queue lists ${queue} waiting. This list leaves out entries you sent yourself, which someone else must review, and includes entries with two versions to choose from.`;
    }
  }

  const totals = { all: 0, reply: 0, decide: 0 };
  for (const s of all) {
    totals.all += s.count;
    totals[s.need] += s.count;
  }
  const type = filters.type && all.some((s) => s.key === filters.type) ? filters.type : null;
  const need = type ? null : (filters.need ?? null);
  const shown = all.filter((s) => (type ? s.key === type : need ? s.need === need : true));
  const groups = Object.values(NEEDS)
    .map((n) => ({ ...n, sections: shown.filter((s) => s.need === n.key) }))
    .filter((g) => g.sections.length);

  // The contextual menu (DECISIONS §60) lists every kind of waiting work with its
  // count, under Reply needed and Decision needed: the same ?need= and ?type= filters
  // the screen always had, one click each, with the counts the sections show.
  const contextMenu = all.length
    ? buildContextMenu({ key: 'review', label: 'Needs review' }, [
        { label: 'Everything', href: '/admin/review', count: totals.all, current: !type && !need },
        ...Object.values(NEEDS).flatMap((n) => {
          const own = all.filter((s) => s.need === n.key);
          if (!own.length) return [];
          return [
            { label: n.key === 'reply' ? 'All replies' : 'All decisions', href: `/admin/review?need=${n.key}`, count: totals[n.key], group: n.label, current: need === n.key },
            ...own.map((s) => ({ label: s.label, href: `/admin/review?type=${s.key}`, count: s.count, group: n.label, current: type === s.key })),
          ];
        }),
      ])
    : null;

  return res.renderPage(
    'admin/review/index',
    {
      title: 'Needs review',
      contextMenu,
      groups,
      sections: all,
      also,
      totals,
      need,
      type,
      typeLabel: type ? all.find((s) => s.key === type).label : null,
      states: STATES,
      needs: NEEDS,
    },
    { layout: 'admin' },
  );
}

router.get('/review', requireCan('entries.review'), renderQueue);
// The address before the redesign: same screen, same guard, so old links still work.
router.get('/approvals', requireCan('entries.review'), renderQueue);

export default router;
