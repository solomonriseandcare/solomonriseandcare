// Overnight sweep, area "data": after a refused save on a Data → Tables form, focus is on
// the error summary (public/js/admin/data.js), so a keyboard or screen reader user starts
// at the reason instead of at the top of the page.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';

test('a refused Data form save moves focus to the error summary', async ({ page }) => {
  await signIn(page, 'admin', { next: '/admin/data/provinces/new' });
  await page.goto('/admin/data/provinces/new');
  await expect(page.locator('#form-errors')).toHaveCount(0);
  // Name is required: an empty one is refused with the form shown again (422).
  await page.getByRole('button', { name: 'Add province' }).click();
  await expect(page.locator('#form-errors')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('form-errors');
});
