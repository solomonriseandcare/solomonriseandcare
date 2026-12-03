// The logo files against the team's own artwork (final polish D12, R40): each repo SVG,
// rendered by Chromium as an <img> would draw it, matches the team's PNG of the same logo
// (brand/team-reference/, copied from srca-team-package/assets) within a small tolerance.
//
// How: ours is drawn at the team PNG's height (both are 170 units tall in the same
// coordinates), the ink is every pixel far from the background (read from a corner: the
// team's white PNGs sit on Deep Ocean).
//   - The mark (the whole icon; the part left of x = 160 in a full logo) must be the same
//     size, and at most a fifth of its ink may differ pixel for pixel: the repo keeps
//     §6.5's 7-unit sun rays (the team's are 4) and rounded pillar corners the team's PNG
//     renderer squared, so it is never exactly 0.
//   - The wordmark is compared by where its ink sits (left and right edges, the top and
//     bottom of the name and of ASSOCIATION): the team's PNGs draw it in a fallback face
//     (their SVG asks for live Noto Sans text the renderer did not have), the repo outlines
//     it from Noto Sans Bold and SemiBold at the team's sizes and positions, so the shapes
//     of the letters differ but their places must not.
//
// Set-up: no account and no database. Each test opens any page of the run's own server
// (so the SVG is fetched from /brand/v1/ exactly as visitors get it, with its real
// headers) and the team's PNG is passed in as a data: URL; all the drawing and pixel
// counting happens on canvases inside the page. Why it matters: the logo is the
// association's identity, and the repo's SVGs were redrawn by hand, so this guards
// against a stretched mark or a misplaced line of the name slipping in.

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// The team's reference PNG as a data: URL, so the page can draw it without a request.
const ref = (name) => `data:image/png;base64,${readFileSync(path.join(ROOT, 'brand', 'team-reference', name)).toString('base64')}`;

// [repo SVG, team PNG, 'icon' or 'full']: three colour versions of the icon and of the
// full logo.
const PAIRS = [
  ['logo-icon.svg', 'srca-icon-color.png', 'icon'],
  ['logo-icon-black.svg', 'srca-icon-black.png', 'icon'],
  ['logo-icon-white.svg', 'srca-icon-white.png', 'icon'],
  ['logo-full.svg', 'srca-full-color.png', 'full'],
  ['logo-full-black.svg', 'srca-full-black.png', 'full'],
  ['logo-full-white.svg', 'srca-full-white.png', 'full'],
];

/**
 * In the page: draw ours at the team PNG's height (both canvases are 170 units tall and
 * use the same coordinates; the repo's full logos are only trimmed on the right, its
 * icons squared around the mark), find the ink (pixels far from the background, read
 * from a corner), and measure the mark and the words in units of the logo's height.
 */
