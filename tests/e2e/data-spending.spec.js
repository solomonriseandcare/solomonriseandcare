// Data and Spending & traffic on a phone (brief 2.9, 2.10, §5.3 "axe and contrast
// checks on every new screen at phone and desktop sizes"): no serious axe findings,
// targets big enough, no sideways scroll, and the same with every "Show the numbers"
// table open. The demo seed's rows are example data, so this checks structure, not
// figures (tests/api/insights.test.js checks the figures).

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { seriousViolations, smallTargets } from './helpers/axe.js';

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
});
