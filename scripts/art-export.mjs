// Writes the six map illustrations (§7.9) into db/seed.sql as website images, so they
// also appear in the media library ("Seeding: insert the illustrations as site_image
// media (SVG, seed-only)"). The scenes are the tour's own (ART in public/js/map/art.js)
// and their shared gradients and palm symbol are the page's (the
// tour-svg-defs.ejs partial), joined into one standalone SVG file per scene: on the
// page the defs sit once in the document, but a file in the library must carry its own.
//
//   node scripts/art-export.mjs        rewrite the marked section of db/seed.sql
//
// The section sits between "-- >>> map illustrations" and "-- <<< map illustrations",
// like the brand kit's (scripts/brand-export.mjs): never edit it by hand. When a scene
// changes, re-run this; tests/api/map-art.test.js fails while the seed is out of date.
//
// Production note: seed.sql runs once, when the production database is built. A later
// change to the scenes reaches an existing database only through a migration or by
// uploading the new file in Photos & files; re-running this script alone changes
// db/seed.sql and fresh databases, nothing live.

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED_FILE = path.join(ROOT, 'db', 'seed.sql');
const DEFS_FILE = path.join(ROOT, 'src', 'views', 'partials', 'public', 'tour-svg-defs.ejs');
const SEED_BEGIN = '-- >>> map illustrations';
const SEED_END = '-- <<< map illustrations';

/** The <defs> block the scenes reference (url(#gDay), <use href="#palm">). */
function sharedDefs() {
  const m = /<defs>[\s\S]*<\/defs>/.exec(readFileSync(DEFS_FILE, 'utf8'));
  if (!m) throw new Error('tour-svg-defs.ejs has no <defs> block');
  return m[0].replace(/\n\s*/g, '');
}

/**
 * Each scene as a standalone SVG file: the scene's own markup with an xmlns, a size
 * (the library and its picker read width and height) and a <title> for anyone who opens
 * the file on its own, plus the shared defs.
 * @returns {Promise<{key: string, name: string, label: string, svg: string}[]>}
 */
export async function illustrationFiles() {
  const { ART } = await import(pathToFileURL(path.join(ROOT, 'public', 'js', 'map', 'art.js')).href);
  const defs = sharedDefs();
  return Object.entries(ART).map(([key, art]) => {
    const scene = art.svg();
    const label = /aria-label="([^"]*)"/.exec(scene)?.[1];
    if (!label) throw new Error(`ART.${key} has no aria-label`);
    // The first ">" in the scene closes its <svg ...> tag, so the title and the shared
    // defs go in as the first children. The label is the scene's own aria-label text.
    const svg = `${scene.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" ').replace(/>/, `><title>${label}</title>${defs}`)}\n`;
    // The SVG is embedded in the seed as a dollar-quoted string ($svg$...$svg$); the
    // marker inside it would end the string early and break the SQL.
    if (svg.includes('$svg$')) throw new Error(`ART.${key} contains the SQL quote marker $svg$`);
    return { key, name: art.name, label, svg };
  });
}

/**
 * The marked seed.sql section for these files: one INSERT ... SELECT that adds each
 * picture to `media` (kind site_image, approved, people_in_photo 'none', so usable at
 * once) unless a row with the same SHA-256 exists, and its bytes to `media_blobs`.
 * Single quotes in labels are doubled for SQL. Also used by tests/api/map-art.test.js.
 */
export async function seedSection() {
  const rows = (await illustrationFiles()).map(
    (f) => `    ('${f.label.replace(/'/g, "''")}', 'Map illustration: ${f.name.replace(/'/g, "''")}. The map tour shows it on a project''s card when there is no usable photo.', convert_to($svg$${f.svg}$svg$, 'UTF8'))`,
  );
  return [
    SEED_BEGIN,
    '-- -----------------------------------------------------------------------------',
    '-- The six map illustrations as website images (§7.9, §8.4). Written by',
    '-- scripts/art-export.mjs from public/js/map/art.js (ART) and the shared gradients in',
    '-- src/views/partials/public/tour-svg-defs.ejs: change those and re-run it, never edit',
    '-- this section by hand. The tour draws its scenes from art.js itself; these rows put',
    '-- the same pictures in the media library. They show nobody, so people_in_photo is',
    '-- "none" and they are usable at once; the alt text is the scene\'s own description.',
    "-- The SHA-256 is the natural key, as for the logos: a re-run skips what's there.",
    '-- -----------------------------------------------------------------------------',
    'with art (alt_text, caption, svg) as (',
    '  values',
    rows.join(',\n'),
    '), added as (',
    '  insert into media (kind, mime_type, width, height, byte_size, sha256, alt_text, caption, people_in_photo, review_status)',
    "  select 'site_image', 'image/svg+xml', 400, 240, octet_length(a.svg), encode(sha256(a.svg), 'hex'),",
    "         a.alt_text, a.caption, 'none', 'approved'",
    '  from art a',
    "  where not exists (select 1 from media m where m.sha256 = encode(sha256(a.svg), 'hex'))",
    '  returning id, sha256',
    ')',
    'insert into media_blobs (media_id, data)',
    "select d.id, a.svg from added d join art a on encode(sha256(a.svg), 'hex') = d.sha256;",
    SEED_END,
  ].join('\n');
}

/** Replace the marked section, or add it just before the final commit (the seed's transaction). */
async function main() {
  const section = await seedSection();
  const sql = readFileSync(SEED_FILE, 'utf8');
  const begin = sql.indexOf(SEED_BEGIN);
  let next;
  if (begin >= 0) {
    const end = sql.indexOf(SEED_END, begin);
    if (end < 0) throw new Error(`db/seed.sql has "${SEED_BEGIN}" but no "${SEED_END}"`);
    next = sql.slice(0, begin) + section + sql.slice(end + SEED_END.length);
  } else {
    const commit = sql.lastIndexOf('\ncommit;');
    if (commit < 0) throw new Error('db/seed.sql has no final "commit;"');
    next = `${sql.slice(0, commit).trimEnd()}\n\n${section}\n${sql.slice(commit)}`;
  }
  if (next !== sql) writeFileSync(SEED_FILE, next);
  console.log('Wrote the map illustrations section of db/seed.sql.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
