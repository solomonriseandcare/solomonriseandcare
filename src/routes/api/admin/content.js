// /api/admin/content and /api/admin/content-lists (§11.3): what the visual editor and
// "All text & images" (§8.3) call. Every rule lives in services/approvals-website.js
// (on top of services/versions.js); this file only checks who may do what and parses
// input.
//
// Already behind an admin-site role (routes/api/admin.js) and the CSRF check (every
// non-GET needs X-CSRF-Token, app.js). §4: viewers may look (website.view); editors and
// admins save drafts (website.edit) and publish (website.publish). There is no approval
// queue any more (brief §2.4, DECISIONS "Website editor"): approve and send-back are gone.
// The words of emails need more (guardEmailWords below; final polish D4).
//
//   GET    /content                          the editor's page list (views), with counts
//   GET    /content?page=Home                a registry page's blocks and lists
//   GET    /content/section?page=&section=   one part of a page: its blocks in order
//   GET    /content/blocks/:key              one block
//   PUT    /content/blocks/:key              save a draft
//   POST   /content/blocks/:key/discard      throw the draft away
//   GET    /content/blocks/:key/versions     "See earlier versions"
//   POST   /content/blocks/:key/restore/:versionId
//   POST   /content/publish                  {page?, pages?, keys?, lists?}, optional dryRun
//   GET    /content/sources/:type/:id        where dynamic content is edited (§8.1)
//   GET    /content-lists/:key               one list with its items
//   POST   /content-lists/:key/items         add an item (a draft)
//   PATCH  /content-lists/:key/items/:id     edit an item's fields
//   POST   /content-lists/:key/items/reorder {itemIds}
//   DELETE /content-lists/:key/items/:id     remove: a live item when published (can be put back)
//   POST   /content-lists/:key/items/:id/keep   keep an item marked for removal
//   POST   /content-lists/:key/order/discard    put the live order back
//   POST   /content-lists/:key/items/:id/restore
//
// Errors: zod parse failures answer 400 invalid_input with each field's message, and
// HttpErrors from the services keep their status (404 not_found, 409 stale_update,
// 422 cannot_publish with every problem in details), all as JSON through
// middleware/errors.js. Express 5 passes a rejected async handler to that middleware,
// so no handler here needs its own try/catch.
//
// Called by public/js/admin/editor.js (and its helpers) from the Website screen, with
// fetch() and the X-CSRF-Token header.

import { Router } from 'express';
import { z } from 'zod';
import { requireCan } from '../../../middleware/auth.js';
import { HttpError } from '../../../middleware/errors.js';
import { can } from '../../../middleware/roles.js';
import { REGISTRY_BY_KEY } from '../../../content/registry.js';
import { TEMPLATES_BY_KEY, UNSUBSCRIBE_LINES } from '../../../content/pages/emails.js';
import { TOKENS } from '../../../services/cms.js';
import { websiteViews } from '../../../services/website-editor.js';
import {
  addItem,
  blockVersions,
  describeSource,
  destinationPages,
  discardBlock,
  editorPages,
  getBlock,
  getList,
  pageContent,
  publishChanges,
  publishSummary,
  removedItems,
  reorderItems,
  discardListOrder,
  keepItem,
  stageItemRemoval,
  restoreBlock,
  restoreItem,
  saveBlock,
  sectionContent,
  targetSchema,
  updateItem,
} from '../../../services/approvals-website.js';

const router = Router();

const canView = requireCan('website.view');
const canEdit = requireCan('website.edit');
const canPublish = requireCan('website.publish');

// Input schemas. Strings are capped so a request can never make the server scan or
// store something huge; the services check that a key or page actually exists.
const pageQuery = z.object({
  page: z.string().trim().min(1).max(120).optional(),
  q: z.string().trim().max(200).optional(),
});
const blockKey = z.string().min(3).max(200);
const expected = z.object({ expectedUpdatedAt: z.string().max(40).optional() }).strict();
const publishBody = z
  .object({
    page: z.string().optional(),
    pages: z.array(z.string()).optional(),
    keys: z.array(z.string()).optional(),
    lists: z.array(z.string()).optional(),
    dryRun: z.boolean().optional(),
  })
  .strict();
const sectionQuery = z.object({ page: z.string().trim().min(1).max(120), section: z.string().trim().min(1).max(120) });

