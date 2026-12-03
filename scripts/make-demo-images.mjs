#!/usr/bin/env node
// Placeholder pictures for the example field entries of the demo seed (phases 3 and 10).
//
//   node scripts/make-demo-images.mjs              both blocks
//   node scripts/make-demo-images.mjs --phase 10   only phase 10's block
//
// Draws flat illustrations (no people, no text, no cultural motifs: §6.4 "Imagery";
// the brand guide's photography rules: no pity imagery) as JPEGs and writes them into
// db/seed-demo.sql between each phase's "BEGIN generated demo images" and "END
// generated demo images" lines, as two INSERTs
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
//
// Phase 3 has eight scenes (the six projects of phase 2). Phase 10 (final polish R39)
// adds ten, one for each example project on the live site: each is that project's
// cover and the photo of one of its approved entries. They use the brand palette (D12:
// Deep Ocean, Forest Green, Sunrise Gold as a fill only, Mist) with earth and plant
// tones. Run with --phase 10 to redraw only those, so phase 3's bytes stay as they are
// (a newer Chromium encodes the same picture slightly differently).
//
// Every row it writes is is_example = true and review_status 'pending' (the seed's
// later statements attach and approve them), so the pictures follow the "Show example
// data" setting like every other example row. Production loads only phase 10 of the
// demo seed (scripts/db-init.mjs --seed-demo-only --phase 10). db/seed-demo.sql is
// frozen for the launch: running this script rewrites it, so do not run it casually.

import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED = path.join(ROOT, 'db', 'seed-demo.sql');
// Each phase's block: its first line starts with begin, its last line is end.
const BLOCKS = {
  3: { begin: '-- BEGIN generated demo images (', end: '-- END generated demo images' },
  10: { begin: '-- BEGIN generated demo images for phase 10 (', end: '-- END generated demo images for phase 10' },
};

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

// Scene helpers: svg() wraps a body in a full-size picture with a background colour;
// palm() and cloud() are reusable props placed with translate and scale.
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

/** Phase 3's eight scenes: key, fixed media id, picture. */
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

// The brand palette (D12, brand/BRAND_GUIDE.md) for phase 10's scenes, with the same
// earth and plant tones as above. Sunrise Gold is only ever a fill (the sun, lamps).
const B = {
  ocean: '#123a52',
  forest: '#287a57',
  gold: '#f2c14e',
  mist: '#eaf2f3',
  ink: '#153746',
  white: '#ffffff',
  sea: '#3b7f99',
  seaLight: '#8cc3d1',
  sky: '#d9ecf2',
  skyDusk: '#2a4f68',
  leaf: '#3f8a5a',
  grass: '#9cc283',
  sand: '#ead9b0',
  wood: '#8a5a33',
  woodDark: '#5e3b20',
  wall: '#f4efe4',
  roof: '#4f6f7a',
  steel: '#7d949a',
  tank: '#2f6f86',
};

// Phase 10 helpers: a gold sun, and a band of rolling hills whose top edge is near y.
const sun = (x, y, r = 56) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${B.gold}"/>`;
const hills = (y, fill) => `<path d="M0 ${y} C 220 ${y - 50} 420 ${y - 30} 600 ${y - 10} C 760 ${y + 5} 860 ${y - 30} 960 ${y - 20} V640 H0z" fill="${fill}"/>`;

