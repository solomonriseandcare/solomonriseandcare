// PDF safety for Reports & documents (final polish R-DOCS, Julian's item 34). A PDF put
// on the public website must be a plain document: nothing that runs, launches, carries
// other files or submits forms when a visitor opens it. Run on every new or replacing
// upload for a document, on a library PDF chosen for a document, and again at publish on
// the stored bytes (that last run covers rows written before this check existed).
//
// What is refused (422):
//   - pdf_encrypted: an /Encrypt dictionary. Its streams cannot be read, so nothing in
//     them can be checked. "Print → Save as PDF" makes an unlocked copy.
//   - pdf_active_content: any of the names in ACTIVE_NAMES, matched as whole names
//     after decoding #xx escapes (/J#61vaScript is /JavaScript), in the raw bytes and in
//     every decoded stream, so a name hidden in an object stream is found too.
//     /OpenAction and /URI alone are ordinary (open at page 1, a web link) and pass.
//   - pdf_unreadable: a stream whose dictionary can't be read for certain; a stream that
//     could hold objects that can't be decoded; more decoded data than INFLATE_BUDGET (a
//     "zip bomb" is stopped there; memory stays bounded because zlib is given
//     maxOutputLength); more than MAX_STREAMS streams or MAX_NAMES names. Every part of
//     the check is linear in the file's size, so its time stays bounded too.
// What is noted but saved: an untagged PDF (no /StructTreeRoot and no /MarkInfo with
// /Marked true): screen readers read it poorly, so the admin is told to prefer a PDF
// exported with tags from Word or Google Docs.
//
// This is a conservative scan, not a PDF parser: a name that only appears inside a
// text string is refused too, and so is any shape a viewer might read differently from
// this file. Pages, fonts and images are never interpreted.
//
// A side effect of scanning the raw bytes: the binary data of a picture or a compressed
// stream is scanned as if it were PDF syntax, so random bytes that happen to read
// "/JS" followed by a space or delimiter refuse the file as pdf_active_content. The
// chance is a few in a billion per byte, which adds up to a few percent for a 10 MB
// photo-heavy report, and re-exporting the same pictures gives the same bytes.
//
// Callers: services/media.js (documentFile when a PDF is uploaded or chosen for a
// document, replaceLibraryFile for a PDF, setPublished at publish). Pure and
// synchronous: no database, no files, no network; it either returns or throws.
//
// Flow of checkPublicPdf: 1) scan every name in the raw bytes (Encrypt first, then the
// active names, and the tag marks); 2) walk every stream a viewer could read
// (streamsIn), refuse unclear dictionaries, decode Flate streams within the budget and
// scan the decoded bytes for active names too; 3) return whether the PDF is tagged.
//
// How streams are found (review, 2026-12-02). Viewers reach an object stream through the
// cross-reference data, not by its /Type and not by reading the file in order, so every
// whole-word "stream" after a dictionary is looked at, also one inside another stream's
// data. Its dictionary must be the one a viewer reads: parsed strictly from the nearest
// "N G obj" that starts a line, ending right before the keyword, with no comment, no
// stray keyword, no repeated key that decides how the data is read; anything else is
// refused (pdf_unreadable). A stream that could hold objects (it has /N, /First or a
// /Type other than a plain name that is not /ObjStm: every viewer needs /N) must be
// uncompressed or /FlateDecode, with a PNG or TIFF predictor undone; any other filter
// is refused. Pictures (/Subtype /Image and none of those) are not decoded. Other
// streams (pages, fonts) are decoded when they are /FlateDecode and scanned too; a
// damaged one is skipped, since no viewer reads objects from it.

import zlib from 'node:zlib';
import { HttpError } from '../middleware/errors.js';

/** Names that make a PDF do something when opened (R-DOCS "Active content"). */
export const ACTIVE_NAMES = Object.freeze(['JavaScript', 'JS', 'Launch', 'EmbeddedFile', 'EmbeddedFiles', 'FileAttachment', 'RichMedia', 'XFA', 'SubmitForm', 'ImportData']);
const ACTIVE = new Set(ACTIVE_NAMES);

