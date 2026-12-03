// Media validation and storage (§3, §5.2, §15). Images and PDFs live in Postgres:
// `media` holds what lists and checks need, `media_blobs` the bytes. This file only
// ever WRITES media_blobs (insert, and the library's Replace); reading bytes is the
// media-serving route's job alone (§5.2), so no list, check or duplicate test here
// can pull a megabyte per row.
//
// Every check works on the bytes, never on the file name or the Content-Type the
// client declared: those are claims, the magic bytes are what a browser will decode.
// Shared by the field photo upload (§11.2) and the admin media library (§8.4, the
// second half of this file), so both apply one definition of "an acceptable file".

import { createHash } from 'node:crypto';
import { z } from 'zod';
import db from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { audit } from './audit.js';
import { clearCache } from './cms.js';
import { fallBackFromMedia, linkMedia, mediaUsage, unlinkMedia } from './consent.js';
import { auditRequest } from './versions.js';
import config from '../config.js';
import { DOCUMENT_SECTIONS, DOCUMENT_SECTION_KEYS } from '../content/pages/reports.js';
import { formatDay } from './checkins.js';
import { todayIn, toStaffDay } from './due-state.js';
import { checkPublicPdf } from './pdf-safety.js';

const KB = 1024;
const MB = 1024 * KB;

/**
 * Upload size limits (§15). Field thumbnails are the app's 240 px previews (§10.4);
 * admin thumbnails are the library's 400 px ones (§8.4), whose budget is set so a
 * 400 px WebP or JPEG at quality 0.8 always fits with room to spare.
 */
export const LIMITS = Object.freeze({
  fieldPhoto: 3 * MB,
  fieldThumb: 200 * KB,
  adminImage: 3 * MB,
  adminThumb: 400 * KB,
  pdf: 10 * MB,
});

/**
 * The largest picture accepted, in pixels (width × height) and along either side
 * (harden note F11): 40 megapixels covers a 7,700 × 5,200 camera original with room to
 * spare, and every browser can decode it. Larger is refused as unreadable_image.
 */
export const MAX_IMAGE_PIXELS = 40_000_000;
export const MAX_IMAGE_SIDE = 16_384;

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
  // A few kilobytes of PNG or JPEG can claim tens of thousands of pixels a side; the
  // browser of every staff member who opens the library or a report would then try to
  // decode gigabytes (harden note F11). No camera or scan SRCA uses comes near the cap.
  if (size.width * size.height > MAX_IMAGE_PIXELS || Math.max(size.width, size.height) > MAX_IMAGE_SIDE) {
    throw new HttpError(422, 'unreadable_image', `The ${label} is too large to show: please send a smaller picture.`, { maxPixels: MAX_IMAGE_PIXELS });
  }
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

/**
 * University board files (§9.10: proposal PDFs, progress-report files and photos) are
 * private board records: §4 gives the board to admins and editors only, so they stay
 * out of the library and the Accountability document picker, and routes/media.js
 * serves them to board.view only. Either of two marks makes a file one:
 *   - How services/portal.js stores them: a document or site_image kept internal and
 *     never reviewed. Nothing else makes that combination (library uploads and the
 *     seed's files start approved; a consent withdrawal marks an approved website image
 *     keep_internal; Field entries reviews field photos only; the Data screen can't
 *     change kind, keep_internal or review_status). This is the mark that counts, because
 *     it outlives the link rows: those go with an application, milestone or report
 *     deleted on the Data screen (ON DELETE CASCADE), and a rule made of link rows alone
 *     turned a deleted team's proposal into an ordinary library PDF that a viewer could
 *     open and an editor could publish.
 *   - A link row, for a file an admin attached by hand on the Data screen.
 * SQL over `media as m`; STORED_AS_BOARD_FILE_SQL is the first mark alone (the files a
 * board record owns, as opposed to a library file someone linked to it).
 */
export const STORED_AS_BOARD_FILE_SQL = `(m.kind in ('document', 'site_image') and m.keep_internal and m.review_status = 'pending')`;
export const BOARD_FILE_SQL = `(${STORED_AS_BOARD_FILE_SQL}
  or exists (select 1 from application_files af where af.media_id = m.id)
  or exists (select 1 from progress_report_files pf where pf.media_id = m.id))`;

/**
 * Is this file a University board file (BOARD_FILE_SQL)?
 * @param {import('knex').Knex|import('knex').Knex.Transaction} conn
 * @param {string} mediaId
 * @returns {Promise<boolean>}
 */
export async function isBoardFile(conn, mediaId) {
  const { rows } = await conn.raw(`select exists (select 1 from media m where m.id = ? and ${BOARD_FILE_SQL}) as board`, [mediaId]);
  return rows[0].board;
}

// =================================================================================
// The admin media library (§8.4, §9.8, §11.3): the pictures the picture picker offers
// where a picture is used, and the Accountability page's documents (§8.6, public_documents).
//
// What the library holds: website images, field photos once a reviewer approved them
// (pending and "keep internal only" ones belong to Field entries, §9.7), and PDFs.
// University application and progress-report files are documents and website images
// too, but they are private board records (BOARD_FILE_SQL, §9.10, board.view), so they
// never appear here, where viewers can look.
//
// Whether a picture may be shown publicly is never stored: every answer here reads
// v_media_public_usable (§5.3), the same view the media route and the CMS read, so the
// library's lock, the picker's list and the public site can't disagree.
// =================================================================================

/** Pixel limits for the library (§8.4, §16): browsers resize to these before upload. */
export const LIBRARY_PX = Object.freeze({ full: 1600, thumb: 400 });
export const LIBRARY_PAGE_SIZE = 48;
const IMAGE_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);

/** The grid's filters (§8.4). 'picker' is the picker dialog's: images the public may see. */
export const LIBRARY_FILTERS = Object.freeze(['all', 'website', 'field', 'documents', 'picker']);

export const KIND_LABELS = Object.freeze({
  site_image: 'Website image',
  field_photo: 'Field photo',
  document: 'PDF document',
  help_picture: 'Picture sent with a field app help message',
});

/**
 * Why a picture can't be used publicly, worded for staff. `no_consent` is §8.4's own
 * sentence; the others name the real reason, because "no consent recorded" on a photo
 * whose consent was withdrawn would send someone to record a consent that exists.
 */
export const LOCK_MESSAGES = Object.freeze({
  no_consent: 'Can’t be used publicly: no consent recorded.',
  consent_refused: 'Can’t be used publicly: someone shown in it withdrew their consent or did not agree to photos.',
  people_unknown: 'Can’t be used publicly: nobody has said yet whether people are in it.',
  internal: 'Can’t be used publicly: the field team kept it internal.',
  example_hidden: 'Can’t be used publicly while example data is switched off.',
  waiting_review: 'Can’t be used publicly yet: it is waiting for review in Field entries.',
  rejected: 'Can’t be used publicly: it was kept internal when its entry was reviewed.',
});

const NOT_FOUND = 'We could not find that file. It may have been deleted.';
const idSchema = z.guid();

function parseMediaId(value) {
  const r = idSchema.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', NOT_FOUND);
  return r.data;
}

const blank = (v) => (v === '' || v === null ? undefined : v);
const likePattern = (text) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
/**
 * A text field a PATCH may leave out (unchanged), empty (cleared) or set. Forms send
 * '' for an emptied box, JSON may send null; both mean "clear it".
 */
const clearableText = (max) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? (v.trim() === '' ? null : v.trim()) : v),
    z.string().max(max, `Use at most ${max} characters.`).nullable().optional(),
  );

function actorOf(user, req) {
  const actor = user ?? req?.user ?? null;
  if (actor?.id) return actor;
  // A command-line script (audit.js scriptRequest) is no staff member: what it adds has
  // no uploader, and its audit rows carry the script's label. It holds no role, so
  // anything that asks can() is refused.
  if (req?.actorLabel) return { id: null, roles: [] };
  throw new Error('media library changes need the staff member making them');
}

/**
 * §4 ¹ ("Require approval before publishing") for files and documents. Pages, pins,
 * stories and profiles hold an editor's change as a draft until an admin approves it;
 * public_documents and media have no draft to hold one, so a change that would reach
 * the public site at once (publishing a document, editing a published one, replacing
 * a file the website shows) is refused for an editor rather than queued. Taking
 * something down never waits (unpublishDocument, deleteDocument).
 * @param {{roles: string[]}} user
 * @returns {Promise<boolean>} true when this person's changes to live files need an admin
 */
export async function liveChangesNeedAdmin(user) {
  // No approval queue any more (brief §2.4, DECISIONS "Website editor"): whoever may
  // publish the website changes live files; require_publish_approval is not read.
  return !can(user, 'website.publish');
}

