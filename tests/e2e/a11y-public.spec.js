// axe on every public page (§16 "zero serious or critical violations", §21.2, §22),
// on a phone (Pixel 7) and on a desktop, plus the states that only appear after an
// interaction: the open menus and Donate flyout, the phone Menu panel, the inquiry
// form showing its errors, and the 404 page.
//
// "Every public page" is found the way a visitor finds them: by following the site's
// own links from Home and the sign-in page (helpers/site-pages.js), so each project and
// business page the site lists is scanned, and a page added later is covered without
// editing this file. The hand-written §6.3 list below only guards the crawl itself: if
// a menu or footer link disappeared, the crawl would quietly scan less.
//
// The rules are axe's WCAG 2.0, 2.1 and 2.2 A/AA sets (§2.8 targets 2.2 AA). axe
// measures contrast in the real browser, so it also covers what the static check in
// tests/api/contrast.test.js can't place (text over images, positioned layers).

import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { discoverPages } from './helpers/site-pages.js';

const SECTION_6_3 = [
  '/',
  '/about',
  '/about/impact',
  '/about/accountability',
  '/our-work/education',
  '/our-work/basic-needs',
  '/our-work/job-creation',
  '/our-businesses',
  '/contact',
  '/get-involved',
  '/get-involved/donate',
  '/get-involved/donate/individuals',
  '/get-involved/donate/businesses',
  '/get-involved/donate/nonprofits',
  '/get-involved/universities',
  '/get-involved/nonprofits',
  '/get-involved/project-board',
  '/privacy',
  '/accessibility',
  '/login',
];

const DESKTOP = { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false };

/** Serious and critical violations on the page as it is now, one line each. */
async function seriousViolations(page) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  return result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .flatMap((v) => v.nodes.map((n) => `${v.id} (${v.impact}): ${n.target.join(' ')}${n.failureSummary ? ` | ${n.failureSummary.split('\n').slice(1, 2).join('').trim()}` : ''}`));
}

/** The public pages, found by following links (once per worker; the site doesn't change). */
let found = null;
async function publicPages(request) {
  if (found) return found;
  const { pages } = await discoverPages({
    // Nothing links to the Our work pages any more, so the crawl starts there too.
    start: ['/', '/login', '/invite', '/our-work/education', '/our-work/basic-needs', '/our-work/job-creation'],
    get: async (path) => {
      const res = await request.get(path);
      const html = (res.headers()['content-type'] ?? '').includes('text/html') && res.ok() ? await res.text() : null;
      return { status: res.status(), html };
    },
  });
  // One "Help with this project" form per project is the same page with a different
  // name in it: one is enough for axe.
  const seenQuery = new Set();
  found = pages
    .filter((p) => p.status === 200)
    .map((p) => p.path)
    .filter((path) => {
      const m = /^(\/[^?]*)\?(\w+)=/.exec(path);
      if (!m) return true;
      const key = `${m[1]}?${m[2]}`;
      if (seenQuery.has(key)) return false;
      seenQuery.add(key);
      return true;
    });
  return found;
}

async function scanAll(page, request) {
  test.setTimeout(10 * 60_000);
  const paths = await publicPages(request);
  const missing = SECTION_6_3.filter((p) => !paths.includes(p));
  expect(missing, 'the crawl reaches every §6.3 page').toEqual([]);
  expect(paths.some((p) => p.startsWith('/projects/')), 'and the project pages').toBe(true);
  expect(paths.some((p) => /^\/our-businesses\/.+/.test(p)), 'and the business pages').toBe(true);

  test.info().annotations.push({ type: 'pages scanned', description: `${paths.length}: ${paths.join(' ')}` });
  const problems = [];
  for (const path of paths) {
    await test.step(path, async () => {
      const res = await page.goto(path);
      expect(res.status(), path).toBe(200);
      for (const line of await seriousViolations(page)) problems.push(`${path}: ${line}`);
    });
  }
  return problems;
}

test.describe('every public page on a phone (Pixel 7)', () => {
  test('no serious or critical axe violations', async ({ page, request }) => {
    expect(await scanAll(page, request)).toEqual([]);
  });

  test('the open Menu panel, with its groups and the Donate group expanded', async ({ page }) => {
    await page.goto('/about');
    await page.locator('button[data-nav-open]').tap();
    await page.locator('button[aria-controls="site-menu-about"]').tap();
    await page.locator('button[aria-controls="site-menu-get-involved"]').tap();
    await page.locator('button[aria-controls="site-menu-donate"]').tap();
    await expect(page.locator('#site-menu-donate')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test('the inquiry form showing its errors', async ({ page }) => {
    await page.goto('/get-involved/donate/individuals');
    await page.locator('#inquiry-form button[type="submit"]').click();
    await expect(page.locator('#inquiry-errors')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });
});

test.describe('every public page on a desktop', () => {
  test.use(DESKTOP);

  test('no serious or critical axe violations', async ({ page, request }) => {
    expect(await scanAll(page, request)).toEqual([]);
  });

  test('the open About and Get involved menus and the Donate flyout', async ({ page }) => {
    await page.goto('/contact');
    await expect(page.locator('html.js')).toHaveCount(1);
    await page.locator('button[aria-controls="site-menu-about"]').click();
    await expect(page.locator('#site-menu-about')).toBeVisible();
    expect(await seriousViolations(page), 'About open').toEqual([]);
    await page.locator('button[aria-controls="site-menu-get-involved"]').click();
    await page.locator('button[aria-controls="site-menu-donate"]').click();
    await expect(page.locator('#site-menu-donate')).toBeVisible();
    expect(await seriousViolations(page), 'Get involved and the Donate flyout open').toEqual([]);
  });

  test('the inquiry form as the server sends it back with errors (the no-JavaScript path, §6.3)', async ({ page, baseURL }) => {
    // Posted straight to the server with the page's own session and token, because the
    // browser's checks (the script's, or the built-in ones for required fields) would
    // otherwise stop the form before the server ever answers.
    await page.goto('/contact');
    const csrf = await page.locator('#inquiry-form input[name="_csrf"]').inputValue();
    const res = await page.request.post('/inquiries', { form: { _csrf: csrf, source_page: '/contact' }, headers: { Origin: baseURL }, maxRedirects: 0 });
    expect(res.status(), 'the server sends the form back (a 429 means the run used up the form rate limit)').toBe(303);
    await page.goto('/contact');
    await expect(page.locator('#inquiry-errors')).toBeVisible();
    await expect(page.locator('#inquiry-errors [data-error-link]').first()).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test('the 404 page', async ({ page }) => {
    const res = await page.goto('/no-such-page');
    expect(res.status()).toBe(404);
    expect(await seriousViolations(page)).toEqual([]);
  });
});
