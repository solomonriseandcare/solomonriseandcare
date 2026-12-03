#!/usr/bin/env node
// The brand kit build (§6.5): the logo sources in brand/ and every file exported from them.
//
//   npm run brand:export                        render brand/*.svg into PNG, PDF and icons
//   node scripts/brand-export.mjs --outline     first rebuild brand/*.svg from the team's
//                                               artwork, then render
//   … --outline --republish                     also replace the published files in place
//                                               (final polish D12, before launch only)
//
// The logo is the team's own artwork (team package: a sunrise over three rising pillars
// on a shared baseline), not a new design. The artwork differs from the team's files in
// two ways, both required by §6.5:
//   1. The sun rays are 7 units wide instead of 4 (the baseline's weight). At 4 a ray is
//      about 1 px wide when the icon is 32 px, under the 1.5 px floor; at 7 it is 1.9 px.
//      We thickened them rather than dropping them in a small favicon variant, so there
//      is exactly one mark at every size.
//   2. The wordmark is outlined into paths. The team's file asks for Noto Sans as live
//      text, which renders in whatever font a machine happens to have (and an <img> SVG
//      can't load web fonts at all), so the letters are outlined from Noto Sans itself
//      (final polish D12: @fontsource/noto-sans, the same files public/fonts/ comes
//      from; Bold for the name, SemiBold for "ASSOCIATION"), at the team's sizes,
//      weights, positions and letter spacing. (Until the polish they were outlined from
//      Figtree, the site's old font.)
// Shapes, coordinates, colours and text settings are copied from the team's SVGs; only
// the canvases are trimmed (ICON_VIEWBOX and FULL below say why).
//
// --outline overwrites brand/*.svg, so use it only to change the wordmark or the mark in
// code. A designer who edits brand/*.svg by hand (or in Figma) runs plain
// `npm run brand:export` afterwards.
//
// Outputs, all committed:
//   public/brand/<BRAND_VERSION>/  the six SVGs; PNGs at 16, 32, 48, 180, 192, 512 and 1024
//                                  px wide; a one-page PDF of each; favicon.svg,
//                                  favicon-32.png, apple-touch-icon.png and the PWA icons
//   public/field/icons/            the field app's icons (manifest and top bar)
//   db/seed.sql                    the marked "brand kit" section: the six SVGs as website
//                                  images, so they appear in the media library (§8.4)
//
// public/brand/** is served with a year-long immutable cache (src/app.js), so a file
// there must never change in place: when the artwork changes, bump BRAND_VERSION. The
// script refuses to overwrite a published SVG with different artwork.
//
// No new dependencies: WOFF tables are inflated with node:zlib and the TrueType outlines
// and GPOS kerning are read by the small reader below; Playwright (already a dev
// dependency for the end-to-end tests) does the rendering, as §3 says.
//
// The file in five parts: (1) the artwork's shapes and colours; (2) a minimal font
// reader (WOFF tables, cmap, glyf outlines, GPOS pair kerning); (3) laying out and
// outlining the wordmark into SVG paths; (4) rendering PNGs, PDFs and icon tiles in
// Chromium; (5) writing the seed section. It is a developer tool: the running app only
// serves the files it wrote. tests/api/brand-files.test.js checks the published files
// (it imports BRAND_VERSION from here).
//
// After launch: public/brand/v1/* is cached for a year by browsers and Cloudflare, so
// --republish must not be used on the live site; bump BRAND_VERSION instead.
// docs/REDESIGN_HANDOVER.md item 16 asks for a Cloudflare purge of /brand/v1/* after
// the first deploy, because the v1 files were replaced in place before launch.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRAND_DIR = path.join(ROOT, 'brand');
/** Bump (v2, v3…) whenever the artwork changes: see the cache note at the top. */
export const BRAND_VERSION = 'v1';
const OUT_DIR = path.join(ROOT, 'public', 'brand', BRAND_VERSION);
const FIELD_ICONS = path.join(ROOT, 'public', 'field', 'icons');
const SEED_FILE = path.join(ROOT, 'db', 'seed.sql');
const FONT_DIR = path.join(ROOT, 'node_modules', '@fontsource', 'noto-sans', 'files');

// ---------------------------------------------------------------------------------
// 1. The team's artwork

/** The logo's own colours (team brand guide). The website keeps the §6.4 palette. */
export const LOGO_COLORS = {
  gold: '#F2C14E', // Sunrise Gold: sun, "&"
  green: '#287A57', // Forest Green: outer pillars, "ASSOCIATION"
  ocean: '#123A52', // Deep Ocean: middle pillar, baseline, wordmark
};

