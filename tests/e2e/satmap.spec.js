// The satellite map viewer (public/field/satmap.js, brief §1.9) mounted in isolation on
// a Pixel 7: tiles placed where tilemath.js says, the pin tip on the spot, a readable
// credit, the island-map fallback when tiles fail or no provider is set (and back when
// the phone is online again), and the picker's click, arrow keys and zoom. The tile
// host is stubbed (no request ever reaches a real provider); bypassCSP because the e2e
// server has no tile host in its CSP (the header itself is tested in
// tests/api/map-tiles.test.js and field-map-tiles.test.js).
//
// Set-up: no sign-in and no database rows. Each test opens the site's 404 page (any
// same-origin page will do, so the module's relative imports resolve), empties it and
// mounts one map from /field/satmap.js into a fixed 360 x 160 box. The tests import the
// same tilemath.js the browser uses, so Node computes the expected tiles and pixel
// positions with the very code under test, and `window.map` / `window.picks` let them
// read the map's state and every pick it reported.

import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { project, tilesInView, fromScreen } from '../../public/field/tilemath.js';

test.use({ bypassCSP: true });

// Any small valid PNG stands in for every satellite tile. HOST uses the reserved .test
// domain, so even a missed stub could never reach a real tile provider.
const PNG = readFileSync(fileURLToPath(new URL('../fixtures/image.png', import.meta.url)));
const HOST = 'https://tiles.srca.test';
const SPOT = { lat: -9.431234, lon: 159.955678 };

/** A blank page of the site (the 404 page) holding one map in a 360×160 box. */
async function mount(page, opts) {
  await page.goto('/satmap-spec-blank');
  await page.evaluate(async (o) => {
    document.body.replaceChildren();
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/field/satmap.css';
    document.head.append(link);
    await new Promise((resolve) => link.addEventListener('load', resolve));
    const box = document.createElement('div');
    box.className = `satmap satmap--${o.mode === 'picker' ? 'picker' : 'mini'}`;
    box.id = 'map';
    document.body.append(box);
    // A fixed size, so node can compute the same view.
    const view = document.createElement('style');
    document.head.append(view);
    view.sheet.insertRule('#map .satmap__view { width: 360px; height: 160px; }');
    const { mountSatMap } = await import('/field/satmap.js');
    window.picks = [];
    window.map = mountSatMap(box, { ...o, onPick: (p, how) => window.picks.push({ ...p, how }) });
  }, opts);
}

// Answer every request to the fake tile host and record its address. `fail` makes the
// requests fail as if the phone had lost its connection, and can be switched mid-test.
async function stubTiles(context, { fail = () => false } = {}) {
  const requested = [];
  await context.route(`${HOST}/**`, (route) => {
    requested.push(route.request().url());
    return fail() ? route.abort('failed') : route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
  });
  return requested;
}

const tiles = { url: `${HOST}/tile/{z}/{y}/{x}?token=k`, attribution: 'Powered by Esri · Test credit' };