/** Phase 10's ten scenes (R39), one per example project on the live site, in the seed's order. */
const IMAGES_10 = [
  {
    key: 'hand-washing',
    id: 'eaa00000-0000-4000-8000-000000000001',
    svg: svg(
      `${sun(820, 110)}${cloud(220, 100)}
       ${hills(470, B.grass)}
       <rect x="80" y="250" width="380" height="240" fill="${B.wall}"/>
       <path d="M50 255 L270 170 L490 255z" fill="${B.roof}"/>
       <rect x="230" y="370" width="70" height="120" fill="${B.ocean}"/>
       <rect x="110" y="300" width="80" height="60" fill="${B.sky}"/><rect x="350" y="300" width="80" height="60" fill="${B.sky}"/>
       <rect x="560" y="200" width="170" height="210" rx="18" fill="${B.tank}"/>
       <ellipse cx="645" cy="200" rx="85" ry="18" fill="${B.sea}"/>
       <path d="M600 410 H860" stroke="${B.steel}" stroke-width="14"/>
       ${[0, 1, 2].map((i) => `<path d="M${640 + i * 80} 410 v34" stroke="${B.steel}" stroke-width="10" stroke-linecap="round"/><path d="M${615 + i * 80} 470 h56 l-8 30 h-40z" fill="${B.mist}" stroke="${B.steel}" stroke-width="4"/>`).join('')}
       <rect x="580" y="500" width="300" height="20" fill="${B.wood}"/>
       <rect x="596" y="520" width="16" height="70" fill="${B.woodDark}"/><rect x="848" y="520" width="16" height="70" fill="${B.woodDark}"/>
       <rect x="885" y="440" width="34" height="24" rx="6" fill="${B.forest}"/>`,
      B.sky,
    ),
  },
  {
    key: 'fish-stall',
    id: 'eaa00000-0000-4000-8000-000000000002',
    svg: svg(
      `${sun(140, 110, 50)}${cloud(700, 90)}
       <rect x="0" y="300" width="${W}" height="140" fill="${B.sea}"/>
       <path d="M0 340 H960 M0 390 H960" stroke="${B.seaLight}" stroke-width="5" stroke-dasharray="50 40"/>
       <path d="M560 360 H840 C 820 395 780 405 700 405 C 620 405 580 395 560 360z" fill="${B.woodDark}"/>
       <rect x="0" y="430" width="${W}" height="210" fill="${B.sand}"/>
       <path d="M90 250 H500 L470 300 H120z" fill="${B.forest}"/>
       <path d="M120 300 H470" stroke="${B.white}" stroke-width="6" stroke-dasharray="30 20"/>
       <rect x="130" y="300" width="14" height="220" fill="${B.woodDark}"/><rect x="446" y="300" width="14" height="220" fill="${B.woodDark}"/>
       <rect x="110" y="440" width="370" height="24" fill="${B.wood}"/>
       <rect x="150" y="380" width="140" height="60" rx="8" fill="${B.white}" stroke="${B.steel}" stroke-width="5"/>
       <rect x="150" y="372" width="140" height="16" rx="6" fill="${B.ocean}"/>
       <g fill="${B.steel}"><rect x="330" y="420" width="90" height="20" rx="4"/><rect x="368" y="370" width="14" height="50"/><path d="M330 360 h90 l-12 14 h-66z"/></g>
       <g fill="${B.seaLight}" stroke="${B.ocean}" stroke-width="3">
         <path d="M170 480 q40 -22 80 0 q-40 22 -80 0z M250 480 l18 -12 v24z"/>
         <path d="M300 492 q36 -18 72 0 q-36 18 -72 0z M372 492 l16 -10 v20z"/>
       </g>
       <rect x="110" y="464" width="370" height="60" fill="${B.wood}" opacity=".85"/>`,
      B.sky,
    ),
  },
  {
    key: 'kindergarten',
    id: 'eaa00000-0000-4000-8000-000000000003',
    svg: svg(
      `${sun(160, 120)}${cloud(760, 110, 1.1)}
       ${hills(480, B.grass)}
       ${palm(880, 520, 1)}
       <g fill="${B.woodDark}">${[260, 360, 460, 560, 660].map((x) => `<rect x="${x}" y="420" width="16" height="90"/>`).join('')}</g>
       <rect x="230" y="410" width="470" height="18" fill="${B.wood}"/>
       <rect x="250" y="270" width="430" height="142" fill="${B.wall}"/>
       <path d="M210 280 L465 175 L720 280z" fill="${B.forest}"/>
       <rect x="430" y="320" width="70" height="92" fill="${B.ocean}"/>
       <rect x="280" y="305" width="110" height="70" fill="${B.sky}"/><rect x="540" y="305" width="110" height="70" fill="${B.sky}"/>
       <path d="M280 305 l-26 70 M390 305 l26 70 M540 305 l-26 70 M650 305 l26 70" stroke="${B.gold}" stroke-width="10"/>
       <g fill="${B.gold}"><rect x="300" y="462" width="40" height="40" rx="4"/></g>
       <g fill="${B.forest}"><rect x="350" y="472" width="30" height="30" rx="4"/></g>
       <g fill="${B.ocean}"><rect x="318" y="432" width="30" height="30" rx="4"/></g>
       <path d="M430 412 L410 500 M500 412 L520 500" stroke="${B.wood}" stroke-width="10"/>
       <g fill="${B.tank}"><rect x="580" y="470" width="34" height="8"/><rect x="584" y="478" width="6" height="26"/><rect x="604" y="478" width="6" height="26"/><rect x="580" y="446" width="6" height="26"/></g>`,
      B.sky,
    ),
  },
  {
    key: 'home-repairs',
    id: 'eaa00000-0000-4000-8000-000000000004',
    svg: svg(
      `${cloud(200, 110, 1.2)}${cloud(780, 140)}
       ${hills(500, B.grass)}
       ${palm(110, 560, 1.1)}
       <g fill="${B.woodDark}">${[320, 420, 520, 620].map((x) => `<rect x="${x}" y="400" width="18" height="130"/>`).join('')}</g>
       <rect x="290" y="390" width="380" height="20" fill="${B.wood}"/>
       <rect x="310" y="260" width="340" height="132" fill="${B.wall}"/>
       <path d="M270 270 L480 170 L690 270z" fill="${B.steel}"/>
       <path d="M330 270 V395 M630 270 V395" stroke="${B.forest}" stroke-width="10" stroke-linecap="round"/>
       <path d="M310 392 L650 262" stroke="${B.wood}" stroke-width="10"/>
       <path d="M338 410 L412 520 M612 410 L538 520" stroke="${B.wood}" stroke-width="10"/>
       <rect x="455" y="300" width="60" height="92" fill="${B.ocean}"/>
       <g stroke="${B.wood}" stroke-width="10" stroke-linecap="round"><path d="M760 520 L820 300 M820 520 L880 300"/><path d="M772 476 h60 M784 432 h60 M796 388 h60 M808 344 h60"/></g>
       <rect x="150" y="540" width="120" height="50" rx="8" fill="${B.forest}"/>
       <rect x="185" y="526" width="50" height="18" rx="6" fill="none" stroke="${B.ink}" stroke-width="7"/>`,
      B.sky,
    ),
  },
  {
    key: 'carpentry',
    id: 'eaa00000-0000-4000-8000-000000000005',
    svg: svg(
      `<rect x="0" y="0" width="${W}" height="420" fill="${B.wall}"/>
       <rect x="0" y="420" width="${W}" height="220" fill="#c9a27a"/>
       <rect x="80" y="70" width="260" height="170" fill="${B.sky}"/>
       <path d="M80 155 H340 M210 70 V240" stroke="${B.white}" stroke-width="10"/>
       <rect x="420" y="90" width="460" height="18" fill="${B.wood}"/>
       <g stroke="${B.ink}" stroke-width="8" stroke-linecap="round">
         <path d="M470 108 v60"/><path d="M560 108 v80"/><path d="M660 108 v50"/><path d="M760 108 v70"/>
       </g>
       <g fill="${B.steel}"><path d="M450 168 h40 v18 h-40z"/><path d="M548 188 l24 0 l-4 40 h-16z"/><path d="M640 158 h40 l-20 30z"/><circle cx="760" cy="196" r="18"/></g>
       <rect x="80" y="360" width="800" height="30" rx="6" fill="${B.wood}"/>
       <rect x="110" y="390" width="26" height="170" fill="${B.woodDark}"/><rect x="824" y="390" width="26" height="170" fill="${B.woodDark}"/>
       <g fill="#d9b07a" stroke="${B.wood}" stroke-width="4"><rect x="140" y="320" width="300" height="20"/><rect x="160" y="300" width="260" height="20"/></g>
       <path d="M480 330 L640 330 L660 350 L480 350z" fill="${B.steel}"/>
       <rect x="640" y="318" width="70" height="26" rx="8" fill="${B.forest}"/>
       <g fill="${B.wood}"><rect x="600" y="470" width="220" height="22"/><rect x="610" y="492" width="16" height="90"/><rect x="794" y="492" width="16" height="90"/><rect x="600" y="400" width="16" height="70"/></g>
       <path d="M150 600 l40 -40 M200 600 l30 -30 M260 604 l36 -36" stroke="#e7c9a0" stroke-width="8" stroke-linecap="round"/>`,
      B.wall,
    ),
  },
  {
    key: 'homework-club',
    id: 'eaa00000-0000-4000-8000-000000000006',
    svg: svg(
      `<g fill="${B.mist}">${[[120, 80], [260, 150], [420, 60], [700, 110], [860, 70], [560, 170]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4"/>`).join('')}</g>
       <circle cx="800" cy="200" r="40" fill="${B.mist}"/><circle cx="816" cy="190" r="36" fill="${B.skyDusk}"/>
       <rect x="0" y="300" width="${W}" height="340" fill="${B.ocean}"/>
       <rect x="120" y="420" width="720" height="30" rx="6" fill="${B.wood}"/>
       <rect x="150" y="450" width="24" height="150" fill="${B.woodDark}"/><rect x="786" y="450" width="24" height="150" fill="${B.woodDark}"/>
       <circle cx="480" cy="330" r="140" fill="${B.gold}" opacity=".18"/>
       <rect x="462" y="330" width="36" height="90" rx="8" fill="${B.steel}"/>
       <path d="M430 330 h100 l-20 -50 h-60z" fill="${B.forest}"/>
       <circle cx="480" cy="300" r="18" fill="${B.gold}"/>
       <path d="M200 416 q70 -24 140 0 v-6 q-70 -24 -140 0z" fill="${B.white}"/>
       <path d="M270 404 v12" stroke="${B.steel}" stroke-width="3"/>
       <path d="M600 416 q70 -24 140 0 v-6 q-70 -24 -140 0z" fill="${B.white}"/>
       <path d="M670 404 v12" stroke="${B.steel}" stroke-width="3"/>
       <g stroke="${B.steel}" stroke-width="3"><path d="M220 402 h36 M220 396 h30 M620 402 h36 M684 396 h36"/></g>
       <rect x="560" y="370" width="16" height="46" rx="4" fill="${B.gold}"/>`,
      B.skyDusk,
    ),
  },
  {
    key: 'copra-dryer',
    id: 'eaa00000-0000-4000-8000-000000000007',
    svg: svg(
      `${sun(760, 100, 48)}
       ${palm(100, 540, 1.3)}${palm(880, 540, 1.2)}
       <rect x="0" y="480" width="${W}" height="160" fill="${B.sand}"/>
       <path d="M220 230 L480 150 L740 230z" fill="${B.roof}"/>
       <g fill="#2d4e6b" stroke="${B.sky}" stroke-width="3">${[0, 1, 2, 3].map((i) => `<path d="M${300 + i * 90} ${206 - i * 10} l70 -21 l20 8 l-70 21z"/>`).join('')}</g>
       <g fill="${B.woodDark}"><rect x="250" y="230" width="18" height="280"/><rect x="692" y="230" width="18" height="280"/></g>
       ${[300, 380, 460].map((y) => `<rect x="268" y="${y}" width="424" height="14" fill="${B.wood}"/>`).join('')}
       <g fill="#e8dcc0" stroke="#b39a6a" stroke-width="3">${Array.from({ length: 9 }, (_, i) => `<path d="M${290 + i * 44} ${300} a18 12 0 0 1 36 0z"/>`).join('')}</g>
       <g fill="#7a4a2a">${Array.from({ length: 22 }, (_, i) => `<ellipse cx="${290 + i * 18}" cy="${374 - (i % 2) * 4}" rx="8" ry="5"/>`).join('')}</g>
       <g fill="#e8dcc0" stroke="#b39a6a" stroke-width="3">${Array.from({ length: 9 }, (_, i) => `<path d="M${290 + i * 44} ${460} a18 12 0 0 1 36 0z"/>`).join('')}</g>
       <g fill="${B.woodDark}"><circle cx="160" cy="590" r="24"/><circle cx="206" cy="602" r="22"/><circle cx="790" cy="596" r="24"/></g>`,
      B.sky,
    ),
  },
  {
    key: 'rain-tanks',
    id: 'eaa00000-0000-4000-8000-000000000008',
    svg: svg(
      `${cloud(200, 90, 1.2)}${cloud(620, 70)}
       <g stroke="${B.seaLight}" stroke-width="4" stroke-linecap="round">${Array.from({ length: 12 }, (_, i) => `<path d="M${120 + i * 60} ${140 + (i % 3) * 16} l-12 32"/>`).join('')}</g>
       <rect x="0" y="420" width="${W}" height="220" fill="${B.sea}"/>
       <path d="M0 460 C 240 430 520 440 960 420 V640 H0z" fill="#d8cfb4"/>
       <path d="M0 520 C 300 500 640 510 960 490 V640 H0z" fill="${B.grass}"/>
       <rect x="160" y="300" width="330" height="190" fill="${B.wall}"/>
       <path d="M130 305 L325 215 L520 305z" fill="${B.steel}"/>
       <rect x="290" y="390" width="64" height="100" fill="${B.ocean}"/>
       <rect x="190" y="340" width="70" height="56" fill="${B.sky}"/><rect x="390" y="340" width="70" height="56" fill="${B.sky}"/>
       <rect x="120" y="305" width="410" height="12" rx="5" fill="${B.steel}"/>
       <path d="M525 312 H600 V350" stroke="${B.steel}" stroke-width="12" fill="none" stroke-linejoin="round"/>
       <rect x="570" y="350" width="190" height="170" rx="16" fill="${B.tank}"/>
       <ellipse cx="665" cy="350" rx="95" ry="18" fill="${B.sea}"/>
       <g stroke="${B.sea}" stroke-width="8"><path d="M572 400 H758 M572 450 H758"/></g>
       <path d="M700 480 h44 v14 h-14 v20" stroke="${B.steel}" stroke-width="10" fill="none"/>
       <path d="M700 540 h70 l-10 26 h-50z" fill="${B.mist}" stroke="${B.steel}" stroke-width="4"/>
       ${palm(860, 560, 1)}`,
      B.sky,
    ),
  },
  {
    key: 'library',
    id: 'eaa00000-0000-4000-8000-000000000009',
    svg: svg(
      `<rect x="0" y="0" width="${W}" height="${H}" fill="${B.wall}"/>
       <rect x="0" y="470" width="${W}" height="170" fill="#c9a27a"/>
       <rect x="600" y="90" width="280" height="210" fill="${B.sky}"/>
       <rect x="600" y="220" width="280" height="80" fill="${B.sea}"/>
       <path d="M690 250 H820 C 810 270 790 276 755 276 C 720 276 700 270 690 250z" fill="${B.woodDark}"/>
       <rect x="730" y="232" width="40" height="20" fill="#e0b064"/>
       ${sun(820, 140, 26)}
       <path d="M600 195 H880 M740 90 V300" stroke="${B.white}" stroke-width="10"/>
       <rect x="70" y="100" width="420" height="380" fill="${B.wood}"/>
       ${[0, 1, 2].map((r) => `<rect x="86" y="${116 + r * 120}" width="388" height="104" fill="${B.woodDark}"/>`).join('')}
       ${[0, 1, 2].map((r) => Array.from({ length: 11 }, (_, i) => {
         const colors = [B.forest, B.ocean, B.gold, '#c4573d', B.tank, B.mist];
         const h = 70 + ((i * 7 + r * 3) % 4) * 8;
         return `<rect x="${96 + i * 34}" y="${220 + r * 120 - h}" width="28" height="${h}" fill="${colors[(i + r) % colors.length]}"/>`;
       }).join('')).join('')}
       <rect x="560" y="520" width="320" height="70" rx="10" fill="${B.forest}"/>
       <g fill="#e0b064" stroke="${B.wood}" stroke-width="4"><rect x="120" y="510" width="120" height="70"/><rect x="260" y="520" width="110" height="60"/></g>
       <path d="M640 520 q50 -26 100 0 v-8 q-50 -26 -100 0z" fill="${B.white}"/>`,
      B.wall,
    ),
  },
  {
    key: 'cyclone-homes',
    id: 'eaa00000-0000-4000-8000-000000000010',
    svg: svg(
      `<path d="M0 0 H960 V300 H0z" fill="#b9d3dc"/>
       ${cloud(260, 120, 1.4)}${cloud(700, 90, 1.2)}
       <g stroke="${B.white}" stroke-width="5" stroke-linecap="round" opacity=".8"><path d="M80 220 h120 M300 250 h90 M620 210 h140"/></g>
       ${hills(470, B.leaf)}
       <g transform="rotate(-8 150 520)">${palm(150, 560, 1.2)}</g>
       <g transform="rotate(-10 840 520)">${palm(840, 560, 1.1)}</g>
       <g fill="${B.woodDark}">${[330, 430, 530, 630].map((x) => `<rect x="${x}" y="420" width="18" height="100"/>`).join('')}</g>
       <rect x="300" y="410" width="380" height="20" fill="${B.wood}"/>
       <rect x="320" y="290" width="340" height="122" fill="${B.wall}"/>
       <path d="M290 300 L490 200 L690 300z" fill="${B.forest}"/>
       <g stroke="${B.steel}" stroke-width="8" stroke-linecap="round"><path d="M360 262 V420"/><path d="M490 205 V300"/><path d="M620 262 V420"/></g>
       <rect x="460" y="330" width="60" height="82" fill="${B.ocean}"/>
       <rect x="350" y="320" width="70" height="50" fill="${B.sky}"/><rect x="560" y="320" width="70" height="50" fill="${B.sky}"/>
       <path d="M350 320 h70 M560 320 h70" stroke="${B.wood}" stroke-width="8"/>`,
      '#b9d3dc',
    ),
  },
];

/**
 * Paint every SVG at both sizes and return JPEG bytes. Each scene is loaded as an
 * <img> from a data: URL (btoa is safe: the scenes are ASCII), drawn onto a canvas at
 * 960 x 640 and at 240 x 160, and encoded with toDataURL('image/jpeg', 0.72).
 * @returns {Promise<Array<{key: string, id: string, svg: string, data: Buffer, thumb: Buffer}>>}
 */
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
  // Walk the segments after SOI (FF D8): each is FF, a marker byte, and a 2-byte length
  // that counts itself and the payload. APPn markers are E0-EF.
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

/**
 * The SQL block for one phase: an INSERT into media (fixed ids, field_photo, nobody in
 * the picture, pending review, example) and one into media_blobs (picture and
 * thumbnail as base64 literals). ON CONFLICT DO NOTHING on the ids makes a second run of
 * the seed change nothing.
 */
function sqlFor(rendered, block) {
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
    `${block.begin}scripts/make-demo-images.mjs writes this block; do not edit it by hand)`,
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
    block.end,
  ].join('\n');
}

// Main: draw each chosen phase, check the JPEGs, splice the new block over the old one
// (from the start of its BEGIN line to the end of its own END line), and write the file
// once at the end, so a failure leaves db/seed-demo.sql untouched.
const only = process.argv.includes('--phase') ? Number(process.argv[process.argv.indexOf('--phase') + 1]) : null;
const PHASES = [
  { phase: 3, images: IMAGES },
  { phase: 10, images: IMAGES_10 },
].filter((p) => only === null || p.phase === only);
if (!PHASES.length) throw new Error('--phase must be 3 or 10.');

let seed = readFileSync(SEED, 'utf8');
for (const { phase, images } of PHASES) {
  const block = BLOCKS[phase];
  const rendered = await render(images);
  for (const r of rendered) {
    assertCleanJpeg(r.data, r.key);
    assertCleanJpeg(r.thumb, `${r.key} thumbnail`);
  }
  const start = seed.indexOf(block.begin);
  // The block's own END line: the first one after its BEGIN that is exactly block.end.
  const endRe = new RegExp(`^${block.end.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm');
  const after = start < 0 ? null : endRe.exec(seed.slice(start));
  if (start < 0 || !after) {
    throw new Error(`db/seed-demo.sql has no "${block.begin}…" … "${block.end}" block for phase ${phase}'s pictures to go in.`);
  }
  const stop = start + after.index;
  const lineStart = seed.lastIndexOf('\n', start) + 1;
  seed = seed.slice(0, lineStart) + sqlFor(rendered, block) + seed.slice(stop + block.end.length);
  for (const r of rendered) {
    console.log(`${r.key.padEnd(16)} ${String(r.data.length).padStart(6)} bytes, thumbnail ${String(r.thumb.length).padStart(5)} bytes`);
  }
  const total = rendered.reduce((n, r) => n + r.data.length + r.thumb.length, 0);
  console.log(`Phase ${phase}: ${rendered.length} pictures (${Math.round(total / 1024)} KB)`);
}
writeFileSync(SEED, seed);
console.log('Wrote db/seed-demo.sql');