// Board files are private records (BOARD_FILE_SQL); excluded wherever the library reads.
const NOT_BOARD_FILE = `not ${BOARD_FILE_SQL}`;
// A field app help message's picture belongs to Team → Field app help (team.manage;
// /media/:id serves it to no one else). The library API never reads, renames, replaces
// or deletes one, so an editor can't take a worker's picture away from that screen (SC-3).
const NOT_HELP_PICTURE = "m.kind <> 'help_picture'";
const LIBRARY_FILE = `${NOT_BOARD_FILE} and ${NOT_HELP_PICTURE}`;

function librarySelect(conn) {
  return [
    'm.id',
    'm.kind',
    'm.mime_type',
    'm.width',
    'm.height',
    'm.byte_size',
    'm.alt_text',
    'm.caption',
    'm.credit',
    'm.focal_x',
    'm.focal_y',
    'm.people_in_photo',
    'm.review_status',
    'm.keep_internal',
    'm.is_example',
    'm.created_at',
    'm.updated_at',
    'm.taken_at',
    'm.report_id',
    'p.id as project_id',
    'p.name as project_name',
    conn.raw('(u.media_id is not null) as usable'),
    conn.raw('srca_show_example_data() as examples_shown'),
    conn.raw('(select count(*) from media_consents mc where mc.media_id = m.id)::int as consent_count'),
    conn.raw(`exists (select 1 from media_consents mc
                        join consent_records cr on cr.id = mc.consent_record_id
                       where mc.media_id = m.id
                         and (not cr.allows_photo or cr.withdrawn_at is not null)) as has_refusal`),
    conn.raw('(select d.title from public_documents d where d.media_id = m.id order by d.is_published desc, d.id limit 1) as document_title'),
    conn.raw('exists (select 1 from public_documents d where d.media_id = m.id and d.is_published) as document_published'),
  ];
}

function libraryFrom(conn) {
  return conn('media as m')
    .leftJoin('v_media_public_usable as u', 'u.media_id', 'm.id')
    .leftJoin('field_reports as r', 'r.id', 'm.report_id')
    .leftJoin('projects as p', 'p.id', 'r.project_id')
    .whereNull('m.deleted_at')
    .whereRaw(LIBRARY_FILE);
}

/**
 * The lock reason for a picture the public can't see, in the order v_media_public_usable
 * tests its conditions, or null when it may be shown (and always null for PDFs, whose
 * public use is a matter of publishing, not consent).
 */
function lockOf(r) {
  if (r.kind === 'document' || r.usable) return null;
  if (r.review_status === 'pending') return 'waiting_review';
  if (r.review_status === 'rejected') return 'rejected';
  if (r.is_example && !r.examples_shown) return 'example_hidden';
  // A withdrawal marks a website image keep_internal (consent.js hideWithConsent), so
  // on a website image that flag means "consent", not a field worker's choice.
  if (r.has_refusal || (r.kind === 'site_image' && r.keep_internal)) return 'consent_refused';
  if (r.keep_internal) return 'internal';
  if (r.kind === 'field_photo' && r.people_in_photo === 'unknown') return 'people_unknown';
  return 'no_consent';
}

function labelOf(r) {
  if (r.alt_text) return r.alt_text;
  if (r.caption) return r.caption;
  if (r.kind === 'document') return r.document_title ?? 'PDF document with no description yet';
  if (r.kind === 'field_photo' && r.project_name) return `Field photo from ${r.project_name}`;
  return `${KIND_LABELS[r.kind]} with no description yet`;
}

/** A library row as the API and the screens see it (camelCase, no bytes). */
function toItem(r) {
  const lock = lockOf(r);
  const isPdf = r.mime_type === 'application/pdf';
  return {
    id: r.id,
    kind: r.kind,
    kindLabel: KIND_LABELS[r.kind],
    mimeType: r.mime_type,
    isPdf,
    isSvg: r.mime_type === 'image/svg+xml',
    width: r.width,
    height: r.height,
    byteSize: r.byte_size,
    altText: r.alt_text,
    caption: r.caption,
    credit: r.credit,
    focalX: r.focal_x ?? null,
    focalY: r.focal_y ?? null,
    peopleInPhoto: r.people_in_photo,
    reviewStatus: r.review_status,
    keepInternal: r.keep_internal,
    isExample: r.is_example,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    takenAt: r.taken_at,
    reportId: r.report_id,
    project: r.project_id ? { id: r.project_id, name: r.project_name } : null,
    usable: Boolean(r.usable),
    lock: lock ? { code: lock, message: LOCK_MESSAGES[lock] } : null,
    consentCount: r.consent_count,
    documentTitle: r.document_title,
    documentPublished: Boolean(r.document_published),
    // §16 "Alt text: required": flagged here so nobody finds out only at publish time.
    needsDescription: !isPdf && !r.alt_text,
    label: labelOf(r),
    url: `/media/${r.id}`,
    thumbUrl: `/media/${r.id}?size=thumb`,
  };
}

export const libraryQuerySchema = z.object({
  filter: z.preprocess(blank, z.enum(LIBRARY_FILTERS).default('all').catch('all')),
  q: z.preprocess(blank, z.string().trim().max(100).optional().catch(undefined)),
  page: z.preprocess(blank, z.coerce.number().int().min(1).max(100000).default(1).catch(1)),
  // The picker's "Show" choice; only narrows the 'picker' filter, whose rows are all usable.
  kind: z.preprocess(blank, z.enum(['site_image', 'field_photo']).optional().catch(undefined)),
});

/**
 * One page of the library, newest first (§8.4: filters and search by description,
 * caption or project; a document's title counts as its description too).
 * @param {object} [input] raw query: {filter, q, page}
 * @returns {Promise<{items: object[], filter: string, q: string|undefined, page: number,
 *   pageCount: number, total: number, pageSize: number}>}
 */
export async function listLibrary(input = {}) {
  const f = libraryQuerySchema.parse(input ?? {});
  const q = libraryFrom(db).modify((qb) => {
    if (f.filter === 'website') qb.where('m.kind', 'site_image');
    else if (f.filter === 'documents') qb.where('m.kind', 'document');
    else if (f.filter === 'field') qb.where({ 'm.kind': 'field_photo', 'm.review_status': 'approved' });
    else if (f.filter === 'picker') qb.whereIn('m.kind', f.kind ? [f.kind] : ['site_image', 'field_photo']).whereNotNull('u.media_id');
    else qb.where((w) => w.whereIn('m.kind', ['site_image', 'document']).orWhere({ 'm.kind': 'field_photo', 'm.review_status': 'approved' }));
    if (f.q) {
      const like = likePattern(f.q);
      qb.where((w) =>
        w
          .whereILike('m.alt_text', like)
          .orWhereILike('m.caption', like)
          .orWhereILike('p.name', like)
          .orWhereExists(db('public_documents as d').whereRaw('d.media_id = m.id').whereILike('d.title', like)),
      );
    }
  });
  const [{ n }] = await q.clone().count({ n: '*' });
  const total = Number(n);
  const pageCount = Math.max(1, Math.ceil(total / LIBRARY_PAGE_SIZE));
  const page = Math.min(f.page, pageCount);
  const rows = await q
    .select(librarySelect(db))
    .orderBy([{ column: 'm.created_at', order: 'desc' }, { column: 'm.id' }])
    .limit(LIBRARY_PAGE_SIZE)
    .offset((page - 1) * LIBRARY_PAGE_SIZE);
  return { items: rows.map(toItem), filter: f.filter, kind: f.kind, q: f.q, page, pageCount, total, pageSize: LIBRARY_PAGE_SIZE };
}

const USE_KIND_LABELS = Object.freeze({
  map_pin: 'Map pin',
  content_block: 'Website page',
  project: 'Project page',
  business_profile: 'Business page',
  public_document: 'Reports & documents',
  partner_logo: 'Partner logo',
  application_file: 'University application',
  progress_report_file: 'University progress report',
  field_help_message: 'Field app help',
});

/**
 * Every place that uses this file (§8.4 "Used on"): the website places that show a
 * picture in their live version or an unpublished draft (consent.js mediaUsage: map
 * pins, page images and list items, project and business pages), plus the records
 * that point at a file directly. Earlier versions in a record's history don't count:
 * restoring one re-checks the picture at publish time (versions.js media_not_usable).
 * Stories have no picture of their own in this version (story_versions is title and
 * body), so none appears here.
 * @param {import('knex').Knex|import('knex').Knex.Transaction} conn
 * @param {string} mediaId
 * @returns {Promise<Array<{kind: string, kindLabel: string, id: number, label: string, href: string|null, live: boolean, draft: boolean}>>}
 */
