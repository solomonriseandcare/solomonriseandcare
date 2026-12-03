// The §6.4 accent rule (public/js/admin/accent.js): one check shared by the website
// editor's live colour check and the server (cms.js, approvals-website.js). Pure
// functions, so no database: moved here from settings-screen.test.js, whose other tests
// went with the old Settings and Website screens (LC-22).

// The accent is the one colour the owner may choose (buttons and highlights). The rule:
// it must stay visible on the white page (3:1, WCAG 1.4.11 for UI parts), and either
// Ink or white words on it must reach 4.5:1; the module picks whichever does. The same
// file runs in the browser (live feedback while typing) and on the server (the final
// say at publish), so the two can never disagree.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

const shared = await import('../../public/js/admin/accent.js');

describe('the §6.4 accent rule (shared by the live check and the server)', () => {
  test('the default Forest Green passes, with white button words and a note about Deep Ocean (D12)', () => {
    assert.equal(shared.DEFAULT_ACCENT, '#287a57');
    assert.equal(shared.PAPER, '#ffffff');
    assert.equal(shared.DEEP, '#123a52');
    const r = shared.checkAccent('#287A57');
    assert.equal(r.ok, true);
    assert.equal(r.hex, '#287a57');
    assert.equal(r.onAccent, '#ffffff');
    assert.ok(r.ratios.text >= 4.5, 'white words on Forest Green, 5.2:1');
    assert.ok(r.ratios.deep < 3, 'Forest Green is about 2.2:1 on Deep Ocean');
    assert.equal(r.notes.length, 1);
    assert.match(r.notes[0], /Deep Ocean/);
  });

  test('the old coral is just another colour now: too faint on the light background', () => {
    assert.ok(shared.checkAccent('#ff6b57').problems.some((p) => p.code === 'paper'), 'refused on the light background');
  });

  test('colours are refused where the accent would be unreadable', () => {
    const codes = (c) => shared.checkAccent(c).problems.map((p) => p.code);
    assert.deepEqual(codes('#ffff00'), ['paper'], 'yellow vanishes on the light background');
    assert.deepEqual(codes('#f2c14e'), ['paper'], 'Sunrise Gold is too faint on white (brand guide: never a button fill)');
    assert.deepEqual(codes('#4a9a90'), ['text'], 'neither dark nor white words reach 4.5:1');
    assert.deepEqual(codes('teal'), ['format']);
    assert.deepEqual(codes(''), ['format']);
  });

  test('button words switch to white only when dark words would fall short', () => {
    assert.equal(shared.checkAccent('#c0392b').onAccent, '#ffffff');
    assert.equal(shared.checkAccent('#c0392b').ok, true, 'a colour below 3:1 on Deep Ocean is allowed, with a note (the accent is only a fill there)');
    assert.match(shared.checkAccent('#c0392b').notes.join(' '), /Deep Ocean/);
    assert.equal(shared.checkAccent('#123a52').ok, true, 'Deep Ocean itself, the brand guide’s primary-button colour');
    assert.equal(shared.checkAccent('#f2a65a').onAccent, '#153746', 'Ink words on a light colour');
    assert.equal(shared.checkAccent('#f2a65a').problems.map((p) => p.code).join(), 'paper');
    assert.equal(shared.normalizeHex('#F65'), '#ff6655');
  });

  test('ratios match WCAG and are shown rounded down', () => {
    assert.equal(shared.contrastRatio('#ffffff', '#000000'), 21);
    assert.equal(shared.formatRatio(2.96), '2.9:1');
    assert.equal(shared.formatRatio(4.5), '4.5:1');
  });
});
