// PDF safety for Reports & documents (final polish R-DOCS, Julian's item 34). A PDF put
// on the public website must be a plain document: nothing that runs, launches, carries
// other files or submits forms when a visitor opens it. Run on every new or replacing
// upload for a document, and again at publish on the stored bytes (that second run
// covers a library PDF chosen by id and rows written before this check existed).
//
// What is refused (422):
//   - pdf_encrypted: an /Encrypt dictionary. Its streams cannot be read, so nothing in
//     them can be checked. "Print → Save as PDF" makes an unlocked copy.
//   - pdf_active_content: any of the names in ACTIVE_NAMES, matched as whole names
//     after decoding #xx escapes (/J#61vaScript is /JavaScript), in the raw bytes and in
//     every /FlateDecode stream, so a name hidden in an object stream is found too.
//     /OpenAction and /URI alone are ordinary (open at page 1, a web link) and pass.
//   - pdf_unreadable: an object stream (/Type /ObjStm) that cannot be decoded, more
//     inflated data than INFLATE_BUDGET (a "zip bomb" is stopped there; memory stays
//     bounded because zlib is given maxOutputLength), or more than MAX_STREAMS streams
//     (the time a check takes stays bounded too).
// What is noted but saved: an untagged PDF (no /StructTreeRoot and no /MarkInfo with
// /Marked true): screen readers read it poorly, so the admin is told to prefer a PDF
// exported with tags from Word or Google Docs.
//
// This is a conservative scan, not a PDF parser: a name that only appears inside a
// text string is refused too. Pages, fonts and images are never interpreted.

import zlib from 'node:zlib';
import { HttpError } from '../middleware/errors.js';

/** Names that make a PDF do something when opened (R-DOCS "Active content"). */
export const ACTIVE_NAMES = Object.freeze(['JavaScript', 'JS', 'Launch', 'EmbeddedFile', 'EmbeddedFiles', 'FileAttachment', 'RichMedia', 'XFA', 'SubmitForm', 'ImportData']);
const ACTIVE = new Set(ACTIVE_NAMES);

/** The most inflated bytes one check may produce, over all streams together. */
export const INFLATE_BUDGET = 48 * 1024 * 1024;
/** The most streams one file may hold (a long Word report has a few hundred). */
export const MAX_STREAMS = 20_000;
const DICT_WINDOW = 2048;

export const PDF_MESSAGES = Object.freeze({
  pdf_encrypted:
    'This PDF is password-protected or locked, so it can’t be checked or published. Open it, choose Print, then “Save as PDF” to make an unlocked copy, and upload that.',
  pdf_active_content:
    'This PDF contains parts that run or open other files (scripts, attachments, forms that send data, or media). Export the document again as a plain PDF (in Word or Google Docs: File, then Download or Save as PDF) and upload that.',
  pdf_unreadable: 'This PDF couldn’t be read all the way through to check it is safe to publish. Export the document again as a PDF and upload that.',
});

/** The flash note for an untagged PDF (saved anyway). */
export const UNTAGGED_NOTE =
  'This PDF has no tags, so screen readers may read it poorly. If you can, export it again from Word or Google Docs with tags turned on (in Word: Save as PDF, Options, “Document structure tags for accessibility”) and replace the file.';

// PDF names: "/" then regular characters (not white space, not a delimiter).
// White space: NUL, TAB, LF, FF, CR, SP. Delimiters: ( ) < > [ ] { } / %.
const NAME_RE = /\/([^\x00\t\n\f\r ()<>[\]{}/%]*)/g;