export async function mediaUses(conn, mediaId) {
  const out = (await mediaUsage(conn, [mediaId])).map((u) => ({ ...u, kindLabel: USE_KIND_LABELS[u.kind] ?? 'Website' }));
  const docs = await conn('public_documents').where({ media_id: mediaId }).orderBy('id').select('id', 'title', 'is_published');
  for (const d of docs) {
    out.push({
      kind: 'public_document',
      kindLabel: USE_KIND_LABELS.public_document,
      id: d.id,
      label: `Reports & documents: ${d.title}${d.is_published ? '' : ' (not published)'}`,
      href: `/admin/website/documents#doc-${d.id}`,
      live: d.is_published,
      draft: !d.is_published,
    });
  }
  const partners = await conn('crm_records').where({ public_logo_media_id: mediaId }).orderBy('id').select('id', 'display_name', 'show_as_partner');
  for (const p of partners) {
    // About's partners are its own list now (brief §2.4): a CRM record's logo is kept
    // on the record but no longer shown on the website.
    out.push({ kind: 'partner_logo', kindLabel: USE_KIND_LABELS.partner_logo, id: p.id, label: `Partner logo: ${p.display_name}`, href: `/admin/inquiries/contacts/${p.id}`, live: false, draft: false });
  }
  const apps = await conn('application_files as af').join('applications as a', 'a.id', 'af.application_id').where('af.media_id', mediaId).select('a.id', 'a.team_name');
  for (const a of apps) {
    out.push({ kind: 'application_file', kindLabel: USE_KIND_LABELS.application_file, id: a.id, label: `University application: ${a.team_name}`, href: `/admin/board/applications/${a.id}`, live: false, draft: false });
  }
  // R28 (board-requests 1): the application's own page, at the milestone's report.
  const reports = await conn('progress_report_files as f')
    .join('progress_reports as pr', 'pr.id', 'f.progress_report_id')
    .join('milestones as m', 'm.id', 'pr.milestone_id')
    .where('f.media_id', mediaId)
    .select('f.progress_report_id as id', 'm.application_id', 'm.id as milestone_id');
  for (const r of reports) {
    out.push({ kind: 'progress_report_file', kindLabel: USE_KIND_LABELS.progress_report_file, id: r.id, label: 'University progress report', href: `/admin/board/applications/${r.application_id}#milestone-${r.milestone_id}`, live: false, draft: false });
  }
  const help = await conn('field_help_messages').where({ media_id: mediaId }).orderBy('id').select('id');
  for (const h of help) {
    out.push({ kind: 'field_help_message', kindLabel: USE_KIND_LABELS.field_help_message, id: h.id, label: 'Field app help message', href: '/admin/team/help', live: false, draft: false });
  }
  return out;
}

/**
 * One file with everything the detail panel shows (§8.4): the item, its consent
 * records, where it is used, and the field entry a photo came with. Consent details
 * name community members, so they are returned only with consentDetails (pass
 * can(user, 'consent.manage'); viewers get the count alone, §4).
 * @param {string} id
 * @param {{consentDetails?: boolean}} [opts]
 */
export async function getLibraryItem(id, { consentDetails = false, user = null } = {}) {
  const mid = parseMediaId(id);
  const row = await libraryFrom(db).where('m.id', mid).first(librarySelect(db).concat(['r.visit_date as report_visit_date', 'r.status as report_status']));
  if (!row) throw new HttpError(404, 'not_found', NOT_FOUND);
  // Asked for by a person (the library API): a field photo waiting for review is theirs
  // only with entries.view (D4).
  if (user) assertFieldPhotoReachable(row, user);
  const consents = consentDetails
    ? await db('media_consents as mc')
        .join('consent_records as cr', 'cr.id', 'mc.consent_record_id')
        .where('mc.media_id', mid)
        .orderBy([{ column: 'cr.obtained_at', order: 'desc' }, { column: 'cr.id' }])
        .select('cr.id', 'cr.consenter_name', 'cr.relationship', 'cr.subject_kind', 'cr.subject_name', 'cr.allows_photo', 'cr.obtained_at', 'cr.withdrawn_at', 'cr.is_example')
    : [];
  const documents = await db('public_documents').where({ media_id: mid }).orderBy('id').select('id', 'title', 'category', 'period_label', 'is_published');
  return {
    ...toItem(row),
    source: row.report_id
      ? { reportId: row.report_id, visitDate: row.report_visit_date, status: row.report_status, projectId: row.project_id, projectName: row.project_name }
      : null,
    consentsHidden: !consentDetails,
    consents: consents.map((c) => ({
      id: c.id,
      consenterName: c.consenter_name,
      relationship: c.relationship,
      subjectKind: c.subject_kind,
      subjectName: c.subject_name,
      allowsPhoto: c.allows_photo,
      obtainedAt: c.obtained_at,
      withdrawnAt: c.withdrawn_at,
      isExample: c.is_example,
    })),
    usedOn: await mediaUses(db, mid),
    documents: documents.map((d) => ({ id: d.id, title: d.title, category: d.category, periodLabel: d.period_label, isPublished: d.is_published })),
    // Replace keeps the id, so every page using the file shows the new one at once.
    // Field photos are a record of a visit and their consents cover that exact
    // picture, so they (and any image with consents linked) are never replaced.
    canReplace: row.kind === 'document' || (row.kind === 'site_image' && row.consent_count === 0),
  };
}

// ---------------------------------------------------------------------------------
// Checking an upload for the library

/** SVG has no magic number; its markup near the start is the tell (§5.2: never uploaded). */
function looksLikeSvg(buf) {
  return Buffer.isBuffer(buf) && /<svg[\s>]/i.test(buf.toString('latin1', 0, Math.min(buf.length, 2048)));
}

/**
 * validateUpload with the library's wording. The shared messages speak to the field
 * app ("add it again from the app"); here the person is at a desk with a file.
 */
function checkLibraryFile(buf, { allowed, maxBytes, label }) {
  if (Buffer.isBuffer(buf) && buf.length && !detectType(buf) && looksLikeSvg(buf)) {
    throw new HttpError(422, 'svg_not_allowed', 'SVG files can’t be uploaded, because they can carry code. Save the picture as PNG or JPEG and upload that instead.');
  }
  try {
    return validateUpload(buf, { allowed, maxBytes, label });
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    if (err.code === 'exif_present') {
      throw new HttpError(422, 'exif_present', `The ${label} still contains hidden data, such as where it was taken or camera details. Upload it from this page with JavaScript switched on, which removes that data, or save a copy without it.`, err.details);
    }
    if (err.code === 'too_large') {
      const mb = Math.round(maxBytes / MB);
      throw new HttpError(413, 'too_large', `The ${label} is too large. The limit is ${mb >= 1 ? `${mb} MB` : `${Math.round(maxBytes / KB)} KB`}.`, err.details);
    }
    if (err.code === 'unsupported_file') {
      throw new HttpError(422, 'unsupported_file', `The ${label} is not a JPEG, PNG or WebP image or a PDF.`, err.details);
    }
    throw err;
  }
}

/**
 * Check a library upload: the file (image or PDF by its bytes) and, for images, the
 * browser-made 400 px thumbnail (§8.4). The server re-checks the browser's resize
 * because the §16 budget ("full size at most 1600 px") must hold even for a file
 * sent without the page's script.
 * @param {Buffer} data
 * @param {Buffer|null} thumb
 * @returns {{ kind: 'site_image'|'document', info: ReturnType<typeof validateUpload>, thumbInfo: object|null }}
 */
export function checkLibraryUpload(data, thumb = null) {
  const sniffed = Buffer.isBuffer(data) ? detectType(data) : null;
  if (sniffed === 'application/pdf') {
    // PDFs have no thumbnail: the media route serves the file for ?size=thumb.
    return { kind: 'document', info: checkLibraryFile(data, { allowed: ['application/pdf'], maxBytes: LIMITS.pdf, label: 'PDF' }), thumbInfo: null };
  }
  const info = checkLibraryFile(data, { allowed: IMAGE_TYPES, maxBytes: LIMITS.adminImage, label: 'image' });
  if (Math.max(info.width, info.height) > LIBRARY_PX.full) {
    throw new HttpError(422, 'image_too_big', `The image is ${info.width} × ${info.height} pixels; the limit is ${LIBRARY_PX.full} pixels on the longest side. Upload it from this page with JavaScript switched on and it is resized for you.`, { maxPx: LIBRARY_PX.full });
  }
  let thumbInfo = null;
  if (thumb?.length) {
    thumbInfo = checkLibraryFile(thumb, { allowed: IMAGE_TYPES, maxBytes: LIMITS.adminThumb, label: 'thumbnail' });
    // A thumbnail is the same picture, smaller: one of another picture (or another
    // crop) would let the grid and the picker show something the page doesn't.
    // Scaled by its long edge, each side may be off by the browser's rounding only.
    const scale = Math.max(thumbInfo.width, thumbInfo.height) / Math.max(info.width, info.height);
    const fits = Math.abs(thumbInfo.width - info.width * scale) <= 1 && Math.abs(thumbInfo.height - info.height * scale) <= 1;
    if (Math.max(thumbInfo.width, thumbInfo.height) > LIBRARY_PX.thumb || scale > 1 || !fits) {
      throw new HttpError(422, 'bad_thumbnail', 'The thumbnail does not match the image. Please try the upload again.');
    }
  }
  return { kind: 'site_image', info, thumbInfo };
}

