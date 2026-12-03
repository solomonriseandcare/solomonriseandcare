// The small static map on a project page (§6.3 "a small static map (the canvas
// renderer, §7.6)"; §2.7 public locations at area level). tests/api/public-pages-data
// .test.js checks the server's slot (a canvas with data-lat / data-lon); this checks that
// the browser really draws it there, on a phone (Pixel 7), as visitors in the provinces
// see it:
//   - the canvas carries the project's public location, which is stored and shown
//     rounded to 2 decimals (about 1 km);
//   - public/js/site/static-map.js redraws it at the screen's pixel ratio (capped at 2),
//     with the basemap all over it (no transparent pixel at the edges or corners);
//   - the map is framed on that location: the tour's pin (an accent-coloured dot in a
//     dark ring, canvas.js drawStaticMap) sits at the centre of the canvas.
// Read only: the demo seed's published example projects all have a public location.
// Run for the first of them and for phase 10's two at the edges of the country
// (final polish R39): Vanikoro, the farthest east, and Choiseul Bay, the farthest north,
// so a point near the map's box still gets a map drawn all round it.

import { test, expect } from '@playwright/test';
import { query, closeDb } from './helpers/db.js';

test.afterAll(closeDb);

/** "-9.43" → 2: decimals as the page writes the number. */
const decimals = (s) => (String(s).split('.')[1] ?? '').length;

// One test per case, so a failure names the project. The two edge projects exist
// because a point near the edge of the map's drawing box once left part of the canvas
// empty (R39).
const CASES = [
  { name: 'the first published project', where: 'true' },
  { name: 'the farthest east (Vanikoro, R39)', where: `slug = 'vanikoro-cyclone-ready-homes'` },
  { name: 'the farthest north (Choiseul Bay, R39)', where: `slug = 'hand-washing-stations-choiseul-bay'` },
];

for (const c of CASES) test(`a project page draws its static map, with the pin at the centre on the rounded public location: ${c.name}`, async ({ page }) => {
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });

  const [project] = await query(
    `select slug, name, public_lat::text as lat, public_lon::text as lon
       from projects
      where is_published and public_lat is not null and ${c.where}
      order by id
      limit 1`,
  );
  expect(project, 'the demo seed has a published project with a public location').toBeTruthy();

  await page.goto(`/projects/${project.slug}`);
  const canvas = page.locator('canvas[data-static-map]');
  await expect(canvas).toHaveCount(1);
  await canvas.scrollIntoViewIfNeeded();

  // The location the page hands the map is the stored public point, at most 2 decimals.
  const lat = await canvas.getAttribute('data-lat');
  const lon = await canvas.getAttribute('data-lon');
  expect(Number(lat)).toBe(Number(project.lat));
  expect(Number(lon)).toBe(Number(project.lon));
  expect(decimals(lat), `latitude ${lat} is rounded`).toBeLessThanOrEqual(2);
  expect(decimals(lon), `longitude ${lon} is rounded`).toBeLessThanOrEqual(2);

  // Drawn: the script resized the bitmap from the page's 640×360 to its box at the
  // screen's pixel ratio (capped at 2) and painted the centre.
  // Reads the canvas from inside the page: its size, the centre pixel, a pixel 20 CSS px
  // to the left, the four corners and the page's --accent colour. Polled, because the
  // script draws after the page has loaded.
  const read = () =>
    canvas.evaluate((c) => {
      const ctx = c.getContext('2d');
      const px = (x, y) => [...ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data];
      const dpr = Math.min(devicePixelRatio || 1, 2);
      const W = c.width;
      const H = c.height;
      return {
        width: W,
        height: H,
        expectedWidth: Math.round(c.clientWidth * dpr),
        dpr,
        centre: px(W / 2, H / 2),
        // 20 CSS px from the centre: outside the pin (radius 10), on the map.
        beside: px(W / 2 - 20 * dpr, H / 2),
        corners: [px(0, 0), px(W - 1, 0), px(0, H - 1), px(W - 1, H - 1)],
        accent: getComputedStyle(c).getPropertyValue('--accent').trim(),
      };
    });
  await expect.poll(async () => (await read()).width, { message: 'the static map is redrawn at the screen’s size' }).toBe((await read()).expectedWidth);
  await expect.poll(async () => (await read()).centre[3], { message: 'the centre pixel is drawn (not transparent)' }).toBe(255);
  const drawn = await read();
  expect(drawn.width).not.toBe(640);
  for (const corner of drawn.corners) expect(corner[3], 'the basemap fills the canvas').toBe(255);

  // The pin is at the centre: the accent colour (canvas.js accentRGB reads --accent),
  // and the map around it is not.
  const hex = /^#([0-9a-f]{6})$/i.exec(drawn.accent)?.[1];
  expect(hex, `--accent is a hex colour (${drawn.accent})`).toBeTruthy();
  const accent = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 2);
  expect(near(drawn.centre.slice(0, 3), accent), `centre ${drawn.centre} is the pin's accent ${accent}`).toBe(true);
  expect(near(drawn.beside.slice(0, 3), accent), 'beside the pin is the map').toBe(false);
  expect(drawn.beside[3]).toBe(255);

  // The caption under it names the area in words; the canvas itself is decorative.
  await expect(canvas).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator(`[data-project-map="${project.slug}"] .where`)).not.toBeEmpty();
  expect(problems, 'no script errors').toEqual([]);
});
