// The admin shell on a laptop (brief §2.1; admin-shell.md §15.3): the sidebar's items
// in the brief's order, the Tab order through it, 44 px targets, the count badge of a
// waiting entry, and axe on the Dashboard, the board and the guide.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { seriousViolations } from './helpers/axe.js';
import { query } from './helpers/db.js';

test.use({ viewport: { width: 1280, height: 800 } });

const SIDEBAR = ['Dashboard', 'Inquiries', 'Projects', 'Website', 'University board', 'Team', 'Activity history', 'Data', 'Spending & traffic', 'Settings', 'Admin guide'];

test('the sidebar, its Tab order and targets, and axe on three screens', async ({ page }) => {
  await signIn(page, 'admin');
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.locator('.admin-sidebar')).toBeVisible();
  await expect(page.locator('.admin-bar')).toBeHidden();
  await expect(page.locator('.side-link__label')).toHaveText(SIDEBAR);
  await expect(page.locator('[data-admin-area="dashboard"]')).toHaveAttribute('aria-current', 'page');

  // Tab order: skip link, brand, the eleven items, the person, Sign out, the links.
  await page.keyboard.press('Tab');
  await expect(page.locator('a.skip-link')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('a.side-brand')).toBeFocused();
  // The Close button is hidden on desktops, so the next stop is the first item.
  for (const label of SIDEBAR) {
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus .side-link__label')).toHaveText(label);
  }
  await page.keyboard.press('Tab');
  await expect(page.locator('a.side-me__who')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('button.side-me__button')).toBeFocused();

  // 44 px targets in the shell and the page header.
  for (const sel of ['.side-link', '.page-header__help', '.side-me__button', '.side-me__link', '.card__more a']) {
    for (const box of await page.locator(sel).evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ w: r.width, h: r.height })))) {
      expect(box.h, `${sel} height`).toBeGreaterThanOrEqual(44);
    }
  }
  expect(await seriousViolations(page)).toEqual([]);

  // A waiting entry shows on the Projects badge (with words for screen readers).
  const [{ n }] = await query("select count(*)::int as n from field_reports where status = 'pending_review' and entry_type <> 'story'");
  if (n > 0) await expect(page.locator('[data-admin-area="projects"] .side-badge')).toBeVisible();

  for (const path of ['/admin/board', '/admin/guide']) {
    await page.goto(path);
    await expect(page.locator('main#main h1')).toBeVisible();
    expect(await seriousViolations(page), path).toEqual([]);
  }
});