/** A library upload's text fields (also checked by scripts/load-client-content.mjs before it writes anything). */
export const uploadFieldsSchema = z.object({
  altText: clearableText(500),
  caption: clearableText(500),
  credit: clearableText(200),
  peopleInPhoto: z.preprocess(blank, z.enum(['none', 'yes', 'unknown'], { message: 'Choose whether people are in the picture.' }).optional()),
});

/**
 * Add a file to the library (§8.4). Images become website images and PDFs documents;
 * both start approved (§5.2 "website uploads start as approved"). A PDF is still
 * private until a published Accountability document uses it (v_media_public_usable).
 *
 * The same bytes uploaded twice (a double drop, a second try after a slow response)
 * return the existing item instead of a copy, matched on SHA-256.
 * @param {{ data: Buffer, thumb?: Buffer|null, fields?: object }} input
 * @param {{ user?: {id: number}, req?: import('express').Request }} opts
 * @returns {Promise<{ item: object, duplicate: boolean }>}
 */
export async function uploadLibraryFile({ data, thumb = null, fields = {} }, { user = null, req = null } = {}) {
  const actor = actorOf(user, req);
  const { kind, info } = checkLibraryUpload(data, thumb);
  const f = uploadFieldsSchema.parse(fields ?? {});
  const result = await db.transaction(async (trx) => {
    const existing = await trx('media as m')
      .where({ 'm.sha256': info.sha256, 'm.kind': kind })
      .whereNull('m.deleted_at')
      .whereRaw(NOT_BOARD_FILE)
      .orderBy('m.created_at')
      .first('m.id');
    if (existing) return { id: existing.id, duplicate: true };
    const { id } = await insertMedia(
      trx,
      {
        kind,
        mime_type: info.mimeType,
        width: info.width,
        height: info.height,
        byte_size: info.byteSize,
        sha256: info.sha256,
        alt_text: f.altText ?? null,
        caption: f.caption ?? null,
        credit: f.credit ?? null,
        // Documents show nobody (consent.js PICTURE_KINDS); 'unknown' is the column's
        // own safe default for pictures.
        people_in_photo: kind === 'document' ? 'none' : (f.peopleInPhoto ?? 'unknown'),
        review_status: 'approved',
        uploaded_by: actor.id,
        is_example: false,
      },
      { data, thumb: kind === 'document' ? null : thumb?.length ? thumb : null },
    );
    await audit(
      auditRequest(req, actor),
      { action: 'media.upload', entityType: 'media', entityId: id, after: { kind, mimeType: info.mimeType, width: info.width, height: info.height, byteSize: info.byteSize, sha256: info.sha256 } },
      trx,
    );
    return { id, duplicate: false };
  });
  return { item: await getLibraryItem(result.id), duplicate: result.duplicate };
}

export const libraryUpdateSchema = z
  .object({
    altText: clearableText(500),
    caption: clearableText(500),
    credit: clearableText(200),
    // The picture's own framing (DECISIONS §62): % from the left and top kept in view
    // wherever it is cropped; null (or empty) for each placement's default.
    focalX: z.preprocess(focalInput, z.number('Use a whole number from 0 to 100.').int('Use a whole number from 0 to 100.').min(0, 'Use a number from 0 to 100.').max(100, 'Use a number from 0 to 100.').nullable().optional()),
    focalY: z.preprocess(focalInput, z.number('Use a whole number from 0 to 100.').int('Use a whole number from 0 to 100.').min(0, 'Use a number from 0 to 100.').max(100, 'Use a number from 0 to 100.').nullable().optional()),
    peopleInPhoto: z.preprocess(blank, z.enum(['none', 'yes', 'unknown'], { message: 'Choose whether people are in the picture.' }).optional()),
    // The whole set of linked consent records after the change (consent.manage only).
    consentIds: z.array(z.guid('One of the consent records was not found.')).max(50).optional(),
    expectedUpdatedAt: z.preprocess(blank, z.string().max(40).optional()),
  })
  .strict();

/** A framing value from a form or JSON: '' is "the usual framing" (null). */
function focalInput(v) {
  if (v === undefined) return undefined;
  if (v === '' || v === null) return null;
  return typeof v === 'string' ? Number(v) : v;
}

const usableNow = async (conn, id) => Boolean(await conn('v_media_public_usable').where({ media_id: id }).first('media_id'));

// A field photo is part of a visit's record (final polish D4, R23; team review findings
// 10 and 12). Through the library, as through /media/:id (routes/media.js
// reviewOnlyFor), one not yet approved (pending or rejected) is there only for people
// who may see entries (entries.view), and only those who review entries
// (entries.review) change it; anyone else is told it is not there (404), as the library
// list already behaves. Who is in a field photo is part of its review and its consent,
// so only entries.review or consent.manage changes it, and only entries.review deletes
// a field photo. Command-line scripts (no person) are not asked.
const isPerson = (actor) => actor?.id != null;

/** @param {{kind: string, review_status: string}} row @param {object} actor */
function assertFieldPhotoReachable(row, actor, { change = false } = {}) {
  if (row.kind !== 'field_photo' || !isPerson(actor) || row.review_status === 'approved') return;
  if (!can(actor, 'entries.view')) throw new HttpError(404, 'not_found', NOT_FOUND);
  if (change && !can(actor, 'entries.review')) throw new HttpError(403, 'forbidden', 'Only people who review field entries can change a photo that is waiting for review.');
}

/**
 * Change a file's description, caption, credit, whether people are in it, and which
 * consent records cover it (§8.4, §11.3 PATCH).
 *
 * "Nobody in it" can't sit beside a linked consent: a consent means someone is shown
 * (§5.2), as the field API also refuses (422 consent_without_people). A change that
 * takes a picture off the website moves every place showing it to its fallback in the
 * same transaction (consent.js fallBackFromMedia), as a withdrawal does (§9.9).
 * Consent links go through consent.js linkMedia / unlinkMedia, which own that rule set
 * and audit themselves; they run after the field changes commit, because each locks
 * the media row in its own transaction.
 * @param {string} id
 * @param {object} input see libraryUpdateSchema
 * @param {{ user?: {id: number, roles: string[]}, req?: import('express').Request }} opts
 */
