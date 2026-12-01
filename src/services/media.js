// Media validation and storage (§3, §5.2, §15). Images and PDFs live in Postgres:
// `media` holds what lists and checks need, `media_blobs` the bytes. This file only
// ever INSERTs into media_blobs; reading bytes is the media-serving route's job
// alone (§5.2), so no list, check or duplicate test here can pull a megabyte per row.
//
// Every check works on the bytes, never on the file name or the Content-Type the
// client declared: those are claims, the magic bytes are what a browser will decode.
// Shared by the field photo upload (§11.2) now and the admin media library (§8.4)
// later, so both apply one definition of "an acceptable file".

import { createHash } from 'node:crypto';
import { HttpError } from '../middleware/errors.js';

const KB = 1024;
const MB = 1024 * KB;

/** Upload size limits (§15). Thumbnails are the field app's 240 px previews (§10.4). */
export const LIMITS = Object.freeze({
  fieldPhoto: 3 * MB,
  fieldThumb: 200 * KB,
  adminImage: 3 * MB,
  pdf: 10 * MB,
});

/**
 * Types a person may upload. SVG is deliberately absent: it can carry script, so only
 * the seed's own illustrations and logo files are SVG (§5.2).
 */
export const UPLOAD_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The type the bytes really are, from their magic numbers (§15): JPEG `FF D8 FF`,
 * PNG `89 50 4E 47 …`, WebP `RIFF….WEBP`, PDF `%PDF-`. Null for anything else.
 * @param {Buffer} buf
 * @returns {'image/jpeg'|'image/png'|'image/webp'|'application/pdf'|null}
 */
export function detectType(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  // The full 8-byte signature rather than §15's first four: its CR LF / LF bytes are
  // what make a PNG mangled by a text-mode transfer fail here instead of in a browser.
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length >= 5 && buf.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

/** Lower-case hex SHA-256: the stored fingerprint, the duplicate test and the ETag (§11.4). */
export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

// Start-of-frame markers carry the image size. C4 (DHT), C8 (reserved) and CC (DAC)
// share the range but are not frames.
const SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/**
 * What follows an image's end marker: JPEG EOI, PNG IEND, or the end of a WebP's RIFF
 * chunk. Decoders stop at the marker, so the picture looks normal, yet a camera's
 * Multi-Picture JPEG, a "motion photo", or two files simply joined carry a second image
 * there with its own EXIF GPS block, and anyone who downloads the public file gets it.
 * The browser re-encodes that feed this module (§10.4, §8.4) end exactly at the marker,
 * so any trailer is refused; only zero padding passes, because some encoders add it
 * and it carries nothing.
 * @param {Buffer} rest the bytes after the end marker
 * @returns {Array<'exif'|'trailing'>} 'exif' too when the trailer holds an EXIF block,
 *   so hasExif() answers for the whole file and not just the part a browser shows
 */
function trailerMetadata(rest) {
  if (rest.every((byte) => byte === 0)) return [];
  return rest.includes('Exif\0', 0, 'latin1') ? ['trailing', 'exif'] : ['trailing'];
}

/**
 * Walk a JPEG's marker segments. Returns its size and the kinds of metadata it carries
 * (EXIF in any APPn segment, APP1 XMP / other, APP13 IPTC, anything after EOI), or null
 * when the structure is broken.
 *
 * Why a full walk instead of looking only at the first segment: EXIF is normally right
 * after SOI, but nothing stops a file from placing APP1 later, or between the scans of
 * a progressive JPEG. So the walk continues past each scan's entropy-coded data (where
 * FF is always followed by 00 or a restart marker) to the next real marker, until EOI,
 * and then looks at what, if anything, the file hides after it.
 * @param {Buffer} buf
 * @returns {{ width: number|null, height: number|null, metadata: Array<'exif'|'xmp'|'other'|'iptc'|'trailing'> }|null}
 */
export function inspectJpeg(buf) {
  if (detectType(buf) !== 'image/jpeg') return null;
  let width = null;
  let height = null;
  const metadata = [];
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return null;
    while (buf[i] === 0xff) i += 1; // fill bytes before a marker are legal
    if (i >= buf.length) return null;
    const marker = buf[i];
    i += 1;
    if (marker === 0xd9) return { width, height, metadata: [...metadata, ...trailerMetadata(buf.subarray(i))] }; // EOI
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // no length field
    if (i + 2 > buf.length) return null;
    const length = buf.readUInt16BE(i);
    const start = i + 2;
    const end = i + length;
    if (length < 2 || end > buf.length) return null;
    if (marker >= 0xe0 && marker <= 0xef) {
      const id = buf.toString('latin1', start, Math.min(end, start + 29));
      // EXIF belongs in APP1, but a block moved to another APPn still holds the GPS
      // for any tool that scans for it, so its identifier counts wherever it sits.
      if (id.startsWith('Exif\0')) metadata.push('exif');
      else if (marker === 0xe1) metadata.push(id.startsWith('http://ns.adobe.com/xap/1.0/') ? 'xmp' : 'other');
      // APP13, Photoshop's resource block: IPTC place names and photographer details,
      // and resources 0x0422 / 0x0424 hold whole copies of the EXIF and XMP blocks, so
      // GPS can ride here past an APP1-only check. A canvas re-encode never writes it.
      else if (marker === 0xed) metadata.push('iptc');
    } else if (SOF_MARKERS.has(marker)) {
      if (end - start < 5) return null;
      height = buf.readUInt16BE(start + 1);
      width = buf.readUInt16BE(start + 3);
    }
    i = end;
    if (marker === 0xda) {
      // Skip the scan's entropy-coded bytes to the next marker.
      while (i < buf.length) {
        if (buf[i] === 0xff) {
          const next = buf[i + 1];
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
            i += 2;
            continue;
          }
          if (next !== 0xff) break;
        }
        i += 1;
      }
    }
  }
  // Ran out of bytes before EOI: a truncated upload, which a browser would show half
  // grey. Refuse it rather than store it.
  return null;
}