/** The six files: two lockups × colour, black and white. */
export const VARIANTS = [
  { file: 'logo-full.svg', lockup: 'full', tone: 'colour' },
  { file: 'logo-full-black.svg', lockup: 'full', tone: 'black' },
  { file: 'logo-full-white.svg', lockup: 'full', tone: 'white' },
  { file: 'logo-icon.svg', lockup: 'icon', tone: 'colour' },
  { file: 'logo-icon-black.svg', lockup: 'icon', tone: 'black' },
  { file: 'logo-icon-white.svg', lockup: 'icon', tone: 'white' },
];

const ONE_COLOUR = { black: '#000000', white: '#FFFFFF' };

/** Which colour each part takes in a variant. */
function paletteFor(tone) {
  if (tone === 'colour') {
    const { gold, green, ocean } = LOGO_COLORS;
    return { sun: gold, outer: green, middle: ocean, base: ocean, words: ocean, amp: gold, assoc: green };
  }
  const c = ONE_COLOUR[tone];
  return { sun: c, outer: c, middle: c, base: c, words: c, amp: c, assoc: c };
}

/** Ray stroke width in mark units; the team's file had 4 (see the header). */
export const RAY_WIDTH = 7;

/**
 * The mark as the team drew it, in the team's own coordinates (their files place it
 * with translate(12 7)); only the ray width differs. Rects keep their rx so the source
 * stays editable as shapes rather than flattened paths.
 */
function markShapes(p) {
  return [
    `<circle cx="56" cy="24" r="13" fill="${p.sun}"/>`,
    `<path d="M56 3v-3M40 8l-5-6M72 8l5-6" fill="none" stroke="${p.sun}" stroke-width="${RAY_WIDTH}" stroke-linecap="round"/>`,
    `<rect x="13" y="55" width="20" height="37" rx="8" fill="${p.outer}"/>`,
    `<rect x="46" y="43" width="20" height="49" rx="8" fill="${p.middle}"/>`,
    `<rect x="79" y="31" width="20" height="61" rx="8" fill="${p.outer}"/>`,
    `<path d="M7 99h98" fill="none" stroke="${p.base}" stroke-width="7" stroke-linecap="round"/>`,
  ];
}

// The mark's ink inside the team's translate(12 7): x 15.5–120.5 (the baseline's round
// ends), y 3.5–109.5 (the top ray's cap to the baseline's). The team's icon canvas,
// 132 × 120 from the origin, sat that ink a few units off centre; the square canvas
// below keeps the team's 120 height and centres the ink, so a square favicon or app
// icon cut from it is balanced.
const ICON_VIEWBOX = { x: 8, y: -3.5, w: 120, h: 120 };

// The full lockup keeps the team's 170-unit height, mark placement
// (translate(2 24) scale(1.18)) and text settings; only its width follows the outlined
// wordmark (the team's 900 left over a third of the canvas empty, which would push the
// menu aside in a top bar).
const FULL = {
  height: 170,
  markTransform: 'translate(2 24) scale(1.18) translate(12 7)',
  markLeft: 2 + 1.18 * (12 + 3.5), // ink's left edge, mirrored as the right margin
  name: { x: 160, y: 91, size: 43, weight: 700, letterSpacing: -1.5 },
  assoc: { x: 163, y: 127, size: 18, weight: 600, letterSpacing: 5 },
};

// ---------------------------------------------------------------------------------
// 2. Reading Noto Sans: WOFF 1.0 → TrueType outlines, advances and kerning

/**
 * The tables of a WOFF 1.0 font by tag ('head', 'glyf', ...). WOFF is a TrueType font
 * whose tables may each be zlib-compressed: a table directory of 20-byte entries
 * starting at byte 44 gives each table's offset, compressed and original length.
 * @param {Buffer} buf
 * @returns {Map<string, Buffer>}
 */
function readWoff(buf) {
  if (buf.toString('ascii', 0, 4) !== 'wOFF') throw new Error('Expected a WOFF 1.0 font');
  const tables = new Map();
  for (let i = 0; i < buf.readUInt16BE(12); i += 1) {
    const e = 44 + i * 20;
    const offset = buf.readUInt32BE(e + 4);
    const compressed = buf.readUInt32BE(e + 8);
    const original = buf.readUInt32BE(e + 12);
    const raw = buf.subarray(offset, offset + compressed);
    tables.set(buf.toString('ascii', e, e + 4), compressed < original ? inflateSync(raw) : raw);
  }
  return tables;
}

