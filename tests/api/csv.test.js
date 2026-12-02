// The CSV writer (services/csv.js: RFC 4180, UTF-8 with a BOM, formulas neutralized,
// streamed from a cursor). The CRM's own downloads moved to Data (brief 2.9, the
// data-spending package's /admin/data/download/:kind); /admin/crm/export/:kind is a 301
// row in src/admin/redirects/inquiries.js (tested in crm.test.js).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';

const { db } = await createTestApp();
const csv = await import('../../src/services/csv.js');

// ---------------------------------------------------------------------------------
// Helpers

/** A strict RFC 4180 reader: CRLF rows, quoted fields, and no stray line breaks. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else {
      assert.ok(ch !== '\r' && ch !== '\n', `a line break outside quotes at character ${i}`);
      assert.ok(ch !== '"', `a quote inside an unquoted field at character ${i}`);
      cell += ch;
    }
  }
  assert.equal(quoted, false, 'every quoted field is closed');
  assert.equal(cell, '', 'the file ends with CRLF');
  assert.equal(row.length, 0, 'the file ends with CRLF');
  return rows;
}


describe('the CSV writer (services/csv.js)', () => {
  test('cells that start like a formula get a leading apostrophe (=, +, -, @, tab, CR)', () => {
    for (const trigger of ['=', '+', '-', '@', '\t', '\r']) {
      assert.equal(csv.neutralizeFormula(`${trigger}1+1`), `'${trigger}1+1`, JSON.stringify(trigger));
    }
    for (const safe of ['', 'Hello', ' =1', "'=1", 'a=b', '1-2', 'x@y.org']) assert.equal(csv.neutralizeFormula(safe), safe, JSON.stringify(safe));
    // Numbers the app computed are not text a visitor typed.
    assert.equal(csv.csvCell(-5), '-5');
    assert.equal(csv.csvCell('-5'), "'-5");
  });

  test('RFC 4180 quoting, CRLF line ends, empty nulls and Yes/No', () => {
    assert.equal(csv.csvRow(['a', 'b,c', 'say "hi"', 'two\nlines', null, undefined, true, false, 12]), 'a,"b,c","say ""hi""","two\nlines",,,Yes,No,12\r\n');
    // Neutralized first, then quoted: the apostrophe sits inside the quotes.
    assert.equal(csv.csvCell('=A1,B1'), `"'=A1,B1"`);
    assert.equal(csv.csvCell('\r=1'), `"'\r'=1"`);
  });

  test('a formula after a semicolon or a line break gets an apostrophe too (a ";" spreadsheet starts a cell there)', () => {
    // Excel set to ";" splits each line at every ";", and honours a quote only at the
    // start of a piece, so quoting the field would not keep this in one cell.
    assert.equal(csv.csvCell('a;=1+1'), "a;'=1+1");
    assert.equal(csv.csvRow([12, 'Jane;=HYPERLINK(CHAR(104)&B2)', 'plain']), "12,Jane;'=HYPERLINK(CHAR(104)&B2),plain\r\n");
    assert.equal(csv.csvCell('Hello\n-bullet\r\n@x'), `"Hello\n'-bullet\r\n'@x"`);
    assert.equal(csv.csvCell('x;\t=1'), "x;'\t=1");
    // Only where a trigger follows: plain semicolons and line breaks are left alone.
    for (const safe of ['a;b', 'one; two', 'line one\r\nline two', 'a=b;c-d', '1;2']) assert.equal(csv.neutralizeFormula(safe), safe, JSON.stringify(safe));
  });

  test('a whole file: BOM, header, rows, parsed back exactly', async () => {
    const rows = [
      { id: 1, name: 'Mele, "Ana"', note: 'Line one\r\nLine two' },
      { id: 2, name: '=2+3', note: null },
    ];
    const text = await csv.toCsv([{ header: 'Number', key: 'id' }, { header: 'Name', key: 'name' }, { header: 'Note', value: (r) => r.note ?? '' }], rows);
    assert.ok(text.startsWith('﻿Number,Name,Note\r\n'));
    const parsed = parseCsv(text.slice(1));
    assert.deepEqual(parsed, [
      ['Number', 'Name', 'Note'],
      ['1', 'Mele, "Ana"', 'Line one\r\nLine two'],
      ['2', "'=2+3", ''],
    ]);
  });

  test('large files are written in chunks that join into one valid file', async () => {
    const many = Array.from({ length: 3000 }, (_, i) => ({ n: i, text: `row ${i}, with "quotes" and ünïcödé` }));
    const chunks = [];
    for await (const chunk of csv.csvChunks([{ header: 'n', key: 'n' }, { header: 'text', key: 'text' }], many)) chunks.push(chunk);
    assert.ok(chunks.length > 1, `streamed in several chunks (got ${chunks.length})`);
    const parsed = parseCsv(chunks.join('').slice(1));
    assert.equal(parsed.length, 3001);
    assert.deepEqual(parsed[3000], ['2999', 'row 2999, with "quotes" and ünïcödé']);
  });

  test('cursorRows reads a query through a cursor in batches, in order', async () => {
    const got = await db.transaction(async (trx) => {
      const out = [];
      const query = trx.select(trx.raw('g::int as n')).from(trx.raw('generate_series(1, ?) as g', [7])).orderBy('n');
      for await (const row of csv.cursorRows(trx, query, { batchSize: 3 })) out.push(row.n);
      return out;
    });
    assert.deepEqual(got, [1, 2, 3, 4, 5, 6, 7]);
  });

  test('download names are generated, never free text', () => {
    assert.equal(csv.csvFilename('srca-crm', 'records', '2026-12-01'), 'srca-crm-records-2026-12-01.csv');
    assert.throws(() => csv.csvFilename('a"b'));
    assert.throws(() => csv.csvFilename('a\r\nb'));
  });
});
