// The brand kit (§6.5): every file `npm run brand:export` is expected to have produced,
// the rules the logo artwork must keep (§6.5: one flat colour, nothing under 1.5 px at
// 32 px, wordmark that needs no font; the guide's minimum sizes, letters included), and
// the seeded copies in the media library.
// Most checks read the committed files; the last ones serve them through the app on
// this file's own test database (built from schema.sql and seed.sql).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'node-html-parser';
import { createTestApp } from '../helpers/app.js';
// Constants only: the script runs nothing when imported.
import { BRAND_VERSION } from '../../scripts/brand-export.mjs';

const { request, db } = await createTestApp();

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(path.join(ROOT, rel));

// The lists come from §6.5, not from the script, so a size dropped there fails here.
const LOGOS = ['logo-full', 'logo-full-black', 'logo-full-white', 'logo-icon', 'logo-icon-black', 'logo-icon-white'];
const PNG_WIDTHS = [16, 32, 48, 180, 192, 512, 1024];
const OUT = `public/brand/${BRAND_VERSION}`;
const SQUARE_PNGS = {
  [`${OUT}/favicon-32.png`]: 32,
  [`${OUT}/apple-touch-icon.png`]: 180,
  [`${OUT}/icon-192.png`]: 192,
  [`${OUT}/icon-512.png`]: 512,
  [`${OUT}/icon-512-maskable.png`]: 512,
  'public/field/icons/icon-192.png': 192,
  'public/field/icons/icon-512.png': 512,
  'public/field/icons/icon-512-maskable.png': 512,
};
const OTHER_SVGS = [`${OUT}/favicon.svg`, 'public/field/icons/icon.svg'];

const LOGO_COLOURS = new Set(['#F2C14E', '#287A57', '#123A52']);
// brand/BRAND_GUIDE.md §2.5: the smallest each lockup may be shown or printed (both by
// width) and the floors those minimums are set by: no part thinner than 1 px on screen
// or 0.5 pt in print. The guide quotes these numbers, so a change here changes it too.
const MIN_SIZE = { icon: { px: 24, mm: 8 }, full: { px: 320, mm: 56 } };
const FLOOR = { px: 1, mm: (0.5 / 72) * 25.4 };
// §6.5's own rule is about the mark at favicon size, so it is checked on the icon, the
// lockup shown at 32 px. No wordmark could meet it there (the guide's §2.5 says why).
const SPEC_RULE = { px: 1.5, at: 32 };

/** PNG width and height from the IHDR chunk. */
function pngSize(buf) {
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'not a PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function viewBoxOf(root) {
  const vb = root.getAttribute('viewBox');
  assert.ok(vb, 'no viewBox');
  const [x, y, w, h] = vb.trim().split(/[\s,]+/).map(Number);
  assert.ok(w > 0 && h > 0, `bad viewBox "${vb}"`);
  return { x, y, w, h };
}

/**
 * Strict enough XML well-formedness for hand-written and generated SVG: balanced tags,
 * one root, quoted attributes without "<" or bare "&", no "--" inside comments. Browsers
 * refuse to draw an SVG image that fails any of these, which an HTML parser would
 * silently forgive.
 */