export async function updateLibraryItem(id, input, { user = null, req = null } = {}) {
  const mid = parseMediaId(id);
  const actor = actorOf(user, req);
  const patch = libraryUpdateSchema.parse(input ?? {});
  // Framing is a point: both or neither. One given alone sits on the other's centre line.
  if (patch.focalX !== undefined || patch.focalY !== undefined) {
    if (patch.focalX === null || patch.focalY === null) Object.assign(patch, { focalX: null, focalY: null });
    else Object.assign(patch, { focalX: patch.focalX ?? 50, focalY: patch.focalY ?? 50 });
  }
  const needsAdmin = patch.focalX !== undefined ? await liveChangesNeedAdmin(actor) : false;
  if (patch.consentIds && !can(actor, 'consent.manage')) {
    throw new HttpError(403, 'forbidden', 'Only admins and editors can link consent records.');
  }

  const consentChange = await db.transaction(async (trx) => {
    const row = await trx('media as m').where('m.id', mid).whereNull('m.deleted_at').whereRaw(LIBRARY_FILE).forUpdate().first('m.*');
    if (!row) throw new HttpError(404, 'not_found', NOT_FOUND);
    assertFieldPhotoReachable(row, actor, { change: true });
    if (patch.expectedUpdatedAt != null) {
      const expected = new Date(patch.expectedUpdatedAt).getTime();
      if (Number.isNaN(expected) || expected !== new Date(row.updated_at).getTime()) {
        throw new HttpError(409, 'stale_update', 'Someone else changed this file while you were working. Reload the page to see their changes.');
      }
    }
    if (row.kind === 'document' && (patch.peopleInPhoto || patch.consentIds?.length)) {
      throw new HttpError(422, 'not_a_picture', 'A PDF document shows nobody, so it has no people or consent records.', { field: 'peopleInPhoto' });
    }
    const linked = await trx('media_consents').where({ media_id: mid }).pluck('consent_record_id');
    const wanted = patch.consentIds ? [...new Set(patch.consentIds)] : linked;
    // linkMedia / unlinkMedia refuse a withdrawn consent either way; asking first means
    // such a request changes nothing at all, rather than the fields without the links.
    const touched = [...wanted.filter((c) => !linked.includes(c)), ...linked.filter((c) => !wanted.includes(c))];
    if (touched.length) {
      const found = await trx('consent_records').whereIn('id', touched).select('id', 'withdrawn_at');
      if (found.length !== touched.length) throw new HttpError(422, 'consent_not_found', 'One of the consent records was not found.', { field: 'consentIds' });
      if (found.some((c) => c.withdrawn_at)) {
        throw new HttpError(409, 'consent_withdrawn', 'A withdrawn consent can’t be linked, and stays linked to its pictures so they stay off the website.', { field: 'consentIds' });
      }
    }
    const people = patch.peopleInPhoto ?? row.people_in_photo;
    if (people === 'none' && wanted.length) {
      throw new HttpError(422, 'consent_without_people', 'This picture has consent records linked, so it shows people. Remove those links first, or choose “Yes”.', { field: 'peopleInPhoto' });
    }

    const changes = {};
    for (const [key, column] of [['altText', 'alt_text'], ['caption', 'caption'], ['credit', 'credit']]) {
      if (patch[key] !== undefined && patch[key] !== row[column]) changes[column] = patch[key];
    }
    if (patch.peopleInPhoto && patch.peopleInPhoto !== row.people_in_photo) {
      // Who is in a field photo decides whether it may go public without consent (D4):
      // the reviewers' call, never the Website editor's.
      if (row.kind === 'field_photo' && isPerson(actor) && !can(actor, 'entries.review') && !can(actor, 'consent.manage')) {
        throw new HttpError(403, 'forbidden', 'Only people who review field entries can change who is in a field photo.', { field: 'peopleInPhoto' });
      }
      changes.people_in_photo = patch.peopleInPhoto;
    }
    if (patch.focalX !== undefined && (patch.focalX !== row.focal_x || patch.focalY !== row.focal_y)) {
      if (row.kind === 'document') throw new HttpError(422, 'not_a_picture', 'A PDF document has no framing.', { field: 'focalX' });
      // New framing shows on the website at once (media has no draft), so while
      // approval is required only an admin reframes a picture the website shows, as
      // with Replace (liveChangesNeedAdmin). A website image block can still be framed
      // as a draft there, which goes through Send for approval.
      if (needsAdmin) {
        const live = (await mediaUses(trx, mid)).filter((u) => u.live);
        if (live.length) {
          throw new HttpError(
            403,
            'approval_required',
            `This picture is on the website now, on: ${listing(live.map((u) => u.label))}. Only people who can publish the website can change its framing.`,
            { field: 'focalX' },
          );
        }
      }
      changes.focal_x = patch.focalX;
      changes.focal_y = patch.focalY;
    }

    if (Object.keys(changes).length) {
      const before = await usableNow(trx, mid);
      await trx('media').where({ id: mid }).update(changes);
      const after = await usableNow(trx, mid);
      const replaced = before && !after ? await fallBackFromMedia(trx, [mid], { user: actor, req, changeNote: 'Picture details changed: it can no longer be shown on the website' }) : null;
      await audit(
        auditRequest(req, actor),
        {
          action: 'media.update',
          entityType: 'media',
          entityId: mid,
          before: Object.fromEntries(Object.keys(changes).map((c) => [c, row[c]])),
          after: { ...changes, ...(before !== after ? { publiclyUsable: after } : {}), ...(replaced ? { recordsChanged: replaced.changed } : {}) },
        },
        trx,
      );
    }
    return { add: wanted.filter((c) => !linked.includes(c)), remove: linked.filter((c) => !wanted.includes(c)) };
  });

  for (const consentId of consentChange.add) await linkMedia(consentId, { mediaIds: [mid] }, { user: actor, req });
  for (const consentId of consentChange.remove) await unlinkMedia(consentId, mid, { user: actor, req });
  // Image blocks fall back to the picture's own description (cms.js), so a new
  // description must reach the public snapshot now rather than in 30 s.
  clearCache();
  return getLibraryItem(mid, { consentDetails: can(actor, 'consent.manage') });
}

/** What an editor can do instead of a refused Replace (a document has no approval step). */
export const REPLACE_INSTEAD = Object.freeze({
  site_image: 'Ask an admin, or upload the new image separately and choose it in those places, then send that change for approval.',
  document: 'Ask an admin, or take the document off the website, choose the new PDF there and ask an admin to publish it again.',
});

/**
 * Replace a file's bytes, keeping its id, so every page, pin and document using it
 * shows the new version at once (§8.4 "Replace"; media_blobs.updated_at). The ETag is
 * the SHA-256, so browsers fetch the new bytes on their next check (§11.4).
 * Only website images without consent records, and PDFs: see getLibraryItem.canReplace.
 * Because the swap is live at once, a file the website shows needs someone who may
 * publish without approval (liveChangesNeedAdmin); an editor can instead upload the new
 * file separately and choose it in each place, which goes through "Send for approval".
 * @returns {Promise<{ item: object, changed: boolean }>}
 */
export async function replaceLibraryFile(id, { data, thumb = null }, { user = null, req = null } = {}) {
  const mid = parseMediaId(id);
  const actor = actorOf(user, req);
  const { kind, info } = checkLibraryUpload(data, thumb);
  // A PDF may be (or become) a public document's file: the same check as Reports &
  // documents' uploads (R-DOCS PDF safety), before anything is stored (web-docs request 21).
  if (kind === 'document') checkPublicPdf(data);
  const needsAdmin = await liveChangesNeedAdmin(actor);
  const changed = await db.transaction(async (trx) => {
    const row = await trx('media as m').where('m.id', mid).whereNull('m.deleted_at').whereRaw(LIBRARY_FILE).forUpdate().first('m.*');
    if (!row) throw new HttpError(404, 'not_found', NOT_FOUND);
    assertFieldPhotoReachable(row, actor);
    if (row.kind === 'field_photo') {
      throw new HttpError(422, 'cannot_replace', 'Field photos can’t be replaced: each is the record of a visit, and its consent covers that exact picture. Upload a new image instead.');
    }
    if (row.kind !== kind) {
      throw new HttpError(422, 'wrong_type', row.kind === 'document' ? 'Replace a PDF with another PDF.' : 'Replace an image with another image (JPEG, PNG or WebP).');
    }
    const consents = await trx('media_consents').where({ media_id: mid }).count({ n: '*' }).first();
    if (Number(consents.n) > 0) {
      throw new HttpError(422, 'cannot_replace', 'This image has consent records linked to it, and they cover this exact picture. Upload the new image separately instead.');
    }
    if (row.sha256 === info.sha256) return false;
    if (needsAdmin) {
      // Only live uses count: a picture that is only in unpublished drafts reaches the
      // public through those drafts' own approval.
      const live = (await mediaUses(trx, mid)).filter((u) => u.live);
      if (live.length) {
        throw new HttpError(
          403,
          'approval_required',
          `This file is on the website now, on: ${listing(live.map((u) => u.label))}. Only people who can publish the website can replace it. ${REPLACE_INSTEAD[row.kind]}`,
          { usedOn: live.map(({ kind: useKind, id: useId, label, href }) => ({ kind: useKind, id: useId, label, href })) },
        );
      }
    }
    await trx('media')
      .where({ id: mid })
      .update({ mime_type: info.mimeType, width: info.width, height: info.height, byte_size: info.byteSize, sha256: info.sha256 });
    await trx('media_blobs')
      .where({ media_id: mid })
      .update({ data, thumb: kind === 'document' ? null : thumb?.length ? thumb : null, updated_at: trx.fn.now() });
    await audit(
      auditRequest(req, actor),
      {
        action: 'media.replace',
        entityType: 'media',
        entityId: mid,
        before: { mimeType: row.mime_type, width: row.width, height: row.height, byteSize: row.byte_size, sha256: row.sha256 },
        after: { mimeType: info.mimeType, width: info.width, height: info.height, byteSize: info.byteSize, sha256: info.sha256 },
      },
      trx,
    );
    return true;
  });
  // The CMS snapshot holds each picture's width and height for <img width height>.
  if (changed) clearCache();
  return { item: await getLibraryItem(mid, { consentDetails: can(actor, 'consent.manage') }), changed };
}