/** Unicode → glyph id from the Windows BMP subtable (format 4), all the latin subset needs. */
function readCmap(buf) {
  let sub = -1;
  for (let i = 0; i < buf.readUInt16BE(2); i += 1) {
    const r = 4 + i * 8;
    const off = buf.readUInt32BE(r + 4);
    if (buf.readUInt16BE(r) === 3 && buf.readUInt16BE(r + 2) === 1 && buf.readUInt16BE(off) === 4) sub = off;
  }
  if (sub < 0) throw new Error('Font has no Windows Unicode BMP cmap');
  const segX2 = buf.readUInt16BE(sub + 6);
  const ends = sub + 14;
  const starts = ends + segX2 + 2;
  const deltas = starts + segX2;
  const ranges = deltas + segX2;
  const map = new Map();
  for (let s = 0; s < segX2 / 2; s += 1) {
    const end = buf.readUInt16BE(ends + 2 * s);
    const start = buf.readUInt16BE(starts + 2 * s);
    const delta = buf.readInt16BE(deltas + 2 * s);
    const rangeOffset = buf.readUInt16BE(ranges + 2 * s);
    for (let c = start; c <= end && c !== 0xffff; c += 1) {
      let g;
      if (rangeOffset === 0) g = (c + delta) & 0xffff;
      else {
        const raw = buf.readUInt16BE(ranges + 2 * s + rangeOffset + 2 * (c - start));
        g = raw === 0 ? 0 : (raw + delta) & 0xffff;
      }
      map.set(c, g);
    }
  }
  return map;
}

/** Contours of one glyph: arrays of {x, y, on} in font units (y up). */
function readGlyph(font, gid, depth = 0) {
  const { glyf, start, end } = font.locate(gid);
  if (end <= start) return []; // a space
  const nContours = glyf.readInt16BE(start);
  let p = start + 10;
  // A simple glyph (nContours >= 0): contour end indexes, instructions to skip, then
  // run-length-coded flags and delta-coded x and y coordinates. Flag bits: 1 on-curve,
  // 2/4 x/y is one byte, 8 repeat this flag, 16/32 x/y "same" (or positive when short).
  if (nContours >= 0) {
    const ends = [];
    for (let i = 0; i < nContours; i += 1, p += 2) ends.push(glyf.readUInt16BE(p));
    const nPoints = nContours ? ends[nContours - 1] + 1 : 0;
    p += 2 + glyf.readUInt16BE(p); // skip hinting instructions: outlines only
    const flags = [];
    while (flags.length < nPoints) {
      const f = glyf[p++];
      flags.push(f);
      if (f & 8) for (let r = glyf[p++]; r > 0; r -= 1) flags.push(f);
    }
    const coords = (shortBit, sameBit) => {
      const out = [];
      let v = 0;
      for (const f of flags) {
        if (f & shortBit) v += (f & sameBit ? 1 : -1) * glyf[p++];
        else if (!(f & sameBit)) {
          v += glyf.readInt16BE(p);
          p += 2;
        }
        out.push(v);
      }
      return out;
    };
    const xs = coords(2, 16);
    const ys = coords(4, 32);
    const contours = [];
    let first = 0;
    for (const last of ends) {
      const c = [];
      for (let i = first; i <= last; i += 1) c.push({ x: xs[i], y: ys[i], on: Boolean(flags[i] & 1) });
      contours.push(c);
      first = last + 1;
    }
    return contours;
  }
  // Composite glyph (accented letters, sometimes "&"): components placed by x/y offsets.
  if (depth > 4) throw new Error(`Glyph ${gid}: composite nesting too deep`);
  const f2dot14 = (o) => glyf.readInt16BE(o) / 16384;
  const contours = [];
  let flags;
  do {
    flags = glyf.readUInt16BE(p);
    const component = glyf.readUInt16BE(p + 2);
    p += 4;
    let dx;
    let dy;
    if (flags & 1) {
      dx = glyf.readInt16BE(p);
      dy = glyf.readInt16BE(p + 2);
      p += 4;
    } else {
      dx = glyf.readInt8(p);
      dy = glyf.readInt8(p + 1);
      p += 2;
    }
    if (!(flags & 2)) throw new Error(`Glyph ${gid}: point-matched components are not supported`);
    let [a, b, c, d] = [1, 0, 0, 1];
    if (flags & 8) {
      a = d = f2dot14(p);
      p += 2;
    } else if (flags & 0x40) {
      a = f2dot14(p);
      d = f2dot14(p + 2);
      p += 4;
    } else if (flags & 0x80) {
      [a, b, c, d] = [f2dot14(p), f2dot14(p + 2), f2dot14(p + 4), f2dot14(p + 6)];
      p += 8;
    }
    for (const contour of readGlyph(font, component, depth + 1)) {
      contours.push(contour.map((pt) => ({ x: a * pt.x + c * pt.y + dx, y: b * pt.x + d * pt.y + dy, on: pt.on })));
    }
  } while (flags & 0x20);
  return contours;
}

/**
 * Pair kerning from GPOS (lookup type 2, also when wrapped in an extension lookup), the
 * way a browser applies the 'kern' feature to Latin text. Returns (left, right) → x
 * advance adjustment in font units.
 */
