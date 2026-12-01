// Admin → Website → Documents (§8.6): the PDFs on the Accountability page
// (public_documents), each with a title, a kind and a period ("2026 annual report").
// Adding one stores its PDF in Photos & files too, so one file can be reused and its
// "Used on" list names the document. Publishing and taking down are audited (§15).
//
// Who: viewers may look (website.view); adding and changing need website.edit;
// publishing needs website.publish, and while "Require approval before publishing" is
// on only an admin publishes or changes a published document (services/media.js
// liveChangesNeedAdmin says why); taking one down never waits.
//
// Every screen is a plain form, uploads included (multipart, with the CSRF token in
// the action address because multer reads the body after the check, see
// middleware/csrf.js). A PDF is never resized, so nothing here needs script.
//
// The address sits under /admin/website so the sidebar marks Website as the current
// area. This file sorts before website.js, so these routes answer first; areas.js
// still answers /admin/website/* with its placeholder until website.js exists.

import { Router } from 'express';
import { ZodError } from 'zod';
import { requireCan } from '../../middleware/auth.js';
import { HttpError } from '../../middleware/errors.js';
import { can } from '../../middleware/roles.js';
import { getSetting } from '../../services/settings.js';
import {
  DOCUMENT_CATEGORIES,
  DOCUMENT_CATEGORY_LABELS,
  DOCUMENT_LIVE_MESSAGE,
  LIMITS,
  createDocument,
  deleteDocument,
  getDocument,
  listDocumentFiles,
  listDocuments,
  liveChangesNeedAdmin,
  publishDocument,
  unpublishDocument,
  updateDocument,
} from '../../services/media.js';
import { uploadParts } from '../api/admin/media.js';
import { fileSize } from './media.js';

const router = Router();
const canView = requireCan('website.view');
const canEdit = requireCan('website.edit');
const canPublish = requireCan('website.publish');

const BASE = '/admin/website/documents';
const TIP = 'Reports and policies for the Accountability page. Add a PDF, then publish it.';

function render(res, view, locals) {
  return res.renderPage(`admin/documents/${view}`, { tip: TIP, ...locals }, { layout: 'admin' });
}

function flash(req, type, message) {
  req.session.flash = { type, message };
}

/** A refused upload (too large, unreadable) goes back to its form with the reason. */
function backTo(where) {
  return (req, res, err) => {
    flash(req, 'error', err.message);
    res.redirect(303, where(req));
  };
}

function formErrors(err) {
  if (err instanceof ZodError) {
    const out = {};
    for (const issue of err.issues) out[issue.path[0] ?? '_form'] ??= issue.message;
    return out;
  }
  if (err instanceof HttpError && err.status < 500 && err.status !== 404) return { [err.details?.field ?? '_form']: err.message };
  return null;
}

async function formatter() {
  const timeZone = await getSetting('staff_time_zone');
  const dateFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone });
  return (d) => (d ? dateFmt.format(d) : '');
}

/** Can this person publish documents right now? (§4 ¹: the approval setting.) */
async function publishState(user) {
  if (!can(user, 'website.publish')) return { canPublish: false, approvalBlocks: false };
  const approvalBlocks = await liveChangesNeedAdmin(user);
  return { canPublish: !approvalBlocks, approvalBlocks };
}

function docView(d, date) {
  return { ...d, sizeText: fileSize(d.byteSize), publishedText: date(d.publishedAt) };
}

/** The form's fields from a multipart body; the file itself travels separately. */
function formInput(body = {}) {
  return { title: body.title, category: body.category, periodLabel: body.periodLabel, mediaId: body.mediaId };
}

async function formLocals(req, extra) {
  const [files, publish] = await Promise.all([listDocumentFiles(), publishState(req.user)]);
  return {
    categories: DOCUMENT_CATEGORIES.map((key) => ({ key, label: DOCUMENT_CATEGORY_LABELS[key] })),
    files: files.map((f) => ({ ...f, sizeText: fileSize(f.byteSize) })),
    pdfMb: LIMITS.pdf / (1024 * 1024),
    canEdit: can(req.user, 'website.edit'),
    liveMessage: DOCUMENT_LIVE_MESSAGE,
    errors: {},
    ...publish,
    ...extra,
  };
}

// ---------------------------------------------------------------------------------
// The list

