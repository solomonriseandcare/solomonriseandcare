// The map illustrations in the media library (§7.9 "Seeding: insert the illustrations
// as site_image media (SVG, seed-only) so they also appear in the media library"):
// db/seed.sql carries the scenes art.js draws today, and each one is a usable website
// image that visitors are served, with the scene's own description as its alt text.
//
// How it sets up: createTestApp() builds this file's own database from schema and seed
// (the illustrations are seed rows). scripts/art-export.mjs is imported for its
// functions only: illustrationFiles() draws the six scenes the way the map does, and
// seedSection() is the SQL block seed.sql should hold for them. Rows are matched to
// scenes by the SHA-256 of their SVG, so a scene that changed without re-running the
// export is caught.
// Why it matters: the map's illustrations must also be pickable in the media library,
// described for screen readers, and servable on their own (each file a complete SVG).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestApp } from '../helpers/app.js';
// Functions only: the script writes nothing when imported.
import { illustrationFiles, seedSection } from '../../scripts/art-export.mjs';

const { request, db } = await createTestApp();
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sha = (s) => createHash('sha256').update(s).digest('hex');

test('db/seed.sql carries the current scenes (re-run scripts/art-export.mjs when art.js changes)', async () => {
  const sql = readFileSync(path.join(ROOT, 'db', 'seed.sql'), 'utf8');
  assert.ok(sql.includes(await seedSection()), 'the map illustrations section is out of date');
});

test('the seed puts all six §7.9 illustrations in the media library, usable and served to visitors', async () => {
  const files = await illustrationFiles();
  assert.deepEqual(files.map((f) => f.key).sort(), ['bakery', 'canoe', 'coconut', 'house', 'solar', 'tank']);
  const rows = await db('media').where({ kind: 'site_image', mime_type: 'image/svg+xml' }).select('id', 'sha256', 'alt_text', 'people_in_photo', 'review_status', 'width', 'height');
  const byHash = new Map(rows.map((r) => [r.sha256, r]));
  for (const f of files) {
    const row = byHash.get(sha(f.svg));
    assert.ok(row, `${f.key} is not in the media library`);
    assert.equal(row.alt_text, f.label);
    assert.match(row.alt_text, /^Illustration: /, '§7.9 aria-label shape');
    assert.equal(row.people_in_photo, 'none');
    assert.equal(row.review_status, 'approved');
    assert.deepEqual([row.width, row.height], [400, 240]);
    const res = await request.get(`/media/${row.id}`).expect(200);
    assert.match(res.headers['content-type'], /^image\/svg\+xml/);
    // A file on its own must carry the gradients and palm the page normally holds once.
    const body = Buffer.isBuffer(res.body) ? res.body.toString('utf8') : res.text;
    assert.ok(body.includes('xmlns="http://www.w3.org/2000/svg"') && body.includes('<defs>'), `${f.key} is a standalone SVG`);
  }
});