function readKerning(gpos) {
  if (!gpos) return () => 0;
  const u16 = (o) => gpos.readUInt16BE(o);
  const featureList = u16(6);
  const lookupList = u16(8);
  const lookupIds = new Set();
  for (let i = 0; i < u16(featureList); i += 1) {
    const r = featureList + 2 + i * 6;
    if (gpos.toString('ascii', r, r + 4) !== 'kern') continue;
    const feature = featureList + u16(r + 4);
    for (let j = 0; j < u16(feature + 2); j += 1) lookupIds.add(u16(feature + 4 + 2 * j));
  }
  const lookups = [...lookupIds].sort((x, y) => x - y).map((id) => {
    const lookup = lookupList + u16(lookupList + 2 + 2 * id);
    const subtables = [];
    for (let k = 0; k < u16(lookup + 4); k += 1) {
      let st = lookup + u16(lookup + 6 + 2 * k);
      let type = u16(lookup);
      if (type === 9) {
        type = u16(st + 2);
        st += gpos.readUInt32BE(st + 4);
      }
      if (type === 2) subtables.push(st);
    }
    return subtables;
  });

  const coverageIndex = (off, g) => {
    const n = u16(off + 2);
    if (u16(off) === 1) {
      for (let i = 0; i < n; i += 1) if (u16(off + 4 + 2 * i) === g) return i;
      return -1;
    }
    for (let i = 0; i < n; i += 1) {
      const r = off + 4 + 6 * i;
      if (g >= u16(r) && g <= u16(r + 2)) return u16(r + 4) + g - u16(r);
    }
    return -1;
  };
  const classOf = (off, g) => {
    if (u16(off) === 1) {
      const first = u16(off + 2);
      return g >= first && g < first + u16(off + 4) ? u16(off + 6 + 2 * (g - first)) : 0;
    }
    for (let i = 0; i < u16(off + 2); i += 1) {
      const r = off + 4 + 6 * i;
      if (g >= u16(r) && g <= u16(r + 2)) return u16(r + 4);
    }
    return 0;
  };
  const valueSize = (fmt) => 2 * [...fmt.toString(2)].filter((b) => b === '1').length;
  // XAdvance follows XPlacement and YPlacement when they are present.
  const xAdvance = (off, fmt) => (fmt & 4 ? gpos.readInt16BE(off + (fmt & 1 ? 2 : 0) + (fmt & 2 ? 2 : 0)) : 0);

  /** A subtable's adjustment, or null when it doesn't apply (the next one is tried). */
  const pairValue = (st, left, right) => {
    const ci = coverageIndex(st + u16(st + 2), left);
    if (ci < 0) return null;
    const vf1 = u16(st + 4);
    const vf2 = u16(st + 6);
    if (u16(st) === 1) {
      const set = st + u16(st + 10 + 2 * ci);
      const size = 2 + valueSize(vf1) + valueSize(vf2);
      for (let i = 0; i < u16(set); i += 1) {
        const r = set + 2 + i * size;
        if (u16(r) === right) return xAdvance(r + 2, vf1);
      }
      return null;
    }
    const c1 = classOf(st + u16(st + 8), left);
    const c2 = classOf(st + u16(st + 10), right);
    return xAdvance(st + 16 + (c1 * u16(st + 14) + c2) * (valueSize(vf1) + valueSize(vf2)), vf1);
  };

  return (left, right) => {
    let total = 0;
    for (const subtables of lookups) {
      for (const st of subtables) {
        const v = pairValue(st, left, right);
        if (v !== null) {
          total += v;
          break;
        }
      }
    }
    return total;
  };
}

/** Noto Sans at one weight, from @fontsource's latin WOFF (WOFF2 would need a glyf-transform decoder). */
export function loadFont(weight) {
  const file = path.join(FONT_DIR, `noto-sans-latin-${weight}-normal.woff`);
  if (!existsSync(file)) throw new Error(`${path.relative(ROOT, file)} is missing: run npm ci first`);
  const t = readWoff(readFileSync(file));
  const head = t.get('head');
  const longLoca = head.readInt16BE(50) === 1;
  const loca = t.get('loca');
  const glyf = t.get('glyf');
  const hmtx = t.get('hmtx');
  const nMetrics = t.get('hhea').readUInt16BE(34);
  const offsetOf = (g) => (longLoca ? loca.readUInt32BE(4 * g) : 2 * loca.readUInt16BE(2 * g));
  const cmap = readCmap(t.get('cmap'));
  const font = {
    unitsPerEm: head.readUInt16BE(18),
    locate: (g) => ({ glyf, start: offsetOf(g), end: offsetOf(g + 1) }),
    glyphId(ch) {
      const g = cmap.get(ch.codePointAt(0));
      if (!g) throw new Error(`Noto Sans ${weight} has no glyph for "${ch}"`);
      return g;
    },
    advance: (g) => hmtx.readUInt16BE(4 * Math.min(g, nMetrics - 1)),
    kern: readKerning(t.get('GPOS')),
  };
  font.contours = (g) => readGlyph(font, g);
  return font;
}

