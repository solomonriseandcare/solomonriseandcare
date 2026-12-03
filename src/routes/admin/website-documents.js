// Admin → Website → Reports & documents (final polish R-DOCS, Julian's item 34: "a spot
// in the admin board where they can upload reports and documents that can then be
// accessed on the reports and documents section of the public facing site"). The
// second tab of the Website area (src/admin/nav/website.js). The rules (PDF checks,
// sections, years, the live-change rule, audit rows) live in src/services/media.js and
// src/services/pdf-safety.js; this file only draws the screens and answers the forms.
//
// Works without JavaScript: server-rendered forms, multipart with the CSRF token in the
// action address (src/middleware/csrf.js), 303 back to the row (#doc-<id>) with a flash.
// A refused upload (too big, not a PDF, a PDF that is not safe to publish) re-draws the
// form with its errors; the browser can't be handed the file back, so the error says to
// choose the PDF again. public/js/admin/website-documents.js only keeps focus on the
// moved row's button after Move up / Move down.
//
// Who: website.view sees the list and the forms (View only: read-only, nothing to
// send); website.edit adds, changes,
// moves and deletes; website.publish puts a document on the website or takes it off,
// and is needed for any change visitors would see at once: saving a published one, or
// moving within a group that holds a published one (liveChangesNeedAdmin, 403
// approval_required, shown as a flash). Deleting never needs it: taking something
// down never waits.
//
//   GET  /admin/website/documents              the list
//   GET  /admin/website/documents/new          the form (?from_report=<id>: filled in
//                                              from a sent quarterly report)
//   POST /admin/website/documents              add (multipart)
//   GET  /admin/website/documents/:id/edit     the form for one document
//   POST /admin/website/documents/:id          save (multipart)
//   POST /admin/website/documents/:id/publish | /unpublish | /move | /delete
//   GET  /admin/website/documents/:id          303 to the list at that row (old links)
//
// Flow of an upload: the form posts multipart -> `upload` (multer through uploadParts,
// one file in memory, size-capped) -> createDocument/updateDocument in
// services/media.js, which validates the words (zod), checks the PDF (pdf-safety.js:
// not encrypted, nothing that runs, launches, carries files or submits forms; an
// untagged PDF is saved with a note), stores the bytes (media, media_blobs) and the
// public_documents row, and writes an audit row -> clearCache() drops this instance's
// cached CMS content (other instances catch up within its 30 s lifetime) -> 303 back
// to the row with a flash. Nothing goes on the website until Publish.
//
// Tables (through services/media.js): public_documents, media, media_blobs, audit_log;
// quarterly_reports is read for the optional "from a sent report" starting values.
// DECISIONS §138 records the feature's decisions.

import { Router } from 'express';
import { ZodError } from 'zod';
import db from '../../db.js';
import { requireCan } from '../../middleware/auth.js';
import { can } from '../../middleware/roles.js';
import { HttpError } from '../../middleware/errors.js';
import { clearCache } from '../../services/cms.js';
import { toStaffDay } from '../../services/due-state.js';
import { UNTAGGED_NOTE } from '../../services/pdf-safety.js';
import {
  DOCUMENT_YEAR_MIN,
  LIMITS,
  createDocument,
  deleteDocument,
  documentYearMax,
  getDocument,
  listDocumentFiles,
  listDocuments,
  moveDocument,
  publishDocument,
  unpublishDocument,
  updateDocument,
} from '../../services/media.js';
import { DOCUMENT_SECTIONS } from '../../content/pages/reports.js';
import { uploadParts } from '../api/admin/media.js';

const router = Router();
const canView = requireCan('website.view');
const canEdit = requireCan('website.edit');
const canPublish = requireCan('website.publish');

const HOME = '/admin/website/documents';
const rowHref = (id, focus) => `${HOME}${focus ? `?focus=${focus}` : ''}#doc-${id}`;
const ID_RE = /^\d{1,15}$/;
// The Admin guide's "Reports & documents" heading (docs/ADMIN_GUIDE.md, under Website).
const GUIDE = 'reports-documents';

// A one-time message shown on the next page (renderPage takes it out of the session).
const flash = (req, type, message) => {
  req.session.flash = { type, message };
};
// Form values arrive as a string, an array (a field sent twice) or nothing. These keep
// only the first string, so a doubled field can't turn into an array the service
// doesn't expect.
const firstOf = (v) => (Array.isArray(v) ? v[0] : v);
const str = (v) => (typeof firstOf(v) === 'string' ? firstOf(v) : undefined);