// ---------------------------------------------------------------------------------
// The words of emails (final polish D4, R23). Every block on the Emails page (`emails.*`:
// the templates, the footer, the unsubscribe lines and pages) is changed only by someone
// who may read Inquiries and publish (crm.view + website.publish), and the account
// emails (invites and security alerts, and the line that says why they can't be
// stopped) only with settings.manage as well. So a Website editor cannot reword
// staff_invite or sign_in_alert or the unsubscribe words through this API. (Inquiries →
// Automatic emails saves through its own routes.)

const EMAILS_PAGE = 'Emails';

/** Is this key on the Emails page? (Its registry page, or the emails. prefix.) */
const isEmailKey = (key) => String(key).startsWith('emails.') || REGISTRY_BY_KEY.get(key)?.page === EMAILS_PAGE;

/** Is it the words of an account email (category 'account') or the line about them? */
function isAccountEmailKey(key) {
  const k = String(key);
  if (k === UNSUBSCRIBE_LINES.account) return true;
  return k.startsWith('emails.') && TEMPLATES_BY_KEY.get(k.split('.')[1])?.category === 'account';
}

/**
 * Refuse (403) when `keys` or `pages` touch the Emails page and the person may not.
 * A whole-page publish of Emails counts as touching the account emails.
 */
function guardEmailWords(user, { keys = [], pages = [] } = {}) {
  const emailKeys = keys.filter(isEmailKey);
  const wholePage = pages.includes(EMAILS_PAGE);
  if (!emailKeys.length && !wholePage) return;
  if (!can(user, 'crm.view') || !can(user, 'website.publish')) {
    throw new HttpError(403, 'forbidden', 'Only admins can change the words of emails. Ask an admin to change them in Inquiries → Automatic emails.');
  }
  if ((wholePage || emailKeys.some(isAccountEmailKey)) && !can(user, 'settings.manage')) {
    throw new HttpError(403, 'forbidden', 'Only admins can change the words of invites and security alerts.');
  }
}

/** What the signed-in person may do here, so the editor shows only the right buttons. */
function permissions(user) {
  return { canEdit: can(user, 'website.edit'), canPublish: can(user, 'website.publish') };
}

// GET /content (website.view). Without page or q: the editor's start-up data (its page
// list with counts, the link picker's pages, the token names, the person's buttons).
// With ?page= (a registry page name) or ?q= (search): that page's blocks and lists.
router.get('/content', canView, async (req, res) => {
  const { page, q } = pageQuery.parse(req.query);
  const perms = permissions(req.user);
  if (!page && !q) {
    return res.json({ views: await websiteViews(), destinations: await destinationPages(), tokens: TOKENS, ...perms });
  }
  const pages = await editorPages();
  const content = await pageContent({ page, q });
  const info = pages.find((p) => p.name === page) ?? null;
  return res.json({ page: page ?? null, path: info?.path ?? null, label: info?.label ?? page ?? null, ...content, ...perms });
});

// GET /content/section (website.view): one part of a page for the side panel, plus the
// names of every view that shows the same registry page ("Also on Donate, Contact").
router.get('/content/section', canView, async (req, res) => {
  const { page, section } = sectionQuery.parse(req.query);
  const views = await websiteViews();
  const alsoOn = views.filter((v) => v.registryPages.includes(page)).map((v) => v.label);
  res.json({ ...(await sectionContent(page, section)), alsoOn, ...permissions(req.user) });
});

router.get('/content/blocks/:key', canView, async (req, res) => {
  res.json({ block: await getBlock(blockKey.parse(req.params.key)) });
});

// PUT /content/blocks/:key (website.edit): save a draft (editor.js autosaves after a
// pause in typing, 800 ms, inside §8.3's "within 2 s"). Body: blockInputSchema in
// approvals-website.js, e.g. {textValue, expectedUpdatedAt}. Answers the block as
// saved; nothing changes on the public site.
router.put('/content/blocks/:key', canEdit, async (req, res) => {
  const key = blockKey.parse(req.params.key);
  guardEmailWords(req.user, { keys: [key] });
  const block = await saveBlock(key, req.body, { req });
  res.json({ block });
});

router.post('/content/blocks/:key/discard', canEdit, async (req, res) => {
  const key = blockKey.parse(req.params.key);
  guardEmailWords(req.user, { keys: [key] });
  const { expectedUpdatedAt } = expected.parse(req.body ?? {});
  res.json({ block: await discardBlock(key, { expectedUpdatedAt }) });
});

router.get('/content/blocks/:key/versions', canView, async (req, res) => {
  res.json(await blockVersions(blockKey.parse(req.params.key)));
});

