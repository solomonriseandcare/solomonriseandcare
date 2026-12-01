#!/usr/bin/env node
// Placeholder pictures for the example field entries of the demo seed (phase 3).
//
//   node scripts/make-demo-images.mjs
//
// Draws eight flat illustrations (no people, no text, no cultural motifs: §6.4
// "Imagery") as JPEGs and writes them into db/seed-demo.sql between the
// "BEGIN generated demo images" and "END generated demo images" lines, as two INSERTs
// whose bytes are base64 literals decoded by Postgres. That keeps the seed a plain SQL
// file (§3: "the schema and seed data are plain SQL files") that runs the same through
// db:reset and through psql in CloudShell, with no image files to ship beside it.
//
// Why illustrations and not photos: the demo must never show a real person or place as
// if it were SRCA's work (§2.1), and a picture with nobody in it is publicly usable
// without a consent record (§5.3 people_in_photo = 'none'), exactly like a field photo
// a worker marks "no people". Their alt text, in the seed, says they are examples.
//
// How they are drawn: Playwright's Chromium (already a dev dependency for the
// end-to-end tests) paints each SVG onto a canvas and encodes it with toDataURL, the
// same canvas re-encode the field app uses (§10.4). Its output is a bare JFIF file:
// no EXIF, XMP or IPTC block and nothing after the end marker, which is what
// services/media.js demands of every upload, so the seeded rows look exactly like
// photos that came through the real pipeline. The script checks that before writing.
//
// Sizes follow the field app's: 960 × 640 for the picture (inside the 1600 px
// field_photo_max_px default) and a 240 px wide thumbnail (§10.4), at quality 0.72.
// The media ids are fixed so the seed can attach each picture to its entry by id and
// running it twice changes nothing; db/seed-demo.sql lists which entry uses which.

import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED = path.join(ROOT, 'db', 'seed-demo.sql');
const BEGIN = '-- BEGIN generated demo images';
const END = '-- END generated demo images';

const W = 960;
const H = 640;
const THUMB_W = 240;
const THUMB_H = 160;
const QUALITY = 0.72;

// The §6.4 palette plus a few earth and plant tones, so the set looks like one family
// with the site rather than eight unrelated clip-art styles.
const C = {
  deep: '#041e26',
  lagoon: '#5fd3c6',
  coral: '#ff6b57',
  sand: '#efe6d3',
  paper: '#fbfcfa',
  ink: '#0b2f38',
  sky: '#cfeaf0',
  skyWarm: '#f7e7cf',
  sea: '#2f8fa6',
  seaDeep: '#1f6f86',
  leaf: '#3f8a5a',
  leafDark: '#2c6a43',
  grass: '#8dbb74',
  wood: '#8a5a33',
  woodDark: '#5e3b20',
  roof: '#c4573d',
  wall: '#f2ede2',
  steel: '#6f8a90',
};

