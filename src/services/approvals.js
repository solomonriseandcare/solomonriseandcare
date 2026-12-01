// Approvals (§9.3): one inbox for everything waiting on a decision, built from a
// registry of sources so each phase adds its own kind of waiting item without editing
// this file or the Approvals screen:
//   P3 (here)  field entries, stories ready to publish; approvals/website-changes.js
//              lists project text and business profiles sent for approval
//   P4         adds the website's blocks and lists to approvals/website-changes.js (§8.5)
//   P5         map pins sent for approval (§9.5)
//   P7         university applications and progress reports (§9.10)
//
// Two ways to add a source:
//   1. Drop a module into src/services/approvals/ whose default export is a source (or
//      an array of sources). loadApprovalSources() imports every file there once, in
//      name order, the same "add a file, no other edit" rule the admin areas follow.
//   2. Call registerApprovalSource(source) from any module that is loaded at startup.
//
// A source:
//   key         unique, lower-case ('website_changes')
//   label       the inbox section heading, plain language ("Website changes")
//   capability  roles.js capability needed to see it (and to act on it)
//   order       position in the inbox (inquiries 5, field entries 10, website 20,
//               pins 30, stories 40, university 50)
//   need        'reply' (someone outside SRCA is waiting for an answer) or 'decide'
//               (an approve / send back / score / publish decision); default 'decide'.
//               Needs review groups sections by it (DECISIONS §48).
//   typeLabel   what one item is, singular ("Field entry"); default: the label
//   nextAction  the plain-language button on each row ("Review entry"); default "Review"
//   count()     → number of items waiting
//   list({limit}) → items, oldest first: { id, title, detail?, by?, owner?, state?,
//               waitingSince (Date), href (the review screen),
//               badges?: [{text, tone: 'needs'|'waiting'|'example'|'danger'}] }
//               `nextAction` overrides the section's for one row (an admin who already
//               scored an application is waited on for the decision, not a score);
//               `owner` is the person responsible, where the record has one (a CRM
//               record's owner); `state` is a key of STATES, the one wording for an
//               item's state across every section
//   listHref    optional: "See all" link when there are more items than shown
//   emptyText   optional: what the section says when nothing is waiting
// count() and list() get the signed-in user, so a source can apply data-level rules
// (for example, applications where the reviewer declared a conflict of interest).
//
// This registry is the one source of truth for "what waits on whom": Needs review
// draws every section from it, and admin Home's cards for the same kinds of work
// either read the same rule (services/crm.js, services/board.js) or say why their
// number differs.

import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import db from '../db.js';
import { can, CAPABILITIES } from '../middleware/roles.js';
import { ENTRY_TYPE_LABELS } from './checkins.js';
import { OPEN_CONFLICT_SQL, PHOTOS_TO_REVIEW_SQL, WAITING_SQL } from './reports.js';

const SOURCES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'approvals');

const isFunction = z.custom((v) => typeof v === 'function', 'must be a function');

const sourceSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]*$/),
  label: z.string().min(1).max(80),
  capability: z.string().refine((c) => Object.hasOwn(CAPABILITIES, c), 'unknown capability (see src/middleware/roles.js)'),
  order: z.number().int().default(100),
  need: z.enum(['reply', 'decide']).default('decide'),
  typeLabel: z.string().min(1).max(40).optional(),
  nextAction: z.string().min(1).max(40).default('Review'),
  count: isFunction,
  list: isFunction,
  listHref: z.string().startsWith('/admin').optional(),
  listText: z.string().max(80).optional(),
  emptyText: z.string().max(240).optional(),
});

/**
 * The two kinds of work in Needs review, in the order the screen shows them. "Reply
 * needed" is kept apart from "Decision needed": someone outside SRCA is waiting.
 */
export const NEEDS = Object.freeze({
  reply: Object.freeze({ key: 'reply', label: 'Reply needed', text: 'People waiting for an answer from SRCA.' }),
  decide: Object.freeze({ key: 'decide', label: 'Decision needed', text: 'Work waiting for someone to approve, send back, score or publish it.' }),
});

/**
 * One wording for an item's state, whatever section it is in (DECISIONS §48). Each
 * section's own extra badges (example, two versions, reviews so far) stay beside it.
 */
