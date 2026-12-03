// Data and Spending & traffic on a desktop (brief 2.9, 2.10): the period chips and the
// "Show the numbers" tables work from the keyboard, a spreadsheet downloads through its
// confirmation page with the keyboard alone, a View only account sees no downloads
// and a Website editor cannot open either screen (R23), and both screens pass axe. The cost card shows "Not connected yet" here: the e2e server never
// calls AWS (COST_EXPLORER is off outside production). Final polish: the custom range
// (R30) and the Indicators filter (R31) from the keyboard.
//
// Set-up: the run's shared server and the demo seed's example rows, signed in through
// the real /login and /mfa pages. One test adds a View only account (helpers/accounts.js)
// to check what a viewer may not do. The downloads are checked by their file names only;
// tests/api covers what is inside the CSV files.

import { test, expect } from '@playwright/test';
import { addAccount } from './helpers/accounts.js';
import { signIn } from './helpers/auth.js';
import { seriousViolations } from './helpers/axe.js';

// Press Tab until `locator` has focus and return how many presses it took. Reaching a
// control with Tab alone is the point of these tests (WCAG 2.1.1), so nothing here clicks
// or calls focus() directly.
async function tabTo(page, locator, { max = 200 } = {}) {
  await expect(locator).toHaveCount(1);
  const el = await locator.elementHandle();
  for (let i = 1; i <= max; i += 1) {
    await page.keyboard.press('Tab');
    if (await el.evaluate((node) => node === document.activeElement)) return i;
  }
  throw new Error(`${locator} was not reached with Tab in ${max} presses`);
}

