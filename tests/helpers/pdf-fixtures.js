// PDFs for the Reports & documents tests (final polish R-DOCS), built in memory so no
// binary is committed. Each is a small, well-formed PDF (catalog, one page, an xref
// table with real offsets) that a viewer opens; the variants add exactly the part a
//
// These build the hostile shapes the upload check (src/services/pdf-safety.js and the
// Reports & documents upload) must refuse, so the tests can prove each refusal
// without keeping real malware in the repository. Every builder returns a Buffer.
// test is about.

import zlib from 'node:zlib';

let seq = 0;

/**
 * Assemble a PDF from object bodies (object n is bodies[n - 1]). A body is a string, or
 * {dict, stream: Buffer, keyword?} for a stream object (its /Length is filled in;
 * keyword is what comes between ">>" and the data, "\nstream\n" by default).
 * @param {Array<string|{dict: string, stream: Buffer, keyword?: string}>} bodies
 * @param {{trailer?: string, padTo?: number, unique?: boolean}} [opts]
 *   trailer: extra trailer entries; padTo: grow the file to this many bytes with a comment;
 *   unique (default true): a comment that makes each file's bytes (and SHA-256) new
 */
// The file layout: header, a binary comment (marks the file as binary for old
// tools), an optional unique comment, the objects, then the cross-reference table
// and trailer with real byte offsets, so pdf.js and other readers accept it.
export function buildPdf(bodies, { trailer = '', padTo = 0, unique = true } = {}) {
  const parts = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  if (unique) parts.push(Buffer.from(`% fixture ${process.pid}-${Date.now()}-${++seq}\n`, 'latin1'));
  const offsets = [];
  let length = parts.reduce((n, p) => n + p.length, 0);
  bodies.forEach((body, i) => {
    offsets.push(length);
    const chunk =
      typeof body === 'string'
        ? Buffer.from(`${i + 1} 0 obj\n${body}\nendobj\n`, 'latin1')
        : Buffer.concat([Buffer.from(`${i + 1} 0 obj\n<< ${body.dict} /Length ${body.stream.length} >>${body.keyword ?? '\nstream\n'}`, 'latin1'), body.stream, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    parts.push(chunk);
    length += chunk.length;
  });
  if (padTo > length) {
    // A comment line of spaces: ignored by every reader, and it sets the file's size.
    const pad = Buffer.alloc(Math.max(0, padTo - length - 300), 0x20);
    pad[0] = 0x25; // %
    pad[pad.length - 1] = 0x0a;
    parts.push(pad);
    length += pad.length;
  }
  const xref = [`xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R ${trailer}>>\nstartxref\n${length}\n%%EOF\n`, 'latin1'));
  return Buffer.concat(parts);
}

const PAGE = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>';
const PAGES = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';

/**
 * A clean PDF. `tagged` adds /MarkInfo and a /StructTreeRoot; `openAction` opens at page
 * 1 (/OpenAction), `uri` adds a web link (/URI) — both ordinary and allowed.
 * @param {{tagged?: boolean, openAction?: boolean, uri?: boolean, padTo?: number}} [o]
 */
export function cleanPdf({ tagged = true, openAction = false, uri = false, padTo = 0 } = {}) {
  const extra = [
    tagged ? '/MarkInfo << /Marked true >> /StructTreeRoot 4 0 R' : '',
    openAction ? '/OpenAction [3 0 R /Fit]' : '',
    uri ? '/URI << /Base (https://example.org/) >>' : '',
  ].join(' ');
  const bodies = [`<< /Type /Catalog /Pages 2 0 R ${extra} >>`, PAGES, PAGE];
  if (tagged) bodies.push('<< /Type /StructTreeRoot /K [] >>');
  return buildPdf(bodies, { padTo });
}

/** A catalog whose open action is the given dictionary text (plain, uncompressed). */
const withCatalogEntry = (entry) => buildPdf([`<< /Type /Catalog /Pages 2 0 R ${entry} >>`, PAGES, PAGE]);

// The script action every object-stream variant hides: object 4, written as an
// object stream's content (a header "4 0 " then the dictionary). first is where the
// dictionary starts, which is the stream's /First value.
/** The objects of an object stream holding a script action (object 4), and its /First. */
const SCRIPT_OBJECTS = (() => {
  const header = '4 0 ';
  return { content: Buffer.from(`${header}<< /S /JavaScript /JS (app.alert\\(1\\)) >>`, 'latin1'), first: header.length };
})();

/** A PDF whose object 4 (the open action) sits in a compressed stream described by `dict`. */
const scriptInStream = (dict, { data = zlib.deflateSync(SCRIPT_OBJECTS.content), keyword } = {}) =>
  buildPdf(['<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>', PAGES, PAGE, { dict, stream: data, keyword }]);

/** PNG "Up" predictor rows (/Predictor 12) of `columns` bytes, as a writer makes them. */
function pngUpRows(bytes, columns) {
  const rows = [];
  for (let r = 0; r < bytes.length; r += columns) {
    const row = Buffer.alloc(columns);
    bytes.copy(row, 0, r, Math.min(bytes.length, r + columns));
    const out = Buffer.alloc(columns + 1);
    out[0] = 2;
    for (let k = 0; k < columns; k += 1) out[k + 1] = (row[k] - (r ? bytes[r - columns + k] ?? 0 : 0)) & 0xff;
    rows.push(out);
  }
  return Buffer.concat(rows);
}

/** Each kind of active content the check refuses (pdf_active_content). */
export const activePdfs = {
  /** /JS in a plain dictionary. */
  js: () => withCatalogEntry('/OpenAction << /JS (app.alert\\(1\\)) >>'),
  /** /JavaScript inside a Flate-compressed object stream: absent from the raw bytes. */
  javascriptInObjectStream: () => {
    const objects = '<< /S /JavaScript /JS 5 0 R >>';
    const header = '4 0 ';
    const content = Buffer.from(header + objects, 'latin1');
    return buildPdf([
      '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>',
      PAGES,
      PAGE,
      { dict: `/Type /ObjStm /N 1 /First ${header.length} /Filter /FlateDecode`, stream: zlib.deflateSync(content) },
    ]);
  },
  /** /JavaScript written with a #xx escape. */
  escapedJavaScript: () => withCatalogEntry('/OpenAction << /S /J#61vaScript >>'),
  launch: () => withCatalogEntry('/OpenAction << /S /Launch /F (calc.exe) >>'),
  // Shapes from the review of 2026-12-02: each once slipped past an earlier version of
  // the check, and a viewer still reads the script.
  /** A key containing "obj" after /Filter (the dictionary was once taken after the last "obj"). */
  objStreamKeyWithObj: () => scriptInStream(`/Type /ObjStm /N 1 /First ${SCRIPT_OBJECTS.first} /Filter /FlateDecode /Zobj 0`),
  /** A string "(obj)" after /Filter. */
  objStreamStringObj: () => scriptInStream(`/Type /ObjStm /N 1 /First ${SCRIPT_OBJECTS.first} /Filter /FlateDecode /Subj (obj)`),
  /** The dictionary padded past 2 kB with a long string. */
  objStreamPadded: () => scriptInStream(`/Type /ObjStm /N 1 /First ${SCRIPT_OBJECTS.first} /Filter /FlateDecode /Pad (${'x'.repeat(2100)})`),
  /** The dictionary padded past 2 kB with spaces. */
  objStreamSpaces: () => scriptInStream(`/Type /ObjStm /N 1 /First ${SCRIPT_OBJECTS.first} /Filter /FlateDecode${' '.repeat(2100)}`),
  /** A PNG predictor: the inflated bytes are rows of differences, not the names. */
  objStreamPredictor: () =>
    scriptInStream(`/Type /ObjStm /N 1 /First ${SCRIPT_OBJECTS.first} /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 >>`, {
      data: zlib.deflateSync(pngUpRows(SCRIPT_OBJECTS.content, 4)),
    }),
  /** "stream", a space, then the line break. */
  objStreamSpaceBeforeEol: () => scriptInStream(`/Type /ObjStm /N 1 /First ${SCRIPT_OBJECTS.first} /Filter /FlateDecode`, { keyword: '\nstream \n' }),
  /** No /Type /ObjStm (pdf.js finds object streams through the cross-reference data), marked as a picture. */
  objStreamCalledImage: () => scriptInStream(`/Subtype /Image /N 1 /First ${SCRIPT_OBJECTS.first} /Filter /FlateDecode`),
  /** A "stream" inside a string before it once swallowed the object stream as its data. */
  objStreamAfterFakeStream: () =>
    buildPdf([
      '<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>',
      PAGES,
      PAGE,
      '(a string with\nstream\nin it)',
      { dict: `/Type /ObjStm /N 1 /First ${SCRIPT_OBJECTS.first} /Filter /FlateDecode`, stream: zlib.deflateSync(SCRIPT_OBJECTS.content) },
    ]),
  embeddedFile: () =>
    buildPdf([
      '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 4 0 R >> >>',
      PAGES,
      PAGE,
      { dict: '/Type /EmbeddedFile', stream: Buffer.from('MZ not really a program', 'latin1') },
    ]),
};

/** Object streams whose data can't be checked (pdf_unreadable). */
export const unreadablePdfs = {
  /** No /Type /ObjStm and a filter other than Flate (pdf.js decodes it). */
  objStreamHexFilter: () => scriptInStream(`/N 1 /First ${SCRIPT_OBJECTS.first} /Filter /ASCIIHexDecode`, { data: Buffer.from(SCRIPT_OBJECTS.content.toString('hex'), 'latin1') }),
  /** A comment inside the dictionary. */
  commentInDictionary: () => scriptInStream(`/Type /ObjStm /N 1 /First ${SCRIPT_OBJECTS.first} /Filter /FlateDecode %)\n`),
  /** /F (pdf.js's short /Filter) beside /Filter. */
  twoFilters: () => scriptInStream(`/Type /ObjStm /N 1 /First ${SCRIPT_OBJECTS.first} /F /ASCIIHexDecode /Filter /FlateDecode`),
  /** /Filter given twice. */
  repeatedFilter: () => scriptInStream(`/Type /ObjStm /N 1 /First ${SCRIPT_OBJECTS.first} /Filter /ASCIIHexDecode /Filter /FlateDecode`),
};

/** A Flate stream that inflates to `text` repeated `times` (bounded-work tests). */
export const inflatingText = (text, times) => buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', PAGES, PAGE, { dict: '/Filter /FlateDecode', stream: zlib.deflateSync(Buffer.from(text.repeat(times), 'latin1'), { level: 9 }) }]);

/** An /Encrypt entry in the trailer (pdf_encrypted). */
export const encryptedPdf = () =>
  buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', PAGES, PAGE, '<< /Filter /Standard /V 2 /R 3 /O (x) /U (y) /P -4 >>'], { trailer: '/Encrypt 4 0 R /ID [<00> <00>] ' });

/**
 * A Flate stream that inflates to `inflatedBytes` of zeros (a "zip bomb" over the
 * check's budget when larger than it).
 */
export function inflatingPdf(inflatedBytes = 64 * 1024 * 1024) {
  const bomb = zlib.deflateSync(Buffer.alloc(inflatedBytes), { level: 9 });
  return buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', PAGES, PAGE, { dict: '/Filter /FlateDecode', stream: bomb }]);
}

/**
 * The same "zip bomb" for sizes too large to hold: the zeros are deflated a megabyte at
 * a time, so building it never allocates `inflatedBytes`.
 * @param {number} inflatedBytes
 * @returns {Promise<Buffer>}
 */
export async function inflatingPdfStreamed(inflatedBytes) {
  const deflate = zlib.createDeflate({ level: 9 });
  const out = [];
  deflate.on('data', (c) => out.push(c));
  const done = new Promise((resolve, reject) => {
    deflate.on('end', resolve);
    deflate.on('error', reject);
  });
  const chunk = Buffer.alloc(1024 * 1024);
  for (let left = inflatedBytes; left > 0; left -= chunk.length) {
    if (!deflate.write(left >= chunk.length ? chunk : chunk.subarray(0, left))) await new Promise((r) => deflate.once('drain', r));
  }
  deflate.end();
  await done;
  return buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', PAGES, PAGE, { dict: '/Filter /FlateDecode', stream: Buffer.concat(out) }]);
}

/** A real 1×1 PNG (sent with a .pdf name to test the magic-byte check). */
export function tinyPng() {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  const idat = zlib.deflateSync(Buffer.from([0, 255, 255, 255]));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}
