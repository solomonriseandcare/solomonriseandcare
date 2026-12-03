// checkPublicPdf (src/services/pdf-safety.js; final polish R-DOCS "PDF safety"): what a
// PDF put on the public website may not contain, and how hard the check looks. The
// upload and publish paths that call it are tests/api/reports-documents.test.js.
//
// How it sets up: nothing to set up. The file needs no database or app: checkPublicPdf()
// is a pure function over the file's bytes, and tests/helpers/pdf-fixtures.js builds the
// PDFs (clean, tagged or not, with each kind of active content, encrypted, zip bombs,
// damaged) in memory. refusedWith() checks a refusal has the shape the upload form shows
// (422, a code, the file field and a readable message).
// Why it matters: a PDF on the public site is opened by visitors' own PDF readers. One
// carrying JavaScript, a launch action or an embedded file could attack them from SRCA's
// name, and a crafted file could hang the server while it is checked, so the check
// must be strict and finish in bounded time and memory.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { ACTIVE_NAMES, INFLATE_BUDGET, MAX_NAMES, MAX_STREAMS, checkPublicPdf } from '../../src/services/pdf-safety.js';
import { activePdfs, buildPdf, cleanPdf, encryptedPdf, inflatingPdf, inflatingPdfStreamed, inflatingText, unreadablePdfs } from '../helpers/pdf-fixtures.js';

