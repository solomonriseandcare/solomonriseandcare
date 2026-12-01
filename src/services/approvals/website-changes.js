// Approvals → Website changes: projects and businesses (§9.3 "Website changes (when
// approval is required)"; §8.5). While "Require approval before publishing" is on, an
// editor's Publish becomes "Send for approval": the record keeps its live version and
// gains approval_requested_at (§5.1). Admin Home's "Website changes waiting" card counts
// those requests and links to Approvals, so every kind that can already be sent lists
// here, or the card would promise items the inbox doesn't show.
//
// Phase 3 can send a project's public text and a business profile. The website's own
// page text and images (phase 4) are their own section, website_pages (see
// website-pages.js), one row per page; map pins (phase 5) and stories have sections of
// their own too. Each row opens the screen where an admin approves and
// publishes it or sends it back with a note.

import db from '../../db.js';

const KINDS = [
  {
    table: 'projects',
    alias: 'p',
    // The project's own name is its title: its public text is what was sent.
    title: (r) => `Public text: ${r.name}`,
    href: (r) => `/admin/projects/${r.id}/text`,
    query: () =>
      db('projects as p')
        .leftJoin('users as u', 'u.id', 'p.approval_requested_by')
        .whereNotNull('p.approval_requested_at')
        .select('p.id', 'p.name', 'p.approval_requested_at', 'p.is_example', db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as by_name")),
  },
  {
    table: 'business_profiles',
    alias: 'b',
    title: (r) => `Business profile: ${r.name}`,
    href: (r) => `/admin/projects/${r.project_id}/business`,
    query: () =>
      db('business_profiles as b')
        .join('projects as p', 'p.id', 'b.project_id')
        .leftJoin('business_profile_versions as v', 'v.id', 'b.draft_version_id')
        .leftJoin('users as u', 'u.id', 'b.approval_requested_by')
        .whereNotNull('b.approval_requested_at')
        .select(
          'b.id',
          'b.project_id',
          // Before its own text is published a business goes by its project's name.
          db.raw("coalesce(nullif(v.name, ''), p.name) as name"),
          'b.approval_requested_at',
          db.raw('(b.is_example or p.is_example) as is_example'),
          db.raw("coalesce(nullif(u.display_name, ''), u.email::text) as by_name"),
        ),
  },
];

export default {
  key: 'website_changes',
  // Named for what it holds: page text and images have their own section just
  // beside it (website_pages, order 20), and an unqualified "No website changes are
  // waiting" above a list of waiting page changes read as a contradiction (§2.9).
  label: 'Website changes: projects and businesses',
  capability: 'website.approve',
  order: 21,
  typeLabel: 'Project or business text',
  nextAction: 'Review changes',
  emptyText: 'No project or business changes are waiting. When “Require approval before publishing” is on, project text and business profiles that editors send for approval appear here.',
  async count() {
    const counts = await Promise.all(KINDS.map((k) => k.query().clearSelect().count({ n: '*' }).first()));
    return counts.reduce((a, c) => a + Number(c?.n ?? 0), 0);
  },
  async list({ limit }) {
    const groups = await Promise.all(
      KINDS.map(async (k) =>
        (await k.query().orderBy(`${k.alias}.approval_requested_at`).limit(limit)).map((r) => ({
          id: `${k.table}:${r.id}`,
          title: k.title(r),
          by: r.by_name,
          waitingSince: r.approval_requested_at,
          href: k.href(r),
          state: 'sent_for_approval',
          badges: [r.is_example ? { text: 'Example', tone: 'example' } : null].filter(Boolean),
        })),
      ),
    );
    // Oldest first across kinds, like every other section.
    return groups
      .flat()
      .sort((a, b) => new Date(a.waitingSince) - new Date(b.waitingSince))
      .slice(0, limit);
  },
};