/** The form's fields, as the service takes them. */
function fieldsOf(req) {
  const b = req.body ?? {};
  return {
    title: str(b.title),
    category: str(b.category),
    periodYear: str(b.periodYear),
    periodLabel: str(b.periodLabel),
    documentDate: str(b.documentDate),
    description: str(b.description),
    mediaId: str(b.mediaId),
  };
}
// The uploaded PDF's bytes (multer keeps them in memory), or null when none was chosen.
const fileOf = (req) => req.files?.file?.[0]?.buffer ?? null;

// One PDF per form. A refused upload (413, an unreadable body) is kept on the request
// and answered by the route with the form and its error, not the error page.
const parseUpload = uploadParts(1);
function upload(req, res, next) {
  parseUpload(req, res, (err) => {
    if (err instanceof HttpError && err.status < 500) {
      req.uploadError = err;
      return next();
    }
    return next(err);
  });
}

// The form's own boxes: a message for any other path goes to the top of the form.
const FIELD_NAMES = new Set(['file', 'mediaId', 'title', 'category', 'periodYear', 'periodLabel', 'documentDate', 'description']);

/** A refusal as field errors ({field: message}), or null when it is not the form's to show. */
function formErrors(err) {
  if (err instanceof ZodError) {
    const out = {};
    for (const issue of err.issues) {
      const key = FIELD_NAMES.has(String(issue.path[0])) ? String(issue.path[0]) : '_form';
      out[key] ??= issue.message;
    }
    return out;
  }
  if (err instanceof HttpError && err.status < 500 && err.status !== 404) {
    const field = err.details?.field;
    return { [FIELD_NAMES.has(field) ? field : '_form']: err.message };
  }
  return null;
}
// The status a refused form answers with: the service's own (409, 413, 422), or 422
// for a validation error.
const statusOf = (err) => (err instanceof HttpError ? err.status : 422);

// ---------------------------------------------------------------------------------
// The list

// GET the list (website.view): every document, published or not, grouped by the
// public page's sections and, for yearly sections, by year, in the public order, so
// Move up and Move down here match the order visitors see. ?focus= is passed to the
// view only when it is one of the four known actions (website-documents.js reads it).
router.get('/website/documents', canView, async (req, res) => {
  const documents = await listDocuments();
  // listDocuments returns the public order already (section, year newest first, then
  // the group's order), so grouping is one pass: a new year group starts whenever the
  // year changes. Sections with no documents are left out.
  const sections = DOCUMENT_SECTIONS.map((s) => {
    const docs = documents.filter((d) => d.category === s.category);
    const years = [];
    if (s.yearly) {
      for (const d of docs) {
        const last = years.at(-1);
        if (last && last.year === d.year) last.documents.push(d);
        else years.push({ year: d.year, documents: [d] });
      }
    }
    return { ...s, documents: docs, years };
  }).filter((s) => s.documents.length);
  return res.renderPage(
    'admin/website/documents/index',
    {
      title: 'Reports & documents',
      guideAnchor: GUIDE,
      sections,
      total: documents.length,
      published: documents.filter((d) => d.isPublished).length,
      canEdit: can(req.user, 'website.edit'),
      canPublish: can(req.user, 'website.publish'),
      focus: ['up', 'down', 'publish', 'unpublish'].includes(str(req.query.focus)) ? str(req.query.focus) : null,
      pdfMb: Math.round(LIMITS.pdf / (1024 * 1024)),
    },
    { layout: 'admin' },
  );
});

// ---------------------------------------------------------------------------------
// The form

/**
 * A sent quarterly report as the form's starting values (R-DOCS, optional): read only
 * when its status is `sent` and the person may manage news (news.manage); anything else
 * is ignored, with no error and nothing said about the report.
 */
async function fromReport(req) {
  const raw = str(req.query.from_report);
  if (!raw || !ID_RE.test(raw) || !can(req.user, 'news.manage')) return null;
  const r = await db('quarterly_reports').where({ id: Number(raw), status: 'sent' }).first('title', 'preview', 'period_start', 'period_end', 'finished_at');
  if (!r) return null;
  // period_start and period_end are calendar days ('YYYY-MM-DD', src/db.js), so they
  // are split as text and never pass through a time zone.
  const [sy, sm] = r.period_start.split('-').map(Number);
  const [ey, em] = r.period_end.split('-').map(Number);
  const MONTH = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' });
  const monthName = (y, m) => MONTH.format(new Date(Date.UTC(y, m - 1, 1)));
  // A calendar quarter (Jan-Mar, Apr-Jun, Jul-Sep, Oct-Dec of one year) is named "Q2
  // 2026"; any other span is spelled out, "March 2026 to May 2026".
  const quarter = sy === ey && em - sm === 2 && sm % 3 === 1 ? `Q${(sm + 2) / 3} ${ey}` : null;
  return {
    title: r.title,
    category: 'donor_report',
    periodYear: String(ey),
    periodLabel: quarter ?? `${monthName(sy, sm)} ${sy} to ${monthName(ey, em)} ${ey}`,
    // The day the report was finished, in the staff time zone (Honiara), not UTC.
    documentDate: r.finished_at ? toStaffDay(new Date(r.finished_at)) : '',
    description: r.preview ? r.preview.replace(/\s+/g, ' ').trim().slice(0, 300) : '',
  };
}

