// Getting a file ready for the media library, in the browser (§8.4): images are
// shrunk to at most 1600 px on the long edge, re-encoded as WebP (or JPEG where the
// browser can't write WebP) at quality 0.8, and given a 400 px thumbnail; then the
// file is sent to /api/admin/media with upload progress.
//
// Why the browser and not the server: the server has no image library (§3 lists
// none), and an owner's camera original is 5 to 15 MB that would otherwise cross a
// slow connection only to be thrown away. Re-encoding through a canvas also drops
// every EXIF, XMP and IPTC block, so a photo's GPS location never leaves the
// computer; the server still refuses any file that kept one (services/media.js).
//
// Shared by the picker dialog (media-picker.js) and the website editor's picture blocks
// (editor.js). Website → Brand's logo upload (settings.js) used it too; that screen was
// removed (LC-3), and the logo is now an ordinary picture block in Header & footer.
// XMLHttpRequest rather than fetch, because fetch reports no upload progress.
//
// The server side is POST /api/admin/media (or /api/admin/media/:id/replace), both
// website.edit (routes/api/admin/media.js). services/media.js checks the real bytes
// (type, size, that the thumbnail matches, no GPS left in any metadata block), stores
// the file and writes a media row (kind site_image, or document for a PDF) with a
// media.upload audit row. A file whose bytes (SHA-256) are already in the library as
// the same kind comes back as that item with duplicate: true. Nothing is cached here.

import { csrfToken, plainMessage } from './shell.js';

export const FULL_PX = 1600;
export const THUMB_PX = 400;
export const QUALITY = 0.8;
/** Refuse before decoding: a huge file can exhaust the tab's memory while decoding. */
export const MAX_INPUT_BYTES = 40 * 1024 * 1024;

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

// An error from preparing a file in the browser (before anything is sent); `code`
// says which kind, `message` is ready to show.
export class PrepareError extends Error {
  /** @param {'too_big'|'not_supported'|'decode_failed'|'svg'} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = 'PrepareError';
    this.code = code;
  }
}

/**
 * Is this a file the library takes, judged by the browser's type (the server checks bytes)?
 * 'image', 'pdf', 'svg' (always refused: an SVG can carry script) or null. The name's
 * extension is a fallback for systems that give no type.
 */
export function kindOf(file) {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'pdf';
  if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) return 'svg';
  if (IMAGE_TYPES.has(file.type) || /\.(jpe?g|png|webp)$/i.test(file.name)) return 'image';
  return null;
}

// A detached canvas of the given size (never added to the page).
function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

// canvas.toBlob as a promise; resolves null when the browser cannot encode.
const toBlob = (c, type, quality) => new Promise((resolve) => c.toBlob(resolve, type, quality));

/**
 * WebP keeps transparency (logos, cut-out pictures) and is smaller than JPEG at the
 * same quality. Browsers that can't write WebP hand back a PNG instead of failing, so
 * the result's type is checked and JPEG used then: §8.4 allows either.
 */
async function encode(c, hasAlpha) {
  const webp = await toBlob(c, 'image/webp', QUALITY);
  if (webp?.type === 'image/webp') return webp;
  if (hasAlpha) {
    // JPEG has no transparency: paint the see-through parts white rather than black.
    const flat = canvas(c.width, c.height);
    const ctx = flat.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, flat.width, flat.height);
    ctx.drawImage(c, 0, 0);
    c = flat;
  }
  const jpeg = await toBlob(c, 'image/jpeg', QUALITY);
  if (!jpeg) throw new PrepareError('decode_failed', 'This image could not be read. Try saving it as a JPEG or PNG first.');
  return jpeg;
}

// The size that fits within `max` on the long edge, keeping the proportions; never
// enlarged (a small picture keeps its size), never below 1 px.
function scaled(width, height, max) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { w: Math.max(1, Math.round(width * scale)), h: Math.max(1, Math.round(height * scale)) };
}

/**
 * Shrink, clean and thumbnail one image.
 * @param {File} file
 * @returns {Promise<{file: Blob, thumb: Blob, width: number, height: number}>}
 */