router.get('/website/documents', canView, async (req, res) => {
  const [docs, date, publish] = await Promise.all([listDocuments(), formatter(), publishState(req.user)]);
  return render(res, 'index', {
    title: 'Documents',
    documents: docs.map((d) => docView(d, date)),
    canEdit: can(req.user, 'website.edit'),
    ...publish,
  });
});

// ---------------------------------------------------------------------------------
// Add

router.get('/website/documents/new', canEdit, async (req, res) =>
  render(res, 'form', await formLocals(req, { title: 'Add a document', document: null, values: { category: 'annual_report' } })),
);

router.post('/website/documents', canEdit, uploadParts(1, { onError: backTo(() => `${BASE}/new`) }), async (req, res) => {
  const body = req.body ?? {};
  try {
    const doc = await createDocument(formInput(body), { file: req.files?.file?.[0]?.buffer ?? null, req });
    if (body.publish === '1') {
      // A refusal here (the approval setting) leaves the document saved but not
      // published, so the flash says both halves.
      try {
        await publishDocument(doc.id, { req });
        flash(req, 'success', `“${doc.title}” is now on the Accountability page.`);
      } catch (err) {
        if (!(err instanceof HttpError) || err.status >= 500) throw err;
        flash(req, 'error', `“${doc.title}” was saved but not published. ${err.message}`);
      }
    } else {
      flash(req, 'success', `“${doc.title}” was saved. It is not on the website until you publish it.`);
    }
    return res.redirect(303, BASE);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    res.status(422);
    return render(res, 'form', await formLocals(req, { title: 'Add a document', document: null, values: formInput(body), errors }));
  }
});

// ---------------------------------------------------------------------------------
// One document

router.get('/website/documents/:id', canView, async (req, res) => {
  const [doc, date] = await Promise.all([getDocument(req.params.id), formatter()]);
  const d = docView(doc, date);
  return render(res, 'form', await formLocals(req, { title: d.title, document: d, values: { title: d.title, category: d.category, periodLabel: d.periodLabel ?? '' } }));
});

router.post('/website/documents/:id', canEdit, uploadParts(1, { onError: backTo((req) => `${BASE}/${encodeURIComponent(req.params.id)}`) }), async (req, res) => {
  const body = req.body ?? {};
  try {
    const doc = await updateDocument(req.params.id, formInput(body), { file: req.files?.file?.[0]?.buffer ?? null, req });
    flash(req, 'success', doc.isPublished ? 'Saved. The Accountability page shows the change now.' : 'Saved.');
    return res.redirect(303, `${BASE}/${doc.id}`);
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    const [doc, date] = await Promise.all([getDocument(req.params.id), formatter()]);
    // A refusal keeps its own status (403 approval_required) so it isn't read as bad input.
    res.status(err instanceof HttpError ? err.status : 422);
    return render(res, 'form', await formLocals(req, { title: doc.title, document: docView(doc, date), values: formInput(body), errors }));
  }
});

router.post('/website/documents/:id/publish', canPublish, async (req, res) => {
  try {
    const { changed, document } = await publishDocument(req.params.id, { req });
    flash(req, 'success', changed ? `“${document.title}” is now on the Accountability page.` : `“${document.title}” was already on the Accountability page.`);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500 || err.status === 404) throw err;
    flash(req, 'error', err.message);
  }
  return res.redirect(303, BASE);
});

router.post('/website/documents/:id/unpublish', canPublish, async (req, res) => {
  const { changed, document } = await unpublishDocument(req.params.id, { req });
  flash(req, 'success', changed ? `“${document.title}” was taken off the Accountability page. Its file can no longer be downloaded there.` : `“${document.title}” was not on the website.`);
  return res.redirect(303, BASE);
});

// Remove: its own confirmation page, so it works without script (§9.1 "every
// destructive action asks for confirmation").

router.get('/website/documents/:id/delete', canEdit, async (req, res) => {
  const [doc, date] = await Promise.all([getDocument(req.params.id), formatter()]);
  return render(res, 'delete', { title: 'Remove this document?', document: docView(doc, date) });
});

router.post('/website/documents/:id/delete', canEdit, async (req, res) => {
  const doc = await getDocument(req.params.id);
  await deleteDocument(doc.id, { req });
  flash(req, 'success', `“${doc.title}” was removed${doc.isPublished ? ' and taken off the Accountability page' : ''}. Its PDF is still in Photos & files.`);
  return res.redirect(303, BASE);
});

export default router;
