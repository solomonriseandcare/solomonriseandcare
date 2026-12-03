// The admin shell on a phone (brief §2.1 "sidebar becomes a menu button";
// admin-shell.md §15.3): Menu opens the sidebar as a drawer (focus moves in, the page
// behind is inert, Escape and the scrim close it and focus returns to Menu), the page
// reflows with no sideways scroll, axe passes closed and open, and without JavaScript
// the Menu link still shows the sidebar.
//
// Set-up: the phone project (Pixel 7), the run's shared server, and the admin and field
// test accounts signed in through /login and /mfa. Nothing is written to the database.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { seriousViolations } from './helpers/axe.js';

// The drawer is a modal: while it is open the page behind is inert (keyboard and screen
// reader cannot reach it, WCAG 2.4.3), focus starts on Close, and every way of closing
// it (Escape, a tap on the scrim) returns focus to Menu. The scrim is tapped at x 380,
// right of the drawer, so the tap lands on the scrim and not on the sidebar.
test('Menu opens the sidebar as a drawer; Escape and the scrim close it', async ({ page }) => {
  await signIn(page, 'admin');
  await expect(page).toHaveURL(/\/admin$/);
  const menu = page.locator('.admin-bar__menu');
  await expect(menu).toBeVisible();
  await expect(page.locator('#admin-sidebar')).toBeHidden();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
  expect(await seriousViolations(page)).toEqual([]);

  await menu.tap();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#admin-sidebar [data-admin-area="projects"]')).toBeVisible();
  await expect(page.locator('[data-sidebar-close]')).toBeFocused();
  expect(await page.locator('main#main').evaluate((el) => el.inert)).toBe(true);
  // Shift+Tab from Close must not reach the skip link behind the drawer either.
  expect(await page.locator('a.skip-link').evaluate((el) => el.inert)).toBe(true);
  expect(await seriousViolations(page)).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(page.locator('#admin-sidebar')).toBeHidden();
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(menu).toBeFocused();

  await menu.tap();
  await expect(page.locator('#admin-sidebar')).toBeVisible();
  await page.locator('[data-sidebar-scrim]').click({ position: { x: 380, y: 400 } });
  await expect(page.locator('#admin-sidebar')).toBeHidden();

  // Navigating from the drawer.
  await menu.tap();
  await page.locator('#admin-sidebar [data-admin-area="guide"]').tap();
  await expect(page).toHaveURL(/\/admin\/guide$/);
  await expect(page.locator('main#main h1')).toHaveText('Admin guide');
});

// A field worker who types /admin gets a 403 page, but not a dead end: it links to the
// field app and offers Sign out (§4: field staff see only the field app).
test('a field-only account that opens the admin sees its way out: the field app link and Sign out', async ({ page }) => {
  // No area to open, so no Menu bar: the sidebar must not be a drawer here.
  await signIn(page, 'field');
  const res = await page.goto('/admin');
  expect(res.status()).toBe(403);
  await expect(page.locator('.admin-bar')).toHaveCount(0);
  await expect(page.locator('.side-note a[href="/field/"]')).toBeVisible();
  await expect(page.locator('.side-me__button')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'no sideways scroll').toBeLessThanOrEqual(0);
  expect(await seriousViolations(page)).toEqual([]);
});

// With scripts off, Menu is a link to #admin-sidebar and the CSS :target rule shows the
// sidebar; Close is a link to #main. The account is signed in in a JavaScript context
// and its cookies are copied over, since only the admin pages are under test here.
test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  test('the Menu link shows the sidebar, Close goes back to the page', async ({ page, context }) => {
    // Sign in with JavaScript (the sign-in pages work without it too, but the helper
    // waits for scripts), then look at the admin without it.
    const withJs = await context.browser().newContext({ ...test.info().project.use, javaScriptEnabled: true, baseURL: test.info().project.use.baseURL });
    const p = await withJs.newPage();
    await signIn(p, 'admin');
    await context.addCookies(await withJs.cookies());
    await withJs.close();
    await page.goto('/admin');
    await expect(page.locator('#admin-sidebar')).toBeHidden();
    await page.locator('.admin-bar__menu').click();
    await expect(page).toHaveURL(/#admin-sidebar$/);
    await expect(page.locator('#admin-sidebar [data-admin-area="dashboard"]')).toBeVisible();
    await page.locator('[data-sidebar-close]').click();
    await expect(page).toHaveURL(/#main$/);
    await expect(page.locator('#admin-sidebar')).toBeHidden();
  });
});