function assertWellFormedXml(xml, name) {
  const bareAmp = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);)/;
  const s = xml.replace(/<!--([\s\S]*?)-->/g, (_, body) => {
    assert.ok(!body.includes('--'), `${name}: "--" inside a comment`);
    return '';
  });
  assert.ok(!s.includes('<!--'), `${name}: unterminated comment`);
  const tag = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
  const stack = [];
  let roots = 0;
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    const text = s.slice(i, lt < 0 ? s.length : lt);
    assert.ok(!bareAmp.test(text), `${name}: bare "&" in text`);
    if (!stack.length) assert.match(text, /^\s*$/, `${name}: text outside the root element`);
    if (lt < 0) break;
    tag.lastIndex = lt;
    const m = tag.exec(s);
    assert.ok(m, `${name}: malformed tag near "${s.slice(lt, lt + 40)}"`);
    const [, closing, tagName, attrs, selfClosing] = m;
    assert.ok(!bareAmp.test(attrs), `${name}: bare "&" in an attribute of <${tagName}>`);
    const names = [...attrs.matchAll(/([A-Za-z_][\w:.-]*)\s*=/g)].map((a) => a[1]);
    assert.equal(new Set(names).size, names.length, `${name}: duplicate attribute on <${tagName}>`);
    if (closing) assert.equal(stack.pop(), tagName, `${name}: </${tagName}> closes the wrong element`);
    else {
      if (!stack.length) roots += 1;
      if (!selfClosing) stack.push(tagName);
    }
    i = tag.lastIndex;
  }
  assert.deepEqual(stack, [], `${name}: unclosed elements`);
  assert.equal(roots, 1, `${name}: needs exactly one root element`);
}

/**
 * Product of the scale() factors on an element and its ancestors. Widths are measured
 * in the element's own units, so only a uniform scale converts them; a rotate, skew,
 * matrix or two-value scale (as a design tool may write) fails here rather than being
 * measured wrongly.
 */
function scaleOf(el) {
  let k = 1;
  for (let n = el; n && n.getAttribute; n = n.parentNode) {
    const t = n.getAttribute('transform') ?? '';
    assert.match(t, /^(\s*(translate\([^)]*\)|scale\(\s*[\d.]+\s*\)))*\s*$/, `unsupported transform "${t}"`);
    for (const m of t.matchAll(/scale\(\s*([\d.]+)/g)) k *= Number(m[1]);
  }
  return k;
}

/** A presentation attribute as SVG inherits it, with SVG's default when nothing sets it. */
function inherited(el, name, fallback) {
  for (let n = el; n && n.getAttribute; n = n.parentNode) {
    const v = n.getAttribute(name);
    if (v != null) return v;
  }
  return fallback;
}

/**
 * Path data as closed polygons, curves flattened. Covers the commands our generator and
 * the usual Figma or Illustrator export write; an arc fails loudly (convert it to curves).
 */
