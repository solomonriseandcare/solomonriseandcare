// Data and Spending & traffic on a phone (brief 2.9, 2.10, §5.3 "axe and contrast
// checks on every new screen at phone and desktop sizes"): no serious axe findings,
// targets big enough, no sideways scroll, and the same with every "Show the numbers"
// table open. The demo seed's rows are example data, so this checks structure, not
// figures (tests/api/insights.test.js checks the figures).
//
// Set-up: signed in as the admin test account before each test, in the phone project
// (Pixel 7). One test per screen in SCREENS, so a failure names the address.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { seriousViolations, smallTargets } from './helpers/axe.js';

// Every period chip, a custom range (good and bad), the filtered Indicators, two
// download confirmation pages, Spending & traffic and Tables.
const SCREENS = [
  '/admin/data?range=30d',
  '/admin/data?range=3m',
  '/admin/data?range=year',
  '/admin/data?range=all',
  // Final polish R30: a custom range, and a bad one with its error; R31: the
  // Indicators filters; R33: the Hosting costs confirmation page.
  '/admin/data?range=custom&from=2026-09-01&to=2026-11-30',
  '/admin/data?range=custom&from=2026-11-30&to=2026-09-01',
  '/admin/data?range=year&pillar=education&removed=1#indicators',
  '/admin/data/download/hosting-costs?back=spending',
  '/admin/spending',
  '/admin/data/tables',
  '/admin/data/download/entries?range=3m',
];

test.describe('Data and Spending & traffic on a phone', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, 'admin');
  });

  for (const path of SCREENS) {
    // Each screen is checked twice: as drawn, and with every "Show the numbers" table
    // open, because a wide table is the most likely thing to push the page sideways
    // (WCAG 1.4.10 reflow). smallTargets uses the 24 px minimum of WCAG 2.5.8.
    test(`${path}: axe, targets, no sideways scroll`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator('main h1')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      expect(await smallTargets(page, { within: 'main' })).toEqual([]);
      const overflow = await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      // Every table view open: still clean.
      for (const summary of await page.locator('main details > summary').all()) await summary.click();
      expect(await seriousViolations(page)).toEqual([]);
      const overflowOpen = await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth);
      expect(overflowOpen).toBeLessThanOrEqual(0);
    });
  }

  // R31 review: the Indicators filters fold behind "Filters" on a phone; with filters
  // on, the fold opens by itself and counts them (the chips inside the form).
  test('Indicators filters: folded when none is on, open and counted when some are', async ({ page }) => {
    await page.goto('/admin/data?range=year#indicators');
    const fold = page.locator('#indicators .toolbar__fold');
    await expect(fold).toHaveText('Filters');
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#ind-pillar')).toBeHidden();

    await page.goto('/admin/data?range=year&pillar=education&removed=1#indicators');
    await expect(fold).toHaveText('Filters (2 on)');
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#ind-pillar')).toBeVisible();
    await expect(page.locator('#ind-removed')).toBeChecked();
    await expect(page.locator('#indicators [data-filter-chip]')).toHaveCount(2);
  });
});
