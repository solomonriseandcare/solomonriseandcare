// checkPublicPdf (src/services/pdf-safety.js; final polish R-DOCS "PDF safety"): what a
// PDF put on the public website may not contain, and how hard the check looks. The
// upload and publish paths that call it are tests/api/reports-documents.test.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { ACTIVE_NAMES, INFLATE_BUDGET, MAX_STREAMS, checkPublicPdf } from '../../src/services/pdf-safety.js';
import { activePdfs, buildPdf, cleanPdf, encryptedPdf, inflatingPdf, inflatingPdfStreamed } from '../helpers/pdf-fixtures.js';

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
  assert.equal(INFLATE_BUDGET, 48 * 1024 * 1024);
  assert.throws(() => checkPublicPdf(inflatingPdf(2 * 1024 * 1024), { budget: 1024 * 1024 }), refusedWith('pdf_unreadable'));
  assert.doesNotThrow(() => checkPublicPdf(inflatingPdf(512 * 1024), { budget: 1024 * 1024 }));
  // 64 kB on disk, half a gigabyte inflated: refused after at most the 48 MB budget.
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
  const tiny = Buffer.from('<< >>\nstream\nx\nendstream\n'.repeat(19_000), 'latin1');
  const many = Buffer.concat([Buffer.from('%PDF-1.7\n'), tiny]);
  let t = Date.now();
  assert.doesNotThrow(() => checkPublicPdf(many));
  assert.ok(Date.now() - t < 3000, `took ${Date.now() - t} ms`);
  const tooMany = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('<< >>\nstream\nx\nendstream\n'.repeat(MAX_STREAMS + 1), 'latin1')]);
  t = Date.now();
  assert.throws(() => checkPublicPdf(tooMany), refusedWith('pdf_unreadable'));
  assert.ok(Date.now() - t < 3000);
});

test('not a PDF at all is unreadable', () => {
  assert.throws(() => checkPublicPdf(Buffer.from('hello')), refusedWith('pdf_unreadable'));
  assert.throws(() => checkPublicPdf(null), refusedWith('pdf_unreadable'));
});