function decodeName(raw) {
  if (!raw.includes('#')) return raw;
  return raw.replace(/#([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/** Every PDF name in a latin1 string, decoded. */
function* namesIn(text) {
  for (const m of text.matchAll(NAME_RE)) yield decodeName(m[1]);
}

const refuse = (code) => new HttpError(422, code, PDF_MESSAGES[code], { field: 'file' });

/** True when the dictionary text names `name` as a whole name (after #xx decoding). */
function dictHasName(dict, name) {
  for (const n of namesIn(dict)) if (n === name) return true;
  return false;
}

/** The /Filter of a stream's dictionary: the filter names listed, in order. */
function filtersOf(dict) {
  const decoded = decodeName(dict);
  if (!dictHasName(decoded, 'Filter')) return [];
  const m = /\/Filter\s*(\[[^\]]*\]|\/[^\x00\t\n\f\r ()<>[\]{}/%]+)/.exec(decoded);
  // A /Filter whose value can't be read counts as an unknown filter.
  return m ? [...namesIn(m[1])] : ['?'];
}

/**
 * Each stream in the file: its dictionary text (from the "obj" before it) and its raw
 * bytes. The data runs to the next "endstream", which also covers a wrong /Length.
 * @param {Buffer} buf
 */
function* streamsIn(buf) {
  let pos = 0;
  for (;;) {
    const at = buf.indexOf('stream', pos, 'latin1');
    if (at < 0) return;
    pos = at + 6;
    // "endstream" contains "stream"; skip it.
    if (at >= 3 && buf.toString('latin1', at - 3, at) === 'end') continue;
    let start = at + 6;
    if (buf[start] === 0x0d) start += 1;
    if (buf[start] === 0x0a) start += 1;
    else if (buf[start - 1] !== 0x0d) continue; // the keyword must end its line
    const end = buf.indexOf('endstream', start, 'latin1');
    if (end < 0) return;
    // The dictionary sits just before the keyword; look back a bounded distance only, so
    // a file of many tiny streams can't make each search scan the whole file.
    const windowFrom = Math.max(0, at - DICT_WINDOW);
    const objAt = buf.subarray(windowFrom, at).lastIndexOf('obj', undefined, 'latin1');
    const dict = buf.toString('latin1', objAt >= 0 ? windowFrom + objAt + 3 : windowFrom, at);
    let stop = end;
    if (buf[stop - 1] === 0x0a) stop -= 1;
    if (buf[stop - 1] === 0x0d) stop -= 1;
    yield { dict, data: buf.subarray(start, Math.max(start, stop)) };
    pos = end + 9;
  }
}

/**
 * Check a PDF before it goes on the public website.
 * @param {Buffer} buf the file's bytes (already sniffed as %PDF- by detectType)
 * @param {{ budget?: number }} [opts] inflate budget in bytes (tests use a small one)
 * @returns {{ tagged: boolean }} whether the PDF is tagged for screen readers
 * @throws {HttpError} 422 pdf_encrypted | pdf_active_content | pdf_unreadable
 */
export function checkPublicPdf(buf, { budget = INFLATE_BUDGET } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 5 || buf.toString('latin1', 0, 5) !== '%PDF-') throw refuse('pdf_unreadable');
  const raw = buf.toString('latin1');

  // Encryption first: an encrypted file's streams are unreadable, so their names can't
  // be trusted either way. The /Encrypt entry sits in the trailer or in the xref
  // stream's dictionary, and neither is ever compressed.
  for (const n of namesIn(raw)) if (n === 'Encrypt') throw refuse('pdf_encrypted');

  const texts = [raw];
  let left = budget;
  let streams = 0;
  for (const { dict, data } of streamsIn(buf)) {
    if (++streams > MAX_STREAMS) throw refuse('pdf_unreadable');
    const filters = filtersOf(dict);
    const isObjStm = dictHasName(dict, 'ObjStm');
    // Pictures hold pixels, not objects: skipping them keeps a photo-heavy report
    // inside the budget.
    if (!isObjStm && dictHasName(dict, 'Image')) continue;
    if (!filters.length) continue; // not compressed: the raw scan already read it
    if (filters.length !== 1 || filters[0] !== 'FlateDecode') {
      // Objects packed with another filter (or several) can't be checked.
      if (isObjStm) throw refuse('pdf_unreadable');
      continue;
    }
    let out;
    try {
      out = zlib.inflateSync(data, { maxOutputLength: Math.max(1, left) });
    } catch (err) {
      if (err?.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) throw refuse('pdf_unreadable');
      // A damaged page or font stream is the viewer's problem, not a hiding place;
      // a damaged object stream could hide anything.
      if (isObjStm) throw refuse('pdf_unreadable');
      continue;
    }
    left -= out.length;
    if (left <= 0) throw refuse('pdf_unreadable');
    texts.push(out.toString('latin1'));
  }

  let structTree = false;
  for (const text of texts) {
    for (const n of namesIn(text)) {
      if (ACTIVE.has(n)) throw refuse('pdf_active_content');
      if (n === 'StructTreeRoot') structTree = true;
    }
  }
  const marked = texts.some((t) => /\/MarkInfo\s*<<[^>]*\/Marked\s+true/.test(t));
  return { tagged: structTree || marked };
}
