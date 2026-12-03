// PDFs for the Reports & documents tests (final polish R-DOCS), built in memory so no
// binary is committed. Each is a small, well-formed PDF (catalog, one page, an xref
// table with real offsets) that a viewer opens; the variants add exactly the part a
// test is about.

import zlib from 'node:zlib';

let seq = 0;

/**
 * Assemble a PDF from object bodies (object n is bodies[n - 1]). A body is a string, or
 * {dict, stream: Buffer} for a stream object (its /Length is filled in).
 * @param {Array<string|{dict: string, stream: Buffer}>} bodies
 * @param {{trailer?: string, padTo?: number, unique?: boolean}} [opts]
 *   trailer: extra trailer entries; padTo: grow the file to this many bytes with a comment;
 *   unique (default true): a comment that makes each file's bytes (and SHA-256) new
 */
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
        : Buffer.concat([Buffer.from(`${i + 1} 0 obj\n<< ${body.dict} /Length ${body.stream.length} >>\nstream\n`, 'latin1'), body.stream, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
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
  embeddedFile: () =>
    buildPdf([
      '<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 4 0 R >> >>',
      PAGES,
      PAGE,
      { dict: '/Type /EmbeddedFile', stream: Buffer.from('MZ not really a program', 'latin1') },
    ]),
};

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
