// Admin → Map & featured projects: the editor's own status line keeps an error until it
// is closed, as the other admin screens do (DECISIONS §63, WCAG 2.2.1). A routine
// message ("Showing version 1 in the card preview.") clears itself after 15 s and never
// removes an error; an error goes in the alert region, is still there after 15 s, and
// closing it with the keyboard puts focus on the panel's heading, not the top of the
// document (2.4.3). Both regions stay in the accessibility tree when empty, taking no
// room.
//
// The failure is made by answering the editor's reorder request with a 500 once, so
// nothing in the database changes and the tour order other specs see stays as seeded.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { axeFindings, lines } from './helpers/axe.js';

const CONNECTION = "That didn't save. Check your connection and try again.";

test('the map editor keeps an error until it is closed, and closing it keeps focus in the panel', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, 'admin');
  await page.goto('/admin/map');
  const move = page.locator('#alist [data-move]:not(:disabled)').first();
  await expect(move).toBeVisible();

  const errors = page.locator('#toast-err');
  await expect(errors).toHaveAttribute('role', 'alert');
  await expect(page.locator('#toast')).toHaveAttribute('role', 'status');
  for (const region of [errors, page.locator('#toast')]) {
    expect(await region.evaluate((el) => getComputedStyle(el).display), 'an empty region stays in the tree').not.toBe('none');
    expect((await region.boundingBox())?.height ?? 0, 'and takes no room').toBeLessThanOrEqual(1);
  }

  let failed = false;
  await page.route('**/api/admin/map-pins/**', (route) => {
    if (!failed && route.request().method() === 'POST') {
      failed = true;
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'server_error', message: 'Something went wrong.' }) });
    }
    return route.continue();
  });
  await move.click();
  const error = errors.locator('.aerr');
  await expect(error).toHaveCount(1);
  await expect(error.locator('p')).toHaveText(CONNECTION);
  const close = error.getByRole('button', { name: 'Close this message' });
  const box = await close.boundingBox();
  expect(box.width, 'the ✕ is a 44 px target').toBeGreaterThanOrEqual(44);
  expect(box.height, 'the ✕ is a 44 px target').toBeGreaterThanOrEqual(44);
  expect(lines(await axeFindings(page)), 'no axe finding with the error showing').toEqual([]);

  // A routine message on the same line leaves the error where it is.
  await page.locator('#alist [data-edit]').first().click();
  await page.locator('#f-versions summary').click();
  await page.locator('[data-vprev]').first().click();
  await expect(page.locator('#toast')).toHaveText(/^Showing version \d+ in the card preview\.$/);
  await expect(error).toHaveCount(1);

  // 15 s clears the routine message, never the error.
  await page.waitForTimeout(16_000);
  await expect(page.locator('#toast')).not.toHaveClass(/\bshow\b/);
  await expect(error).toHaveCount(1);

  await close.focus();
  await page.keyboard.press('Enter');
  await expect(errors.locator('.aerr')).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.id), 'focus moves to the panel heading').toBe('admin-h');
});