const svg = (body, bg) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="${bg}"/>${body}</svg>`;

const palm = (x, y, s = 1) => `
  <g transform="translate(${x} ${y}) scale(${s})">
    <path d="M0 0 C 8 -90 18 -170 6 -250" stroke="${C.woodDark}" stroke-width="16" fill="none" stroke-linecap="round"/>
    <g fill="${C.leaf}">
      <path d="M6 -250 C -60 -270 -120 -240 -150 -200 C -90 -230 -40 -235 6 -246z"/>
      <path d="M6 -250 C 70 -275 130 -245 160 -205 C 100 -232 50 -236 6 -246z"/>
      <path d="M6 -250 C -30 -310 -90 -320 -120 -300 C -60 -300 -20 -285 6 -250z"/>
      <path d="M6 -250 C 40 -315 100 -325 130 -305 C 70 -302 30 -285 6 -250z"/>
    </g>
    <g fill="${C.woodDark}"><circle cx="-6" cy="-238" r="11"/><circle cx="14" cy="-236" r="11"/><circle cx="4" cy="-226" r="10"/></g>
  </g>`;

const cloud = (x, y, s = 1) =>
  `<g fill="${C.paper}" opacity=".92" transform="translate(${x} ${y}) scale(${s})"><ellipse cx="0" cy="0" rx="70" ry="26"/><ellipse cx="45" cy="-14" rx="48" ry="30"/><ellipse cx="-40" cy="-8" rx="40" ry="22"/></g>`;

/** The eight scenes: key, fixed media id, picture. */
const IMAGES = [
  {
    key: 'bakery',
    id: 'e3a00000-0000-4000-8000-000000000001',
    svg: svg(
      `<rect x="0" y="470" width="${W}" height="170" fill="#c9925a"/>
       <rect x="70" y="70" width="230" height="170" rx="10" fill="${C.sky}"/>
       <path d="M70 155 H300 M185 70 V240" stroke="${C.wall}" stroke-width="10"/>
       <path d="M520 470 V300 a170 170 0 0 1 340 0 V470z" fill="#b5523b"/>
       <path d="M600 470 V380 a90 90 0 0 1 180 0 V470z" fill="#3b1f17"/>
       <ellipse cx="690" cy="440" rx="70" ry="22" fill="#ffb347"/>
       <ellipse cx="690" cy="446" rx="40" ry="12" fill="#ffe08a"/>
       <rect x="40" y="380" width="430" height="26" rx="6" fill="${C.wood}"/>
       <rect x="70" y="406" width="22" height="120" fill="${C.woodDark}"/>
       <rect x="420" y="406" width="22" height="120" fill="${C.woodDark}"/>
       <g fill="#d9954a">
         <ellipse cx="130" cy="360" rx="62" ry="28"/><ellipse cx="260" cy="356" rx="66" ry="32"/><ellipse cx="385" cy="362" rx="56" ry="26"/>
       </g>
       <g stroke="#a8662c" stroke-width="6" stroke-linecap="round">
         <path d="M105 352 l14 -10 M130 356 l14 -10 M155 360 l14 -10"/><path d="M232 348 l14 -12 M262 352 l14 -12 M292 356 l14 -12"/><path d="M362 356 l12 -9 M388 360 l12 -9"/>
       </g>
       <rect x="40" y="250" width="300" height="14" rx="4" fill="${C.wood}"/>
       <g fill="${C.lagoon}"><rect x="70" y="200" width="44" height="50" rx="8"/><rect x="140" y="190" width="44" height="60" rx="8"/></g>
       <rect x="210" y="205" width="60" height="45" rx="8" fill="${C.coral}"/>`,
      C.skyWarm,
    ),
  },
  {
    key: 'tank-roof',
    id: 'e3a00000-0000-4000-8000-000000000002',
    svg: svg(
      `${cloud(170, 110)}${cloud(720, 80, 1.2)}
       <g stroke="#8fc4d4" stroke-width="4" stroke-linecap="round">
         ${Array.from({ length: 18 }, (_, i) => `<path d="M${40 + i * 52} ${150 + (i % 3) * 18} l-14 36"/>`).join('')}
       </g>
       <path d="M0 430 C 200 380 420 400 560 420 C 700 440 840 400 960 410 V640 H0z" fill="${C.grass}"/>
       <path d="M0 500 C 260 470 600 490 960 470 V640 H0z" fill="#79a964"/>
       <rect x="120" y="300" width="420" height="190" fill="${C.wall}"/>
       <path d="M90 305 L330 210 L570 305z" fill="${C.roof}"/>
       <rect x="290" y="390" width="70" height="100" fill="${C.woodDark}"/>
       <g fill="${C.sky}"><rect x="160" y="350" width="90" height="70"/><rect x="410" y="350" width="90" height="70"/></g>
       <rect x="80" y="305" width="500" height="14" rx="6" fill="${C.steel}"/>
       <path d="M575 312 H640 V350" stroke="${C.steel}" stroke-width="14" fill="none" stroke-linejoin="round"/>
       <rect x="610" y="350" width="200" height="170" rx="16" fill="${C.seaDeep}"/>
       <ellipse cx="710" cy="350" rx="100" ry="20" fill="${C.sea}"/>
       <g stroke="${C.sea}" stroke-width="8"><path d="M612 400 H808 M612 450 H808"/></g>
       <rect x="640" y="520" width="140" height="20" fill="${C.wood}"/>`,
      C.sky,
    ),
  },
  {
    key: 'tank-close',
    id: 'e3a00000-0000-4000-8000-000000000003',
    svg: svg(
      `${palm(120, 520, 1.3)}${palm(860, 540, 1.1)}
       <rect x="0" y="500" width="${W}" height="140" fill="${C.grass}"/>
       <rect x="300" y="150" width="360" height="380" rx="26" fill="${C.seaDeep}"/>
       <ellipse cx="480" cy="150" rx="180" ry="34" fill="${C.sea}"/>
       <g stroke="${C.sea}" stroke-width="10"><path d="M302 250 H658 M302 340 H658 M302 430 H658"/></g>
       <rect x="440" y="450" width="80" height="22" rx="8" fill="${C.steel}"/>
       <rect x="500" y="462" width="22" height="40" rx="6" fill="${C.steel}"/>
       <g fill="${C.lagoon}"><path d="M511 520 q-10 18 0 26 q10 -8 0 -26z"/><path d="M511 556 q-8 14 0 20 q8 -6 0 -20z"/></g>
       <path d="M450 590 L470 520 H560 L580 590z" fill="${C.coral}"/>
       <rect x="270" y="530" width="420" height="24" fill="${C.wood}"/>`,
      '#d8eef2',
    ),
  },
  {
    key: 'house-stilts',
    id: 'e3a00000-0000-4000-8000-000000000004',
    svg: svg(
      `<circle cx="800" cy="120" r="60" fill="#ffd27a"/>
       <rect x="0" y="330" width="${W}" height="120" fill="${C.sea}"/>
       <path d="M0 360 H960 M0 400 H960" stroke="${C.lagoon}" stroke-width="6" stroke-dasharray="40 30"/>
       <path d="M0 430 C 300 410 600 420 960 440 V640 H0z" fill="#f0d9a0"/>
       <g fill="${C.woodDark}">${[300, 380, 460, 540, 620].map((x) => `<rect x="${x}" y="380" width="18" height="150"/>`).join('')}</g>
       <rect x="270" y="370" width="390" height="22" fill="${C.wood}"/>
       <rect x="300" y="250" width="340" height="122" fill="${C.wall}"/>
       <path d="M250 260 L470 150 L690 260z" fill="#7a4b2a"/>
       <rect x="440" y="290" width="60" height="82" fill="${C.woodDark}"/>
       <rect x="330" y="285" width="70" height="55" fill="${C.sky}"/><rect x="540" y="285" width="70" height="55" fill="${C.sky}"/>
       <path d="M640 392 L700 470" stroke="${C.wood}" stroke-width="14"/>
       ${palm(130, 560, 1.2)}`,
      C.sky,
    ),
  },
  {
    key: 'house-bracing',
    id: 'e3a00000-0000-4000-8000-000000000005',
    svg: svg(
      `${cloud(180, 120, 1.3)}${cloud(760, 150)}
       <rect x="0" y="470" width="${W}" height="170" fill="#b49a73"/>
       <rect x="220" y="260" width="420" height="230" fill="none" stroke="${C.wood}" stroke-width="18"/>
       <path d="M220 490 L430 260 M640 490 L430 260" stroke="${C.wood}" stroke-width="14"/>
       <path d="M430 260 V490" stroke="${C.wood}" stroke-width="14"/>
       <path d="M180 270 L430 140 L680 270z" fill="${C.steel}"/>
       <g stroke="${C.coral}" stroke-width="12" stroke-linecap="round"><path d="M300 225 V300"/><path d="M560 225 V300"/></g>
       <g fill="${C.wood}">${[0, 1, 2, 3].map((i) => `<rect x="${700 + i * 8}" y="${560 - i * 26}" width="200" height="22" rx="4"/>`).join('')}</g>
       <rect x="90" y="520" width="120" height="60" rx="8" fill="${C.coral}"/>
       <rect x="125" y="505" width="50" height="20" rx="6" fill="none" stroke="${C.ink}" stroke-width="8"/>`,
      '#dfe7ea',
    ),
  },
  {
    key: 'solar-classroom',
    id: 'e3a00000-0000-4000-8000-000000000006',
    svg: svg(
      `<circle cx="150" cy="120" r="64" fill="#ffd27a"/>
       <g stroke="#ffd27a" stroke-width="8" stroke-linecap="round">
         ${Array.from({ length: 8 }, (_, i) => {
           const a = (i * Math.PI) / 4;
           return `<path d="M${150 + Math.cos(a) * 82} ${120 + Math.sin(a) * 82} L${150 + Math.cos(a) * 110} ${120 + Math.sin(a) * 110}"/>`;
         }).join('')}
       </g>
       <path d="M0 470 C 320 440 640 450 960 430 V640 H0z" fill="${C.grass}"/>
       <rect x="300" y="300" width="460" height="200" fill="${C.wall}"/>
       <path d="M260 310 L530 200 L800 310z" fill="${C.ink}"/>
       <g fill="#244a7a" stroke="${C.sky}" stroke-width="3">
         ${[0, 1, 2, 3].map((i) => `<path d="M${330 + i * 60} ${282 - i * 24} l56 -23 l26 11 l-56 23z"/>`).join('')}
       </g>
       <g fill="${C.sky}"><rect x="340" y="350" width="100" height="80"/><rect x="620" y="350" width="100" height="80"/></g>
       <rect x="490" y="380" width="80" height="120" fill="${C.woodDark}"/>
       ${palm(860, 520, 1)}`,
      '#d6eef5',
    ),
  },
  {
    key: 'canoe-books',
    id: 'e3a00000-0000-4000-8000-000000000007',
    svg: svg(
      `<path d="M560 290 C 640 220 760 210 860 290z" fill="${C.leafDark}"/>
       <path d="M80 300 C 140 250 230 245 300 300z" fill="${C.leaf}"/>
       <rect x="0" y="290" width="${W}" height="350" fill="${C.sea}"/>
       <path d="M0 330 H960 M0 390 H960 M0 470 H960 M0 560 H960" stroke="${C.lagoon}" stroke-width="5" stroke-dasharray="60 40" opacity=".8"/>
       <path d="M170 430 H790 C 760 500 680 520 480 520 C 280 520 200 500 170 430z" fill="${C.woodDark}"/>
       <path d="M200 430 H760" stroke="${C.wood}" stroke-width="10"/>
       <g fill="#e0b064" stroke="${C.wood}" stroke-width="5">
         <rect x="290" y="370" width="110" height="64"/><rect x="420" y="360" width="120" height="74"/><rect x="560" y="378" width="100" height="56"/>
       </g>
       <path d="M300 402 H390 M432 397 H528 M570 406 H650" stroke="${C.wood}" stroke-width="5"/>
       <path d="M690 300 L800 560" stroke="${C.wood}" stroke-width="12" stroke-linecap="round"/>
       <ellipse cx="806" cy="576" rx="20" ry="40" fill="${C.wood}" transform="rotate(-24 806 576)"/>
       <g stroke="${C.ink}" stroke-width="5" fill="none" stroke-linecap="round"><path d="M200 140 q14 -14 28 0 q14 -14 28 0"/><path d="M300 100 q10 -10 20 0 q10 -10 20 0"/></g>`,
      C.skyWarm,
    ),
  },
  {
    key: 'coconut-oil',
    id: 'e3a00000-0000-4000-8000-000000000008',
    svg: svg(
      `${palm(160, 520, 1.4)}${palm(330, 500, 1.1)}${palm(860, 520, 1.3)}
       <rect x="0" y="480" width="${W}" height="160" fill="#e8d3a3"/>
       <g fill="${C.woodDark}"><circle cx="120" cy="560" r="26"/><circle cx="170" cy="575" r="24"/><circle cx="220" cy="556" r="25"/></g>
       <g fill="#f3efe3" stroke="#c9b98f" stroke-width="3"><circle cx="146" cy="545" r="12"/></g>
       <rect x="420" y="430" width="400" height="24" rx="6" fill="${C.wood}"/>
       <rect x="450" y="454" width="20" height="110" fill="${C.woodDark}"/><rect x="770" y="454" width="20" height="110" fill="${C.woodDark}"/>
       <g fill="#fbf3c8" stroke="#d8c98f" stroke-width="4">
         ${[0, 1, 2, 3, 4].map((i) => `<path d="M${470 + i * 62} 430 V360 q0 -16 12 -22 V320 h18 v18 q12 6 12 22 V430z"/>`).join('')}
       </g>
       <g fill="${C.lagoon}">${[0, 1, 2, 3, 4].map((i) => `<rect x="${482 + i * 62}" y="306" width="18" height="16" rx="3"/>`).join('')}</g>`,
      '#d7eef0',
    ),
  },
];

/** Paint every SVG at both sizes and return JPEG bytes. */
async function render(images) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><title>demo images</title>');
    const out = [];
    for (const img of images) {
      const [full, thumb] = await page.evaluate(
        async ({ source, sizes, quality }) => {
          const el = new Image();
          el.src = `data:image/svg+xml;base64,${btoa(source)}`;
          await el.decode();
          return sizes.map(([w, h]) => {
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            canvas.getContext('2d').drawImage(el, 0, 0, w, h);
            return canvas.toDataURL('image/jpeg', quality).split(',')[1];
          });
        },
        { source: img.svg, sizes: [[W, H], [THUMB_W, THUMB_H]], quality: QUALITY },
      );
      out.push({ ...img, data: Buffer.from(full, 'base64'), thumb: Buffer.from(thumb, 'base64') });
    }
    return out;
  } finally {
    await browser.close();
  }
}

/**
 * The checks services/media.js applies to uploads that matter here, repeated without
 * importing src/ (which needs the app's environment): no EXIF in any APPn segment, no
 * APP1 (XMP and the like) or APP13 (IPTC) at all, and nothing after the end-of-image
 * marker. Chromium's encoder writes JFIF (APP0) and an sRGB colour profile (APP2),
 * which carry no location or owner and which media.js accepts too.
 */
function assertCleanJpeg(buf, label) {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error(`${label}: not a JPEG`);
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) throw new Error(`${label}: broken marker at ${i}`);
    const marker = buf[i + 1];
    if (marker === 0xda) break; // start of scan: metadata can only come before it
    const length = buf.readUInt16BE(i + 2);
    const id = buf.toString('latin1', i + 4, i + 9);
    if (id === 'Exif\0' || marker === 0xe1 || marker === 0xed) {
      throw new Error(`${label}: carries an APP${marker - 0xe0} metadata block`);
    }
    i += 2 + length;
  }
  if (buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9) throw new Error(`${label}: bytes after the end marker`);
}

// 76-character lines (RFC 2045), which Postgres's decode(…, 'base64') reads through:
// it ignores the newlines, and the file stays diffable and editor-friendly.
const base64Lines = (buf) => buf.toString('base64').replace(/.{76}/g, '$&\n');

function sqlFor(rendered) {
  const media = rendered
    .map(
      (r) =>
        `  ('${r.id}', 'field_photo', 'image/jpeg', ${W}, ${H}, ${r.data.length}, '${createHash('sha256').update(r.data).digest('hex')}', 'none', 'pending', true)`,
    )
    .join(',\n');
  const blobs = rendered
    .map((r) => `  -- ${r.key}\n  ('${r.id}',\ndecode('\n${base64Lines(r.data)}\n', 'base64'),\ndecode('\n${base64Lines(r.thumb)}\n', 'base64'))`)
    .join(',\n');
  return [
    `${BEGIN} (scripts/make-demo-images.mjs writes this block; do not edit it by hand)`,
    '-- Illustrations with nobody in them (people_in_photo none), example data, waiting',
    '-- for review until the statements after this block attach each to its entry.',
    'insert into media (id, kind, mime_type, width, height, byte_size, sha256, people_in_photo, review_status, is_example)',
    'values',
    `${media}`,
    'on conflict (id) do nothing;',
    '',
    'insert into media_blobs (media_id, data, thumb)',
    'values',
    `${blobs}`,
    'on conflict (media_id) do nothing;',
    END,
  ].join('\n');
}

const rendered = await render(IMAGES);
for (const r of rendered) {
  assertCleanJpeg(r.data, r.key);
  assertCleanJpeg(r.thumb, `${r.key} thumbnail`);
}

const seed = readFileSync(SEED, 'utf8');
const start = seed.indexOf(BEGIN);
const stop = seed.indexOf(END);
if (start < 0 || stop < start) {
  throw new Error(`db/seed-demo.sql has no "${BEGIN}" … "${END}" block for the pictures to go in.`);
}
const lineStart = seed.lastIndexOf('\n', start) + 1;
writeFileSync(SEED, seed.slice(0, lineStart) + sqlFor(rendered) + seed.slice(stop + END.length));

for (const r of rendered) {
  console.log(`${r.key.padEnd(16)} ${String(r.data.length).padStart(6)} bytes, thumbnail ${String(r.thumb.length).padStart(5)} bytes`);
}
const total = rendered.reduce((n, r) => n + r.data.length + r.thumb.length, 0);
console.log(`Wrote ${rendered.length} pictures (${Math.round(total / 1024)} KB) into db/seed-demo.sql`);