// The refusal shape the upload form relies on, and a one-page PDF whose catalog carries
// a given entry.
const refusedWith = (code) => (e) => e.status === 422 && e.code === code && e.details?.field === 'file' && typeof e.message === 'string' && e.message.length > 20;
const catalogWith = (entry) => buildPdf([`<< /Type /Catalog /Pages 2 0 R ${entry} >>`, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>']);

test('a clean PDF passes; /OpenAction and /URI alone are ordinary', () => {
  assert.deepEqual(checkPublicPdf(cleanPdf()), { tagged: true });
  assert.deepEqual(checkPublicPdf(cleanPdf({ openAction: true, uri: true })), { tagged: true });
});

test('tagged means /StructTreeRoot or /MarkInfo << /Marked true >>; otherwise it passes as untagged', () => {
  assert.equal(checkPublicPdf(cleanPdf({ tagged: false })).tagged, false);
  assert.equal(checkPublicPdf(catalogWith('/MarkInfo << /Marked true >>')).tagged, true);
  assert.equal(checkPublicPdf(catalogWith('/MarkInfo << /Marked false >>')).tagged, false);
  assert.equal(checkPublicPdf(catalogWith('/StructTreeRoot 9 0 R')).tagged, true);
});

test('every active-content name is refused, as a whole name, after #xx decoding', () => {
  for (const name of ACTIVE_NAMES) {
    assert.throws(() => checkPublicPdf(catalogWith(`/Extra << /${name} true >>`)), refusedWith('pdf_active_content'), name);
    const escaped = `${name[0]}#${name.charCodeAt(1).toString(16)}${name.slice(2)}`;
    assert.throws(() => checkPublicPdf(catalogWith(`/Extra << /${escaped} true >>`)), refusedWith('pdf_active_content'), escaped);
  }
  // Longer names that start the same are not the same name.
  assert.doesNotThrow(() => checkPublicPdf(catalogWith('/Extra << /JSON true /Launcher true /XFAx 1 >>')));
  for (const make of Object.values(activePdfs)) assert.throws(() => checkPublicPdf(make()), refusedWith('pdf_active_content'));
});

test('names hidden in compressed streams are found; a damaged object stream is unreadable', () => {
  assert.throws(() => checkPublicPdf(activePdfs.javascriptInObjectStream()), refusedWith('pdf_active_content'));
  const inContent = buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', { dict: '/Filter /FlateDecode', stream: zlib.deflateSync(Buffer.from('<< /S /Launch >>')) }]);
  assert.throws(() => checkPublicPdf(inContent), refusedWith('pdf_active_content'));
  const brokenObjStm = buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', { dict: '/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', stream: Buffer.from('not zlib at all') }]);
  assert.throws(() => checkPublicPdf(brokenObjStm), refusedWith('pdf_unreadable'));
  const otherFilter = buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', { dict: '/Type /ObjStm /N 1 /First 4 /Filter /LZWDecode', stream: Buffer.from('xx') }]);
  assert.throws(() => checkPublicPdf(otherFilter), refusedWith('pdf_unreadable'));
  // A damaged picture or page stream is not a hiding place: it passes.
  const brokenPage = buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', { dict: '/Filter /FlateDecode', stream: Buffer.from('garbage') }]);
  assert.doesNotThrow(() => checkPublicPdf(brokenPage));
});

test('encrypted PDFs are refused before anything else', () => {
  assert.throws(() => checkPublicPdf(encryptedPdf()), (e) => refusedWith('pdf_encrypted')(e) && /Print, then “Save as PDF”/.test(e.message));
  // Encrypted and with a script: still "encrypted" (its streams can't be read anyway).
  const both = buildPdf(['<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /Launch >> >>', '<< /Type /Pages /Kids [] /Count 0 >>', '<< /Filter /Standard >>'], { trailer: '/Encrypt 3 0 R ' });
  assert.throws(() => checkPublicPdf(both), refusedWith('pdf_encrypted'));
});

test('a zip bomb stops at the budget, with bounded memory', async () => {
  assert.equal(INFLATE_BUDGET, 32 * 1024 * 1024);
  assert.throws(() => checkPublicPdf(inflatingPdf(2 * 1024 * 1024), { budget: 1024 * 1024 }), refusedWith('pdf_unreadable'));
  assert.doesNotThrow(() => checkPublicPdf(inflatingPdf(512 * 1024), { budget: 1024 * 1024 }));
  // 64 kB on disk, half a gigabyte inflated: refused after at most the 32 MB budget.
  const bomb = await inflatingPdfStreamed(512 * 1024 * 1024);
  assert.ok(bomb.length < 1024 * 1024);
  const before = process.memoryUsage().rss;
  assert.throws(() => checkPublicPdf(bomb), refusedWith('pdf_unreadable'));
  assert.ok(process.memoryUsage().rss - before < 200 * 1024 * 1024, 'did not inflate half a gigabyte');
});

test('pictures are not inflated (a photo-heavy report stays inside the budget)', () => {
  const photo = buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', { dict: '/Type /XObject /Subtype /Image /Width 10 /Height 10 /Filter /FlateDecode', stream: zlib.deflateSync(Buffer.alloc(4 * 1024 * 1024)) }]);
  assert.doesNotThrow(() => checkPublicPdf(photo, { budget: 1024 * 1024 }));
});

test('a file of many tiny streams is checked quickly, and too many are refused', () => {
  const tinyStreams = (n) => Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('1 0 obj\n<< >>\nstream\nx\nendstream\nendobj\n'.repeat(n), 'latin1')]);
  let t = Date.now();
  assert.doesNotThrow(() => checkPublicPdf(tinyStreams(19_000)));
  assert.ok(Date.now() - t < 3000, `took ${Date.now() - t} ms`);
  t = Date.now();
  assert.throws(() => checkPublicPdf(tinyStreams(MAX_STREAMS + 1)), refusedWith('pdf_unreadable'));
  assert.ok(Date.now() - t < 3000);
  // A stream with no "N G obj" before it: its dictionary can't be told for certain.
  assert.throws(() => checkPublicPdf(Buffer.from('%PDF-1.7\n<< /Filter /FlateDecode >>\nstream\nx\nendstream\n', 'latin1')), refusedWith('pdf_unreadable'));
});

