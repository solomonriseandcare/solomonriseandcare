// Activity history (brief §2.8, §9.12) in a real browser: an admin sees the chips
// (Everything first), finds sign-ins under More filters, and opens an entry in the panel
// beside the list (JavaScript) or through its address (without), on a phone ("Pixel 7")
// and again with JavaScript turned off, and no page is ever wider than the screen.
// Signing in writes the rows this reads ("Signed in", auth.login_success), so the spec
// changes nothing behind the app's back. Filters, permissions, wording and Undo are
// checked in tests/api/activity*.test.js; this is about the screens themselves.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';

/** The page is no wider than the screen (tables scroll inside their own box). */
async function expectNoSidewaysScroll(page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, 'page wider than the screen').toBeLessThanOrEqual(width);
}

// The shared first half of both tests: the chips with Everything selected, then More
// filters → "Signed in" → Show activity, and every listed row must be a sign-in. The
// test account's own sign-ins guarantee there is at least one row.
async function filterToSignIns(page) {
  await page.goto('/admin/activity');
  await expect(page.getByRole('heading', { level: 1, name: 'Activity history' })).toBeVisible();
  const chips = page.getByRole('navigation', { name: 'Show' });
  await expect(chips.getByRole('link', { name: 'Everything' })).toHaveAttribute('aria-current', 'true');
  for (const name of ['Website', 'Projects', 'Inquiries', 'Team']) await expect(chips.getByRole('link', { name })).toBeVisible();
  // Sign-ins are left out of Everything; More filters finds them.
  await page.locator('details.act-more > summary').click();
  await page.locator('#filter-what').selectOption({ label: 'Signed in' });
  await page.getByRole('button', { name: 'Show activity' }).click();
  await expect(page).toHaveURL(/\/admin\/activity\?(.+&)?what=auth\.login_success/);
  await expect(page.locator('[data-activity-summary]')).toContainText('“Signed in”');
  const rows = page.locator('li[data-activity-id]');
  await expect(rows.first()).toBeVisible();
  for (const text of await rows.locator('.activity-list__title').allInnerTexts()) expect(text.trim()).toMatch(/^Signed in/);
  return rows;
}

// The panel shows a sign-in in words (never raw JSON, hence the '{"' check), offers no
// Undo (a sign-in cannot be undone) and links to everything recorded for the same person.
test('an admin finds sign-ins and opens one in the panel, on a phone', async ({ page }) => {
  await signIn(page, 'admin');
  const rows = await filterToSignIns(page);
  await expectNoSidewaysScroll(page);

  await rows.first().locator('a[data-panel-link]').click();
  const panel = page.locator('[data-panel]');
  await expect(panel.getByRole('heading', { level: 2, name: 'Signed in' })).toBeFocused();
  await expect(page).toHaveURL(/[?&]entry=\d+#entry$/);
  await expect(panel.getByRole('button', { name: 'Undo this change' })).toHaveCount(0);
  await expect(panel.getByRole('link', { name: 'Everything recorded for this person' })).toBeVisible();
  await expect(page.locator('main')).not.toContainText('{"');
  await expectNoSidewaysScroll(page);

  // Its own page, and back to the list for this person.
  await panel.getByRole('link', { name: 'Open this entry on its own page' }).click();
  await expect(page).toHaveURL(/\/admin\/activity\/\d+$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Before / After' })).toBeVisible();
  await page.getByRole('link', { name: 'Everything recorded for this person' }).click();
  await expect(page).toHaveURL(/\/admin\/activity\?who=\d+$/);
});

// With scripts off the panel is drawn by the server from ?entry=, and an impossible date
// in the filter (30 February) is refused with a 400 and a message under its box instead
// of a server error.
test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('the filter form and the panel still work, and a refused filter explains itself', async ({ page }) => {
    await signIn(page, 'admin');
    const rows = await filterToSignIns(page);
    await rows.first().locator('a[data-panel-link]').click();
    await expect(page).toHaveURL(/[?&]entry=\d+#entry$/);
    await expect(page.locator('[data-panel]').getByRole('heading', { level: 2, name: 'Signed in' })).toBeVisible();
    const res = await page.goto('/admin/activity?from=2026-02-30');
    expect(res.status()).toBe(400);
    await expect(page.locator('#filter-from-error')).toHaveText('Choose a day that exists, written year-month-day, for example 2026-12-01.');
    await expectNoSidewaysScroll(page);
  });
});
