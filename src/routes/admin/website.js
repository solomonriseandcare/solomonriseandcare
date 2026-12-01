// Admin → Website (§8.3, §8.5): the visual editor ("Edit pages"), the keyboard-friendly
// list of every text and image ("All text & images"), and an admin's review of changes
// an editor sent for approval (Live vs Draft side by side, Approve, Send back with a
// note). Editing itself happens through /api/admin/content (routes/api/admin/
// content.js); these routes render the screens and handle the review's two forms, which
// work without JavaScript.
//
// The area needs website.view (areas.js): viewers may look at everything here, and the
// screens hide what they can't do; the API refuses it anyway.

import { Router } from 'express';
import { z } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { TOKENS } from '../../services/cms.js';
import {
  approveChanges,
  destinationPages,
  editorPages,
  mustSendForApproval,
  pageContent,
  publishSummary,
  sendBackChanges,
  waitingChanges,
} from '../../services/approvals-website.js';

const router = Router();

const pageParam = z.object({
  page: z.string().trim().max(120).optional(),
  q: z.string().trim().max(200).optional(),
});

async function permissions(user) {
  const canPublish = can(user, 'website.publish');
  return {
    canEdit: can(user, 'website.edit'),
    canPublish,
    canApprove: can(user, 'website.approve'),
    sendForApproval: canPublish ? await mustSendForApproval(user) : false,
  };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// Home's "Sections that need content" links here with ?page=: the list view shows
// every text of that page, including ones the visual editor can't point at (the
// browser-tab title, messages that only appear after a form is sent).
router.get('/website', requireCan('website.view'), async (req, res) => {
  const { page } = pageParam.parse(req.query);
  if (page) return res.redirect(303, `/admin/website/text?page=${encodeURIComponent(page)}`);
  const [pages, perms] = await Promise.all([editorPages(), permissions(req.user)]);
  const totals = pages.reduce((t, p) => ({ drafts: t.drafts + p.drafts, placeholders: t.placeholders + p.placeholders, waiting: t.waiting + p.waiting }), { drafts: 0, placeholders: 0, waiting: 0 });
  return res.renderPage('admin/website/index', { title: 'Website', pages, totals, plural, ...perms }, { layout: 'admin' });
});

router.get('/website/edit', requireCan('website.view'), async (req, res) => {
  const { page } = pageParam.parse(req.query);
  const [pages, destinations, perms] = await Promise.all([editorPages(), destinationPages(), permissions(req.user)]);
  const visual = pages.filter((p) => p.path);
  const current = visual.find((p) => p.name === page) ?? visual.find((p) => p.name === 'Home') ?? visual[0] ?? null;
  const editorData = {
    pages: visual.map((p) => ({ name: p.name, label: p.label, path: p.path })),
    current: current?.name ?? null,
    destinations,
    tokens: TOKENS,
    editorCss: req.app.locals.asset('/css/editor.css'),
    ...perms,
  };
  return res.renderPage(
    'admin/website/edit',
    { title: 'Edit pages', pages: visual, current, unmapped: page && !visual.some((p) => p.name === page) ? page : null, editorData, ...perms },
    { layout: 'admin' },
  );
});

router.get('/website/text', requireCan('website.view'), async (req, res) => {
  const { page, q } = pageParam.parse(req.query);
  const [pages, destinations, perms] = await Promise.all([editorPages(), destinationPages(), permissions(req.user)]);
  const chosen = page && pages.some((p) => p.name === page) ? page : null;
  const content = await pageContent({ page: chosen ?? undefined, q });
  // Grouped by page (in the order the site presents them), then section (§8.3).
  const order = new Map(pages.map((p, i) => [p.name, i]));
  const groups = new Map();
  const groupFor = (pageName) => {
    if (!groups.has(pageName)) {
      const info = pages.find((p) => p.name === pageName);
      groups.set(pageName, { page: pageName, label: info?.label ?? pageName, path: info?.path ?? null, drafts: 0, sections: new Map(), lists: [] });
    }
    return groups.get(pageName);
  };
  for (const b of content.blocks) {
    const g = groupFor(b.page);
    if (!g.sections.has(b.section)) g.sections.set(b.section, []);
    g.sections.get(b.section).push(b);
    if (b.hasDraft) g.drafts += 1;
  }
  for (const l of content.lists) {
    const g = groupFor(l.page);
    g.lists.push(l);
    for (const it of l.items) for (const f of Object.values(it.fields)) if (f?.hasDraft) g.drafts += 1;
  }
  const sorted = [...groups.values()]
    .sort((a, b) => (order.get(a.page) ?? 1e9) - (order.get(b.page) ?? 1e9) || a.page.localeCompare(b.page))
    .map((g) => ({ ...g, sections: [...g.sections.entries()].map(([section, blocks]) => ({ section, blocks })) }));
  const found = content.blocks.length + content.lists.length;
  const editorData = { destinations, tokens: TOKENS, pages: pages.map((p) => ({ name: p.name, label: p.label, path: p.path })), ...perms };
  return res.renderPage(
    'admin/website/text',
    { title: 'All text & images', pages, page: chosen, q: q ?? '', groups: sorted, found, plural, editorData, ...perms },
    { layout: 'admin' },
  );
});

// ---------------------------------------------------------------------------------
// Review of changes sent for approval (§8.5), admins only

router.get('/website/review', requireCan('website.approve'), async (req, res) => {
  const { page } = pageParam.parse(req.query);
  const pages = await editorPages();
  if (!page) {
    const groups = await waitingChanges();
    return res.renderPage('admin/website/review-list', { title: 'Website changes to review', groups, plural }, { layout: 'admin' });
  }
  const [group] = await waitingChanges({ page });
  const info = pages.find((p) => p.name === page) ?? null;
  const summary = group ? await publishSummary({ keys: group.blocks.map((b) => b.key) }, { user: req.user, requestedOnly: true }) : null;
  return res.renderPage(
    'admin/website/review',
    { title: `Review changes on ${page}`, page, label: info?.label ?? page, path: info?.path ?? null, group: group ?? null, summary, plural },
    { layout: 'admin' },
  );
});

// Forms post the keys the admin reviewed, so a change an editor sends while the
// admin is reading is never approved unseen.
const reviewForm = z.object({
  page: z.string().trim().min(1).max(120),
  keys: z.preprocess((v) => (v == null ? [] : [v].flat()), z.array(z.string().min(1).max(200)).min(1).max(500)),
  note: z.string().max(2000).optional(),
});

async function decide(req, res, action) {
  const form = reviewForm.parse(req.body ?? {});
  const back = `/admin/website/review?page=${encodeURIComponent(form.page)}`;
  try {
    if (action === 'approve') {
      const out = await approveChanges({ keys: form.keys }, { req });
      req.session.flash = { type: 'success', message: `Approved and published ${plural(out.published, 'change')} on ${form.page}.` };
    } else {
      const out = await sendBackChanges({ keys: form.keys }, form.note ?? '', { req });
      req.session.flash = { type: 'success', message: `Sent ${plural(out.sentBack, 'change')} back with your note. The website has not changed.` };
    }
  } catch (err) {
    const message =
      err instanceof z.ZodError ? err.issues[0]?.message : err instanceof HttpError && err.status < 500 ? err.message : null;
    if (!message) throw err;
    req.session.flash = { type: 'error', message };
    return res.redirect(303, back);
  }
  return res.redirect(303, '/admin/approvals');
}

router.post('/website/review/approve', requireCan('website.approve'), (req, res) => decide(req, res, 'approve'));
router.post('/website/review/send-back', requireCan('website.approve'), (req, res) => decide(req, res, 'send-back'));

export default router;