// ---------------------------------------------------------------------------------
// 3. Laying out and outlining the wordmark

const num = (v) => String(Math.round(v * 100) / 100);

/**
 * One TrueType contour (quadratic, with implied on-curve midpoints) as SVG path data.
 * Two off-curve points in a row imply an on-curve point half-way between them, so each
 * off-curve point becomes a Q command ending at that midpoint or at the next on-curve
 * point. `place` maps font units to the SVG's coordinates (scale, and y flipped).
 */
function contourPath(points, place) {
  if (points.length < 2) return '';
  const pt = (p) => {
    const [x, y] = place(p);
    return `${num(x)} ${num(y)}`;
  };
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });
  const firstOn = points.findIndex((p) => p.on);
  const start = firstOn < 0 ? mid(points.at(-1), points[0]) : points[firstOn];
  const rest = firstOn < 0 ? points : [...points.slice(firstOn + 1), ...points.slice(0, firstOn)];
  let d = `M${pt(start)}`;
  let ctrl = null;
  for (const p of rest) {
    if (p.on) {
      d += ctrl ? `Q${pt(ctrl)} ${pt(p)}` : `L${pt(p)}`;
      ctrl = null;
    } else {
      if (ctrl) d += `Q${pt(ctrl)} ${pt(mid(ctrl, p))}`;
      ctrl = p;
    }
  }
  if (ctrl) d += `Q${pt(ctrl)} ${pt(start)}`;
  return `${d}Z`;
}

/**
 * Lay out one SVG <text> line the way Chromium does: kerning on, letter spacing after
 * every character, a run's dx before its first character (the team's <tspan dx="6">).
 * Returns each run's outline and the ink's right edge.
 * @param {{x: number, y: number, size: number, letterSpacing: number}} line
 * @param {Array<{text: string, dx?: number, part: string}>} runs
 */
export function outlineLine(font, line, runs) {
  const scale = line.size / font.unitsPerEm;
  let pen = line.x;
  let prev = null;
  let right = -Infinity;
  const out = [];
  for (const run of runs) {
    pen += run.dx ?? 0;
    let d = '';
    for (const ch of run.text) {
      const g = font.glyphId(ch);
      if (prev !== null) pen += font.kern(prev, g) * scale;
      const x0 = pen;
      for (const contour of font.contours(g)) {
        d += contourPath(contour, (p) => [x0 + p.x * scale, line.y - p.y * scale]);
        for (const p of contour) right = Math.max(right, x0 + p.x * scale);
      }
      pen += font.advance(g) * scale + line.letterSpacing;
      prev = g;
    }
    out.push({ part: run.part, d });
  }
  return { runs: out, right };
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

const TONE_LABEL = { colour: 'colour', black: 'black, one colour', white: 'white, one colour' };

/**
 * A standalone SVG file. role="img" with aria-labelledby on its own <title> and <desc>
 * gives the logo an accessible name and description wherever it is opened or inlined;
 * the comment records where the file came from.
 */
function svgDocument({ id, viewBox, width, height, title, desc, note, body }) {
  // "--" inside an XML comment makes the whole file unreadable to browsers.
  if (note.includes('--')) throw new Error('An SVG comment must not contain "--"');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${width}" height="${height}" role="img" aria-labelledby="${id}-title ${id}-desc">`,
    `<title id="${id}-title">${esc(title)}</title>`,
    `<desc id="${id}-desc">${esc(desc)}</desc>`,
    `<!-- ${note} -->`,
    ...body,
    '</svg>',
    '',
  ].join('\n');
}

// Each source says where it came from, for whoever opens it in a design tool next.
const NOTE_START = "Solomon Rise & Care Association brand kit, from the team's logo artwork. Changed only where the build spec (6.5) requires: sun rays 7 units wide (were 4) so no stroke is under 1.5 px at 32 px";
const NOTE_END = 'Built by scripts/brand-export.mjs with the outline option; see brand/BRAND_GUIDE.md.';
const NOTE = {
  icon: `${NOTE_START}; canvas squared around the mark. ${NOTE_END}`,
  full: `${NOTE_START}, and the wordmark outlined from Noto Sans so it looks the same with no font installed. ${NOTE_END}`,
};