export async function prepareImage(file) {
  if (file.size > MAX_INPUT_BYTES) throw new PrepareError('too_big', 'This image is too large to prepare in the browser (over 40 MB).');
  let bitmap;
  try {
    // from-image applies the camera's rotation before the EXIF that records it is lost.
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new PrepareError('decode_failed', 'This image could not be read. Try saving it as a JPEG or PNG first.');
  }
  try {
    // A JPEG has no transparency to keep; anything else might.
    const hasAlpha = file.type !== 'image/jpeg';
    const { w, h } = scaled(bitmap.width, bitmap.height, FULL_PX);
    const full = canvas(w, h);
    const ctx = full.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);
    // The thumbnail is drawn from the shrunk copy, so it is exactly the same picture
    // in the same proportions (the server compares them).
    const t = scaled(w, h, THUMB_PX);
    const small = canvas(t.w, t.h);
    const sctx = small.getContext('2d');
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(full, 0, 0, t.w, t.h);
    const [out, thumb] = await Promise.all([encode(full, hasAlpha), encode(small, hasAlpha)]);
    return { file: out, thumb, width: w, height: h };
  } finally {
    // Free the decoded pixels at once (a 12-megapixel photo is about 48 MB).
    bitmap.close();
  }
}

/**
 * Send prepared parts with progress. Resolves with the parsed JSON; rejects with an
 * Error whose message is plain words ready for the screen (the server's own sentence
 * for 4xx answers, as adminFetch does).
 * @param {string} url
 * @param {FormData} form
 * @param {(fraction: number) => void} [onProgress]
 */
export function send(url, form, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.responseType = 'json';
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.setRequestHeader('X-CSRF-Token', csrfToken());
    xhr.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    });
    xhr.addEventListener('load', () => {
      const body = xhr.response;
      if (xhr.status >= 200 && xhr.status < 300) return resolve(body);
      // As adminFetch: the server's own sentence for a 4xx, except for session
      // problems (signed out, CSRF, MFA), which get shell.js's standard words; a 5xx
      // never shows server text.
      const code = body?.error?.code;
      const own = xhr.status < 500 && !['unauthenticated', 'csrf_failed', 'mfa_required'].includes(code) ? body?.error?.message : null;
      return reject(Object.assign(new Error(own || plainMessage(code, xhr.status)), { status: xhr.status, code }));
    });
    xhr.addEventListener('error', () => reject(new Error(plainMessage('network'))));
    xhr.addEventListener('abort', () => reject(new Error('The upload was stopped.')));
    xhr.send(form);
  });
}

/**
 * Prepare one file and send it to the library (or, with `replaceId`, put it in place
 * of an existing file).
 * @param {File} file
 * @param {{ replaceId?: string, fields?: Record<string,string>, onStage?: (stage: 'preparing'|'sending') => void, onProgress?: (fraction: number) => void }} [opts]
 * @returns {Promise<{item: object, duplicate?: boolean, changed?: boolean}>}
 */
export async function uploadToLibrary(file, { replaceId, fields = {}, onStage, onProgress } = {}) {
  // A PDF is sent as it is (a document); only images are prepared. Callers that want
  // pictures only must check kindOf themselves (media-picker.js does).
  const kind = kindOf(file);
  if (kind === 'svg') throw new PrepareError('svg', 'SVG files can’t be uploaded, because they can carry code. Save the picture as PNG or JPEG and upload that instead.');
  if (!kind) throw new PrepareError('not_supported', 'Only JPEG, PNG and WebP images and PDF documents can be uploaded.');
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  if (kind === 'image') {
    onStage?.('preparing');
    const prepared = await prepareImage(file);
    // The file name keeps its base and gets the extension of what is really sent.
    const base = file.name.replace(/\.[^.]+$/, '') || 'image';
    const ext = prepared.file.type === 'image/webp' ? 'webp' : 'jpg';
    form.append('file', prepared.file, `${base}.${ext}`);
    form.append('thumb', prepared.thumb, `${base}-thumb.${ext}`);
  } else {
    form.append('file', file, file.name);
  }
  onStage?.('sending');
  const url = replaceId ? `/api/admin/media/${encodeURIComponent(replaceId)}/replace` : '/api/admin/media';
  return send(url, form, onProgress);
}