/**
 * The most decoded bytes one check may produce, over all streams together. Pictures are
 * not decoded, so this is pages, fonts and object streams: a 10 MB report uses a few MB.
 */
export const INFLATE_BUDGET = 32 * 1024 * 1024;
/** The most streams one file may hold (a long Word report has a few hundred). */
export const MAX_STREAMS = 20_000;
/** The most names one check reads (raw bytes and decoded streams together). */
export const MAX_NAMES = 4_000_000;
/** How far before "stream" its "N G obj" may start. */
const HEADER_WINDOW = 64 * 1024;
/** How deeply a stream dictionary's arrays and dictionaries may nest. */
const MAX_DEPTH = 32;
/** The longest raw name that can still decode to one looked for (#xx is 3 bytes). */
const MAX_INTERESTING_NAME = 3 * 'StructTreeRoot'.length;
/** /MarkInfo entries looked at for /Marked true (only the untagged note depends on it). */
const MAX_MARKINFO_CHECKS = 100;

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

// Every refusal is a 422 pointed at the form's file box; services/media.js re-points it
// at the PDF picker when the PDF was chosen rather than uploaded.
const refuse = (code) => new HttpError(422, code, PDF_MESSAGES[code], { field: 'file' });

// Byte classes. White space: NUL, TAB, LF, FF, CR, SP. Delimiters: ( ) < > [ ] { } / %.
const REGULAR = 0;
const SPACE = 1;
const CLASS = new Uint8Array(256);
for (const c of [0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]) CLASS[c] = SPACE;
for (const c of '()<>[]{}/%') CLASS[c.charCodeAt(0)] = 2;
const isRegular = (c) => c !== undefined && CLASS[c] === REGULAR;
const isSpace = (c) => c !== undefined && CLASS[c] === SPACE;
const isDigit = (c) => c >= 0x30 && c <= 0x39;
const isEol = (c) => c === 0x0a || c === 0x0d;
const isHex = (c) => isDigit(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);