/** The six SVG sources, keyed by file name. */
export function buildSources() {
  const bold = loadFont(FULL.name.weight);
  const semibold = loadFont(FULL.assoc.weight);
  const name = outlineLine(bold, FULL.name, [
    { text: 'Solomon Rise ', part: 'words' },
    { text: '&', dx: 6, part: 'amp' },
    { text: ' Care', part: 'words' },
  ]);
  const assoc = outlineLine(semibold, FULL.assoc, [{ text: 'ASSOCIATION', part: 'assoc' }]);
  const fullWidth = Math.ceil(Math.max(name.right, assoc.right) + FULL.markLeft);

  const files = {};
  for (const v of VARIANTS) {
    const p = paletteFor(v.tone);
    const id = v.file.replace(/\.svg$/, '');
    if (v.lockup === 'icon') {
      const vb = ICON_VIEWBOX;
      files[v.file] = svgDocument({
        id,
        viewBox: `${vb.x} ${vb.y} ${vb.w} ${vb.h}`,
        width: vb.w,
        height: vb.h,
        title: `Solomon Rise & Care Association icon (${TONE_LABEL[v.tone]})`,
        desc: 'A sunrise over three rising pillars on a shared baseline, standing for education, basic needs and job creation.',
        note: NOTE.icon,
        body: [`<g transform="translate(12 7)">`, ...markShapes(p).map((s) => `  ${s}`), '</g>'],
      });
    } else {
      const words = [...name.runs, ...assoc.runs].map((r) => `<path fill="${p[r.part]}" d="${r.d}"/>`);
      files[v.file] = svgDocument({
        id,
        viewBox: `0 0 ${fullWidth} ${FULL.height}`,
        width: fullWidth,
        height: FULL.height,
        title: `Solomon Rise & Care Association logo (${TONE_LABEL[v.tone]})`,
        desc: 'A sunrise over three rising pillars beside the name Solomon Rise & Care Association.',
        note: NOTE.full,
        body: [`<g transform="${FULL.markTransform}">`, ...markShapes(p).map((s) => `  ${s}`), '</g>', ...words],
      });
    }
  }
  return files;
}

// ---------------------------------------------------------------------------------
// 4. Exports

/** PNG widths §6.5 asks for. A full logo is sized by width, the way its minimum is given. */
export const PNG_WIDTHS = [16, 32, 48, 180, 192, 512, 1024];

/** The outer <svg>'s viewBox as numbers; throws when it has none (every source must). */
export function viewBoxOf(svg) {
  const m = /<svg\b[^>]*\bviewBox="([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)"/.exec(svg);
  if (!m) throw new Error('SVG has no viewBox');
  return { x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) };
}