// Exactly the tiles that cover the view are fetched, each is placed by a CSS transform at
// the offset tilemath.js gives, and each sends only the origin as referrer (strict-origin),
// so the provider never learns which page or project the map was on. The pin's tip
// is on the exact centre, and the provider's credit is at least 12 px with 4.5:1
// contrast, because the provider's terms require a readable credit and WCAG 1.4.3 asks
// for that ratio.
test('tiles: the requested tiles, where they belong, the pin tip on the spot, a readable credit', async ({ page, context }) => {
  const requested = await stubTiles(context);
  await mount(page, { tiles, lat: SPOT.lat, lon: SPOT.lon, zoom: 16, mode: 'view' });
  await expect(page.locator('#map')).toHaveAttribute('data-satmap-state', 'tiles');
  await expect.poll(() => page.evaluate(() => window.map.state().loaded)).toBeGreaterThan(0);

  const c = project(SPOT.lat, SPOT.lon, 16);
  const want = tilesInView({ z: 16, cx: c.x, cy: c.y, width: 360, height: 160 });
  const urls = want.map((t) => `${HOST}/tile/16/${t.y}/${t.x}?token=k`).sort();
  expect([...new Set(requested)].sort()).toEqual(urls);
  const placed = await page.$$eval('.satmap__tile', (imgs) => imgs.map((i) => ({ src: i.src, t: i.style.transform, ref: i.referrerPolicy, alt: i.alt })));
  for (const t of want) {
    const img = placed.find((p) => p.src.includes(`/16/${t.y}/${t.x}?`));
    expect(img.t).toBe(`translate(${t.left}px, ${t.top}px)`);
    expect(img.ref).toBe('strict-origin');
    expect(img.alt).toBe('');
  }

  const view = await page.locator('.satmap__view').boundingBox();
  const pin = await page.locator('.satmap__pin').boundingBox();
  // The pin's tip is its bottom centre.
  expect(Math.abs(pin.x + pin.width / 2 - (view.x + 180))).toBeLessThanOrEqual(1);
  expect(Math.abs(pin.y + pin.height - (view.y + 80))).toBeLessThanOrEqual(1);

  const attr = page.locator('.satmap__attr');
  await expect(attr).toHaveText('Powered by Esri · Test credit');
  const style = await attr.evaluate((el) => ({ size: parseFloat(getComputedStyle(el).fontSize), color: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor }));
  expect(style.size).toBeGreaterThanOrEqual(12);
  const lum = (rgb) => {
    const [r, g, b] = rgb.match(/\d+/g).slice(0, 3).map((v) => {
      const s = Number(v) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [lum(style.color), lum(style.bg)].sort((a, b) => b - a);
  expect((hi + 0.05) / (lo + 0.05)).toBeGreaterThanOrEqual(4.5);
});

// In the field there is often no signal. Then the map draws the simple island outline
// on a canvas with the coordinates written out, hides the pin and the credit (no tiles,
// no credit needed), and goes back to tiles by itself on the browser's `online` event.
test('fallback: failing tiles give the island map with the coordinates; online again brings tiles back', async ({ page, context }) => {
  let failing = true;
  await stubTiles(context, { fail: () => failing });
  await mount(page, { tiles, lat: SPOT.lat, lon: SPOT.lon, zoom: 16, mode: 'view', labels: { offline: 'No internet. Simple map only.' } });
  await expect(page.locator('#map')).toHaveAttribute('data-satmap-state', 'fallback');
  await expect(page.locator('.satmap__note')).toHaveText('No internet. Simple map only. -9.431234, 159.955678');
  await expect(page.locator('.satmap__attr')).toBeHidden();
  await expect(page.locator('.satmap__pin')).toBeHidden();
  const painted = await page.locator('.satmap__fallback').evaluate((cv) => {
    const ctx = cv.getContext('2d');
    return ctx.getImageData(cv.width / 2, cv.height / 2, 1, 1).data[3];
  });
  expect(painted).toBeGreaterThan(0);
  failing = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#map')).toHaveAttribute('data-satmap-state', 'tiles');
});

// With no tile provider set (MAP_TILES_URL empty) the map must not try any outside host.
// In link mode the whole map is one link with an accessible name.
test('no provider: the island map at once and no request to any other origin', async ({ page, context }) => {
  const requested = await stubTiles(context);
  const others = [];
  page.on('request', (r) => {
    if (!r.url().startsWith(new URL(page.url() || 'http://x').origin)) others.push(r.url());
  });
  await mount(page, { tiles: null, lat: SPOT.lat, lon: SPOT.lon, zoom: 16, mode: 'link', href: '#p/1/map', labels: { open: 'Open map' } });
  await expect(page.locator('#map')).toHaveAttribute('data-satmap-state', 'fallback');
  await expect(page.locator('a.satmap__view')).toHaveAttribute('aria-label', 'Open map');
  await expect(page.locator('a.satmap__view')).toHaveAttribute('href', '#p/1/map');
  expect(requested).toEqual([]);
  expect(others.filter((u) => u.startsWith(HOST))).toEqual([]);
});

// The picker is how staff place a project's exact spot. A click must report the latitude
// and longitude under the pointer (to within a millionth of a degree), the arrow keys
// move the pin 4 px (Shift: 32 px) for keyboard users, + zooms in around the pin, and
// the zoom buttons meet the 44 px target size of the field app.
test('picker: a click places the pin where it lands, arrows move it, + zooms around it; 44 px buttons', async ({ page, context }) => {
  await stubTiles(context);
  await mount(page, { tiles, lat: SPOT.lat, lon: SPOT.lon, zoom: 17, mode: 'picker', minZoom: 6 });
  const viewEl = page.locator('.satmap__view');
  await expect(viewEl).toHaveAttribute('role', 'application');
  const box = await viewEl.boundingBox();
  const before = await page.evaluate(() => window.map.view());
  await page.mouse.click(box.x + 180 + 50, box.y + 80 - 20);
  const expected = fromScreen(before, 230, 60);
  const [first] = await page.evaluate(() => window.picks);
  expect(first.how).toBe('pointer');
  expect(Math.abs(first.lat - expected.lat)).toBeLessThan(1e-6);
  expect(Math.abs(first.lon - expected.lon)).toBeLessThan(1e-6);

  await viewEl.focus();
  for (let i = 0; i < 3; i += 1) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowUp');
  const picks = await page.evaluate(() => window.picks);
  const last = picks.at(-1);
  const v = await page.evaluate(() => window.map.view());
  const at = await page.evaluate(([lat, lon]) => {
    const p = window.map.state().pin;
    return p && [p.lat, p.lon, lat, lon];
  }, [last.lat, last.lon]);
  expect(at[0]).toBe(last.lat);
  // 3 × 4 px right, then 32 px up, from the clicked spot.
  const moved = fromScreen(v, 230 + 12, 60 - 32);
  expect(Math.abs(last.lon - moved.lon)).toBeLessThan(2e-6);
  expect(Math.abs(last.lat - moved.lat)).toBeLessThan(2e-6);

  await page.keyboard.press('+');
  await expect(page.locator('#map')).toHaveAttribute('data-satmap-zoom', '18');
  const pinBox = await page.locator('.satmap__pin').boundingBox();
  expect(Math.abs(pinBox.x + pinBox.width / 2 - (box.x + 180))).toBeLessThanOrEqual(1);

  for (const btn of await page.locator('.satmap__btn').all()) {
    const b = await btn.boundingBox();
    expect(b.width).toBeGreaterThanOrEqual(44);
    expect(b.height).toBeGreaterThanOrEqual(44);
  }
});