/** A PDF name's text with its #xx escapes undone (/J#61vaScript reads as JavaScript). */
function decodeName(raw) {
  if (!raw.includes('#')) return raw;
  return raw.replace(/#([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

// First bytes (raw) of the names looked for; '#' because any letter may be escaped.
const FIRST = new Uint8Array(256);
for (const n of [...ACTIVE_NAMES, 'Encrypt', 'StructTreeRoot', 'MarkInfo']) FIRST[n.charCodeAt(0)] = 1;
FIRST[0x23] = 1;
// "/MarkInfo << … /Marked true … >>" within the next 256 characters: the second way a
// PDF says it is tagged. Bounded, so it can't be made to search far.
const MARKED_TRUE = /^[\0\t\n\f\r ]*<<[^>]{0,256}?\/Marked[\0\t\n\f\r ]+true(?![^\0\t\n\f\r ()<>[\]{}/%])/;

/**
 * Read every PDF name in `buf` once, left to right (linear: each byte is looked at a
 * bounded number of times; /MarkInfo looks at most 300 bytes ahead, at most 100 times).
 * @param {Buffer} buf raw file bytes or a decoded stream
 * @param {{ names: number, active: boolean, encrypt: boolean, tagged: boolean, markChecks: number }} found
 */
function scanNames(buf, found) {
  const len = buf.length;
  // Jump from "/" to "/" with indexOf (fast native search); a name runs from the
  // slash to the next white-space or delimiter byte.
  let i = buf.indexOf(0x2f);
  while (i !== -1) {
    let j = i + 1;
    while (j < len && CLASS[buf[j]] === REGULAR) j += 1;
    if (++found.names > MAX_NAMES) throw refuse('pdf_unreadable');
    const n = j - i - 1;
    // Only names that could be one we look for are decoded: the right length and a
    // first byte that starts one of them (or "#", an escape). Everything else is
    // skipped without making a string, which keeps a large file fast.
    if (n >= 2 && n <= MAX_INTERESTING_NAME && FIRST[buf[i + 1]]) {
      const name = decodeName(buf.toString('latin1', i + 1, j));
      if (ACTIVE.has(name)) found.active = true;
      else if (name === 'Encrypt') found.encrypt = true;
      else if (name === 'StructTreeRoot') found.tagged = true;
      else if (name === 'MarkInfo' && !found.tagged && found.markChecks < MAX_MARKINFO_CHECKS) {
        found.markChecks += 1;
        if (MARKED_TRUE.test(buf.toString('latin1', j, Math.min(len, j + 300)))) found.tagged = true;
      }
    }
    i = j < len ? buf.indexOf(0x2f, j) : -1;
  }
}

// ---------------------------------------------------------------------------------
// A strict reader for one stream dictionary. Anything a viewer might read another way
// (a comment, a stray keyword, a lone ">", a bad hex string, too deep) is "unsure".

// Thrown inside parseStreamDict when the dictionary can't be read for certain; streamsIn
// turns it into pdf_unreadable. A class of its own so a real bug (a TypeError) is never
// mistaken for "unsure" and swallowed.
class Unsure extends Error {}

/**
 * Parse the dictionary that starts after `from` (white space, then "<<") and must end
 * exactly at `to` (just after its ">>").
 * @returns {Array<[string, {t: string, v?: any}]>} its entries in order: [key, value]
 */
function parseStreamDict(buf, from, to) {
  let i = from;
  const fail = () => {
    throw new Unsure();
  };
  const skip = () => {
    while (i < to && isSpace(buf[i])) i += 1;
  };
  const token = () => {
    const s = i;
    while (i < to && isRegular(buf[i])) i += 1;
    return buf.toString('latin1', s, i);
  };
  const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
  const INT = /^\d+$/;

  function dict(depth) {
    if (depth > MAX_DEPTH) fail();
    i += 2; // <<
    const entries = [];
    for (;;) {
      skip();
      if (i >= to) fail();
      if (buf[i] === 0x3e && buf[i + 1] === 0x3e) {
        i += 2;
        return entries;
      }
      if (buf[i] !== 0x2f) fail(); // a key must be a name
      i += 1;
      const key = decodeName(token());
      entries.push([key, value(depth)]);
    }
  }

  function value(depth) {
    skip();
    if (i >= to) fail();
    const c = buf[i];
    if (c === 0x3c && buf[i + 1] === 0x3c) return { t: 'dict', v: dict(depth + 1) };
    if (c === 0x3c) {
      for (i += 1; i < to && buf[i] !== 0x3e; i += 1) if (!isSpace(buf[i]) && !isHex(buf[i])) fail();
      if (i >= to) fail();
      i += 1;
      return { t: 'hex' };
    }
    if (c === 0x28) {
      let open = 0;
      for (; i < to; i += 1) {
        const b = buf[i];
        if (b === 0x5c) i += 1;
        else if (b === 0x28) open += 1;
        else if (b === 0x29 && --open === 0) {
          i += 1;
          return { t: 'string' };
        }
      }
      fail();
    }
    if (c === 0x5b) {
      if (depth + 1 > MAX_DEPTH) fail();
      i += 1;
      const items = [];
      for (;;) {
        skip();
        if (i >= to) fail();
        if (buf[i] === 0x5d) {
          i += 1;
          return { t: 'array', v: items };
        }
        items.push(value(depth + 1));
      }
    }
    if (c === 0x2f) {
      i += 1;
      return { t: 'name', v: decodeName(token()) };
    }
    if (!isRegular(c)) fail(); // ) > ] { } % where a value should start
    const word = token();
    if (word === 'true' || word === 'false') return { t: 'bool' };
    if (word === 'null') return { t: 'null' };
    if (!NUMBER.test(word)) fail();
    if (INT.test(word)) {
      // "n g R" is a reference to another object.
      const back = i;
      skip();
      if (INT.test(token())) {
        skip();
        if (token() === 'R') return { t: 'ref' };
      }
      i = back;
      return { t: 'int', v: Number(word) };
    }
    return { t: 'num' };
  }

  skip();
  if (!(buf[i] === 0x3c && buf[i + 1] === 0x3c)) fail();
  const entries = dict(1);
  if (i !== to) fail();
  return entries;
}

/**
 * The end of the "N G obj" that starts the object whose dictionary ends at `before`:
 * the nearest one that begins a line (after optional spaces), within HEADER_WINDOW.
 * @returns {number} the index just after "obj", or -1
 */
function headerBefore(buf, before) {
  const lo = Math.max(0, before - HEADER_WINDOW);
  const area = buf.subarray(lo, before);
  let k = area.length;
  // Search backwards for "obj", then read backwards from it: white space, a generation
  // number, white space, an object number, then only spaces or tabs back to a line
  // break (or the start of the file). Any other shape is not a header; keep looking.
  while (k > 0) {
    const o = area.lastIndexOf('obj', k - 1, 'latin1');
    if (o < 0) return -1;
    k = o;
    const abs = lo + o;
    if (isRegular(buf[abs + 3])) continue;
    let p = abs - 1;
    let n = 0;
    for (; p >= 0 && isSpace(buf[p]); p -= 1) n += 1;
    if (!n) continue;
    let d = 0;
    for (; p >= 0 && isDigit(buf[p]); p -= 1) d += 1;
    if (!d) continue;
    n = 0;
    for (; p >= 0 && isSpace(buf[p]); p -= 1) n += 1;
    if (!n) continue;
    d = 0;
    for (; p >= 0 && isDigit(buf[p]); p -= 1) d += 1;
    if (!d) continue;
    for (; p >= 0 && isSpace(buf[p]) && !isEol(buf[p]); p -= 1);
    if (p >= 0 && !isEol(buf[p])) continue;
    return abs + 3;
  }
  return -1;
}

/**
 * Each stream a viewer could read: its dictionary's entries and where its data starts.
 * @throws {HttpError} pdf_unreadable when a stream's dictionary can't be read for certain
 */
function* streamsIn(buf) {
  // A generator, so checkPublicPdf handles (and can refuse) each stream as it is found,
  // without first building a list of up to MAX_STREAMS entries.
  // The last "%" and line break before a position, followed forwards once (linear).
  let cursor = 0;
  let lastPct = -1;
  let lastEol = -1;
  const trackTo = (k) => {
    for (; cursor <= k; cursor += 1) {
      const c = buf[cursor];
      if (c === 0x25) lastPct = cursor;
      else if (c === 0x0a || c === 0x0d) lastEol = cursor;
    }
  };
  let at = buf.indexOf('stream', 0, 'latin1');
  while (at !== -1) {
    const next = buf.indexOf('stream', at + 6, 'latin1');
    // A whole word: not the end of "endstream", not the start of a longer word.
    if (!isRegular(at > 0 ? buf[at - 1] : 0x20) && !isRegular(buf[at + 6])) {
      let k = at - 1;
      while (k >= 0 && isSpace(buf[k])) k -= 1;
      trackTo(k);
      if (k >= 1 && buf[k] === 0x3e && buf[k - 1] === 0x3e) {
        const after = headerBefore(buf, k + 1);
        // A comment anywhere between "obj" and "stream" could hide part of the
        // dictionary from one reader and not another.
        if (after < 0 || lastPct >= after) throw refuse('pdf_unreadable');
        let entries;
        try {
          entries = parseStreamDict(buf, after, k + 1);
        } catch (err) {
          if (err instanceof Unsure) throw refuse('pdf_unreadable');
          throw err;
        }
        // The data starts on the line after the keyword (CR, LF or CR LF).
        let start = at + 6;
        while (start < buf.length && !isEol(buf[start])) start += 1;
        if (buf[start] === 0x0d) start += 1;
        if (buf[start] === 0x0a) start += 1;
        yield { entries, start };
      } else if (lastPct > lastEol) {
        // Not right after a dictionary, so not a stream, unless a comment sits
        // between the two: then refuse rather than guess.
        throw refuse('pdf_unreadable');
      }
    }
    at = next;
  }
}

/** The stream's data: /Length when it is a plain number followed by "endstream", else up to the next "endstream". */
function streamData(buf, start, length) {
  if (Number.isSafeInteger(length) && length >= 0 && start + length <= buf.length) {
    let e = start + length;
    while (e < buf.length && isSpace(buf[e])) e += 1;
    if (buf.toString('latin1', e, e + 9) === 'endstream') return buf.subarray(start, start + length);
  }
  const end = buf.indexOf('endstream', start, 'latin1');
  let stop = end < 0 ? buf.length : end;
  if (buf[stop - 1] === 0x0a) stop -= 1;
  if (buf[stop - 1] === 0x0d) stop -= 1;
  return buf.subarray(start, Math.max(start, stop));
}

/**
 * Inflate zlib data within `left` bytes. Like a viewer, a cut-off stream gives what it
 * holds and the checksum is not required; a bad header or bad data throws.
 */
function inflate(data, left) {
  // The two-byte zlib header by hand: method 8 (deflate), the check bits (the pair is a
  // multiple of 31), and no preset dictionary (FDICT), which no PDF writer uses. Then
  // the raw deflate data is inflated without the Adler-32 check, as viewers do.
  if (data.length < 2 || (data[0] & 0x0f) !== 8 || ((data[0] << 8) | data[1]) % 31 !== 0 || data[1] & 0x20) throw new Error('not zlib');
  try {
    return zlib.inflateRawSync(data.subarray(2), { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: Math.max(1, left) });
  } catch (err) {
    if (err?.code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) throw refuse('pdf_unreadable');
    throw err;
  }
}

// The PNG Paeth predictor: whichever of left, up and up-left is closest to left + up − up-left.
const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** Undo a PNG predictor (/Predictor 10 to 15): each row starts with its filter type. */
function unpredictPng(data, colors, bits, columns) {
  const pix = Math.max(1, (colors * bits + 7) >> 3);
  const row = (columns * colors * bits + 7) >> 3;
  const out = Buffer.alloc(data.length); // never more than the input
  let o = 0;
  for (let p = 0; p < data.length; p += row + 1) {
    const type = data[p];
    const n = Math.min(row, data.length - p - 1);
    const up = o - row;
    for (let k = 0; k < n; k += 1) {
      const raw = data[p + 1 + k];
      const a = k >= pix ? out[o + k - pix] : 0;
      const b = up >= 0 ? out[up + k] : 0;
      let v;
      if (type === 0) v = raw;
      else if (type === 1) v = raw + a;
      else if (type === 2) v = raw + b;
      else if (type === 3) v = raw + ((a + b) >> 1);
      else if (type === 4) v = raw + paeth(a, b, up >= 0 && k >= pix ? out[up + k - pix] : 0);
      else return null;
      out[o + k] = v & 0xff;
    }
    o += Math.max(0, n);
  }
  return out.subarray(0, o);
}

/** Undo a TIFF predictor (/Predictor 2) for 8-bit components. */
function unpredictTiff(data, colors, columns) {
  const row = columns * colors;
  const out = Buffer.from(data);
  for (let r = 0; r < out.length; r += row) {
    for (let k = colors; k < row && r + k < out.length; k += 1) out[r + k] = (out[r + k] + out[r + k - colors]) & 0xff;
  }
  return out;
}

/** The predictor's result, or null when it can't be undone for certain. */
function undoPredictor(out, parms) {
  if (parms?.t === 'array') parms = parms.v.length === 1 ? parms.v[0] : { t: '?' };
  if (!parms || parms.t === 'null') return out;
  if (parms.t !== 'dict') return null;
  const p = Object.fromEntries(parms.v);
  const int = (key, fallback) => (p[key] === undefined ? fallback : p[key].t === 'int' ? p[key].v : NaN);
  const predictor = int('Predictor', 1);
  if (!Number.isInteger(predictor)) return null;
  if (predictor <= 1) return out;
  const colors = int('Colors', 1);
  const bits = p.BPC !== undefined ? int('BPC', 8) : int('BitsPerComponent', 8);
  const columns = int('Columns', 1);
  if (![1, 2, 4, 8, 16].includes(bits) || !(colors >= 1 && colors <= 32) || !(columns >= 1 && columns <= 1 << 24)) return null;
  if (predictor >= 10 && predictor <= 15) return unpredictPng(out, colors, bits, columns);
  if (predictor === 2 && bits === 8) return unpredictTiff(out, colors, columns);
  return null;
}

/** Keys that decide how a stream's data is read; viewers differ on which copy wins. */
const SINGLE_KEYS = ['Type', 'Subtype', 'N', 'First', 'Length', 'Filter', 'F', 'DecodeParms', 'DP'];

/**
 * Check a PDF before it goes on the public website.
 * @param {Buffer} buf the file's bytes (already sniffed as %PDF- by detectType)
 * @param {{ budget?: number }} [opts] decode budget in bytes (tests use a small one)
 * @returns {{ tagged: boolean }} whether the PDF is tagged for screen readers
 * @throws {HttpError} 422 pdf_encrypted | pdf_active_content | pdf_unreadable
 */
export function checkPublicPdf(buf, { budget = INFLATE_BUDGET } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 5 || buf.toString('latin1', 0, 5) !== '%PDF-') throw refuse('pdf_unreadable');
  const found = { names: 0, active: false, encrypt: false, tagged: false, markChecks: 0 };

  // Encryption first: an encrypted file's streams are unreadable, so their names can't
  // be trusted either way. The /Encrypt entry sits in the trailer or in the xref
  // stream's dictionary, and neither is ever compressed.
  scanNames(buf, found);
  if (found.encrypt) throw refuse('pdf_encrypted');
  if (found.active) throw refuse('pdf_active_content');

  // `left` is the decode budget shared by every stream of the file, not per stream.
  let left = budget;
  let streams = 0;
  for (const { entries, start } of streamsIn(buf)) {
    if (++streams > MAX_STREAMS) throw refuse('pdf_unreadable');
    // A key repeated in one dictionary is ambiguous (viewers disagree on which copy
    // wins), so for the keys that decide how data is read, a repeat is refused.
    const all = (key) => entries.filter(([k]) => k === key).map(([, v]) => v);
    for (const key of SINGLE_KEYS) if (all(key).length > 1) throw refuse('pdf_unreadable');
    // /F and /DP are pdf.js's short forms of /Filter and /DecodeParms (and /F wins there).
    if ((all('Filter').length && all('F').length) || (all('DecodeParms').length && all('DP').length)) throw refuse('pdf_unreadable');
    const one = (key) => all(key)[0];
    const type = one('Type');
    // Every viewer needs /N to read objects from a stream; some need /First or /Type.
    const mayHoldObjects = Boolean(one('N') || one('First') || (type && !(type.t === 'name' && type.v !== 'ObjStm')));
    const subtype = one('Subtype');
    // Pictures hold pixels, not objects: not decoding them keeps a photo-heavy report
    // inside the budget.
    if (!mayHoldObjects && subtype?.t === 'name' && subtype.v === 'Image') continue;

    const filter = one('Filter') ?? one('F');
    let filters;
    if (!filter || filter.t === 'null') filters = [];
    else if (filter.t === 'name') filters = [filter.v];
    else if (filter.t === 'array' && filter.v.every((f) => f.t === 'name')) filters = filter.v.map((f) => f.v);
    else if (one('F') && (filter.t === 'string' || filter.t === 'dict')) filters = []; // /F naming a file: no filter
    else filters = ['?'];
    filters = filters.map((f) => (f === 'Fl' ? 'FlateDecode' : f));
    if (!filters.length) continue; // not compressed: the raw scan already read it
    let out = null;
    if (filters.length === 1 && filters[0] === 'FlateDecode') {
      const length = one('Length');
      try {
        out = inflate(streamData(buf, start, length?.t === 'int' ? length.v : null), left);
      } catch (err) {
        if (err instanceof HttpError) throw err;
      }
      if (out) {
        left -= out.length;
        if (left <= 0) throw refuse('pdf_unreadable');
        out = undoPredictor(out, one('DecodeParms') ?? one('DP'));
      }
    }
    if (!out) {
      // Another filter, damaged data or a predictor that can't be undone: objects
      // packed that way can't be checked. A damaged page or font stream is the
      // viewer's problem, not a hiding place.
      if (mayHoldObjects) throw refuse('pdf_unreadable');
      continue;
    }
    scanNames(out, found);
    if (found.active) throw refuse('pdf_active_content');
  }
  return { tagged: found.tagged };
}