/** The SVG's drawing without its outer element, title and desc, for nesting in a tile. */
function innerOf(svg) {
  return svg
    .replace(/^[\s\S]*?<svg\b[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '')
    .replace(/<title\b[\s\S]*?<\/title>|<desc\b[\s\S]*?<\/desc>|<!--[\s\S]*?-->/g, '')
    .trim();
}

/**
 * The colour icon on a square tile. `markShare` is the share of the tile's width the
 * icon canvas takes; `radius` 0 makes a full-bleed square.
 * - maskable: Android may crop to a circle of 80 % of the width, so the mark must stay
 *   inside it. The ink's farthest point (a baseline end) is 73 units from the canvas
 *   centre; at a 0.6 share that is 0.6 × 73 / 120 = 37 % of the width, inside the 40 %.
 * - apple-touch: iOS fills transparency with black and rounds the corners itself, so
 *   it gets an opaque, square, full-bleed tile.
 */
function tileSvg(iconSvg, { markShare, radius, title }) {
  const S = 100;
  const vb = viewBoxOf(iconSvg);
  const box = S * markShare;
  const off = (S - box) / 2;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="${S}" height="${S}" role="img" aria-labelledby="tile-title">`,
    `<title id="tile-title">${esc(title)}</title>`,
    `<!-- The colour icon from brand/logo-icon.svg on a white tile; built by scripts/brand-export.mjs. -->`,
    `<rect width="${S}" height="${S}" rx="${radius}" fill="#FFFFFF"/>`,
    `<svg x="${num(off)}" y="${num(off)}" width="${num(box)}" height="${num(box)}" viewBox="${vb.x} ${vb.y} ${vb.w} ${vb.h}">`,
    innerOf(iconSvg),
    '</svg>',
    '</svg>',
    '',
  ].join('\n');
}

// Tile shapes. The favicon and the "any" app icons are rounded tiles: a white tile keeps
// the Deep Ocean pillar and baseline visible on dark browser tabs and launchers, where
// the bare colour mark would lose them.
const TILES = {
  rounded: { markShare: 0.82, radius: 20 },
  maskable: { markShare: 0.6, radius: 0 },
  appleTouch: { markShare: 0.72, radius: 0 },
};

/**
 * Draw an SVG as a PNG at exactly width x height px, with a transparent background
 * (omitBackground), by loading it as an <img> in a blank page and screenshotting it.
 */
async function renderPng(page, svg, width, height) {
  await page.setViewportSize({ width, height });
  // The page is a blank local document (not served by the app), so plain inline styles
  // are fine here; the SVG is drawn exactly as an <img> on the site would draw it.
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  await page.setContent(
    `<!doctype html><html><body style="margin:0;background:transparent"><img id="i" src="${src}" width="${width}" height="${height}" style="display:block"></body></html>`,
  );
  await page.locator('#i').evaluate((img) => img.decode());
  return page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width, height } });
}

async function renderPdf(page, svg) {
  const { w, h } = viewBoxOf(svg);
  // Inline SVG (not an <img>) so Chromium writes vector paths into the PDF, which a
  // printer can scale to any size.
  await page.setContent(
    `<!doctype html><html><head><style>@page{size:${w}px ${h}px;margin:0}html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden}svg{display:block;width:${w}px;height:${h}px}</style></head><body>${svg.replace(/<\?xml[^>]*>/, '')}</body></html>`,
  );
  return page.pdf({ width: `${w}px`, height: `${h}px`, printBackground: false, pageRanges: '1' });
}

/** A PDF with its creation and modification dates blanked, for comparing two exports. */
function withoutPdfDates(pdf) {
  return Buffer.from(pdf.toString('latin1').replace(/\/(CreationDate|ModDate) \(D:[^)]*\)/g, '/$1 ()'), 'latin1');
}

/** The height that keeps the SVG's proportions at `width` (at least 1 px). */
function heightFor(svg, width) {
  const { w, h } = viewBoxOf(svg);
  return Math.max(1, Math.round((width * h) / w));
}

// ---------------------------------------------------------------------------------
// 5. The seed section: the six SVGs as website images (§5.2 allows SVG only for these
//    seeded files; §7.9 seeds the illustrations the same way)

const SEED_BEGIN = '-- >>> brand kit logos';
const SEED_END = '-- <<< brand kit logos';

// Website → Brand lists the logos by caption, so each says where it fits, with the team
// guide's minimum sizes (full logo 180 px or 38 mm; D12). The top bar draws the white
// full logo (about 189 px wide), so its caption names it.
const SEED_CAPTIONS = {
  'logo-full.svg': 'Logo, full colour: for light backgrounds, at least 180 px wide',
  'logo-full-black.svg': 'Logo, black: for one-colour printing, at least 38 mm wide',
  'logo-full-white.svg': 'Logo, white: for dark backgrounds such as the top bar, at least 180 px wide',
  'logo-icon.svg': 'Logo icon, full colour: for small spaces on light backgrounds',
  'logo-icon-black.svg': 'Logo icon, black: for one-colour printing in small spaces',
  'logo-icon-white.svg': 'Logo icon, white: for small spaces on dark backgrounds',
};

/**
 * The marked seed.sql section: the six logo SVGs inserted into media and media_blobs
 * once each, keyed on SHA-256 (see the SQL comment it writes). Captions are fixed text
 * in SEED_CAPTIONS and contain no single quote, so they are written without escaping.
 * @param {Record<string, string>} sources file name -> SVG text
 */
export function seedSection(sources) {
  const rows = VARIANTS.map(({ file }) => {
    const svg = sources[file];
    if (svg.includes('$svg$')) throw new Error(`${file} contains the SQL quote marker $svg$`);
    const { w, h } = viewBoxOf(svg);
    // The bytes exactly as in brand/ (trailing newline included), so the stored SHA-256
    // matches the file's and a test can tell when this section is out of date.
    return `    ('${SEED_CAPTIONS[file]}', ${Math.round(w)}, ${Math.round(h)}, convert_to($svg$${svg}$svg$, 'UTF8'))`;
  });
  return [
    SEED_BEGIN,
    '-- -----------------------------------------------------------------------------',
    '-- Logo files as website images (§6.5, §8.4). Written by scripts/brand-export.mjs from',
    '-- brand/*.svg: change the SVGs and re-run it, never edit this section by hand.',
    '-- They put the logos in the media library, so Website → Brand can switch between',
    '-- them; the registry\'s logo default (src/content/pages/global.js) is the same',
    `-- artwork as a static file under /brand/${BRAND_VERSION}/. Alt text is the organisation's`,
    '-- name; the caption says which version it is. Logos show nobody, so people_in_photo is',
    '-- "none" and they are usable at once. The file\'s SHA-256 is the natural key: a re-run',
    '-- skips artwork already in the library (even one the owner has since deleted), and new',
    '-- artwork arrives as a new item rather than replacing bytes a page may be using.',
    '-- -----------------------------------------------------------------------------',
    'with logo (caption, width, height, svg) as (',
    '  values',
    rows.join(',\n'),
    '), added as (',
    '  insert into media (kind, mime_type, width, height, byte_size, sha256, alt_text, caption, people_in_photo, review_status)',
    "  select 'site_image', 'image/svg+xml', l.width, l.height, octet_length(l.svg), encode(sha256(l.svg), 'hex'),",
    "         'Solomon Rise & Care Association', l.caption, 'none', 'approved'",
    '  from logo l',
    "  where not exists (select 1 from media m where m.sha256 = encode(sha256(l.svg), 'hex'))",
    '  returning id, sha256',
    ')',
    'insert into media_blobs (media_id, data)',
    "select a.id, l.svg from added a join logo l on encode(sha256(l.svg), 'hex') = a.sha256;",
    SEED_END,
  ].join('\n');
}

