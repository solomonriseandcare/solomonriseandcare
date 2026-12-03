#!/usr/bin/env node
// Copies the browser libraries and fonts we self-host into public/ (§3, §0 rule 6:
// no third-party CDNs). The outputs are committed so a deploy needs no build step and
// production never needs these dev dependencies installed.
//
// Run after changing the pinned versions in package.json: `npm run vendor`.
//
// Outputs: public/vendor/maplibre-gl/ (the Home map tour's WebGL map) and
// public/vendor/lenis/ (the tour's smooth scrolling), both loaded on demand by
// public/js/map/tour.js, and public/fonts/*.woff2 with their licences.
// Each vendor folder is deleted and rewritten, so a file dropped by a new version does
// not linger; public/fonts/ is only added to. public/vendor/** must never be edited by
// hand: the next run would overwrite the change.

import { copyFile, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = path.join(root, 'node_modules');
const pub = path.join(root, 'public');

// Pinned in §3. Checked here as well as in package.json because a stray `npm update`
// would otherwise silently vendor a different MapLibre, whose rendering the tour
// (Appendix C) was matched against. MapLibre 5.24.1 (final polish, LE C.1 #9) fixes
// advisory GHSA-jrc7-96c5-q579; Noto Sans is the brand guide's typeface (D12).
const PINNED = { 'maplibre-gl': '5.24.1', lenis: '1.2.3', '@fontsource/noto-sans': '5.3.0' };

/** The version actually installed in node_modules (not the range in package.json). */
async function pkgVersion(name) {
  const pkg = JSON.parse(await readFile(path.join(nm, name, 'package.json'), 'utf8'));
  return pkg.version;
}

// Source maps are not vendored (MapLibre's is several MB), so the trailing
// sourceMappingURL comment is removed to stop devtools requesting a file that 404s.
async function copyStrippingSourceMap(from, to) {
  const text = await readFile(from, 'utf8');
  await writeFile(to, text.replace(/\n?\/[/*][#@] sourceMappingURL=[^\n]*\s*$/, '\n'));
}

/** Check the pins, then copy every file, recording each output for the final list. */
async function main() {
  for (const [name, want] of Object.entries(PINNED)) {
    if (!existsSync(path.join(nm, name))) throw new Error(`${name} is not installed. Run "npm ci" first.`);
    const got = await pkgVersion(name);
    if (got !== want) throw new Error(`${name} must be ${want} (§3) but ${got} is installed.`);
  }

  const outputs = [];
  const put = async (from, to, { strip = false } = {}) => {
    await mkdir(path.dirname(to), { recursive: true });
    if (strip) await copyStrippingSourceMap(from, to);
    else await copyFile(from, to);
    outputs.push(path.relative(root, to));
  };

  // MapLibre: the UMD build, because the browser code is plain <script>/ES modules with
  // no bundler. Its default worker is created from a blob: URL, which is why the CSP
  // allows `worker-src 'self' blob:` (§15).
  const ml = path.join(nm, 'maplibre-gl', 'dist');
  const mlOut = path.join(pub, 'vendor', 'maplibre-gl');
  await rm(mlOut, { recursive: true, force: true });
  await put(path.join(ml, 'maplibre-gl.js'), path.join(mlOut, 'maplibre-gl.js'), { strip: true });
  await put(path.join(ml, 'maplibre-gl.css'), path.join(mlOut, 'maplibre-gl.css'), { strip: true });
  await put(path.join(nm, 'maplibre-gl', 'LICENSE.txt'), path.join(mlOut, 'LICENSE.txt'));

  // Lenis: the minified global build sets window.Lenis, matching how the prototype loads it.
  const ln = path.join(nm, 'lenis', 'dist');
  const lnOut = path.join(pub, 'vendor', 'lenis');
  await rm(lnOut, { recursive: true, force: true });
  await put(path.join(ln, 'lenis.min.js'), path.join(lnOut, 'lenis.min.js'), { strip: true });
  await put(path.join(ln, 'lenis.css'), path.join(lnOut, 'lenis.css'));
  await put(path.join(nm, 'lenis', 'LICENSE'), path.join(lnOut, 'LICENSE'));

  // Fonts: latin subset only (the site's copy is English), woff2 only (every browser we
  // target supports it). Stable file names so CSS never changes when Fontsource bumps.
  const fontsOut = path.join(pub, 'fonts');
  await mkdir(fontsOut, { recursive: true });
  const fonts = [
    ['@fontsource/figtree', 'figtree-latin-400-normal.woff2', 'figtree-400.woff2'],
    ['@fontsource/figtree', 'figtree-latin-500-normal.woff2', 'figtree-500.woff2'],
    ['@fontsource/figtree', 'figtree-latin-600-normal.woff2', 'figtree-600.woff2'],
    ['@fontsource/figtree', 'figtree-latin-700-normal.woff2', 'figtree-700.woff2'],
    ['@fontsource/instrument-serif', 'instrument-serif-latin-400-normal.woff2', 'instrument-serif-400.woff2'],
    ['@fontsource/instrument-serif', 'instrument-serif-latin-400-italic.woff2', 'instrument-serif-400-italic.woff2'],
  ];
  for (const [pkg, file, out] of fonts) {
    await put(path.join(nm, pkg, 'files', file), path.join(fontsOut, out));
  }
  // Noto Sans (brand guide, D12): 400, 600 and 700 in the latin and latin-ext subsets
  // (latin-ext carries the macrons and other letters of Pijin and place names), woff2.
  // fonts.css pairs each file with its subset's unicode-range.
  for (const weight of [400, 600, 700]) {
    for (const subset of ['latin', 'latin-ext']) {
      await put(path.join(nm, '@fontsource/noto-sans', 'files', `noto-sans-${subset}-${weight}-normal.woff2`), path.join(fontsOut, `noto-sans-${subset}-${weight}.woff2`));
    }
  }
  // The SIL Open Font License requires the licence to travel with the font files.
  await put(path.join(nm, '@fontsource/figtree', 'LICENSE'), path.join(fontsOut, 'LICENSE-figtree.txt'));
  await put(path.join(nm, '@fontsource/instrument-serif', 'LICENSE'), path.join(fontsOut, 'LICENSE-instrument-serif.txt'));
  await put(path.join(nm, '@fontsource/noto-sans', 'LICENSE'), path.join(fontsOut, 'LICENSE-noto-sans.txt'));

  console.log(`Vendored ${outputs.length} files:\n  ${outputs.join('\n  ')}`);
}

main().catch((err) => {
  console.error(`vendor failed: ${err.message}`);
  process.exit(1);
});
