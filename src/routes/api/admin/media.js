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
//   PATCH  /media/:id         JSON {altText, caption, credit, peopleInPhoto,
//                             consentIds, expectedUpdatedAt}           (website.edit)
//   POST   /media/:id/replace multipart: file, thumb?  → {item, changed} (website.edit)
//   DELETE /media/:id         soft delete; 409 media_in_use while used  (website.edit)
//
// Already behind an admin-site role (routes/api/admin.js) and the CSRF check: fetch
// and XHR calls send X-CSRF-Token (multipart included), so no token goes in a URL here.
// Images arrive already resized by the browser (public/js/admin/resize.js, §8.4);
// services/media.js re-checks every byte anyway, since a request needn't come from
// that page.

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
 * Shared with the no-script forms in src/routes/admin/{media,documents}.js, which pass
 * `onError` to answer a refused upload with a flash on the form's page instead of the
 * error page.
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
function parseId(value) {
  const r = idParam.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', 'We could not find that file. It may have been deleted.');
  return r.data;
}

/** The parts of an API upload: one file and, for images, its thumbnail. */
function filesOf(req) {
  return { data: req.files?.file?.[0]?.buffer ?? null, thumb: req.files?.thumb?.[0]?.buffer ?? null };
}

router.get('/media', canView, async (req, res) => {
  res.json(await listLibrary(req.query));
});

router.get('/media/:id', canView, async (req, res) => {
  res.json({ item: await getLibraryItem(parseId(req.params.id), { consentDetails: can(req.user, 'consent.manage'), user: req.user }) });
});

router.post('/media', canEdit, oneFile, async (req, res) => {
  const { data, thumb } = filesOf(req);
  const { item, duplicate } = await uploadLibraryFile({ data, thumb, fields: req.body }, { req });
  res.status(duplicate ? 200 : 201).json({ item, duplicate });
});

router.patch('/media/:id', canEdit, async (req, res) => {
  res.json({ item: await updateLibraryItem(parseId(req.params.id), req.body, { req }) });
});

router.post('/media/:id/replace', canEdit, oneFile, async (req, res) => {
  const id = parseId(req.params.id);
  const { data, thumb } = filesOf(req);
  res.json(await replaceLibraryFile(id, { data, thumb }, { req }));
});

router.delete('/media/:id', canEdit, async (req, res) => {
  await deleteLibraryItem(parseId(req.params.id), { req });
  res.json({ deleted: true });
});

export default router;