/** Replace the marked section, or add it just before the final commit so it runs in the seed's transaction. */
function writeSeedSection(section) {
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
}

// ---------------------------------------------------------------------------------
// Main

/**
 * Optionally rebuild brand/*.svg (--outline), check each source, refuse to change a
 * published file unless --republish, then write every export and the seed section.
 */
async function main() {
  const outline = process.argv.includes('--outline');
  if (outline) {
    mkdirSync(BRAND_DIR, { recursive: true });
    for (const [file, svg] of Object.entries(buildSources())) writeFileSync(path.join(BRAND_DIR, file), svg);
    console.log('Rebuilt brand/*.svg from the team artwork (wordmark outlined from Noto Sans).');
  }

  const sources = {};
  for (const { file } of VARIANTS) {
    const p = path.join(BRAND_DIR, file);
    if (!existsSync(p)) throw new Error(`${path.relative(ROOT, p)} is missing (run with --outline to build it)`);
    sources[file] = readFileSync(p, 'utf8');
    viewBoxOf(sources[file]);
    if (!/<title\b/.test(sources[file])) throw new Error(`${file} has no <title>`);
  }

  // A published file is cached for a year: changed artwork needs a new folder.
  // --republish (final polish D12): the site is not launched yet, so the v1 files are
  // replaced in place rather than moved to a new folder that every page, the field app
  // and the seed would have to follow.
  const republish = process.argv.includes('--republish');
  for (const { file } of VARIANTS) {
    const published = path.join(OUT_DIR, file);
    if (!republish && existsSync(published) && readFileSync(published, 'utf8') !== sources[file]) {
      throw new Error(
        `brand/${file} differs from the published public/brand/${BRAND_VERSION}/${file}, which browsers cache for a year. ` +
          'Bump BRAND_VERSION in scripts/brand-export.mjs and update the logo default in src/content/pages/global.js.',
      );
    }
  }

  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(FIELD_ICONS, { recursive: true });

  const iconSvg = sources['logo-icon.svg'];
  const tiles = {
    rounded: tileSvg(iconSvg, { ...TILES.rounded, title: 'Solomon Rise & Care Association' }),
    maskable: tileSvg(iconSvg, { ...TILES.maskable, title: 'Solomon Rise & Care Association' }),
    appleTouch: tileSvg(iconSvg, { ...TILES.appleTouch, title: 'Solomon Rise & Care Association' }),
  };

  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  const written = [];
  const write = (dir, name, data) => {
    const file = path.join(dir, name);
    // Chromium stamps each PDF with the time it was made; a re-run that changes nothing
    // else keeps the old file, so exporting twice leaves no diff to commit.
    if (name.endsWith('.pdf') && existsSync(file) && withoutPdfDates(readFileSync(file)).equals(withoutPdfDates(data))) return;
    writeFileSync(file, data);
    written.push(path.relative(ROOT, file));
  };
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 });
    for (const { file } of VARIANTS) {
      const svg = sources[file];
      const base = file.replace(/\.svg$/, '');
      write(OUT_DIR, file, svg);
      for (const width of PNG_WIDTHS) {
        write(OUT_DIR, `${base}-${width}.png`, await renderPng(page, svg, width, heightFor(svg, width)));
      }
      write(OUT_DIR, `${base}.pdf`, await renderPdf(page, svg));
    }

    write(OUT_DIR, 'favicon.svg', tiles.rounded);
    write(OUT_DIR, 'favicon-32.png', await renderPng(page, tiles.rounded, 32, 32));
    write(OUT_DIR, 'apple-touch-icon.png', await renderPng(page, tiles.appleTouch, 180, 180));
    for (const dir of [OUT_DIR, FIELD_ICONS]) {
      write(dir, 'icon-192.png', await renderPng(page, tiles.rounded, 192, 192));
      write(dir, 'icon-512.png', await renderPng(page, tiles.rounded, 512, 512));
      write(dir, 'icon-512-maskable.png', await renderPng(page, tiles.maskable, 512, 512));
    }
    // The field app's top bar and tab icon (public/field/index.html).
    write(FIELD_ICONS, 'icon.svg', tiles.rounded);
  } finally {
    await browser.close();
  }

  writeSeedSection(seedSection(sources));
  console.log(`Wrote ${written.length} files to public/brand/${BRAND_VERSION}/ and public/field/icons/, and the brand section of db/seed.sql.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
