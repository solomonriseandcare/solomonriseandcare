// The detail dialog (public/js/admin/detail-dialog.js) on Team → Field app help, in a
// real browser on a phone ("Pixel 7"), for two bugs found by the overnight sweep:
//   1. a row clicked after the staff session has ended: fetch followed the guard's 303
//      to /login and the sign-in page (with the public site's stylesheets) went into the
//      admin page's dialog. The whole page must go to sign-in instead, with `next`
//      pointing back at the message on its list.
//   2. two rows clicked before the first one's panel has arrived (a slow connection):
//      every answer opened and pushed history in arrival order, so the dialog could show
//      the older row and closing it once opened it again. Only the last click counts.
// Both use the two example messages in db/seed-demo.sql.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';

const A = 'f4e10000-0000-4000-8000-000000000001'; // "I forgot my password", new
const B = 'f4e10000-0000-4000-8000-000000000002'; // "my photos have been waiting", answered
const rowLink = (page, id) => page.locator(`li[data-help-id="${id}"] a.team-help-row__link`);

test('a row clicked after the session has ended sends the whole page to sign-in, not the sign-in page into the dialog', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin/team/help');
  await expect(rowLink(page, A)).toBeVisible();
  // The session ends (idle limit, or Sign out in another tab): the browser no longer
  // sends a session cookie.
  await page.context().clearCookies();
  await rowLink(page, A).click();
  await expect(page).toHaveURL(/\/login\?next=/);
  // Signing in comes back to the message open on its list, not to the bare panel.
  expect(new URL(page.url()).searchParams.get('next')).toBe(`/admin/team/help?message=${A}`);
  await expect(page.locator('dialog#help-dialog')).toHaveCount(0);
});

test('two rows clicked before the first opens: the last one clicked shows, with one history entry, and one Escape closes it', async ({ page }) => {
  await signIn(page, 'admin');
  // A slow connection, and A's answer slower than B's: B arrives first, A after it.
  await page.route(/\/admin\/team\/help\/[^/]+\/panel$/, async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, route.request().url().includes(A) ? 800 : 100));
    await route.fulfill({ response });
  });
  await page.goto('/admin/team/help');
  const entries = await page.evaluate(() => history.length);
  const slowArrived = page.waitForResponse((res) => res.url().endsWith(`/${A}/panel`));
  await rowLink(page, A).click();
  await rowLink(page, B).click();
  const dialog = page.locator('dialog#help-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  await slowArrived;
  await page.waitForTimeout(300); // time for A's late answer to be read and (not) used

  await expect(dialog).toContainText('my photos have been waiting');
  await expect(dialog).not.toContainText('I forgot my password');
  await expect(page).toHaveURL(new RegExp(`\\?message=${B}$`));
  await expect(rowLink(page, B)).toHaveAttribute('aria-current', 'true');
  await expect(rowLink(page, A)).not.toHaveAttribute('aria-current', 'true');
  expect(await page.evaluate(() => history.length)).toBe(entries + 1);

  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveAttribute('open', '');
  await expect(page).toHaveURL(/\/admin\/team\/help$/);
  await page.waitForTimeout(1200); // longer than either panel's delay: nothing reopens
  await expect(dialog).not.toHaveAttribute('open', '');
  await expect(page).toHaveURL(/\/admin\/team\/help$/);
});
