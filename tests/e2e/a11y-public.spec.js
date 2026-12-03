// axe on every public page (§16 "zero serious or critical violations", §21.2, §22),
// on a phone (Pixel 7) and on a desktop, plus the states that only appear after an
// interaction: the open menus, the phone Menu panel, the inquiry form showing its
// errors, and the 404 page.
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
// Moderate and minor findings don't fail the run; they are attached to the test as
// axe-minor.json and listed in docs/ACCESSIBILITY.md, for the crawl and for each state
// below alike (scanLog).
//
// Every page is also checked for target size (WCAG 2.5.8, §16): every visible link,
// button and form control at least 24×24 px, after the criterion's inline, label and
// spacing exceptions (helpers/axe.js smallTargets). Focus and the keyboard are
// keyboard.desktop.spec.js.
//
// Set-up: no account; a signed-out visitor with the demo seed's published example
// projects and businesses. The crawl uses Playwright's `request` fixture (plain HTTP,
// fast) to find the pages, then the browser `page` to render and scan each one. The
// file runs in the phone project and its desktop block switches to 1440 px.

import { test, expect } from '@playwright/test';
import { parse } from 'node-html-parser';
import { scanLog, smallTargets } from './helpers/axe.js';
import { discoverPages } from './helpers/site-pages.js';

const SECTION_6_3 = [
  '/',
  '/about',
  '/about/impact',
  '/about/accountability',
  '/our-work/education',
  '/our-work/basic-needs',
  '/our-work/job-creation',
  '/contact',
  '/get-involved',
  '/get-involved/donate',
  '/get-involved/universities',
  '/privacy',
  '/accessibility',
  '/login',
];

const DESKTOP = { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false };

