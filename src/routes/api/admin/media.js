// /api/admin/media (§11.3): the media library's JSON API, used by the picker dialog
// every editing screen embeds (public/js/admin/media-picker.js), the website editor's
// image blocks and Website → Brand's logo upload (Photos & files itself is gone, brief
// §2.13).
//
//   GET    /media?filter=all|website|field|documents|picker&q=&page=   list (website.view)
//   GET    /media/:id                                                   one item, with
//          its consent records (consent.manage only) and "Used on"     (website.view)
//   POST   /media             multipart: file, thumb?, altText?, caption?, credit?,
//                             peopleInPhoto?  → 201 {item, duplicate}  (website.edit)
//   PATCH  /media/:id         JSON {altText, caption, credit, focalX, focalY,
//                             peopleInPhoto, consentIds, expectedUpdatedAt}
//                                                                      (website.edit;
//                             consentIds needs consent.manage, see services/media.js)
//   POST   /media/:id/replace multipart: file, thumb?  → {item, changed} (website.edit)
//   DELETE /media/:id         soft delete; 409 media_in_use while used  (website.edit)
//
// Already behind an admin-site role (routes/api/admin.js) and the CSRF check: fetch
// and XHR calls send X-CSRF-Token (multipart included), so no token goes in a URL here.
// Images arrive already resized by the browser (public/js/admin/resize.js, §8.4);
// services/media.js re-checks every byte anyway, since a request needn't come from
// that page.
//
// This file is thin on purpose: each handler parses the id, hands the request to one
// services/media.js function and returns its JSON. Every rule (types, sizes, consent,
// review status, board files, "in use") and every audit row lives in the service, so
// Data → Tables (services/data.js) and scripts get the same behaviour. Errors are
// HttpErrors thrown there, turned into {error: {code, message, details}} JSON by
// middleware/errors.js. Express 5 forwards a rejected async handler to that middleware,
// which is why no handler here has a try/catch.

import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { requireCan } from '../../../middleware/auth.js';
import { HttpError } from '../../../middleware/errors.js';
import { can } from '../../../middleware/roles.js';
import {
  LIMITS,
  deleteLibraryItem,
  getLibraryItem,
  listLibrary,
  replaceLibraryFile,
  updateLibraryItem,
  uploadLibraryFile,
} from '../../../services/media.js';

const router = Router();
const canView = requireCan('website.view');
const canEdit = requireCan('website.edit');

// One size limit for every part: the largest file the library takes (a 10 MB PDF,
// §15). The per-type limits (3 MB images, 400 KB thumbnails) are checked on the bytes
// in services/media.js, where the type is known from the magic number rather than from
// what the client claims. The file count is capped too, because multer holds every
// part in memory before the route runs.
// memoryStorage: the bytes go to the database, never to the instance's disk, so there
// are no temporary files to clean up or leak. Every limit is counted in parts: `files`
// allows the thumbnail too, `fields`/`fieldSize` cap the text boxes (a description is at
// most 500 characters, far under 4 KB), and `parts` caps the whole form.
function parts(maxFiles) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: LIMITS.pdf, files: maxFiles + 1, fields: 10, fieldSize: 4 * 1024, parts: maxFiles + 11 },
  }).fields([
    { name: 'file', maxCount: maxFiles },
    { name: 'thumb', maxCount: 1 },
  ]);
}

/**
 * multer with plain-language errors: its own ("File too large", "Unexpected field")
 * would reach staff as the generic 413/400 text, which doesn't say what the limits are.
 * Shared with Reports & documents: the no-script form in src/routes/admin/website-documents.js
 * and the JSON API in src/routes/api/admin/documents.js (the routes/admin/media.js and
 * documents.js this once named are gone). `onError` lets a form answer a refused upload
 * with a flash on its own page instead of the error page; no caller passes it today:
 * website-documents.js wraps the middleware itself and keeps the refusal on the request
 * (req.uploadError) to show beside the form, and the JSON API lets middleware/errors.js
 * answer it.
 * @param {number} [maxFiles=1] how many `file` parts one request may carry
 * @param {{ onError?: (req: import('express').Request, res: import('express').Response, err: HttpError) => void }} [opts]
 * @returns {import('express').RequestHandler}
 */
export function uploadParts(maxFiles = 1, { onError } = {}) {
  const parse = parts(maxFiles);
  const refuse = (req, res, next, err) => (onError ? onError(req, res, err) : next(err));
  return (req, res, next) =>
    parse(req, res, (err) => {
      if (err?.name !== 'MulterError') return next(err);
      if (err.code === 'LIMIT_FILE_SIZE') {
        return refuse(req, res, next, new HttpError(413, 'too_large', 'The file is too large. Images can be up to 3 MB and PDFs up to 10 MB.'));
      }
      if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
        return refuse(req, res, next, new HttpError(400, 'bad_upload', maxFiles === 1 ? 'Send one file at a time.' : `Choose at most ${maxFiles} files at a time.`));
      }
      return refuse(req, res, next, new HttpError(400, 'bad_upload', 'The upload could not be read. Choose the file again and retry.'));
    });
}

const oneFile = uploadParts(1);

const idParam = z.guid();
/** The :id parameter as a media id, or 404 (the same wording as the service's). */
function parseId(value) {
  const r = idParam.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', 'We could not find that file. It may have been deleted.');
  return r.data;
}

/** The parts of an API upload: one file and, for images, its thumbnail. */
function filesOf(req) {
  return { data: req.files?.file?.[0]?.buffer ?? null, thumb: req.files?.thumb?.[0]?.buffer ?? null };
}

/** One page of the library (services/media.js listLibrary): website.view. Read only. */
router.get('/media', canView, async (req, res) => {
  res.json(await listLibrary(req.query));
});

/**
 * One file's detail panel: website.view. Consent records' names only with
 * consent.manage; a field photo waiting for review is 404 without entries.view.
 */
router.get('/media/:id', canView, async (req, res) => {
  res.json({ item: await getLibraryItem(parseId(req.params.id), { consentDetails: can(req.user, 'consent.manage'), user: req.user }) });
});

/**
 * Upload to the library: website.edit. The capability is checked before multer reads
 * the body, so someone without it never gets 10 MB buffered. 201 for a new file, 200
 * with duplicate: true when the same bytes were already there.
 */
router.post('/media', canEdit, oneFile, async (req, res) => {
  const { data, thumb } = filesOf(req);
  const { item, duplicate } = await uploadLibraryFile({ data, thumb, fields: req.body }, { req });
  res.status(duplicate ? 200 : 201).json({ item, duplicate });
});

/** Change a file's text, framing, people and consent links: website.edit (and more, per field). */
router.patch('/media/:id', canEdit, async (req, res) => {
  res.json({ item: await updateLibraryItem(parseId(req.params.id), req.body, { req }) });
});

/** Swap a file's bytes under the same id (website images without consents, and PDFs): website.edit. */
router.post('/media/:id/replace', canEdit, oneFile, async (req, res) => {
  const id = parseId(req.params.id);
  const { data, thumb } = filesOf(req);
  res.json(await replaceLibraryFile(id, { data, thumb }, { req }));
});

/** Soft delete: website.edit (field photos also entries.review); 409 media_in_use with the places that use it. */
router.delete('/media/:id', canEdit, async (req, res) => {
  await deleteLibraryItem(parseId(req.params.id), { req });
  res.json({ deleted: true });
});

export default router;
