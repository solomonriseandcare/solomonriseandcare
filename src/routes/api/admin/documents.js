// /api/admin/documents: the reports and documents behind Accountability's Reports and
// documents section (final polish R-DOCS; DECISIONS §152: no separate page). The screen is
// Website → Reports & documents (src/routes/admin/website-documents.js, no script
// needed); this JSON API serves the Website editor's summary panel
// (public/js/admin/editor-documents.js) and any script. The rules live in
// services/media.js and services/pdf-safety.js; both doors use the same ones.
//
// Behind an admin-site role (routes/api/admin.js) and the CSRF check: every non-GET,
// multipart included, sends X-CSRF-Token (shell.js adminFetch).
//
//   GET    /documents               {documents, categories, pdfMb, counts}
//   POST   /documents               multipart: file (PDF) or mediaId, title, category,
//                                   periodYear, periodLabel, documentDate, description
//                                   → 201 {document} (document.untaggedPdf: a note)
//   PATCH  /documents/:id           multipart: the same, each optional (left out = kept;
//                                   '' = cleared) → {document}
//   POST   /documents/:id/publish   → {changed, document}
//   POST   /documents/:id/unpublish → {changed, document}
//   POST   /documents/:id/move      {direction: 'up'|'down'} → {moved, document}
//   DELETE /documents/:id           → {deleted: true}
//
// Capabilities, as on the screen: website.view reads, website.edit adds, changes,
// moves and deletes, website.publish publishes and takes off; the service also asks
// for website.publish before a change visitors would see at once (403
// approval_required). Ids are not parsed here: the service functions check them and
// answer 404 for a bad one. Errors (ZodError 422, HttpError) become JSON
// {error: {code, message, ...}} through the shared error handler. Every success clears
// this instance's CMS cache, so the public pages list the change on the next request.

import { Router } from 'express';
import { requireCan } from '../../../middleware/auth.js';
import { clearCache } from '../../../services/cms.js';
import { DOCUMENT_SECTIONS } from '../../../content/pages/reports.js';
import {
  LIMITS,
  createDocument,
  deleteDocument,
  listDocuments,
  moveDocument,
  publishDocument,
  unpublishDocument,
  updateDocument,
} from '../../../services/media.js';
import { uploadParts } from './media.js';

const router = Router();
const canView = requireCan('website.view');
const canEdit = requireCan('website.edit');
const canPublish = requireCan('website.publish');
// multer through the media API's uploadParts: one file, kept in memory, size-capped.
const oneFile = uploadParts(1);

// Only these form fields reach the service; anything else posted is ignored. A field
// left out stays undefined, which the update service reads as "keep".
const FIELDS = ['title', 'category', 'periodYear', 'periodLabel', 'documentDate', 'description', 'mediaId'];
const fileOf = (req) => req.files?.file?.[0]?.buffer ?? null;
const fieldsOf = (req) => Object.fromEntries(FIELDS.map((k) => [k, req.body?.[k]]));

// The whole list with the section choices and counts, for the editor's summary panel.
router.get('/documents', canView, async (req, res) => {
  const documents = await listDocuments();
  const published = documents.filter((d) => d.isPublished).length;
  res.json({
    documents,
    categories: DOCUMENT_SECTIONS.map((s) => ({ key: s.category, label: s.text, yearly: s.yearly, about: s.about })),
    pdfMb: Math.round(LIMITS.pdf / (1024 * 1024)),
    counts: { total: documents.length, published, notPublished: documents.length - published },
  });
});

// Add (website.edit): 201 with the new document, not on the website yet.
router.post('/documents', canEdit, oneFile, async (req, res) => {
  const document = await createDocument(fieldsOf(req), { file: fileOf(req), req, requireYear: true });
  clearCache();
  res.status(201).json({ document });
});

// Change (website.edit; website.publish too when the document is on the website).
router.patch('/documents/:id', canEdit, oneFile, async (req, res) => {
  const document = await updateDocument(req.params.id, fieldsOf(req), { file: fileOf(req), req, requireYear: true });
  clearCache();
  res.json({ document });
});

// Put on / take off the website (website.publish). {changed: false} when it already was.
router.post('/documents/:id/publish', canPublish, async (req, res) => {
  const out = await publishDocument(req.params.id, { req });
  clearCache();
  res.json(out);
});

router.post('/documents/:id/unpublish', canPublish, async (req, res) => {
  const out = await unpublishDocument(req.params.id, { req });
  clearCache();
  res.json(out);
});

// Move within its group (website.edit; website.publish when the group holds a
// published document). {moved: false} at either end.
router.post('/documents/:id/move', canEdit, async (req, res) => {
  const out = await moveDocument(req.params.id, req.body?.direction, { req });
  clearCache();
  res.json(out);
});

// Delete the row for good (website.edit), audited; its PDF stays in the library.
router.delete('/documents/:id', canEdit, async (req, res) => {
  await deleteDocument(req.params.id, { req });
  clearCache();
  res.json({ deleted: true });
});

export default router;