/** The public pages, found by following links (once per worker; the site doesn't change). */
let found = null;
async function publicPages(request) {
  if (found) return found;
  const { pages } = await discoverPages({
    // Nothing links to the Our work pages or Donate any more, and business pages are
    // linked only from the map's cards (drawn by script), so the crawl starts there too:
    // the demo seed's business, bakery-training-kitchen.
    start: ['/', '/login', '/invite', '/our-work/education', '/our-work/basic-needs', '/our-work/job-creation', '/get-involved/donate', '/our-businesses/bakery-training-kitchen'],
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

// The crawl's own sanity checks first (every §6.3 page, at least one project page and
// one business page were found), then one test step per page so the report names the
// page that failed. Problems are collected and asserted once at the end.
async function scanAll(page, request) {
  test.setTimeout(10 * 60_000);
  const paths = await publicPages(request);
  const missing = SECTION_6_3.filter((p) => !paths.includes(p));
  expect(missing, 'the crawl reaches every §6.3 page').toEqual([]);
  expect(paths.some((p) => p.startsWith('/projects/')), 'and the project pages').toBe(true);
  expect(paths.some((p) => /^\/our-businesses\/.+/.test(p)), 'and the business pages').toBe(true);

  test.info().annotations.push({ type: 'pages scanned', description: `${paths.length}: ${paths.join(' ')}` });
  const log = scanLog(test.info());
  const problems = [];
  for (const path of paths) {
    await test.step(path, async () => {
      const res = await page.goto(path);
      expect(res.status(), path).toBe(200);
      problems.push(...(await log.scan(page, path)));
      for (const t of await smallTargets(page)) problems.push(`${path}: target smaller than 24×24 px: ${t}`);
    });
  }
  await log.report();
  return problems;
}

test.describe('every public page on a phone (Pixel 7)', () => {
  test('no serious or critical axe violations', async ({ page, request }) => {
    expect(await scanAll(page, request)).toEqual([]);
  });

  test('the open Menu panel, with its groups expanded', async ({ page }) => {
    const log = scanLog(test.info());
    await page.goto('/about');
    await page.locator('button[data-nav-open]').tap();
    await page.locator('button[aria-controls="site-menu-about"]').tap();
    await page.locator('button[aria-controls="site-menu-get-involved"]').tap();
    await expect(page.locator('#site-menu-get-involved')).toBeVisible();
    expect(await log.scan(page, 'the Menu panel open')).toEqual([]);
    expect(await smallTargets(page), 'targets in the open panel').toEqual([]);
    await log.report();
  });

  // With JavaScript on, the script stops the empty form and draws the error summary in
  // the page; the desktop block below covers the server's own error page.
  test('the inquiry form showing its errors, on Donate with its steps', async ({ page }) => {
    const log = scanLog(test.info());
    await page.goto('/get-involved/donate');
    await page.locator('#inquiry-form button[type="submit"]').click();
    await expect(page.locator('#inquiry-errors')).toBeVisible();
    expect(await log.scan(page, 'the inquiry form with its errors')).toEqual([]);
    await log.report();
  });
});

test.describe('every public page on a desktop', () => {
  test.use(DESKTOP);

  test('no serious or critical axe violations', async ({ page, request }) => {
    expect(await scanAll(page, request)).toEqual([]);
  });

  test('the open About and Get involved menus', async ({ page }) => {
    const log = scanLog(test.info());
    await page.goto('/contact');
    await expect(page.locator('html.js')).toHaveCount(1);
    await page.locator('button[aria-controls="site-menu-about"]').click();
    await expect(page.locator('#site-menu-about')).toBeVisible();
    expect(await log.scan(page, 'About open')).toEqual([]);
    await page.locator('button[aria-controls="site-menu-get-involved"]').click();
    await expect(page.locator('#site-menu-get-involved')).toBeVisible();
    expect(await log.scan(page, 'Get involved open')).toEqual([]);
    expect(await smallTargets(page), 'targets in the open menus').toEqual([]);
    await log.report();
  });

  // The POST carries the page's own Origin and CSRF token, like the real form, so it
  // passes the CSRF check and reaches the server's validation; the server redirects
  // back (303) and the next GET draws the form with its errors.
  test('the inquiry form as the server sends it back with errors (the no-JavaScript path, §6.3)', async ({ page, baseURL }) => {
    const log = scanLog(test.info());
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
    expect(await log.scan(page, 'the inquiry form sent back with errors')).toEqual([]);
    await log.report();
  });

  // Two WCAG 2.2 criteria a scanner cannot judge, checked on the raw HTML of every
  // crawled page: 3.2.6 consistent help (one footer with the same links everywhere) and
  // 3.3.7 redundant entry (no form asks for the same information twice).
  test('help is in the same place on every page, and no form asks for the same thing twice (3.2.6, 3.3.7)', async ({ request }) => {
    const paths = await publicPages(request);
    const footers = new Map();
    const repeats = [];
    let forms = 0;
    for (const path of paths) {
      const doc = parse(await (await request.get(path)).text());
      // 3.2.6: the footer, with the Contact link, is the same on every page that has one
      // (the sign-in pages have no site chrome at all).
      const footer = doc.querySelector('footer.site-footer');
      if (footer) footers.set(path, footer.querySelectorAll('a').map((a) => a.getAttribute('href')).join(' '));
      // 3.3.7: within one form, no two fields ask for the same thing (by name or by
      // autocomplete purpose), and none asks to type something again.
      for (const form of doc.querySelectorAll('main form[method="post"]')) {
        forms += 1;
        const fields = form.querySelectorAll('input, select, textarea').filter((f) => !['hidden', 'submit', 'button'].includes(f.getAttribute('type') ?? '') && !f.closest('[aria-hidden="true"]'));
        const names = fields.filter((f) => !['radio', 'checkbox'].includes(f.getAttribute('type'))).map((f) => f.getAttribute('name'));
        const purposes = fields.map((f) => f.getAttribute('autocomplete')).filter((a) => a && !['on', 'off'].includes(a));
        for (const list of [names, purposes]) for (const v of list.filter((x, i) => list.indexOf(x) !== i)) repeats.push(`${path}: ${form.getAttribute('action')} asks for "${v}" twice`);
        for (const n of names.filter((x) => /confirm|again|repeat/i.test(x ?? ''))) repeats.push(`${path}: ${form.getAttribute('action')} asks to repeat "${n}"`);
      }
    }
    expect(footers.size, 'pages with the site footer').toBeGreaterThan(20);
    expect(new Set(footers.values()).size, 'one footer, links in one order, everywhere').toBe(1);
    expect([...footers.values()][0].split(' '), 'with the Contact link in it').toContain('/contact');
    expect(forms, 'forms checked').toBeGreaterThan(5);
    expect(repeats).toEqual([]);
  });

  test('the 404 page', async ({ page }) => {
    const log = scanLog(test.info());
    const res = await page.goto('/no-such-page');
    expect(res.status()).toBe(404);
    expect(await log.scan(page, 'the 404 page')).toEqual([]);
    await log.report();
  });
});