test.describe('Data and Spending & traffic on a desktop', () => {
  // The period chips are links (they work with scripts off and can be bookmarked), and
  // "Show the numbers" is a <details> that opens with Space: the table view of each chart
  // is what makes the charts accessible (WCAG 1.1.1).
  test('the period chips and the number tables work from the keyboard', async ({ page }) => {
    await signIn(page, 'admin', { next: '/admin/data' });
    await page.goto('/admin/data');
    await tabTo(page, page.locator('main a.range-chip[href="/admin/data?range=year"]'));
    await page.keyboard.press('Enter');
    await page.waitForURL((url) => url.searchParams.get('range') === 'year');
    await expect(page.locator('main a.range-chip[aria-current="true"]')).toHaveText('This year');
    const summary = page.locator('main details > summary').first();
    if (await summary.count()) {
      await tabTo(page, summary);
      await page.keyboard.press('Space');
      await expect(page.locator('main details').first()).toHaveAttribute('open', '');
    }
    expect(await seriousViolations(page)).toEqual([]);
  });

  // A download goes through a confirmation page first, which says what the file holds
  // and leaves out (suspected spam) before anything with personal data leaves the system.
  // The file name carries the period and the day it was made.
  test('a spreadsheet downloads through its confirmation page, keyboard only', async ({ page }) => {
    await signIn(page, 'admin', { next: '/admin/data' });
    await page.goto('/admin/data');
    await tabTo(page, page.locator('main a[href^="/admin/data/download/inquiries"]'));
    await page.keyboard.press('Enter');
    await page.waitForURL((url) => url.pathname === '/admin/data/download/inquiries');
    await expect(page.locator('main')).toContainText('Suspected spam is left out');
    expect(await seriousViolations(page)).toEqual([]);
    await tabTo(page, page.getByRole('button', { name: 'Download the file' }));
    const download = page.waitForEvent('download');
    await page.keyboard.press('Enter');
    expect((await download).suggestedFilename()).toMatch(/^srca-inquiries-last-3-months-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  // Final polish R30 and R31: a custom range from the keyboard, the Indicators filter
  // keeping it, and a download that carries its dates.
  test('a custom range and the Indicators filter, keyboard only; the file carries the dates', async ({ page }) => {
    await signIn(page, 'admin', { next: '/admin/data' });
    await page.goto('/admin/data');
    const today = await page.locator('#range-to').getAttribute('max');
    const from = await page.locator('#range-from').inputValue();
    // A date box takes Tab through its own month, day and year parts, so the dates are
    // filled in and Tab then goes on to Show.
    await tabTo(page, page.locator('#range-from'));
    await page.locator('#range-from').fill(from);
    await page.locator('#range-to').fill(today);
    await tabTo(page, page.locator('#range-custom button[type="submit"]'), { max: 10 });
    await page.keyboard.press('Enter');
    await page.waitForURL((url) => url.searchParams.get('range') === 'custom');
    await expect(page.locator('main a.range-chip[aria-current="true"]')).toHaveText('Custom range');
    await expect(page.locator('main .data-period')).toContainText('Custom:');
    expect(await seriousViolations(page)).toEqual([]);

    // The Indicators filter keeps the custom range.
    await tabTo(page, page.locator('#ind-pillar'));
    await page.keyboard.press('ArrowDown');
    await tabTo(page, page.locator('#indicators button[type="submit"]'), { max: 10 });
    await page.keyboard.press('Enter');
    await page.waitForURL((url) => url.searchParams.has('pillar'));
    const url = new URL(page.url());
    expect([url.searchParams.get('range'), url.searchParams.get('from'), url.searchParams.get('to')]).toEqual(['custom', from, today]);
    await expect(page.locator('#indicators')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    // A download from this period carries its dates.
    await tabTo(page, page.locator('main a[href^="/admin/data/download/inquiries"]'), { max: 400 });
    await page.keyboard.press('Enter');
    await page.waitForURL((u) => u.pathname === '/admin/data/download/inquiries');
    await tabTo(page, page.getByRole('button', { name: 'Download the file' }));
    const download = page.waitForEvent('download');
    await page.keyboard.press('Enter');
    expect((await download).suggestedFilename()).toBe(`srca-inquiries-${from}-to-${today}-${today}.csv`);
  });

  // A From date after the To date is refused with one message tied to the From box, and
  // the screen falls back to the default period instead of showing nothing.
  test('a bad custom range shows one error under the form and the last 3 months', async ({ page }) => {
    await signIn(page, 'admin', { next: '/admin/data' });
    await page.goto('/admin/data?range=custom&from=2026-11-30&to=2026-10-01');
    await expect(page.locator('#range-error')).toHaveText(/The From date must be on or before the To date/);
    await expect(page.locator('#range-from')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('main a.range-chip[aria-current="true"]')).toHaveText('Last 3 months');
    expect(await seriousViolations(page)).toEqual([]);
  });

  // R23: a Website editor does not open Data at all; View only reads the insights.
  test('a viewer sees the insights but no downloads or Tables; a Website editor opens neither Data nor Spending', async ({ page }) => {
    addAccount('dataviewer', { roles: ['viewer'], displayName: 'Test Data Viewer' });
    await signIn(page, 'dataviewer', { next: '/admin/data' });
    await page.goto('/admin/data');
    await expect(page.locator('main h1')).toHaveText('Data');
    await expect(page.locator('main a[href^="/admin/data/download/"]')).toHaveCount(0);
    await expect(page.locator('main a[href="/admin/data/tables"]')).toHaveCount(0);
    await expect(page.locator('main')).toContainText('Spreadsheet downloads are for admins.');
    // A Website editor opens neither Data nor Spending & traffic (R23).
    await page.context().clearCookies();
    await signIn(page, 'editor', { next: '/admin/website' });
    expect((await page.request.get('/admin/data', { maxRedirects: 0 })).status()).toBe(403);
    expect((await page.request.get('/admin/spending', { maxRedirects: 0 })).status()).toBe(403);
  });

  // The test server has no AWS or Cloudflare keys, so the cost cards must show their
  // "Not connected yet" state rather than an error.
  test('Spending & traffic and Tables pass axe', async ({ page }) => {
    await signIn(page, 'admin', { next: '/admin/spending' });
    for (const path of ['/admin/spending', '/admin/data/tables']) {
      await page.goto(path);
      await expect(page.locator('main h1')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
    }
    await page.goto('/admin/spending');
    await expect(page.locator('main')).toContainText('Not connected yet');
    await expect(page.locator('main')).toContainText('Cloudflare');
  });
});
