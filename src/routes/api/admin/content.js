// /api/admin/content and /api/admin/content-lists (§11.3): what the visual editor and
// "All text & images" (§8.3) call. Every rule lives in services/approvals-website.js
// (on top of services/versions.js); this file only checks who may do what and parses
// input.
//
// Already behind an admin-site role (routes/api/admin.js) and the CSRF check (every
// non-GET needs X-CSRF-Token, app.js). §4: viewers may look (website.view); editors and
// admins save drafts (website.edit) and publish (website.publish); only admins approve
// what editors sent while approval is required (website.approve).
//
//   GET    /content                          the pages the editor offers, with counts
//   GET    /content?page=Home                a page's blocks and lists
//   GET    /content/blocks/:key              one block
//   PUT    /content/blocks/:key              save a draft
//   POST   /content/blocks/:key/discard      throw the draft away
//   GET    /content/blocks/:key/versions     "See earlier versions"
//   POST   /content/blocks/:key/restore/:versionId
//   POST   /content/publish                  {page} | {keys}, optional dryRun → summary
//   POST   /content/approve, /content/send-back   an admin's decision (§8.5)
//   GET    /content/sources/:type/:id        where dynamic content is edited (§8.1)
//   GET    /content-lists/:key               one list with its items
//   POST   /content-lists/:key/items         add an item (a draft)
//   PATCH  /content-lists/:key/items/:id     edit an item's fields
//   POST   /content-lists/:key/items/reorder {itemIds}
//   DELETE /content-lists/:key/items/:id     remove (can be put back)
//   POST   /content-lists/:key/items/:id/restore

import { Router } from 'express';
import { z } from 'zod';
import { requireCan } from '../../../middleware/auth.js';
import { can } from '../../../middleware/roles.js';
import { TOKENS } from '../../../services/cms.js';
import {
  addItem,
  approveChanges,
  blockVersions,
  describeSource,
  destinationPages,
  discardBlock,
  editorPages,
  getBlock,
  getList,
  mustSendForApproval,
  pageContent,
  publishChanges,
  publishSummary,
  removedItems,
  removeItem,
  reorderItems,
  restoreBlock,
  restoreItem,
  saveBlock,
  sendBackChanges,
  targetSchema,
  updateItem,
} from '../../../services/approvals-website.js';

const router = Router();

const canView = requireCan('website.view');
const canEdit = requireCan('website.edit');
const canPublish = requireCan('website.publish');
const canApprove = requireCan('website.approve');

const pageQuery = z.object({
  page: z.string().trim().min(1).max(120).optional(),
  q: z.string().trim().max(200).optional(),
});
const blockKey = z.string().min(3).max(200);
const expected = z.object({ expectedUpdatedAt: z.string().max(40).optional() }).strict();
const publishBody = z.object({ page: z.string().optional(), keys: z.array(z.string()).optional(), dryRun: z.boolean().optional() }).strict();
const approveBody = z.object({ page: z.string().optional(), keys: z.array(z.string()).optional(), dryRun: z.boolean().optional() }).strict();
const sendBackBody = z.object({ page: z.string().optional(), keys: z.array(z.string()).optional(), note: z.unknown() }).strict();

/** What the signed-in person may do here, so the editor shows only the right buttons. */
async function permissions(user) {
  return {
    canEdit: can(user, 'website.edit'),
    canPublish: can(user, 'website.publish'),
    canApprove: can(user, 'website.approve'),
    sendForApproval: can(user, 'website.publish') ? await mustSendForApproval(user) : false,
  };
}

router.get('/content', canView, async (req, res) => {
  const { page, q } = pageQuery.parse(req.query);
  const [perms, pages] = await Promise.all([permissions(req.user), editorPages()]);
  if (!page && !q) {
    return res.json({ pages, destinations: await destinationPages(), tokens: TOKENS, ...perms });
  }
  const content = await pageContent({ page, q });
  const info = pages.find((p) => p.name === page) ?? null;
  return res.json({ page: page ?? null, path: info?.path ?? null, label: info?.label ?? page ?? null, ...content, ...perms });
});

router.get('/content/blocks/:key', canView, async (req, res) => {
  res.json({ block: await getBlock(blockKey.parse(req.params.key)) });
});

router.put('/content/blocks/:key', canEdit, async (req, res) => {
  const block = await saveBlock(blockKey.parse(req.params.key), req.body, { req });
  res.json({ block });
});

router.post('/content/blocks/:key/discard', canEdit, async (req, res) => {
  const { expectedUpdatedAt } = expected.parse(req.body ?? {});
  res.json({ block: await discardBlock(blockKey.parse(req.params.key), { expectedUpdatedAt }) });
});

router.get('/content/blocks/:key/versions', canView, async (req, res) => {
  res.json(await blockVersions(blockKey.parse(req.params.key)));
});

router.post('/content/blocks/:key/restore/:versionId', canEdit, async (req, res) => {
  res.json({ block: await restoreBlock(blockKey.parse(req.params.key), req.params.versionId, { req }) });
});

// One address for both steps of §8.3 "Publish changes shows a summary first": dryRun
// answers with the summary (changes, problems, warnings, and whether this person's
// Publish is really "Send for approval"); without it the changes are published or sent.
router.post('/content/publish', canPublish, async (req, res) => {
  const body = publishBody.parse(req.body ?? {});
  const target = targetSchema.parse({ page: body.page, keys: body.keys });
  if (body.dryRun) return res.json(await publishSummary(target, { user: req.user }));
  const out = await publishChanges(target, { req });
  return res.json(out);
});

router.post('/content/approve', canApprove, async (req, res) => {
  const body = approveBody.parse(req.body ?? {});
  const target = targetSchema.parse({ page: body.page, keys: body.keys });
  if (body.dryRun) return res.json(await publishSummary(target, { user: req.user, requestedOnly: true }));
  return res.json(await approveChanges(target, { req }));
});

router.post('/content/send-back', canApprove, async (req, res) => {
  const body = sendBackBody.parse(req.body ?? {});
  const target = targetSchema.parse({ page: body.page, keys: body.keys });
  res.json(await sendBackChanges(target, body.note, { req }));
});

router.get('/content/sources/:type/:id', canView, async (req, res) => {
  const type = z
    .string()
    .regex(/^[a-z_]{1,40}$/)
    .parse(req.params.type);
  const id = z.string().min(1).max(64).parse(req.params.id);
  // The person asking decides what may be named (board records need board.view).
  res.json({ source: await describeSource(type, id, { user: req.user }) });
});

// ---------------------------------------------------------------------------------
// Lists

const listKey = z.string().min(3).max(120);
const addBody = z.object({ values: z.record(z.string(), z.unknown()).optional() }).strict();
const updateBody = z.object({ fields: z.record(z.string(), z.unknown()) }).strict();
const reorderBody = z.object({ itemIds: z.array(z.unknown()).min(1).max(500) }).strict();

router.get('/content-lists/:key', canView, async (req, res) => {
  const key = listKey.parse(req.params.key);
  const [list, removed] = await Promise.all([getList(key), removedItems(key)]);
  res.json({ list, removed });
});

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

router.delete('/content-lists/:key/items/:id', canEdit, async (req, res) => {
  res.json({ list: await removeItem(listKey.parse(req.params.key), req.params.id, { req }) });
});

router.post('/content-lists/:key/items/:id/restore', canEdit, async (req, res) => {
  res.json({ list: await restoreItem(listKey.parse(req.params.key), req.params.id, { req }) });
});

export default router;