export const STATES = Object.freeze({
  new: Object.freeze({ text: 'New', tone: 'needs' }),
  waiting_reply: Object.freeze({ text: 'Waiting for a reply', tone: 'waiting' }),
  overdue: Object.freeze({ text: 'Overdue', tone: 'danger' }),
  sent_for_approval: Object.freeze({ text: 'Sent for approval', tone: 'waiting' }),
  sent_back: Object.freeze({ text: 'Sent back for changes', tone: 'waiting' }),
  approved: Object.freeze({ text: 'Approved', tone: 'plain' }),
});

/** @type {Map<string, object>} */
const sources = new Map();

/**
 * Add (or replace, by key) a source of waiting items. Replacing keeps tests and a
 * re-imported module from listing a section twice.
 * @param {object} source see the header
 */
export function registerApprovalSource(source) {
  sources.set(source.key, Object.freeze(sourceSchema.parse(source)));
}

let loading = null;

/**
 * Import every module in src/services/approvals/ once. A missing folder is normal
 * until a later phase adds the first one.
 */
export function loadApprovalSources() {
  loading ??= (async () => {
    let files = [];
    try {
      files = (await readdir(SOURCES_DIR)).filter((f) => f.endsWith('.js')).sort();
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    for (const file of files) {
      const mod = await import(pathToFileURL(path.join(SOURCES_DIR, file)).href);
      for (const s of [mod.default].flat().filter(Boolean)) registerApprovalSource(s);
    }
  })();
  return loading;
}

/** The registered sources this user may see, in inbox order. */
export async function sourcesFor(user) {
  await loadApprovalSources();
  return [...sources.values()].filter((s) => can(user, s.capability)).sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
}

/**
 * The inbox for one person: each section they may see with its count and its oldest
 * items. Sections with nothing waiting are kept (with their empty sentence) so the
 * owner learns what this screen collects.
 * @param {{roles: string[]}} user
 * @param {{limit?: number}} [opts] items per section
 */
export async function approvalsFor(user, { limit = 20 } = {}) {
  const list = await sourcesFor(user);
  return Promise.all(
    list.map(async (s) => {
      const [count, items] = await Promise.all([s.count({ user }), s.list({ user, limit })]);
      return {
        key: s.key,
        label: s.label,
        need: s.need,
        typeLabel: s.typeLabel ?? s.label,
        nextAction: s.nextAction,
        count: Number(count) || 0,
        items: items.map((i) => ({ ...i, state: i.state && Object.hasOwn(STATES, i.state) ? i.state : null })),
        listHref: s.listHref ?? null,
        listText: s.listText ?? null,
        emptyText: s.emptyText ?? 'Nothing is waiting here.',
      };
    }),
  );
}

/**
 * Counts per section for this person without listing items: what admin Home and the
 * Needs review summary show. Same count() as the screen, so the numbers agree.
 * @returns {Promise<Array<{key: string, label: string, need: string, count: number}>>}
 */
export async function approvalCounts(user) {
  const list = await sourcesFor(user);
  return Promise.all(list.map(async (s) => ({ key: s.key, label: s.label, need: s.need, count: Number(await s.count({ user })) || 0 })));
}

/** Everything waiting for this person, across every section they may see. */
export async function approvalsWaitingCount(user) {
  const list = await sourcesFor(user);
  const counts = await Promise.all(list.map((s) => s.count({ user })));
  return counts.reduce((a, b) => a + (Number(b) || 0), 0);
}

const nameSql = (alias) => db.raw(`coalesce(nullif(${alias}.display_name, ''), ${alias}.email::text) as by_name`);

// ---------------------------------------------------------------------------------
// Built-in sources (phase 3)

// Field entries waiting for a reviewer (the queue's "Waiting for review": new entries and
// approved ones whose photos arrived late), plus any entry with a phone version and a
// current version to choose between (§9.7). The conditions live in services/reports.js,
// so this section, the queue and admin Home's card count the same entries. Oldest first,
// like the queue.
const WAITING_ENTRY_SQL = `(${WAITING_SQL} or ${OPEN_CONFLICT_SQL})`;

/**
 * Nobody approves their own entry (§4 note 2), so an admin who also uses the field app
 * (§4 allows it for testing) would otherwise see their own entries here, waiting on a
 * decision they can never make. The queue still lists them, marked "You sent this".
 */
function waitingEntriesFor(user) {
  return db('field_reports as fr')
    .whereRaw(WAITING_ENTRY_SQL)
    .modify((qb) => {
      if (user?.id != null) qb.whereNot('fr.submitted_by', user.id);
    });
}

registerApprovalSource({
  key: 'field_entries',
  label: 'Field entries',
  capability: 'entries.review',
  order: 10,
  typeLabel: 'Field entry',
  nextAction: 'Review entry',
  listHref: '/admin/entries',
  listText: 'Open the full Field entries queue',
  emptyText: 'No field entries are waiting. New ones appear here when field staff send them.',
  async count({ user } = {}) {
    const { n } = await waitingEntriesFor(user).count({ n: '*' }).first();
    return n;
  },
  async list({ user, limit } = {}) {
    const rows = await waitingEntriesFor(user)
      .join('projects as p', 'p.id', 'fr.project_id')
      .leftJoin('users as u', 'u.id', 'fr.submitted_by')
      .orderBy([{ column: 'fr.received_at' }, { column: 'fr.id' }])
      .limit(limit)
      .select(
        'fr.id',
        'fr.entry_type',
        'fr.status',
        'fr.received_at',
        'fr.is_example',
        'p.name as project_name',
        'p.is_example as project_is_example',
        nameSql('u'),
        db.raw(`${OPEN_CONFLICT_SQL} as has_conflict`),
        db.raw(`${PHOTOS_TO_REVIEW_SQL} as has_photos_to_review`),
      );
    return rows.map((r) => ({
      id: r.id,
      title: `${ENTRY_TYPE_LABELS[r.entry_type] ?? r.entry_type}: ${r.project_name}`,
      by: r.by_name,
      waitingSince: r.received_at,
      href: r.has_photos_to_review && !r.has_conflict ? `/admin/entries/${r.id}#photos` : `/admin/entries/${r.id}`,
      state: { pending_review: 'new', needs_changes: 'sent_back', approved: 'approved' }[r.status] ?? null,
      badges: [
        r.has_conflict ? { text: 'Two versions to choose from', tone: 'needs' } : null,
        r.has_photos_to_review ? { text: 'New photos to review', tone: 'needs' } : null,
        r.is_example || r.project_is_example ? { text: 'Example', tone: 'example' } : null,
      ].filter(Boolean),
    }));
  },
});

// Stories ready to publish (§9.3): drafts that approving a story entry made (§9.7) and
// that were never published, and stories an editor sent for approval. The same rule as
// services/stories.js listStoriesAwaitingDecision. A draft staff are still writing, or a
// story an editor took off the website on purpose, waits on nobody, so it would sit
// here for ever. Withdrawn stories are final (§9.9). Each row opens the story's own
// page on the project's Stories tab (§9.6), where it is published.
const STORY_WAITING_SQL =
  "s.status <> 'withdrawn' and (s.approval_requested_at is not null or (s.status = 'draft' and s.published_version_id is null and s.report_id is not null))";

registerApprovalSource({
  key: 'stories',
  label: 'Stories ready to publish',
  capability: 'website.publish',
  order: 40,
  typeLabel: 'Story',
  nextAction: 'Open story',
  emptyText: 'No stories are waiting. Approving a story entry from a field worker makes a draft story here.',
  async count() {
    const { n } = await db('stories as s').whereRaw(STORY_WAITING_SQL).count({ n: '*' }).first();
    return n;
  },
  async list({ limit }) {
    const rows = await db('stories as s')
      .join('projects as p', 'p.id', 's.project_id')
      .leftJoin('story_versions as v', 'v.id', db.raw('coalesce(s.draft_version_id, s.published_version_id)'))
      .leftJoin('users as u', 'u.id', db.raw('coalesce(s.approval_requested_by, v.created_by)'))
      .whereRaw(STORY_WAITING_SQL)
      .orderByRaw('coalesce(s.approval_requested_at, s.created_at), s.id')
      .limit(limit)
      .select('s.id', 's.status', 's.project_id', 's.created_at', 's.approval_requested_at', 's.is_example', 'v.title', 'p.name as project_name', nameSql('u'));
    return rows.map((r) => ({
      id: r.id,
      title: r.title ?? 'Untitled story',
      detail: r.project_name,
      by: r.by_name,
      waitingSince: r.approval_requested_at ?? r.created_at,
      href: `/admin/projects/${r.project_id}/stories/${r.id}`,
      state: r.approval_requested_at || r.status === 'in_review' ? 'sent_for_approval' : 'new',
      badges: [
        r.approval_requested_at || r.status === 'in_review' ? null : { text: 'Draft', tone: 'needs' },
        r.is_example ? { text: 'Example', tone: 'example' } : null,
      ].filter(Boolean),
    }));
  },
});
