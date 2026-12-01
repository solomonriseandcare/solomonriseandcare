// /api/admin/map-pins (§11.3): what the pin editor at /admin/map (§9.5) calls. Every
// rule lives in services/pins.js (on top of services/versions.js); this file checks who
// may do what and hands the body over to the service's zod schemas.
//
// Already behind an admin-site role (routes/api/admin.js) and the CSRF check: every
// non-GET needs X-CSRF-Token. §4: viewers may look (website.view); editors and admins
// change pins (website.edit) and publish them (website.publish, checked in the service
// because the form's status decides whether a save publishes); only admins approve
// what editors sent while approval is required (website.approve).
//
//   GET    /map-pins                       {pins, projects, permissions, limits}
//   GET    /map-pins/:id                   {pin}
//   POST   /map-pins                       feature a project → 201 {pin, outcome, message}
//   PATCH  /map-pins/:id                   save the form → {pin, outcome, message}
//   POST   /map-pins/:id/publish           {sendForApproval?, updatedAt?} → {pin, outcome, message}
//   POST   /map-pins/:id/send-back         {note} (admin) → {pin}
//   GET    /map-pins/:id/versions          {versions}
//   POST   /map-pins/:id/restore/:versionId {updatedAt?} → {pin, restoredFrom}
//   POST   /map-pins/reorder               {id, move: -1|1} | {ids: [...]} → {pins: [{id, order, updatedAt}]}
//   DELETE /map-pins/:id                   {updatedAt?} soft delete → {removed, message}
//
// Form fields (POST and PATCH; camelCase, every one optional on PATCH):
//   projectId (POST only), cardTitle (≤60, empty = the project or business name),
//   cardText (≤280), span (200–700), artKey (bakery|tank|house|solar|canoe|coconut),
//   photoMediaId (null = the latest approved photo), photoConsentConfirmed,
//   lat, lon (the project's public location: rounded to 2 decimals, refused outside
//   §7.12's box), status (draft|in_review|published|withdrawn), changeNote,
//   updatedAt (PATCH: required, the value the form loaded; 409 stale_update when the
//   pin changed since, 404 when it was removed), fromLat, fromLon (sent with a move:
//   the point the form loaded; 409 stale_update when the project moved since).
// Errors are §9.5's sentences in error.message, with error.code for the client:
//   422 project_required | text_required | invalid_location | photo_consent_required |
//       needs_approved_entry | invalid_photo | media_not_usable | missing_alt
//   409 stale_update | already_featured | order_changed | not_waiting
//   403 forbidden | approval_required

import { Router } from 'express';
import { z } from 'zod';
import { requireCan } from '../../../middleware/auth.js';
import {
  EDITOR_LIMITS,
  createPin,
  editorPermissions,
  featurableProjects,
  getPin,
  listPins,
  pinVersions,
  publishPin,
  removePin,
  reorderPins,
  restorePinVersion,
  sendBackPin,
  updatePin,
} from '../../../services/pins.js';
// Registers the "Map pins sent for approval" section of Approvals (§9.3) when the
// admin API loads at startup, so the inbox lists pins from the first request.
import '../../../services/approvals-pins.js';

const router = Router();

const canView = requireCan('website.view');
const canEdit = requireCan('website.edit');
const canApprove = requireCan('website.approve');

const sendBackBody = z.object({ note: z.unknown() }).strict();

// One screen load: the list, the picker and what this person may do, so the editor
// draws everything from a single request.
router.get('/map-pins', canView, async (req, res) => {
  const [pins, projects, permissions] = await Promise.all([listPins(), featurableProjects(), editorPermissions(req.user)]);
  res.json({ pins, projects, permissions, limits: EDITOR_LIMITS });
});

// Declared before /:id so "reorder" is never read as a pin id.
router.post('/map-pins/reorder', canEdit, async (req, res) => {
  res.json(await reorderPins(req.body, { req }));
});

router.get('/map-pins/:id', canView, async (req, res) => {
  res.json({ pin: await getPin(req.params.id) });
});

router.post('/map-pins', canEdit, async (req, res) => {
  res.status(201).json(await createPin(req.body, { req }));
});

router.patch('/map-pins/:id', canEdit, async (req, res) => {
  res.json(await updatePin(req.params.id, req.body, { req }));
});

router.post('/map-pins/:id/publish', canEdit, async (req, res) => {
  res.json(await publishPin(req.params.id, req.body, { req }));
});

router.post('/map-pins/:id/send-back', canApprove, async (req, res) => {
  const { note } = sendBackBody.parse(req.body ?? {});
  res.json(await sendBackPin(req.params.id, note, { req }));
});

router.get('/map-pins/:id/versions', canView, async (req, res) => {
  res.json({ versions: await pinVersions(req.params.id) });
});

router.post('/map-pins/:id/restore/:versionId', canEdit, async (req, res) => {
  res.json(await restorePinVersion(req.params.id, req.params.versionId, req.body, { req }));
});

router.delete('/map-pins/:id', canEdit, async (req, res) => {
  res.json(await removePin(req.params.id, req.body, { req }));
});

export default router;