/** "a, b and c" */
function listing(parts) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/**
 * Soft-delete a file (§8.4): the row and bytes stay for the record, the library and
 * the public stop showing it. Refused while anything uses it (409 media_in_use, with
 * the places in details.usedOn), so a page never silently loses its picture.
 * The media row is locked first: a draft being saved elsewhere takes a key-share lock
 * on it through its foreign key, so the check and the delete can't interleave with
 * a new use.
 */
export async function deleteLibraryItem(id, { user = null, req = null } = {}) {
  const mid = parseMediaId(id);
  const actor = actorOf(user, req);
  await db.transaction(async (trx) => {
    const row = await trx('media as m').where('m.id', mid).whereNull('m.deleted_at').whereRaw(LIBRARY_FILE).forUpdate().first('m.*');
    if (!row) throw new HttpError(404, 'not_found', NOT_FOUND);
    assertFieldPhotoReachable(row, actor, { change: true });
    if (row.kind === 'field_photo' && isPerson(actor) && !can(actor, 'entries.review')) {
      throw new HttpError(403, 'forbidden', 'Only people who review field entries can delete a field photo: it is part of the visit’s record.');
    }
    const uses = await mediaUses(trx, mid);
    if (uses.length) {
      throw new HttpError(
        409,
        'media_in_use',
        `This can’t be deleted while it is used. It is used on: ${listing(uses.map((u) => u.label))}. Choose a different ${row.kind === 'document' ? 'file' : 'picture'} there first, then delete it.`,
        { usedOn: uses.map(({ kind, id: useId, label, href }) => ({ kind, id: useId, label, href })) },
      );
    }
    await trx('media').where({ id: mid }).update({ deleted_at: trx.fn.now() });
    await audit(
      auditRequest(req, actor),
      { action: 'media.delete', entityType: 'media', entityId: mid, before: { kind: row.kind, mimeType: row.mime_type, altText: row.alt_text, sha256: row.sha256 } },
      trx,
    );
  });
  // A project card with no chosen photo shows its newest usable one; a deleted photo
  // leaves that set now, not when the 30 s snapshot expires.
  clearCache();
}

// ---------------------------------------------------------------------------------
// Reports & documents: Website → Reports & documents (§8.6, public_documents; final
// polish R-DOCS, Julian's item 34). The sections (keys, public order, yearly or
// standing, headings) are one list in src/content/pages/reports.js, so the admin form,
// this zod enum, the public page and the database CHECK name the same seven.
//
// A document's GROUP is where Move up and Move down work and where the public page lists
// it: in a yearly section, the section and the year (period_year, else the year of
// document_date, else the year it was published, in staff time); in a standing section,
// the whole section. Inside a group: sort_order, then the date newest first, then id.

export const DOCUMENT_CATEGORIES = DOCUMENT_SECTION_KEYS;
/** Admin wording: the sections' default headings (the public page uses its CMS text). */
export const DOCUMENT_CATEGORY_LABELS = Object.freeze(Object.fromEntries(DOCUMENT_SECTIONS.map((s) => [s.category, s.text])));
const YEARLY_SECTIONS = new Set(DOCUMENT_SECTIONS.filter((s) => s.yearly).map((s) => s.category));
export const isYearlySection = (category) => YEARLY_SECTIONS.has(category);

/** The first year the form accepts; the last is next year (a report may run July to June). */
export const DOCUMENT_YEAR_MIN = 2000;
export const documentYearMax = (now = new Date()) => Number(todayIn(config.staffTz, now).slice(0, 4)) + 1;

const DOC_NOT_FOUND = 'We could not find that document. It may have been removed.';
const docIdSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

function parseDocumentId(value) {
  const r = docIdSchema.safeParse(value);
  if (!r.success) throw new HttpError(404, 'not_found', DOC_NOT_FOUND);
  return r.data;
}

// '' (an emptied form box) and null clear a field; undefined leaves it as it is.
const emptyToNull = (v) => (typeof v === 'string' && v.trim() === '' ? null : v);
// Plain text on one line: control characters and runs of white space become one space.
const oneLine = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim() : v);
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s) => ISO_DAY_RE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

const YEAR_FORMAT = 'Write the year as four digits, for example 2026.';
const DATE_FORMAT = 'Write the date as a day, month and year, for example 30 June 2026.';

export const documentSchema = z.object({
  title: z.preprocess(oneLine, z.string({ message: 'Write a title, for example “2026 annual report”.' }).min(1, 'Write a title, for example “2026 annual report”.').max(200, 'Use at most 200 characters.')),
  category: z.enum(DOCUMENT_CATEGORIES, { message: 'Choose the section this document goes in.' }),
  periodLabel: z.preprocess((v) => emptyToNull(oneLine(v)), z.string().max(60, 'Use at most 60 characters.').nullable().optional()),
  periodYear: z.preprocess(
    (v) => {
      const e = emptyToNull(typeof v === 'string' ? v.trim() : v);
      return typeof e === 'string' && /^\d{4}$/.test(e) ? Number(e) : e;
    },
    z.number({ message: YEAR_FORMAT }).int(YEAR_FORMAT).nullable().optional(),
  ),
  documentDate: z.preprocess((v) => emptyToNull(typeof v === 'string' ? v.trim() : v), z.string({ message: DATE_FORMAT }).refine(validDay, DATE_FORMAT).nullable().optional()),
  description: z.preprocess((v) => emptyToNull(oneLine(v)), z.string().max(300, 'Use at most 300 characters.').nullable().optional()),
  // A PDF already uploaded; an uploaded file wins when both are given.
  mediaId: z.preprocess(blank, z.guid('Choose a PDF from the list.').optional()),
});

/**
 * Parse a document's fields, with the rules that depend on more than one field or on
 * today: the year's range (2000 to next year), a yearly section needing a year (the
 * admin screen and the API ask for that; Data → Tables, the raw editor, does not), and
 * the date's range. Every problem is reported at once (one ZodError), so a form shows
 * them all together rather than one per round trip.
 * @returns {z.infer<typeof documentSchema>}
 */
function parseDocumentInput(input, { requireYear }) {
  const raw = input ?? {};
  const parsed = documentSchema.safeParse(raw);
  const issues = parsed.success ? [] : [...parsed.error.issues];
  const bad = new Set(issues.map((i) => String(i.path[0])));
  // Each field on its own, so the cross-field rules can run on the ones that are valid.
  const f = parsed.success ? parsed.data : Object.fromEntries(Object.entries(documentSchema.shape).map(([k, schema]) => [k, bad.has(k) ? undefined : schema.safeParse(raw[k]).data]));
  const max = documentYearMax();
  if (!bad.has('periodYear') && f.periodYear != null && (f.periodYear < DOCUMENT_YEAR_MIN || f.periodYear > max)) {
    issues.push({ code: 'custom', path: ['periodYear'], message: `Use a year from ${DOCUMENT_YEAR_MIN} to ${max}.` });
  }
  if (requireYear && !bad.has('periodYear') && f.periodYear == null && isYearlySection(f.category)) {
    issues.push({ code: 'custom', path: ['periodYear'], message: 'Write the year this document belongs to. A report for July 2025 to June 2026 goes under 2026.' });
  }
  if (!bad.has('documentDate') && f.documentDate && (Number(f.documentDate.slice(0, 4)) < DOCUMENT_YEAR_MIN || Number(f.documentDate.slice(0, 4)) > max)) {
    issues.push({ code: 'custom', path: ['documentDate'], message: `Use a date from ${DOCUMENT_YEAR_MIN} to the end of ${max}.` });
  }
  if (issues.length) throw new z.ZodError(issues);
  return f;
}

