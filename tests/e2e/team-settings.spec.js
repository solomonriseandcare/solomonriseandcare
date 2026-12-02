// Team, University board, Activity history and Settings in a real browser (brief §2.6-
// §2.8, §2.11), on a phone ("Pixel 7"): no serious axe findings on each screen with its
// panel open, no page wider than the screen, the panels open from the list with the
// keyboard (focus lands on the panel's heading), Display applies at once, and without
// JavaScript the tabs, panels and Save buttons still work.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { seriousViolations, settle } from './helpers/axe.js';
import { query } from './helpers/db.js';

const HELP_ID = 'f4e10000-0000-4000-8000-000000000001'; // db/seed-demo.sql

async function expectNoSidewaysScroll(page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, 'page wider than the screen').toBeLessThanOrEqual(width);
}

async function check(page, url) {
  const res = await page.goto(url);
  expect(res.status(), url).toBe(200);
  await settle(page);
  expect(await seriousViolations(page), url).toEqual([]);
  await expectNoSidewaysScroll(page);
}

test('every screen of the four areas passes axe and fits a phone', async ({ page }) => {
  await signIn(page, 'admin');
  // These screens are styled by the admin shell's layout and stylesheets (sidebar,
  // admin.css vocabulary, admin-team.css); a tree still on the old top-bar layout loads
  // none of them, so there is nothing meaningful to scan yet.
  await page.goto('/admin/team');
  test.skip((await page.locator('#admin-sidebar').count()) === 0, 'needs the admin shell layout');
  const [app] = await query('select id from applications order by id limit 1');
  const [entry] = await query("select id from audit_log where action <> 'auth.login_success' order by id desc limit 1");
  const [person] = await query("select id from users where status = 'active' order by id limit 1");
  for (const url of [
    `/admin/team?person=${person.id}`,
    `/admin/team/help?message=${HELP_ID}`,
    `/admin/board${app ? `?app=${app.id}` : ''}`,
    '/admin/board/problems',
    `/admin/activity${entry ? `?entry=${entry.id}` : ''}`,
    '/admin/settings',
    '/admin/settings/notifications',
    '/admin/settings/display',
    '/admin/settings/organization',
    '/admin/settings/account/password',
  ]) {
    await check(page, url);
  }
});

test('the invite card shows its errors beside the fields', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin/team');
  await page.locator('#invite-email').fill('not an email');
  await page.getByRole('button', { name: 'Send invite' }).click();
  await expect(page.locator('#invite-email-error')).toHaveText('Enter a full email address, like name@example.org.');
  await expect(page.locator('#invite-email')).toHaveAttribute('aria-invalid', 'true');
  expect(await seriousViolations(page)).toEqual([]);
});

test('a person opens in the panel from the keyboard, and focus lands on it', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin/team');
  const link = page.locator('a[data-panel-link]').first();
  await link.focus();
  await page.keyboard.press('Enter');
  const heading = page.locator('[data-panel] h2#person-title');
  await expect(heading).toBeFocused();
  await expect(page).toHaveURL(/\?person=\d+#person$/);
  await expect(link).toHaveAttribute('aria-current', 'true');
});

test('a jump within the page (the skip link) does not reload a list page; Back redraws the panel', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin/team');
  await page.evaluate(() => {
    window.__stillHere = true;
  });
  await page.evaluate(() => {
    location.hash = '#invite';
  });
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.__stillHere === true), 'a fragment change must not reload').toBe(true);
  await page.locator('a[data-panel-link]').first().click();
  await expect(page).toHaveURL(/\?person=\d+#person$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/admin\/team#invite$/);
  await expect(page.locator('[data-panel]')).toContainText('Choose someone to see their details.');
});

test('Display applies at once and is remembered', async ({ page }) => {
  await signIn(page, 'editor');
  await page.goto('/admin/settings/display');
  await page.locator('label[for="text-size-large"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-text-size', 'large');
  await page.getByRole('switch', { name: 'High contrast' }).check();
  await expect(page.locator('html')).toHaveClass(/\bhc\b/);
  await expect(page.locator('[data-toast-region]').first()).toContainText('Saved');
  await page.reload();
  await expect(page.locator('#text-size-large')).toBeChecked();
  await expect(page.getByRole('switch', { name: 'High contrast' })).toBeChecked();
  // Back to the defaults for the other specs.
  await page.locator('label[for="text-size-normal"]').click();
  await page.getByRole('switch', { name: 'High contrast' }).uncheck();
  await expect(page.locator('html')).toHaveAttribute('data-text-size', 'normal');
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('tabs, panels and Save buttons work', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/team');
    await page.getByRole('link', { name: /Field app help/ }).click();
    await expect(page).toHaveURL(/\/admin\/team\/help$/);
    await page.locator(`a[href*="message=${HELP_ID}"]`).click();
    await expect(page.locator('[data-panel] #message-title')).toBeVisible();
    await page.goto('/admin/settings/notifications');
    await page.getByRole('switch', { name: 'University board applications' }).check();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page).toHaveURL(/\/admin\/settings\/notifications$/);
    await expect(page.getByRole('switch', { name: 'University board applications' })).toBeChecked();
  });
});
