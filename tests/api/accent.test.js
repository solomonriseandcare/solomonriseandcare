// The §6.4 accent rule (public/js/admin/settings.js): one check shared by the website
// editor's live colour check and the server (cms.js, approvals-website.js). Pure
// functions, so no database: moved here from settings-screen.test.js, whose other tests
// went with the old Settings and Website screens (LC-22).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

const shared = await import('../../public/js/admin/settings.js');

describe('the §6.4 accent rule (shared by the live check and the server)', () => {
  test('the default coral passes, with dark button words and a note about the light background', () => {
    const r = shared.checkAccent('#FF6B57');
    assert.equal(r.ok, true);
    assert.equal(r.hex, '#ff6b57');
    assert.equal(r.onAccent, '#2b0d07');
    assert.ok(r.ratios.paper < 3, 'coral is about 2.7:1 on paper (§6.4)');
    assert.equal(r.notes.length, 1);
  });

  test('colours are refused where the accent would be unreadable', () => {
    const codes = (c) => shared.checkAccent(c).problems.map((p) => p.code);
    assert.deepEqual(codes('#ffff00'), ['paper'], 'yellow vanishes on the light background');
    assert.deepEqual(codes('#ff6b58'), ['paper'], 'only the default itself is exempt');
    assert.deepEqual(codes('#000000'), ['deep'], 'black vanishes on the dark background');
    assert.deepEqual(codes('#1a8a7f'), ['text'], 'neither dark nor white words reach 4.5:1');
    assert.deepEqual(codes('teal'), ['format']);
    assert.deepEqual(codes(''), ['format']);
  });

  test('button words switch to white only when dark words would fall short', () => {
    assert.equal(shared.checkAccent('#c0392b').onAccent, '#ffffff');
    assert.equal(shared.checkAccent('#c0392b').ok, true);
    assert.equal(shared.checkAccent('#d9534f').onAccent, '#2b0d07');
    assert.equal(shared.checkAccent('#d9534f').ok, true);
    assert.equal(shared.normalizeHex('#F65'), '#ff6655');
  });

  test('ratios match WCAG and are shown rounded down', () => {
    assert.equal(shared.contrastRatio('#ffffff', '#000000'), 21);
    assert.equal(shared.formatRatio(2.96), '2.9:1');
    assert.equal(shared.formatRatio(4.5), '4.5:1');
  });
});