async function measure(page, ours, theirs, kind) {
  return page.evaluate(
    async ({ ours, theirs, kind }) => {
      const load = (src) =>
        new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = src;
        });
      const [a, b] = await Promise.all([load(ours), load(theirs)]);
      const H = b.naturalHeight;
      const raster = (img, bg) => {
        const w = Math.round((img.naturalWidth * H) / img.naturalHeight);
        const c = document.createElement('canvas');
        c.width = w;
        c.height = H;
        const x = c.getContext('2d');
        if (bg) {
          x.fillStyle = bg;
          x.fillRect(0, 0, w, H);
        }
        x.drawImage(img, 0, 0, w, H);
        return x.getImageData(0, 0, w, H);
      };
      const tb = raster(b, null);
      const corner = [tb.data[0], tb.data[1], tb.data[2]];
      const ta = raster(a, `rgb(${corner.join(',')})`);
      const edge = Math.ceil(H * 0.015); // the team PNGs have a stray light last row
      const inkAt = (im, x, y) => {
        if (x < 0 || y < edge || x >= im.width || y >= im.height - edge) return false;
        const i = (y * im.width + x) * 4;
        return Math.abs(im.data[i] - corner[0]) + Math.abs(im.data[i + 1] - corner[1]) + Math.abs(im.data[i + 2] - corner[2]) > 96;
      };
      const boxOf = (im, xFrom, xTo) => {
        let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
        for (let y = 0; y < im.height; y += 1)
          for (let x = xFrom; x < Math.min(xTo, im.width); x += 1)
            if (inkAt(im, x, y)) {
              x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
            }
        return { x0, y0, x1, y1 };
      };
      // The mark ends at 158.4 units (the team's translate(2 24) scale(1.18) and the
      // baseline's round end); words start at x = 160.
      const unit = H / 170;
      const markTo = Math.round(159.5 * unit);
      // Icons: the repo's canvas is square and centred on the mark, so align the two
      // marks by their ink boxes first.
      const ma = boxOf(ta, 0, kind === 'icon' ? ta.width : markTo);
      const mb = boxOf(tb, 0, kind === 'icon' ? tb.width : markTo);
      let union = 0;
      let differ = 0;
      const w = Math.max(ma.x1 - ma.x0, mb.x1 - mb.x0) + 1;
      const h = Math.max(ma.y1 - ma.y0, mb.y1 - mb.y0) + 1;
      for (let y = 0; y < h; y += 1)
        for (let x = 0; x < w; x += 1) {
          const pa = inkAt(ta, ma.x0 + x, ma.y0 + y);
          const pb = inkAt(tb, mb.x0 + x, mb.y0 + y);
          if (pa || pb) union += 1;
          if (pa !== pb) differ += 1;
        }
      const words = kind === 'full'
        ? (() => {
            const all = (im) => boxOf(im, markTo + 1, im.width);
            // The name above y = 105 units, ASSOCIATION below (the team's text baselines 91 and 127).
            const split = Math.round(105 * unit);
            const lines = (im) => {
              const top = { x0: Infinity, y0: Infinity, x1: -1, y1: -1 };
              const bottom = { x0: Infinity, y0: Infinity, x1: -1, y1: -1 };
              for (let y = 0; y < im.height; y += 1)
                for (let x = markTo + 1; x < im.width; x += 1)
                  if (inkAt(im, x, y)) {
                    const r = y < split ? top : bottom;
                    r.x0 = Math.min(r.x0, x); r.y0 = Math.min(r.y0, y); r.x1 = Math.max(r.x1, x); r.y1 = Math.max(r.y1, y);
                  }
              return { name: top, assoc: bottom };
            };
            const toUnits = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round((v / unit) * 10) / 10]));
            const la = lines(ta);
            const lb = lines(tb);
            return { ours: { all: toUnits(all(ta)), name: toUnits(la.name), assoc: toUnits(la.assoc) }, theirs: { all: toUnits(all(tb)), name: toUnits(lb.name), assoc: toUnits(lb.assoc) } };
          })()
        : null;
      return { markDiffer: differ / Math.max(1, union), markBox: { ours: [ma.x1 - ma.x0 + 1, ma.y1 - ma.y0 + 1], theirs: [mb.x1 - mb.x0 + 1, mb.y1 - mb.y0 + 1] }, words };
    },
    { ours, theirs, kind },
  );
}

// One test per pair, so a failure names the file.
for (const [svg, png, kind] of PAIRS) {
  test(`${svg} matches the team's ${png} within tolerance`, async ({ page }) => {
    await page.goto('/about');
    const m = await measure(page, `/brand/v1/${svg}`, ref(png), kind);
    // The mark: the same size (never stretched) and, pixel for pixel, at most this share
    // of its ink differs (the thicker rays and the rounded corners).
    const [wa, ha] = m.markBox.ours;
    const [wb, hb] = m.markBox.theirs;
    expect(Math.abs(wa - wb) / wb, `mark width ${wa} vs ${wb}`).toBeLessThan(0.04);
    expect(Math.abs(ha - hb) / hb, `mark height ${ha} vs ${hb}`).toBeLessThan(0.04);
    expect(m.markDiffer, `mark ink that differs: ${(m.markDiffer * 100).toFixed(1)} %`).toBeLessThan(0.2);
    if (kind === 'full') {
      const { ours, theirs } = m.words;
      const near = (a, b, units, what) => expect(Math.abs(a - b), `${what}: ${a} vs ${b} units`).toBeLessThanOrEqual(units);
      // In logo units (the canvas is 170 tall): the words start where the team's do and
      // the two lines sit at the team's heights; the name's length may differ by the
      // faces' widths (the team's PNG is not Noto Sans) but not by more than a letter.
      near(ours.name.x0, theirs.name.x0, 4, 'the name starts');
      near(ours.assoc.x0, theirs.assoc.x0, 4, 'ASSOCIATION starts');
      near(ours.name.y1, theirs.name.y1, 4, 'the name’s baseline');
      near(ours.assoc.y0, theirs.assoc.y0, 4, 'ASSOCIATION’s top');
      near(ours.assoc.y1, theirs.assoc.y1, 4, 'ASSOCIATION’s baseline');
      near(ours.name.x1, theirs.name.x1, 30, 'the name ends');
      near(ours.assoc.x1, theirs.assoc.x1, 30, 'ASSOCIATION ends');
    }
  });
}