/**
 * Draw the add or change form (views/admin/website/documents/form.ejs).
 * `files` lists the PDFs already in the library, so a document can reuse one instead of
 * uploading it again. People without website.edit see the same form read-only.
 * @param {{doc?: object|null, values?: object, errors?: Record<string, string>,
 *   status?: number, fileSent?: boolean}} [opts] fileSent: a file came with the refused
 *   post, so the file box says to choose it again
 */
async function renderForm(req, res, { doc = null, values = {}, errors = {}, status = 200, fileSent = false } = {}) {
  const files = await listDocumentFiles();
  const hasErrors = Object.keys(errors).length > 0;
  // A browser never gets a chosen file back: when the form returns with errors after a
  // file was sent, say so on the file box (unless the file itself is what is wrong).
  if (hasErrors && fileSent && !errors.file) errors = { ...errors, file: 'Choose the PDF again: a file can’t be kept when the form comes back with something to fix.' };
  else if (errors.file && fileSent && !/choose the PDF again/i.test(errors.file)) errors = { ...errors, file: `${errors.file} Choose the PDF again.` };
  return res.status(status).renderPage(
    'admin/website/documents/form',
    {
      title: doc ? `Change “${doc.title}”` : 'Add a document',
      guideAnchor: GUIDE,
      doc,
      values,
      errors,
      sections: DOCUMENT_SECTIONS,
      files,
      pdfMb: Math.round(LIMITS.pdf / (1024 * 1024)),
      yearMin: DOCUMENT_YEAR_MIN,
      yearMax: documentYearMax(),
      action: doc ? `${HOME}/${doc.id}` : HOME,
      canPublish: can(req.user, 'website.publish'),
      // R-DOCS Accept 4: View only gets 200 on every GET; the form is drawn read-only.
      readOnly: !can(req.user, 'website.edit'),
    },
    { layout: 'admin' },
  );
}

// GET the empty form (website.view), optionally filled from a sent quarterly report.
router.get('/website/documents/new', canView, async (req, res) => {
  const values = (await fromReport(req)) ?? {};
  return renderForm(req, res, { values });
});

// POST a new document (website.edit). The file or a library PDF (mediaId) is required.
// Success: 303 to the new row, still off the website. Refused: the form again with
// the messages and the status the service gave (413 too big, 422 otherwise).
router.post('/website/documents', canEdit, upload, async (req, res) => {
  const values = fieldsOf(req);
  const file = fileOf(req);
  if (req.uploadError) return renderForm(req, res, { values, errors: { file: req.uploadError.message }, status: req.uploadError.status, fileSent: true });
  try {
    // requireYear: a yearly section (annual reports, financials) must have its year.
    const doc = await createDocument(values, { file, req, requireYear: true });
    clearCache();
    flash(req, 'success', `“${doc.title}” added. It is not on the website until someone puts it there.${doc.untaggedPdf ? ` ${UNTAGGED_NOTE}` : ''}`);
    return res.redirect(303, rowHref(doc.id));
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    // The service checks the file after the words; say both at once.
    if (!file && !values.mediaId && !errors.file) errors.file = 'Choose a PDF to upload, or pick one of the PDFs already uploaded.';
    return renderForm(req, res, { values, errors, status: statusOf(err), fileSent: Boolean(file) });
  }
});

// The :id from the address as a number, or a 404. Checked before any query, and before
// any redirect builds a Location from it.
function docId(req) {
  if (!ID_RE.test(req.params.id)) throw new HttpError(404, 'not_found', 'We could not find that document. It may have been removed.');
  return Number(req.params.id);
}

// GET the form for one document (website.view; read-only without website.edit).
router.get('/website/documents/:id/edit', canView, async (req, res) => {
  const doc = await getDocument(docId(req));
  const values = {
    title: doc.title,
    category: doc.category,
    // An older row of a yearly section may have no year of its own: offer the year the
    // public page lists it under (its date's, else the year it was published), so
    // saving it doesn't stop at a box the admin never filled (review 2026-12-02).
    periodYear: doc.periodYear != null ? String(doc.periodYear) : doc.isYearly && doc.year != null ? String(doc.year) : '',
    periodLabel: doc.periodLabel ?? '',
    documentDate: doc.documentDate ?? '',
    description: doc.description ?? '',
  };
  return renderForm(req, res, { doc, values });
});