/** "850 KB" under 1 MB, "1.2 MB" above (R-DOCS: a reader on paid data sees it before tapping). */
export function fileSizeText(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '';
  const kb = Math.max(1, Math.round(n / 1024));
  if (kb < 1024) return `${kb} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
}

/** The day a document is dated: its own date, else the day it was published (staff time). */
export function documentDay(row) {
  if (row.document_date) return row.document_date;
  return row.published_at ? toStaffDay(new Date(row.published_at)) : null;
}

/** The year group of a document in a yearly section (null when nothing gives one). */
export function documentYear(row) {
  if (row.period_year != null) return Number(row.period_year);
  const day = documentDay(row);
  return day ? Number(day.slice(0, 4)) : null;
}

/** The group a document moves in: section + year, or the whole standing section. */
export function documentGroupKey(row) {
  return isYearlySection(row.category) ? `${row.category}:${documentYear(row) ?? 'none'}` : `${row.category}:all`;
}

/** Order inside a group: sort_order, then the date newest first, then the newest id. */
export function compareInGroup(a, b) {
  return (a.sort_order ?? 0) - (b.sort_order ?? 0) || (documentDay(b) ?? '').localeCompare(documentDay(a) ?? '') || Number(b.id) - Number(a.id);
}

const SECTION_INDEX = new Map(DOCUMENT_SECTION_KEYS.map((k, i) => [k, i]));

/** Section order, then year newest first (no year last), then the group's order. */
export function compareDocuments(a, b) {
  const s = (SECTION_INDEX.get(a.category) ?? 99) - (SECTION_INDEX.get(b.category) ?? 99);
  if (s) return s;
  if (isYearlySection(a.category)) {
    const ya = documentYear(a) ?? -1;
    const yb = documentYear(b) ?? -1;
    if (ya !== yb) return yb - ya;
  }
  return compareInGroup(a, b);
}

function toDocument(d) {
  const day = documentDay(d);
  const year = isYearlySection(d.category) ? documentYear(d) : null;
  return {
    id: d.id,
    title: d.title,
    category: d.category,
    categoryLabel: DOCUMENT_CATEGORY_LABELS[d.category] ?? d.category,
    isYearly: isYearlySection(d.category),
    periodLabel: d.period_label,
    periodYear: d.period_year ?? null,
    documentDate: d.document_date ?? null,
    description: d.description ?? null,
    sortOrder: d.sort_order ?? 0,
    // The year group (yearly sections) and the day the public page says it is dated.
    year,
    day,
    dayText: day ? formatDay(day) : null,
    mediaId: d.media_id,
    byteSize: d.byte_size,
    sizeText: fileSizeText(d.byte_size),
    isPublished: d.is_published,
    publishedAt: d.published_at,
    publishedByName: d.published_by_name ?? null,
    isExample: d.is_example ?? false,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
    url: `/media/${d.media_id}`,
  };
}

function documentsQuery(conn) {
  return conn('public_documents as d')
    .join('media as m', 'm.id', 'd.media_id')
    .leftJoin('users as pb', 'pb.id', 'd.published_by')
    .select('d.*', 'm.byte_size', 'm.is_example', conn.raw('coalesce(pb.display_name, pb.email) as published_by_name'));
}

/**
 * Every document for Website → Reports & documents, as the public page orders them:
 * section, then year (newest first), then the group's order. Each row says whether
 * Move up and Move down can move it (`canMoveUp`, `canMoveDown`).
 */
export async function listDocuments() {
  const rows = (await documentsQuery(db)).sort(compareDocuments);
  return rows.map((r, i) => {
    const key = documentGroupKey(r);
    return { ...toDocument(r), groupKey: key, canMoveUp: i > 0 && documentGroupKey(rows[i - 1]) === key, canMoveDown: i < rows.length - 1 && documentGroupKey(rows[i + 1]) === key };
  });
}

export async function getDocument(id) {
  const row = await documentsQuery(db).where('d.id', parseDocumentId(id)).first();
  if (!row) throw new HttpError(404, 'not_found', DOC_NOT_FOUND);
  return toDocument(row);
}

/** PDFs a document can point at: library documents, not deleted, not board files. */
export async function listDocumentFiles() {
  const rows = await db('media as m')
    .where('m.kind', 'document')
    .whereNull('m.deleted_at')
    .whereRaw(NOT_BOARD_FILE)
    .orderBy([{ column: 'm.created_at', order: 'desc' }, { column: 'm.id' }])
    .limit(200)
    .select('m.id', 'm.alt_text', 'm.caption', 'm.byte_size', 'm.created_at', db.raw('(select d.title from public_documents d where d.media_id = m.id order by d.id limit 1) as document_title'));
  return rows.map((r) => ({ id: r.id, label: r.alt_text || r.caption || r.document_title || 'PDF with no description', byteSize: r.byte_size, sizeText: fileSizeText(r.byte_size), createdAt: r.created_at }));
}

/**
 * The PDF a document form names: a new upload (checked, then stored now, in `trx`) or
 * a library file. A library file is checked the same way when it becomes the
 * document's PDF (review 2026-12-02: a published document shows it at once, and
 * library uploads are not checked), not when it is the one the document already has.
 * `tagged` is false for an untagged PDF, null when no new PDF was chosen.
 */
async function documentFile(trx, actor, req, { file, mediaId, currentMediaId = null }) {
  if (file?.length) {
    const { kind, info } = checkLibraryUpload(file);
    if (kind !== 'document') throw new HttpError(422, 'wrong_type', 'Reports and documents must be PDF files. Choose a PDF.', { field: 'file' });
    // R-DOCS PDF safety: refused before anything is stored, so a refusal leaves no row.
    const { tagged } = checkPublicPdf(file);
    const existing = await trx('media as m').where({ 'm.sha256': info.sha256, 'm.kind': 'document' }).whereNull('m.deleted_at').whereRaw(NOT_BOARD_FILE).first('m.id');
    if (existing) return { id: existing.id, tagged };
    const { id } = await insertMedia(
      trx,
      { kind: 'document', mime_type: info.mimeType, byte_size: info.byteSize, sha256: info.sha256, people_in_photo: 'none', review_status: 'approved', uploaded_by: actor.id, is_example: false },
      { data: file },
    );
    await audit(auditRequest(req, actor), { action: 'media.upload', entityType: 'media', entityId: id, after: { kind: 'document', mimeType: info.mimeType, byteSize: info.byteSize, sha256: info.sha256 } }, trx);
    return { id, tagged };
  }
  if (mediaId) {
    const ok = await trx('media as m').where({ 'm.id': mediaId, 'm.kind': 'document' }).whereNull('m.deleted_at').whereRaw(NOT_BOARD_FILE).first('m.id');
    if (!ok) throw new HttpError(422, 'media_not_found', 'That PDF was not found. It may have been deleted.', { field: 'mediaId' });
    if (mediaId === currentMediaId) return { id: mediaId, tagged: null };
    const blob = await trx('media_blobs').where({ media_id: mediaId }).first('data');
    try {
      const { tagged } = checkPublicPdf(blob?.data ?? null);
      return { id: mediaId, tagged };
    } catch (err) {
      // The same refusal, pointed at the box where the PDF was chosen.
      if (err instanceof HttpError && err.details?.field === 'file') throw new HttpError(err.status, err.code, err.message, { field: 'mediaId' });
      throw err;
    }
  }
  return { id: null, tagged: null };
}

/**
 * Add a document (not on the website until someone puts it there). The PDF is uploaded
 * with the form or chosen from the PDFs already uploaded.
 * @param {object} input documentSchema fields
 * @param {{ file?: Buffer|null, user?: object, req?: import('express').Request, requireYear?: boolean }} opts
 *   requireYear: a yearly section needs a year (the admin screen and the API)
 * @returns {Promise<object>} the document; `untaggedPdf: true` when the uploaded PDF has no tags
 */
export async function createDocument(input, { file = null, user = null, req = null, requireYear = false } = {}) {
  const actor = actorOf(user, req);
  const f = parseDocumentInput(input, { requireYear });
  let tagged = null;
  const id = await db.transaction(async (trx) => {
    const pdf = await documentFile(trx, actor, req, { file, mediaId: f.mediaId });
    if (!pdf.id) throw new HttpError(422, 'file_missing', 'Choose a PDF to upload, or pick one of the PDFs already uploaded.', { field: 'file' });
    tagged = pdf.tagged;
    const values = {
      title: f.title,
      category: f.category,
      period_label: f.periodLabel ?? null,
      period_year: f.periodYear ?? null,
      document_date: f.documentDate ?? null,
      description: f.description ?? null,
      media_id: pdf.id,
      is_published: false,
    };
    const [row] = await trx('public_documents').insert(values).returning('id');
    await audit(
      auditRequest(req, actor),
      {
        action: 'document.create',
        entityType: 'public_document',
        entityId: row.id,
        after: { title: f.title, category: f.category, periodLabel: values.period_label, periodYear: values.period_year, documentDate: values.document_date, description: values.description, mediaId: pdf.id },
      },
      trx,
    );
    return row.id;
  });
  return { ...(await getDocument(id)), untaggedPdf: tagged === false };
}

export const DOCUMENT_LIVE_MESSAGE =
  'This document is on the website. Only people who can publish the website can change a published document.';

const UPDATE_COLUMNS = { title: 'title', category: 'category', periodLabel: 'period_label', periodYear: 'period_year', documentDate: 'document_date', description: 'description' };

/**
 * Change a document's title, section, year, period, date, description or file. A field
 * left out (undefined) stays as it is; '' or null clears an optional one. requireYear
 * (the screen and the API) asks for a year in a yearly section when the section or the
 * year is sent. A new PDF, uploaded or chosen, is checked (checkPublicPdf). A published
 * one stays published, so the change is public at once: only someone who may publish
 * can make one (liveChangesNeedAdmin; 403 approval_required). Moving it to another
 * group (section or year) puts it first-by-date there (sort_order 0).
 */
export async function updateDocument(id, input, { file = null, user = null, req = null, requireYear = false } = {}) {
  const did = parseDocumentId(id);
  const actor = actorOf(user, req);
  const needsAdmin = await liveChangesNeedAdmin(actor);
  let tagged = null;
  await db.transaction(async (trx) => {
    // The row lock also holds is_published still: an admin publishing the document
    // meanwhile waits, so an edit can't land on a document that just went live.
    const row = await trx('public_documents').where({ id: did }).forUpdate().first();
    if (!row) throw new HttpError(404, 'not_found', DOC_NOT_FOUND);
    const given = input ?? {};
    const current = { title: row.title, category: row.category, periodLabel: row.period_label, periodYear: row.period_year, documentDate: row.document_date, description: row.description };
    const merged = Object.fromEntries(Object.keys(current).map((k) => [k, given[k] === undefined ? current[k] : given[k]]));
    // The year rule applies when the section or the year is part of the change, so a
    // change that leaves both out (a title-only PATCH) still works on an older row of a
    // yearly section that has no year (review 2026-12-02; nothing was backfilled).
    const yearInPlay = given.category !== undefined || given.periodYear !== undefined;
    const f = parseDocumentInput({ ...merged, mediaId: given.mediaId }, { requireYear: requireYear && yearInPlay });
    const pdf = await documentFile(trx, actor, req, { file, mediaId: f.mediaId, currentMediaId: row.media_id });
    tagged = pdf.tagged;
    const next = Object.fromEntries(Object.entries(UPDATE_COLUMNS).map(([k, col]) => [col, f[k] ?? null]));
    next.media_id = pdf.id ?? row.media_id;
    const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => row[k] !== v));
    if (!Object.keys(changed).length) return;
    // Refused after the comparison, so saving an unchanged form still succeeds; a PDF
    // uploaded with the refused form is rolled back with the transaction.
    if (row.is_published && needsAdmin) throw new HttpError(403, 'approval_required', DOCUMENT_LIVE_MESSAGE);
    if (documentGroupKey({ ...row, ...changed }) !== documentGroupKey(row)) changed.sort_order = 0;
    await trx('public_documents').where({ id: did }).update(changed);
    await audit(
      auditRequest(req, actor),
      { action: 'document.update', entityType: 'public_document', entityId: did, before: Object.fromEntries(Object.keys(changed).map((k) => [k, row[k]])), after: changed },
      trx,
    );
  });
  return { ...(await getDocument(did)), untaggedPdf: tagged === false };
}

/**
 * Put a document on the website (§8.6; audited, §15). Its stored PDF is checked again
 * first (R-DOCS: a library PDF chosen by id, or a row written before the check, gets
 * the same check as an upload). Only someone who may publish the website does it.
 * @returns {Promise<{ changed: boolean, document: object }>}
 */
export async function publishDocument(id, { user = null, req = null } = {}) {
  const did = parseDocumentId(id);
  const actor = actorOf(user, req);
  if (await liveChangesNeedAdmin(actor)) {
    throw new HttpError(403, 'approval_required', 'Only people who can publish the website put documents on it. Ask an admin to publish this one.');
  }
  const changed = await setPublished(did, true, actor, req);
  return { changed, document: await getDocument(did) };
}

/** Take a document off the website; its PDF answers 404 publicly at once. */
export async function unpublishDocument(id, { user = null, req = null } = {}) {
  const did = parseDocumentId(id);
  const actor = actorOf(user, req);
  const changed = await setPublished(did, false, actor, req);
  return { changed, document: await getDocument(did) };
}

async function setPublished(did, publish, actor, req) {
  return db.transaction(async (trx) => {
    const row = await trx('public_documents').where({ id: did }).forUpdate().first();
    if (!row) throw new HttpError(404, 'not_found', DOC_NOT_FOUND);
    if (row.is_published === publish) return false;
    if (publish) {
      const file = await trx('media as m').join('media_blobs as b', 'b.media_id', 'm.id').where('m.id', row.media_id).whereNull('m.deleted_at').first('m.id', 'b.data');
      if (!file) throw new HttpError(422, 'media_not_found', 'This document’s PDF was deleted. Choose another file first.');
      checkPublicPdf(file.data);
    }
    // published_at/by keep the last publication when taken down: the list says when it
    // was last on the page, and the audit log has the full history.
    const update = publish ? { is_published: true, published_at: trx.fn.now(), published_by: actor.id } : { is_published: false };
    await trx('public_documents').where({ id: did }).update(update);
    await audit(
      auditRequest(req, actor),
      {
        action: publish ? 'document.publish' : 'document.unpublish',
        entityType: 'public_document',
        entityId: did,
        before: { isPublished: row.is_published, title: row.title, mediaId: row.media_id },
        after: { isPublished: publish },
      },
      trx,
    );
    return true;
  });
}

/**
 * Move a document one place up or down inside its group (section + year, or a standing
 * section). The group is renumbered 1..n in one transaction under row locks (the whole
 * section, locked in id order so two moves can't deadlock) and audited
 * `document.reorder` with the positions before and after. A group holding a published
 * document changes the public page, so it needs website.publish. At either end it is
 * a no-op (`moved: false`).
 * @param {number|string} id
 * @param {'up'|'down'} direction
 * @returns {Promise<{ moved: boolean, document: object }>}
 */
export async function moveDocument(id, direction, { user = null, req = null } = {}) {
  const did = parseDocumentId(id);
  if (direction !== 'up' && direction !== 'down') throw new HttpError(422, 'bad_direction', 'Choose Move up or Move down.', { field: 'direction' });
  const actor = actorOf(user, req);
  const needsAdmin = await liveChangesNeedAdmin(actor);
  const moved = await db.transaction(async (trx) => {
    const target = await trx('public_documents').where({ id: did }).first('category');
    if (!target) throw new HttpError(404, 'not_found', DOC_NOT_FOUND);
    const rows = await trx('public_documents')
      .where({ category: target.category })
      .orderBy('id')
      .forUpdate()
      .select('id', 'title', 'category', 'period_year', 'document_date', 'published_at', 'is_published', 'sort_order');
    const me = rows.find((r) => Number(r.id) === did);
    if (!me) throw new HttpError(409, 'changed_since', 'This document was moved to another section meanwhile. Reload the list and try again.');
    const key = documentGroupKey(me);
    const group = rows.filter((r) => documentGroupKey(r) === key).sort(compareInGroup);
    if (needsAdmin && group.some((r) => r.is_published)) throw new HttpError(403, 'approval_required', DOCUMENT_LIVE_MESSAGE);
    const from = group.findIndex((r) => Number(r.id) === did);
    const to = direction === 'up' ? from - 1 : from + 1;
    if (to < 0 || to >= group.length) return false;
    const before = group.map((r) => Number(r.id));
    [group[from], group[to]] = [group[to], group[from]];
    for (const [i, r] of group.entries()) {
      if (r.sort_order !== i + 1) await trx('public_documents').where({ id: r.id }).update({ sort_order: i + 1 });
    }
    await audit(
      auditRequest(req, actor),
      {
        action: 'document.reorder',
        entityType: 'public_document',
        entityId: did,
        before: { title: me.title, position: from + 1, order: before },
        after: { position: to + 1, order: group.map((r) => Number(r.id)) },
      },
      trx,
    );
    return true;
  });
  return { moved, document: await getDocument(did) };
}

/**
 * Remove a document from the list (§15 "deletions" are audited). Its PDF stays in the
 * media library, unused, and can be chosen again. There is no Recently deleted (D2:
 * projects only).
 */
export async function deleteDocument(id, { user = null, req = null } = {}) {
  const did = parseDocumentId(id);
  const actor = actorOf(user, req);
  await db.transaction(async (trx) => {
    const row = await trx('public_documents').where({ id: did }).forUpdate().first();
    if (!row) throw new HttpError(404, 'not_found', DOC_NOT_FOUND);
    await trx('public_documents').where({ id: did }).del();
    await audit(
      auditRequest(req, actor),
      {
        action: 'document.delete',
        entityType: 'public_document',
        entityId: did,
        before: { title: row.title, category: row.category, periodLabel: row.period_label, periodYear: row.period_year, documentDate: row.document_date, description: row.description, mediaId: row.media_id, isPublished: row.is_published },
      },
      trx,
    );
  });
}
