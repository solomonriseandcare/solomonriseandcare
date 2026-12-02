// Data and Spending & traffic on a desktop (brief 2.9, 2.10): the period chips and the
// "Show the numbers" tables work from the keyboard, a spreadsheet downloads through its
// confirmation page with the keyboard alone, an editor sees no downloads, and both
// screens pass axe. The cost card shows "Not connected yet" here: the e2e server never
// calls AWS (COST_EXPLORER is off outside production).

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { seriousViolations } from './helpers/axe.js';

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

  test('an editor sees the insights but no downloads, Tables or Spending & traffic', async ({ page }) => {
    await signIn(page, 'editor', { next: '/admin/data' });
    await page.goto('/admin/data');
    await expect(page.locator('main h1')).toHaveText('Data');
    await expect(page.locator('main a[href^="/admin/data/download/"]')).toHaveCount(0);
    await expect(page.locator('main a[href="/admin/data/tables"]')).toHaveCount(0);
    await expect(page.locator('main')).toContainText('Spreadsheet downloads are for admins.');
    expect((await page.request.get('/admin/spending', { maxRedirects: 0 })).status()).toBe(403);
  });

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
