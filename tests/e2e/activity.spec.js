// Activity history (§9.12) in a real browser: an admin filters the list with the plain
// GET form and opens an entry, on a phone ("Pixel 7") and again with JavaScript turned
// off, and neither page is ever wider than the screen. Signing in writes the rows this
// reads ("Signed in", auth.login_success), so the spec changes nothing behind the
// app's back. The filters, permissions and wording are checked in
// tests/api/activity.test.js; this is about the screens themselves.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';

/** The page is no wider than the screen (tables scroll inside their own box). */
async function expectNoSidewaysScroll(page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, 'page wider than the screen').toBeLessThanOrEqual(width);
}

async function filterToSignIns(page) {
  await page.goto('/admin/activity');
  await expect(page.getByRole('heading', { level: 1, name: 'Activity history' })).toBeVisible();
  // The list toolbar (DECISIONS §60): who, what happened and the dates are always shown.
  await page.getByLabel('What happened').selectOption({ label: 'Signed in' });
  await page.getByRole('button', { name: 'Show activity' }).click();
  await expect(page).toHaveURL(/\/admin\/activity\?(.+&)?what=auth\.login_success/);
  await expect(page.locator('[data-activity-summary]')).toContainText('“Signed in”');
  const rows = page.locator('tr[data-activity-id]');
  await expect(rows.first()).toBeVisible();
  for (const text of await rows.locator('td:nth-child(3)').allInnerTexts()) expect(text.trim()).toBe('Signed in');
  return rows;
}

test('an admin filters the activity history and opens an entry, on a phone', async ({ page }) => {
  await signIn(page, 'admin');
  const rows = await filterToSignIns(page);
  await expectNoSidewaysScroll(page);

  await rows.first().locator('th a').click();
  await expect(page).toHaveURL(/\/admin\/activity\/\d+$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Signed in' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Before / After' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Everything recorded for this person' })).toBeVisible();
  await expect(page.locator('main')).not.toContainText('{');
  await expectNoSidewaysScroll(page);

  // Back to the list for this person, from the entry.
  await page.getByRole('link', { name: 'Everything recorded for this person' }).click();
  await expect(page).toHaveURL(/\/admin\/activity\?who=\d+$/);
  await expect(page.locator('tr[data-activity-id]').first()).toBeVisible();
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the filter form still works, and a refused filter explains itself', async ({ page }) => {
    await signIn(page, 'admin');
    await filterToSignIns(page);
    // A refused filter explains itself instead of failing.
    const res = await page.goto('/admin/activity?from=2026-02-30');
    expect(res.status()).toBe(400);
    await expect(page.locator('#filter-from-error')).toHaveText('Choose a day that exists, written year-month-day, for example 2026-12-01.');
    await expectNoSidewaysScroll(page);
  });
});
