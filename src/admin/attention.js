// What needs attention outside the Needs review queue (DECISIONS §62). Admin Home used
// to gather these; Home is gone, so each now shows on the screen where the work is done,
// and the three that are not a reply or a decision also show as one quiet line on Needs
// review (routes/admin/review.js), the screen the admin opens on.
//
// The rules are Home's, moved here unchanged so every screen that shows one of these
// numbers counts the same rows:
//   overdueCheckins()         Projects → Check-ins (?show=overdue), Needs review
//   unpublishedWebsiteDrafts() Website list screens' summary, Needs review
//   sectionsNeedingContent()  Website → Live pages (#needs-content), Needs review
//   recentRank()              Projects → Progress (with services/progress.js
//                             overallOnSchedule, the key metric)

import db from '../db.js';
import { REGISTRY } from '../content/registry.js';
import { listNeedsContent } from '../services/cms.js';
import { editorPages } from '../services/approvals-website.js';
import { emailScreenFor } from '../services/email-wording.js';

// The Navigation and Brand screens moved into the Website editor; email words are edited
// in Inquiries → Automatic emails.
const settingsScreenFor = (key) => emailScreenFor(key);

/**
 * Overdue check-ins that can still be acted on: active projects, and tracked check-ins
 * (v_checkins.is_tracked), which include past ones an edit kept on an earlier version
 * of a rule, so this count, the overdue list and v_project_progress agree. The 08:00
 * digest lists the same rows, so example projects drop out of the count once example
 * data is hidden; the list still shows them, and `leftOut` says how many.
 * @returns {Promise<{count: number, leftOut: number, href: string}>}
 */
export async function overdueCheckins() {
  const row = await db('v_checkins')
    .where({ state: 'overdue', is_tracked: true, project_status: 'active' })
    .first(
      db.raw('count(*)::int as listed'),
      db.raw('(count(*) filter (where srca_show_example_data() or not project_is_example))::int as counted'),
    );
  const count = row?.counted ?? 0;
  return { count, leftOut: (row?.listed ?? 0) - count, href: '/admin/projects/checkins?show=overdue' };
}

/**
 * Website words saved as drafts and not published yet, across every page (the
 * editor's own per-page counts, so every screen that says it agrees).
 */
export async function unpublishedWebsiteDrafts() {
  const pages = await editorPages();
  return pages.reduce((n, p) => n + p.drafts, 0);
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
export async function sectionsNeedingContent() {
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
    // other section opens its page's list in All text & images.
    const screens = new Set(g.items.map((it) => settingsScreenFor(it.key)?.split('#')[0] ?? null));
    const only = screens.size === 1 ? [...screens][0] : null;
    return { ...g, href: only ?? `/admin/website/text?page=${encodeURIComponent(g.page)}` };
  });
}

/**
 * Active projects in order of their latest change: a project counts as updated when its
 * own record changes or one of its field entries does (arrives, is revised or is
 * reviewed), the work the owner follows. Home showed the first five (§9.2); Projects →
 * Progress sorts by it ("Recently updated").
 * @returns {Promise<Map<number, number>>} project id → its rank (0 = most recent)
 */
export async function recentRank() {
  const rows = await db('projects as p')
    .leftJoin('field_reports as fr', 'fr.project_id', 'p.id')
    .groupBy('p.id')
    .orderByRaw('greatest(p.updated_at, max(fr.updated_at)) desc, p.id desc')
    .select('p.id');
  return new Map(rows.map((r, i) => [r.id, i]));
}