// POST changes to one document (website.edit). A new file replaces the PDF; no file
// keeps the old one. If the document is on the website, the service also asks for
// website.publish (liveChangesNeedAdmin): a change visitors would see at once needs
// someone who may publish.
router.post('/website/documents/:id', canEdit, upload, async (req, res) => {
  const doc = await getDocument(docId(req));
  const values = fieldsOf(req);
  const file = fileOf(req);
  if (req.uploadError) return renderForm(req, res, { doc, values, errors: { file: req.uploadError.message }, status: req.uploadError.status, fileSent: true });
  try {
    // Every box of the form is sent, so an emptied one clears its field.
    const saved = await updateDocument(doc.id, { ...values, periodLabel: values.periodLabel ?? '', periodYear: values.periodYear ?? '', documentDate: values.documentDate ?? '', description: values.description ?? '' }, { file, req, requireYear: true });
    clearCache();
    flash(req, 'success', `Saved “${saved.title}”.${saved.untaggedPdf ? ` ${UNTAGGED_NOTE}` : ''}`);
    return res.redirect(303, rowHref(saved.id));
  } catch (err) {
    const errors = formErrors(err);
    if (!errors) throw err;
    return renderForm(req, res, { doc, values, errors, status: statusOf(err), fileSent: Boolean(file) });
  }
});

// ---------------------------------------------------------------------------------
// Row actions: each answers with a flash and 303 back to the row.

/**
 * Run one row action. Success clears the CMS cache (the public pages list documents);
 * a refusal the person can act on (an HttpError under 500 other than 404, such as 403
 * approval_required or 422) becomes an error flash. A 404 or a server error goes to
 * the error page. The caller then redirects back to the row either way.
 * @param {(id: number) => Promise<void>} run sets its own success flash
 */
async function rowAction(req, res, run) {
  const id = docId(req);
  try {
    await run(id);
    clearCache();
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500 || err.status === 404) throw err;
    flash(req, 'error', err.message);
  }
}

// Put on the website / take off (website.publish). The PDF is checked again at publish
// (pdf-safety.js on the stored bytes). Afterwards focus goes to the opposite button,
// which is the one now on the row. From the moment the commit lands, /media/<id>
// serves or refuses the PDF accordingly.
router.post('/website/documents/:id/publish', canPublish, async (req, res) => {
  await rowAction(req, res, async (id) => {
    const out = await publishDocument(id, { req });
    flash(req, 'success', out.changed ? `“${out.document.title}” is on the website now.` : `“${out.document.title}” was already on the website.`);
  });
  return res.redirect(303, rowHref(req.params.id, 'unpublish'));
});

router.post('/website/documents/:id/unpublish', canPublish, async (req, res) => {
  await rowAction(req, res, async (id) => {
    const out = await unpublishDocument(id, { req });
    flash(req, 'success', out.changed ? `“${out.document.title}” is off the website. Its PDF can no longer be downloaded there.` : `“${out.document.title}” was already off the website.`);
  });
  return res.redirect(303, rowHref(req.params.id, 'publish'));
});

// Move up or down within its group (website.edit; when any document in the group is
// published it also needs website.publish, since visitors see the new order at once).
// The service refuses any
// direction but 'up' or 'down' (422, shown as a flash); only a valid one is put in
// ?focus=.
router.post('/website/documents/:id/move', canEdit, async (req, res) => {
  const direction = str(req.body?.direction);
  await rowAction(req, res, async (id) => {
    const out = await moveDocument(id, direction, { req });
    flash(req, 'success', out.moved ? `Moved “${out.document.title}” ${direction}.` : `“${out.document.title}” is already ${direction === 'up' ? 'first' : 'last'} in its group.`);
  });
  return res.redirect(303, rowHref(req.params.id, direction === 'up' || direction === 'down' ? direction : null));
});

// Delete the row (website.edit). Taking something down never waits, so even a
// published document needs no website.publish here (services/media.js). The row is
// removed for good (no Recently deleted for documents) and audited; its PDF stays in the
// media library, so the document can be added again from there. The "Are you sure?"
// is the shell's data-confirm dialog.
router.post('/website/documents/:id/delete', canEdit, async (req, res) => {
  const id = docId(req);
  const doc = await getDocument(id);
  try {
    await deleteDocument(id, { req });
    clearCache();
    flash(req, 'success', `Deleted “${doc.title}”. Its PDF stays in the library.`);
    return res.redirect(303, HOME);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500 || err.status === 404) throw err;
    flash(req, 'error', err.message);
    return res.redirect(303, rowHref(id));
  }
});

// An old link to one document lands on its row in the list. A non-numeric :id falls
// through (next) to the admin 404, so the redirect only ever carries digits.
router.get('/website/documents/:id', canView, (req, res, next) => {
  if (!ID_RE.test(req.params.id)) return next();
  return res.redirect(303, rowHref(req.params.id));
});

export default router;