// Restore copies an old version into a new draft; publishing it is a separate step,
// so website.edit is enough here.
router.post('/content/blocks/:key/restore/:versionId', canEdit, async (req, res) => {
  const key = blockKey.parse(req.params.key);
  guardEmailWords(req.user, { keys: [key] });
  res.json({ block: await restoreBlock(key, req.params.versionId, { req }) });
});

// One address for both steps of §8.3 "Publish changes shows a summary first": dryRun
// answers with the summary (changes, problems, warnings); without it the changes go live.
router.post('/content/publish', canPublish, async (req, res) => {
  const body = publishBody.parse(req.body ?? {});
  const target = targetSchema.parse({ page: body.page, pages: body.pages, keys: body.keys, lists: body.lists });
  // A page is chosen by its registry name, so a target that names neither the Emails page
  // nor an emails.* key publishes no email words (collectTargets follows the registry).
  guardEmailWords(req.user, { keys: target.keys ?? [], pages: [...(target.pages ?? []), ...(target.page ? [target.page] : [])] });
  if (body.dryRun) return res.json(await publishSummary(target, { user: req.user }));
  const out = await publishChanges(target, { req });
  return res.json(out);
});

// GET /content/sources/:type/:id (website.view): where words marked data-cms-source
// are edited ("This comes from Projects → Rainwater tanks").
router.get('/content/sources/:type/:id', canView, async (req, res) => {
  const type = z
    .string()
    .regex(/^[a-z_]{1,40}$/)
    .parse(req.params.type);
  const id = z.string().min(1).max(64).parse(req.params.id);
  // The person asking decides what may be named (board records need board.view,
  // records edited on the Projects screens projects.view).
  res.json({ source: await describeSource(type, id, { user: req.user }) });
});

// ---------------------------------------------------------------------------------
// Lists

// No list is on the Emails page (the registry declares lists only on About, Contact
// and Donate), so the list routes need no guardEmailWords check. A list added to the
// Emails page later would need one here.
const listKey = z.string().min(3).max(120);
const addBody = z.object({ values: z.record(z.string(), z.unknown()).optional() }).strict();
const updateBody = z.object({ fields: z.record(z.string(), z.unknown()) }).strict();
const reorderBody = z.object({ itemIds: z.array(z.unknown()).min(1).max(500) }).strict();

router.get('/content-lists/:key', canView, async (req, res) => {
  const key = listKey.parse(req.params.key);
  const [list, removed] = await Promise.all([getList(key), removedItems(key)]);
  res.json({ list, removed });
});

// Add an item: a draft at the end of the list, visible on the site once published.
// 422 list_full when the list already holds maxItems.
router.post('/content-lists/:key/items', canEdit, async (req, res) => {
  const { values } = addBody.parse(req.body ?? {});
  const out = await addItem(listKey.parse(req.params.key), values ?? {}, { req });
  res.status(201).json(out);
});

// Declared before /items/:id so "reorder" is never read as an item id.
router.post('/content-lists/:key/items/reorder', canEdit, async (req, res) => {
  const { itemIds } = reorderBody.parse(req.body ?? {});
  res.json({ list: await reorderItems(listKey.parse(req.params.key), itemIds, { req }) });
});

router.patch('/content-lists/:key/items/:id', canEdit, async (req, res) => {
  const { fields } = updateBody.parse(req.body ?? {});
  res.json({ list: await updateItem(listKey.parse(req.params.key), req.params.id, fields, { req }) });
});

// Staged (DECISIONS "Website editor"): a live item is removed when the page is next
// published; a new item that was never published leaves at once.
router.delete('/content-lists/:key/items/:id', canEdit, async (req, res) => {
  res.json({ list: await stageItemRemoval(listKey.parse(req.params.key), req.params.id, { req }) });
});

router.post('/content-lists/:key/items/:id/keep', canEdit, async (req, res) => {
  res.json({ list: await keepItem(listKey.parse(req.params.key), req.params.id, { req }) });
});

router.post('/content-lists/:key/order/discard', canEdit, async (req, res) => {
  res.json({ list: await discardListOrder(listKey.parse(req.params.key), { req }) });
});

// Put a removed item back, as a draft (it goes live again with the next Publish).
router.post('/content-lists/:key/items/:id/restore', canEdit, async (req, res) => {
  res.json({ list: await restoreItem(listKey.parse(req.params.key), req.params.id, { req }) });
});

export default router;