const PNG_TEXT_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt']);
/**
 * ImageMagick (and exiftool when asked) keep whole metadata blocks in PNG text chunks,
 * hex-encoded under "Raw profile type <kind>", so a PNG can carry EXIF GPS without an
 * eXIf chunk. The keyword says which block it is; ICC colour profiles are left alone.
 */
const PNG_RAW_PROFILES = Object.freeze({ exif: 'exif', app1: 'exif', xmp: 'xmp', iptc: 'iptc', '8bim': 'iptc' });

/** A PNG text chunk's keyword: 1-79 Latin-1 bytes ended by a NUL (PNG spec §11.3.4). */
function pngKeyword(buf, start, length) {
  const data = buf.subarray(start, Math.min(start + length, start + 80, buf.length));
  const nul = data.indexOf(0);
  return data.toString('latin1', 0, nul === -1 ? data.length : nul);
}

/**
 * Metadata that can carry a location or a camera owner's details: EXIF and XMP blocks
 * (JPEG APP1 segments, PNG eXIf / XMP / raw-profile text chunks, WebP EXIF / XMP
 * chunks), JPEG APP13 and PNG raw-profile IPTC, and any data hidden after the image's
 * end (see trailerMetadata).
 * @param {Buffer} buf
 * @param {string} [mimeType] defaults to the detected type
 * @returns {string[]} e.g. ['exif'] or []; ['unreadable'] when the file can't be walked
 */
export function findMetadata(buf, mimeType = detectType(buf)) {
  if (mimeType === 'image/jpeg') {
    const info = inspectJpeg(buf);
    return info ? info.metadata : ['unreadable'];
  }
  if (mimeType === 'image/png') {
    const found = [];
    // Chunks: length(4) type(4) data crc(4), from offset 8.
    for (let i = 8; i + 8 <= buf.length; ) {
      const length = buf.readUInt32BE(i);
      const type = buf.toString('latin1', i + 4, i + 8);
      if (type === 'eXIf') found.push('exif');
      if (PNG_TEXT_CHUNKS.has(type)) {
        const keyword = pngKeyword(buf, i + 8, length);
        if (keyword === 'XML:com.adobe.xmp') found.push('xmp');
        const raw = /^Raw profile type (\w+)$/i.exec(keyword);
        if (raw && PNG_RAW_PROFILES[raw[1].toLowerCase()]) found.push(PNG_RAW_PROFILES[raw[1].toLowerCase()]);
      }
      i += 12 + length;
      if (type === 'IEND') return [...found, ...trailerMetadata(buf.subarray(i))];
    }
    return found;
  }
  if (mimeType === 'image/webp') {
    const found = [];
    // The RIFF header's size marks where the image ends for a decoder; the chunk walk
    // stops there and whatever follows is a trailer.
    const riffEnd = 8 + buf.readUInt32LE(4);
    // RIFF chunks: fourcc(4) size(4, LE) data, padded to even length, from offset 12.
    for (let i = 12; i + 8 <= Math.min(riffEnd, buf.length); ) {
      const type = buf.toString('latin1', i, i + 4);
      const size = buf.readUInt32LE(i + 4);
      if (type === 'EXIF') found.push('exif');
      if (type === 'XMP ') found.push('xmp');
      i += 8 + size + (size % 2);
    }
    return [...found, ...trailerMetadata(buf.subarray(riffEnd))];
  }
  return [];
}

/** True when the image carries an EXIF block (§10.4, §15: such JPEGs are refused). */
export function hasExif(buf, mimeType) {
  return findMetadata(buf, mimeType).includes('exif');
}

/**
 * Pixel size read from the file itself, so the stored width and height (used for
 * `<img width height>` and layout) can't disagree with what the browser decodes.
 * @param {Buffer} buf
 * @param {string} [mimeType]
 * @returns {{ width: number, height: number }|null} null for PDFs and unreadable files
 */