// Review of 2026-12-02 (security): shapes that once slipped past the scan.
test('object streams are found however their dictionary is written (review shapes)', () => {
  for (const name of ['objStreamKeyWithObj', 'objStreamStringObj', 'objStreamPadded', 'objStreamSpaces', 'objStreamPredictor', 'objStreamSpaceBeforeEol', 'objStreamCalledImage', 'objStreamAfterFakeStream']) {
    assert.throws(() => checkPublicPdf(activePdfs[name]()), refusedWith('pdf_active_content'), name);
  }
  for (const [name, make] of Object.entries(unreadablePdfs)) assert.throws(() => checkPublicPdf(make()), refusedWith('pdf_unreadable'), name);
  // The same shapes with harmless objects pass: the check reads them, it doesn't guess.
  const plain = (dict, data, keyword) => buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', { dict, stream: data, keyword }]);
  const objects = Buffer.from('3 0 << /Type /Annot /Subtype /Link /A << /S /URI /URI (https://example.org/) >> >>', 'latin1');
  for (const dict of ['/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Zobj 0 /Subj (obj)', `/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode${' '.repeat(2100)}`, '/N 1 /First 4 /Filter /Fl']) {
    assert.doesNotThrow(() => checkPublicPdf(plain(dict, zlib.deflateSync(objects))), dict);
  }
  assert.doesNotThrow(() => checkPublicPdf(plain('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', zlib.deflateSync(objects), '\nstream \t\r\n')));
});

test('a viewer-style read: /Length is followed when it ends at "endstream"; a cut-off object stream still shows its names', () => {
  const objects = Buffer.from('4 0 << /S /Launch /F (calc.exe) >>', 'latin1');
  const z = zlib.deflateSync(objects);
  // The data holds the word "endstream" before /Length ends: a stored (uncompressed)
  // deflate block, then the objects compressed. A viewer follows /Length.
  const word = Buffer.from('\nendstream\n', 'latin1');
  const stored = Buffer.from([0x00, word.length & 0xff, word.length >> 8, ~word.length & 0xff, (~word.length >> 8) & 0xff]);
  const tricky = Buffer.concat([Buffer.from([0x78, 0x01]), stored, word, zlib.deflateRawSync(objects), Buffer.alloc(4)]);
  assert.equal(zlib.inflateRawSync(tricky.subarray(2)).toString('latin1'), word.toString('latin1') + objects.toString('latin1'));
  assert.throws(() => checkPublicPdf(buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', { dict: '/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', stream: tricky }])), refusedWith('pdf_active_content'));
  const cut = z.subarray(0, z.length - 6);
  assert.throws(() => checkPublicPdf(buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', { dict: '/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', stream: cut }])), (e) => e.status === 422 && ['pdf_active_content', 'pdf_unreadable'].includes(e.code));
});

test('ordinary words do not trip the stream finder: "stream" in a title or in XML metadata', () => {
  assert.doesNotThrow(() => checkPublicPdf(buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', '<< /Title (Water stream report) /Subject (a\nstream\nof gifts) >>'])));
  assert.doesNotThrow(() => checkPublicPdf(buildPdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', { dict: '/Type /Metadata /Subtype /XML', stream: Buffer.from('<x>stream</x>\n<y> a stream of\nstream\n</y>') }])));
});

// Review of 2026-12-02 (security, ReDoS): the tagged check once backtracked in quadratic
// time on "/MarkInfo<<" with no ">", freezing the server for seconds from a 2 kB upload.
test('the work is linear: a stream of "/MarkInfo<<" or of names finishes fast', () => {
  let t = performance.now();
  assert.equal(checkPublicPdf(inflatingText('/MarkInfo<<', 64_000)).tagged, false);
  assert.ok(performance.now() - t < 1000, `MarkInfo took ${performance.now() - t} ms`);
  t = performance.now();
  checkPublicPdf(inflatingText('/MarkInfo<<', 2_000_000));
  assert.ok(performance.now() - t < 1500, `22 MB of MarkInfo took ${performance.now() - t} ms`);
  // Past MAX_NAMES names the file is refused instead of read on.
  t = performance.now();
  assert.throws(() => checkPublicPdf(inflatingText('/JX', MAX_NAMES + 1)), refusedWith('pdf_unreadable'));
  assert.ok(performance.now() - t < 1500, `names took ${performance.now() - t} ms`);
  // /Marked true right after /MarkInfo still counts as tagged.
  assert.equal(checkPublicPdf(inflatingText('/MarkInfo << /Marked true >>', 1)).tagged, true);
});

test('not a PDF at all is unreadable', () => {
  assert.throws(() => checkPublicPdf(Buffer.from('hello')), refusedWith('pdf_unreadable'));
  assert.throws(() => checkPublicPdf(null), refusedWith('pdf_unreadable'));
});
