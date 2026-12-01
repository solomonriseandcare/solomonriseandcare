#!/usr/bin/env node
// Temporary field app icons (§10.11 manifest: 192, 512 and a 512 maskable) until the
// brand phase (§6.5, phase 4) exports the real logo. Then this script's output is
// replaced by `npm run brand:export`'s PWA icons and the script can be deleted.
//
//   node scripts/field-icons.mjs
//
// Writes public/field/icons/{icon.svg, icon-192.png, icon-512.png, icon-512-maskable.png}.
// A plain abstract mark (§6.5's suggested direction, a sun rising over water) in the
// site palette; it claims nothing about SRCA. It draws the PNGs itself with zlib, so
// it needs no image library and no browser, and the output is the same on every machine.

import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'field', 'icons');

const DEEP = [0x04, 0x1e, 0x26];
const CORAL = [0xff, 0x6b, 0x57];
const LAGOON = [0x5f, 0xd3, 0xc6];

// The mark in a 100 × 100 box: half a sun on the horizon, two bands of water below.
const SUN = { cx: 50, cy: 50, r: 24 };
const BANDS = [
  { x0: 20, x1: 80, cy: 59.5, r: 3.5 },
  { x0: 30, x1: 70, cy: 71.5, r: 3.5 },
];
const CORNER = 22;

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">
<rect width="100" height="100" rx="${CORNER}" fill="#041e26"/>
<path d="M${SUN.cx - SUN.r} ${SUN.cy}a${SUN.r} ${SUN.r} 0 0 1 ${SUN.r * 2} 0z" fill="#ff6b57"/>
${BANDS.map((b) => `<rect x="${b.x0}" y="${b.cy - b.r}" width="${b.x1 - b.x0}" height="${b.r * 2}" rx="${b.r}" fill="#5fd3c6"/>`).join('\n')}
</svg>
`;

function inRoundedSquare(x, y) {
  const cx = Math.min(Math.max(x, CORNER), 100 - CORNER);
  const cy = Math.min(Math.max(y, CORNER), 100 - CORNER);
  return x >= 0 && x <= 100 && y >= 0 && y <= 100 && (x - cx) ** 2 + (y - cy) ** 2 <= CORNER ** 2;
}

/** Colour of the mark at a point, or null for background. */
function markAt(x, y) {
  if (y <= SUN.cy && (x - SUN.cx) ** 2 + (y - SUN.cy) ** 2 <= SUN.r ** 2) return CORAL;
  for (const b of BANDS) {
    const px = Math.min(Math.max(x, b.x0 + b.r), b.x1 - b.r);
    if ((x - px) ** 2 + (y - b.cy) ** 2 <= b.r ** 2) return LAGOON;
  }
  return null;
}

/**
 * RGBA pixels for one icon. 4×4 supersampling smooths the edges.
 * maskable: full-bleed background, and the mark shrunk to 78 % so it stays inside the
 * central 80 % circle Android may crop to (the maskable "safe zone").
 */
function render(size, { maskable }) {
  const px = Buffer.alloc(size * size * 4);
  const N = 4;
  const scale = maskable ? 0.78 : 1;
  for (let j = 0; j < size; j += 1) {
    for (let i = 0; i < size; i += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sj = 0; sj < N; sj += 1) {
        for (let si = 0; si < N; si += 1) {
          const u = ((i + (si + 0.5) / N) / size) * 100;
          const v = ((j + (sj + 0.5) / N) / size) * 100;
          if (!maskable && !inRoundedSquare(u, v)) continue;
          const c = markAt(50 + (u - 50) / scale, 50 + (v - 50) / scale) ?? DEEP;
          r += c[0];
          g += c[1];
          b += c[2];
          a += 255;
        }
      }
      const k = N * N;
      const o = (j * size + i) * 4;
      // Colour is averaged over covered samples only, so edges against transparency
      // don't darken; alpha carries the coverage.
      const covered = a / 255 || 1;
      px[o] = Math.round(r / covered);
      px[o + 1] = Math.round(g / covered);
      px[o + 2] = Math.round(b / covered);
      px[o + 3] = Math.round(a / k);
    }
  }
  return px;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) rgba.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

mkdirSync(OUT, { recursive: true });
writeFileSync(path.join(OUT, 'icon.svg'), SVG);
for (const [name, size, maskable] of [
  ['icon-192.png', 192, false],
  ['icon-512.png', 512, false],
  ['icon-512-maskable.png', 512, true],
]) {
  writeFileSync(path.join(OUT, name), png(size, render(size, { maskable })));
}
console.log(`Field icons written to ${path.relative(process.cwd(), OUT)}`);