export function imageDimensions(buf, mimeType = detectType(buf)) {
  let size = null;
  if (mimeType === 'image/jpeg') {
    const info = inspectJpeg(buf);
    if (info?.width && info?.height) size = { width: info.width, height: info.height };
  } else if (mimeType === 'image/png') {
    if (buf.length >= 24 && buf.toString('latin1', 12, 16) === 'IHDR') size = { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  } else if (mimeType === 'image/webp' && buf.length >= 30) {
    const chunk = buf.toString('latin1', 12, 16);
    if (chunk === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      size = { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    } else if (chunk === 'VP8L' && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21);
      size = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    } else if (chunk === 'VP8X') {
      size = { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
    }
  }
  return size && size.width > 0 && size.height > 0 ? size : null;
}

/**
 * Check one uploaded file and describe it. Throws HttpError:
 *   413 too_large            over maxBytes
 *   422 unsupported_file     not one of `allowed` by its magic bytes
 *   422 unreadable_image     an image whose structure or size can't be read
 *   422 exif_present         EXIF, XMP or IPTC metadata, or data after the image's end,
 *                            when rejectMetadata (§10.4)
 * @param {Buffer} buf
 * @param {object} opts
 * @param {string[]} opts.allowed      subset of UPLOAD_TYPES
 * @param {number} opts.maxBytes
 * @param {boolean} [opts.rejectMetadata=true]
 * @param {string} [opts.label='file'] which part of the request, for the message
 * @returns {{ mimeType: string, width: number|null, height: number|null, byteSize: number, sha256: string }}
 */
export function validateUpload(buf, { allowed, maxBytes, rejectMetadata = true, label = 'file' }) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) {
    throw new HttpError(400, 'file_missing', `The ${label} is missing.`);
  }
  if (buf.length > maxBytes) {
    throw new HttpError(413, 'too_large', `The ${label} is too large.`, { maxBytes });
  }
  const mimeType = detectType(buf);
  if (!mimeType || !allowed.includes(mimeType)) {
    throw new HttpError(422, 'unsupported_file', `The ${label} is not an accepted type of file.`, { allowed });
  }
  if (mimeType === 'application/pdf') {
    return { mimeType, width: null, height: null, byteSize: buf.length, sha256: sha256Hex(buf) };
  }
  const size = imageDimensions(buf, mimeType);
  if (!size) throw new HttpError(422, 'unreadable_image', `The ${label} could not be read as an image.`);
  if (rejectMetadata) {
    const meta = findMetadata(buf, mimeType);
    // XMP, IPTC and trailers are refused along with EXIF: each can hold the same GPS
    // tags. The field app's canvas re-encode (§10.4) writes none of them, so only an
    // unprocessed file trips this.
    if (meta.length) {
      throw new HttpError(422, 'exif_present', `The ${label} still contains hidden data, such as its location or camera details. Please add it again from the app.`, { metadata: meta });
    }
  }
  return { mimeType, width: size.width, height: size.height, byteSize: buf.length, sha256: sha256Hex(buf) };
}

/**
 * A media row without its bytes, for duplicate checks and callers that need to know
 * what is already stored under an id.
 * @param {import('knex').Knex|import('knex').Knex.Transaction} conn
 * @param {string} id
 */
export async function getMediaInfo(conn, id) {
  const row = await conn('media')
    .where({ id })
    .first('id', 'kind', 'mime_type', 'sha256', 'byte_size', 'report_id', 'uploaded_by', 'review_status', 'deleted_at');
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    mimeType: row.mime_type,
    sha256: row.sha256,
    byteSize: row.byte_size,
    reportId: row.report_id,
    uploadedBy: row.uploaded_by,
    reviewStatus: row.review_status,
    deletedAt: row.deleted_at,
  };
}

/**
 * Store a file: the media row, its bytes and its consent links, inside the caller's
 * transaction. `INSERT … ON CONFLICT (id) DO NOTHING` makes a repeated upload under
 * the same id a no-op instead of an error, so retries from a phone that lost signal
 * mid-response are safe (§10.7); the caller decides what a repeat means.
 * @param {import('knex').Knex.Transaction} trx
 * @param {object} media   snake_case media columns (id optional: the database makes one)
 * @param {object} files
 * @param {Buffer} files.data
 * @param {Buffer|null} [files.thumb]
 * @param {string[]} [files.consentIds]
 * @returns {Promise<{ inserted: boolean, id: string|null }>} inserted false when the id already existed
 */
export async function insertMedia(trx, media, { data, thumb = null, consentIds = [] }) {
  const rows = await trx('media').insert(media).onConflict('id').ignore().returning('id');
  if (!rows.length) return { inserted: false, id: media.id ?? null };
  const { id } = rows[0];
  await trx('media_blobs').insert({ media_id: id, data, thumb });
  if (consentIds.length) {
    await trx('media_consents').insert([...new Set(consentIds)].map((consentId) => ({ media_id: id, consent_record_id: consentId })));
  }
  return { inserted: true, id };
}
