// /api/admin/documents: Accountability's reports and documents, managed on the
// Accountability page of the Website editor (brief §2.4: "add a PDF with title,
// category, period; publish or remove"; public/js/admin/editor-documents.js). Replaces
// the no-script Website → Documents screens. The rules live in services/media.js.
//
// Behind an admin-site role (routes/api/admin.js) and the CSRF check: every non-GET,
// multipart included, sends X-CSRF-Token (shell.js adminFetch).
//
//   GET    /documents               {documents, categories, pdfMb}
//   POST   /documents               multipart: file (PDF), title, category, periodLabel → 201 {document}
//   PATCH  /documents/:id           multipart: title, category, periodLabel, optional file → {document}
//   POST   /documents/:id/publish   → {changed, document}
//   POST   /documents/:id/unpublish → {changed, document}
//   DELETE /documents/:id           → {deleted: true}

import { Router } from 'express';
import { requireCan } from '../../../middleware/auth.js';
import { clearCache } from '../../../services/cms.js';
import {
  DOCUMENT_CATEGORIES,
  DOCUMENT_CATEGORY_LABELS,
  LIMITS,
  createDocument,
  deleteDocument,
  listDocuments,
  publishDocument,
  unpublishDocument,
  updateDocument,
} from '../../../services/media.js';
import { uploadParts } from './media.js';

const router = Router();
const canView = requireCan('website.view');
const canEdit = requireCan('website.edit');
const canPublish = requireCan('website.publish');
const oneFile = uploadParts(1);

const fileOf = (req) => req.files?.file?.[0]?.buffer ?? null;
const fieldsOf = (req) => ({ title: req.body?.title, category: req.body?.category, periodLabel: req.body?.periodLabel });

router.get('/documents', canView, async (req, res) => {
  res.json({
    documents: await listDocuments(),
    categories: DOCUMENT_CATEGORIES.map((key) => ({ key, label: DOCUMENT_CATEGORY_LABELS[key] })),
    pdfMb: Math.round(LIMITS.pdf / (1024 * 1024)),
  });
});

router.post('/documents', canEdit, oneFile, async (req, res) => {
  const document = await createDocument(fieldsOf(req), { file: fileOf(req), req });
  clearCache();
  res.status(201).json({ document });
});

router.patch('/documents/:id', canEdit, oneFile, async (req, res) => {
  const document = await updateDocument(req.params.id, fieldsOf(req), { file: fileOf(req), req });
  clearCache();
  res.json({ document });
});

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

router.delete('/documents/:id', canEdit, async (req, res) => {
  await deleteDocument(req.params.id, { req });
  clearCache();
  res.json({ deleted: true });
});

export default router;