function pathPolygons(d) {
  const toks = d.match(/[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  const polys = [];
  let poly = null;
  let [x, y, sx, sy] = [0, 0, 0, 0];
  let cmd = '';
  let prevCtrl = null; // last control point, for the S and T shorthands
  let i = 0;
  const num = () => Number(toks[i++]);
  const to = (px, py) => {
    if (!poly) polys.push((poly = [[x, y]]));
    poly.push([px, py]);
    [x, y] = [px, py];
  };
  // Eight pieces per curve keeps a flattened bowl within a few thousandths of a unit
  // of the true curve at these sizes, far below the floors being checked.
  const bezier = (pts) => {
    for (let k = 1; k <= 8; k += 1) {
      const t = k / 8;
      const u = 1 - t;
      const w = pts.length === 3 ? [u * u, 2 * u * t, t * t] : [u ** 3, 3 * u * u * t, 3 * u * t * t, t ** 3];
      to(w.reduce((s, wi, j) => s + wi * pts[j][0], 0), w.reduce((s, wi, j) => s + wi * pts[j][1], 0));
    }
  };
  while (i < toks.length) {
    if (/[A-Za-z]/.test(toks[i])) cmd = toks[i++];
    const C = cmd.toUpperCase();
    const [ox, oy] = cmd === C ? [0, 0] : [x, y];
    const pt = () => [ox + num(), oy + num()];
    const reflect = (want) => (prevCtrl?.kind === want ? [2 * x - prevCtrl.p[0], 2 * y - prevCtrl.p[1]] : [x, y]);
    let ctrl = null;
    if (C === 'M') {
      [x, y] = pt();
      [sx, sy] = [x, y];
      polys.push((poly = [[x, y]]));
      cmd = cmd === 'M' ? 'L' : 'l'; // further pairs are line-tos
    } else if (C === 'L') to(...pt());
    else if (C === 'H') to(ox + num(), y);
    else if (C === 'V') to(x, oy + num());
    else if (C === 'Q' || C === 'T') {
      const c1 = C === 'Q' ? pt() : reflect('Q');
      const end = pt();
      bezier([[x, y], c1, end]);
      ctrl = { kind: 'Q', p: c1 };
    } else if (C === 'C' || C === 'S') {
      const c1 = C === 'C' ? pt() : reflect('C');
      const c2 = pt();
      const end = pt();
      bezier([[x, y], c1, c2, end]);
      ctrl = { kind: 'C', p: c2 };
    } else if (C === 'Z') {
      [x, y] = [sx, sy];
      poly = null;
    } else assert.fail(`path command "${cmd}" is not measured: convert arcs to curves`);
    prevCtrl = ctrl;
  }
  return polys;
}

/**
 * Narrowest stroke of a filled outline, in its own units. The outline is turned in 10°
 * steps and cut by parallel lines; where a line crosses a stroke squarely (both edges
 * within 6° of square to it), the filled run is the stroke's width there. That catches
 * stems, bars, diagonals and the thin top and bottom of a curve, which a check of
 * stroke-width attributes alone misses, and it ignores the slivers a line cuts where
 * it only grazes a corner or a round end.
 */
function thinnestFill(polys, evenOdd) {
  const square = Math.tan((6 * Math.PI) / 180);
  const filled = (w) => (evenOdd ? w % 2 !== 0 : w !== 0);
  let best = Infinity;
  for (let deg = 0; deg < 180; deg += 10) {
    const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
    const edges = [];
    for (const p of polys) {
      p.forEach((a, k) => {
        const b = p[(k + 1) % p.length];
        const [x1, y1, x2, y2] = [a[0] * c - a[1] * s, a[0] * s + a[1] * c, b[0] * c - b[1] * s, b[0] * s + b[1] * c];
        if (x1 !== x2) edges.push({ x1, y1, x2, y2, lo: Math.min(x1, x2), hi: Math.max(x1, x2), dir: Math.sign(x2 - x1), slope: Math.abs((y2 - y1) / (x2 - x1)) });
      });
    }
    if (!edges.length) continue;
    edges.sort((a, b) => a.lo - b.lo);
    const end = Math.max(...edges.map((e) => e.hi));
    let next = 0;
    let active = [];
    // A tenth of a unit between cuts: the thinnest stroke changes width slowly along
    // its length, so a finer step finds the same minimum to within 0.01 unit.
    for (let cx = edges[0].lo + 0.05; cx < end; cx += 0.1) {
      while (next < edges.length && edges[next].lo <= cx) active.push(edges[next++]);
      active = active.filter((e) => e.hi > cx);
      const hits = active
        .map((e) => ({ y: e.y1 + ((cx - e.x1) * (e.y2 - e.y1)) / (e.x2 - e.x1), dir: e.dir, slope: e.slope }))
        .sort((a, b) => a.y - b.y);
      let wind = 0;
      let enter = null;
      for (const h of hits) {
        const was = filled(wind);
        wind += h.dir;
        if (!was && filled(wind)) enter = h;
        else if (was && !filled(wind) && enter) {
          if (enter.slope <= square && h.slope <= square) best = Math.min(best, h.y - enter.y);
          enter = null;
        }
      }
    }
  }
  return best;
}

/**
 * The thinnest part of a logo in viewBox units: stroked lines (§6.5's concern), filled
 * shapes, and the outlined letters, which are the thinnest parts of the full logo.
 */
function thinnestPart(doc) {
  for (const sel of ['ellipse', 'line', 'polyline', 'polygon', 'use']) {
    assert.equal(doc.querySelectorAll(sel).length, 0, `<${sel}> is not measured: convert it to a <path>`);
  }
  const parts = [];
  for (const el of doc.querySelectorAll('path, rect, circle')) {
    const tag = el.rawTagName; // tagName is upper-cased by the parser
    const k = scaleOf(el);
    if (inherited(el, 'stroke', 'none') !== 'none') {
      parts.push({ units: Number(inherited(el, 'stroke-width', '1')) * k, what: `a <${tag}> stroke` });
    }
    if (inherited(el, 'fill', '#000000') === 'none') continue;
    const n = (a) => Number(el.getAttribute(a) ?? 0);
    let units;
    if (tag === 'rect') units = Math.min(n('width'), n('height'));
    else if (tag === 'circle') units = 2 * n('r');
    else units = thinnestFill(pathPolygons(el.getAttribute('d') ?? ''), inherited(el, 'fill-rule', 'nonzero') === 'evenodd');
    parts.push({ units: units * k, what: `a filled <${tag}> (${inherited(el, 'fill', '#000000')})` });
  }
  assert.ok(parts.length > 0, 'nothing drawn');
  return parts.reduce((a, b) => (b.units < a.units ? b : a));
}

function parseSvg(rel) {
  const text = read(rel).toString('utf8');
  assertWellFormedXml(text, rel);
  const doc = parse(text, { lowerCaseTagName: false, comment: false });
  const root = doc.querySelector('svg');
  assert.ok(root, `${rel}: no <svg> root`);
  return { text, doc, root };
}

describe('brand files exist', () => {
  const expected = [
    'brand/BRAND_GUIDE.md',
    'brand/LICENSE.md',
    ...LOGOS.map((l) => `brand/${l}.svg`),
    ...LOGOS.flatMap((l) => [`${OUT}/${l}.svg`, `${OUT}/${l}.pdf`, ...PNG_WIDTHS.map((w) => `${OUT}/${l}-${w}.png`)]),
    ...Object.keys(SQUARE_PNGS),
    ...OTHER_SVGS,
  ];
  test('every expected file is present and not empty', () => {
    const missing = expected.filter((rel) => !existsSync(path.join(ROOT, rel)) || statSync(path.join(ROOT, rel)).size === 0);
    assert.deepEqual(missing, []);
  });

  test('each published SVG is byte-identical to its brand/ source', () => {
    for (const l of LOGOS) assert.ok(read(`${OUT}/${l}.svg`).equals(read(`brand/${l}.svg`)), l);
  });
});

describe('logo SVGs', () => {
  for (const l of LOGOS) {
    test(`${l}.svg parses, has a viewBox and a title, and keeps the §6.5 rules`, () => {
      const { root, doc } = parseSvg(`brand/${l}.svg`);
      assert.equal(root.getAttribute('xmlns'), 'http://www.w3.org/2000/svg');
      const vb = viewBoxOf(root);
      assert.ok(root.querySelector('title')?.text.includes('Solomon Rise & Care Association'), 'title names the organisation');
      assert.ok(root.querySelector('desc')?.text.trim(), 'has a description');

      // Renders the same everywhere: no live text, fonts, scripts or outside files.
      for (const sel of ['text', 'tspan', 'script', 'image', 'foreignObject', 'style']) {
        assert.equal(doc.querySelectorAll(sel).length, 0, `no <${sel}>`);
      }
      assert.doesNotMatch(read(`brand/${l}.svg`).toString(), /font-family|https?:\/\/(?!www\.w3\.org\/2000\/svg)/);

      // One flat colour per part, printable on cheap printers: no gradients or effects.
      for (const sel of ['linearGradient', 'radialGradient', 'pattern', 'filter', 'mask']) {
        assert.equal(doc.querySelectorAll(sel).length, 0, `no <${sel}>`);
      }
      const colours = new Set(
        doc
          .querySelectorAll('*')
          .flatMap((el) => [el.getAttribute('fill'), el.getAttribute('stroke')])
          .filter((c) => c && c !== 'none'),
      );
      if (l.endsWith('-black')) assert.deepEqual([...colours], ['#000000']);
      else if (l.endsWith('-white')) assert.deepEqual([...colours], ['#FFFFFF']);
      else assert.deepEqual([...colours].filter((c) => !LOGO_COLOURS.has(c)), [], 'only the logo colours');

      // No hairlines (§6.5): at the guide's minimum sizes nothing, letters included, is
      // under the floors; the icon also keeps §6.5's 1.5 px at 32 px.
      const lockup = l.startsWith('logo-icon') ? 'icon' : 'full';
      const thinnest = thinnestPart(doc);
      const at = (width) => (thinnest.units * width) / vb.w;
      const { px, mm } = MIN_SIZE[lockup];
      assert.ok(at(px) >= FLOOR.px, `${thinnest.what} is ${at(px).toFixed(2)} px at the ${px} px minimum`);
      assert.ok(at(mm) >= FLOOR.mm, `${thinnest.what} is ${at(mm).toFixed(3)} mm at the ${mm} mm minimum`);
      if (lockup === 'icon') {
        assert.ok(at(SPEC_RULE.at) >= SPEC_RULE.px, `${thinnest.what} is ${at(SPEC_RULE.at).toFixed(2)} px at ${SPEC_RULE.at} px`);
      }
    });
  }

  test('the measurement finds thin strokes in outlines, at any angle, and ignores corners', () => {
    // Guards the check above: a thin bar or ring must fail it, a solid block must not.
    const close = (a, b) => assert.ok(Math.abs(a - b) < 0.02, `${a} ≠ ${b}`);
    close(thinnestFill(pathPolygons('M0 0H20V2H0Z'), false), 2);
    close(thinnestFill(pathPolygons('m0 0 2 0 0 20-2 0z'), false), 2);
    const [c, s] = [Math.cos(0.65), Math.sin(0.65)]; // a 1.5-wide bar at about 37°
    close(thinnestFill(pathPolygons(`M0 0L${20 * c} ${20 * s}L${20 * c - 1.5 * s} ${20 * s + 1.5 * c}L${-1.5 * s} ${1.5 * c}Z`), false), 1.5);
    // A ring 1.2 wide in cubic curves, outer and inner contour, the way a design tool
    // writes a letter O: wound opposite ways (nonzero) or the same way (evenodd).
    const circle = (r, turn) => {
      const k = 0.5523 * r;
      const p = (x, y) => `${x} ${y * turn}`;
      return `M${p(r, 0)}C${p(r, k)} ${p(k, r)} ${p(0, r)}S${p(-r, k)} ${p(-r, 0)}S${p(-k, -r)} ${p(0, -r)}S${p(r, -k)} ${p(r, 0)}Z`;
    };
    close(thinnestFill(pathPolygons(circle(10, 1) + circle(8.8, -1)), false), 1.2);
    close(thinnestFill(pathPolygons(circle(10, 1) + circle(8.8, 1)), true), 1.2);
    // A solid triangle has no strokes: the slivers cut at its corners don't count.
    assert.ok(thinnestFill(pathPolygons('M0 0L30 0L15 26Z'), false) > 20);
  });

  for (const rel of OTHER_SVGS) {
    test(`${rel} parses and has a viewBox and a title`, () => {
      const { root } = parseSvg(rel);
      const vb = viewBoxOf(root);
      assert.equal(vb.w, vb.h, 'square');
      assert.ok(root.querySelector('title')?.text.trim());
    });
  }
});

describe('exported PNG and PDF files', () => {
  test('logo PNGs have the §6.5 widths and keep the artwork\'s proportions', () => {
    for (const l of LOGOS) {
      const vb = viewBoxOf(parse(read(`brand/${l}.svg`).toString(), { lowerCaseTagName: false }).querySelector('svg'));
      for (const w of PNG_WIDTHS) {
        const { width, height } = pngSize(read(`${OUT}/${l}-${w}.png`));
        assert.equal(width, w, `${l}-${w}.png width`);
        assert.equal(height, Math.max(1, Math.round((w * vb.h) / vb.w)), `${l}-${w}.png height`);
      }
    }
  });

  test('favicon, apple-touch and app icons are square at their sizes', () => {
    for (const [rel, size] of Object.entries(SQUARE_PNGS)) assert.deepEqual(pngSize(read(rel)), { width: size, height: size }, rel);
  });

  test('the apple-touch and maskable icons are opaque (iOS fills transparency with black)', () => {
    // Colour type 2 is RGB without alpha; Chromium writes it when every pixel is opaque.
    for (const rel of [`${OUT}/apple-touch-icon.png`, `${OUT}/icon-512-maskable.png`]) assert.equal(read(rel)[25], 2, rel);
  });

  test('each PDF is a single page', () => {
    for (const l of LOGOS) {
      const pdf = read(`${OUT}/${l}.pdf`).toString('latin1');
      assert.ok(pdf.startsWith('%PDF-'), `${l}.pdf`);
      assert.equal(pdf.match(/\/Type\s*\/Page(?!s)/g)?.length, 1, `${l}.pdf pages`);
    }
  });

  test('the field app manifest points at existing icons of the declared sizes, one maskable', () => {
    const manifest = JSON.parse(read('public/field/manifest.webmanifest').toString());
    for (const icon of manifest.icons) {
      const rel = path.join('public', icon.src);
      assert.ok(existsSync(path.join(ROOT, rel)), icon.src);
      const [w, h] = icon.sizes.split('x').map(Number);
      assert.deepEqual(pngSize(read(rel)), { width: w, height: h }, icon.src);
    }
    assert.ok(manifest.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'));
  });
});

describe('seeded logo media', () => {
  const sha = (buf) => createHash('sha256').update(buf).digest('hex');

  test('db/seed.sql carries the current brand/ SVGs (re-run brand:export when they change)', () => {
    const sql = read('db/seed.sql').toString();
    for (const l of LOGOS) assert.ok(sql.includes(`$svg$${read(`brand/${l}.svg`)}$svg$`), `${l}.svg is out of date in db/seed.sql`);
  });

  test('the seed puts every logo in the media library, usable and served to visitors', async () => {
    const rows = await db('media').where({ mime_type: 'image/svg+xml', kind: 'site_image' }).select('id', 'sha256', 'review_status', 'people_in_photo', 'alt_text');
    const byHash = new Map(rows.map((r) => [r.sha256, r]));
    for (const l of LOGOS) {
      const bytes = read(`brand/${l}.svg`);
      const row = byHash.get(sha(bytes));
      assert.ok(row, `${l}.svg is not in the media library`);
      assert.equal(row.review_status, 'approved');
      assert.equal(row.people_in_photo, 'none');
      assert.equal(row.alt_text, 'Solomon Rise & Care Association');
      const res = await request.get(`/media/${row.id}`).buffer(true).parse(binary).expect(200);
      assert.match(res.headers['content-type'], /^image\/svg\+xml/);
      assert.ok(res.body.equals(bytes), `${l}.svg bytes`);
    }
  });

  test('the published files are served with the year-long cache their versioned names allow', async () => {
    const res = await request.get(`/brand/${BRAND_VERSION}/logo-full-white.svg`).expect(200);
    assert.match(res.headers['content-type'], /^image\/svg\+xml/);
    assert.match(res.headers['cache-control'], /immutable/);
    await request.get(`/brand/${BRAND_VERSION}/favicon.svg`).expect(200);
    await request.get('/field/icons/icon-512-maskable.png').expect('Content-Type', 'image/png').expect(200);
  });
});

function binary(res, done) {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => done(null, Buffer.concat(chunks)));
}
