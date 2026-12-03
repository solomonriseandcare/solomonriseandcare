// The admin shell on a laptop (brief §2.1; admin-shell.md §15.3): the sidebar's items
// in the brief's order, the Tab order through it, 44 px targets, the count badge of a
// waiting entry, and axe on the Dashboard, the board and the guide.
//
// Set-up: desktop project at 1280 x 800, the admin and editor test accounts, and one
// read of field_reports to know whether the Projects badge should show.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { seriousViolations } from './helpers/axe.js';
import { query } from './helpers/db.js';

test.use({ viewport: { width: 1280, height: 800 } });

// The eleven areas in the brief's order (§2.1). An editor sees the same list, with the
// areas they may not open shown locked.
const SIDEBAR = ['Dashboard', 'Inquiries', 'Projects', 'Website', 'University board', 'Team', 'Activity history', 'Data', 'Spending & traffic', 'Settings', 'Admin guide'];

// The Tab order is pinned stop by stop so a new link in the sidebar cannot slip into an
// odd place for keyboard users; each sidebar target is at least 44 px tall.
test('the sidebar, its Tab order and targets, and axe on three screens', async ({ page }) => {
  await signIn(page, 'admin');
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.locator('.admin-sidebar')).toBeVisible();
  await expect(page.locator('.admin-bar')).toBeHidden();
  await expect(page.locator('.side-link__label')).toHaveText(SIDEBAR);
  await expect(page.locator('[data-admin-area="dashboard"]')).toHaveAttribute('aria-current', 'page');

  // Tab order: skip link, brand, the eleven items, the links, the person, Sign out
  // (final polish R26: View the website and Open Rise On The Go above the profile).
  await page.keyboard.press('Tab');
  await expect(page.locator('a.skip-link')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('a.side-brand')).toBeFocused();
  // The Close button is hidden on desktops, so the next stop is the first item.
  for (const label of SIDEBAR) {
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus .side-link__label')).toHaveText(label);
  }
  for (const label of ['View the website', 'Open Rise On The Go']) {
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).toHaveText(label);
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

  for (const path of ['/admin/board/problems', '/admin/guide']) {
    await page.goto(path);
    await expect(page.locator('main#main h1')).toBeVisible();
    expect(await seriousViolations(page), path).toEqual([]);
  }
});

// Final polish R23 (Clint and Jaemin: "Website editor should only be able to see the
// website tab and edit the website. All the other tabs should just be blocked out so they
// can't click those").
// Locked areas are plain <span>s, not disabled links: they cannot be clicked or reached
// with Tab, yet still say what they are and why they are unavailable. The server is the
// real guard: typing /admin/inquiries answers 403 with a way back to Website.
test('a Website editor: the other areas are locked and skipped by Tab, the Website works, Inquiries is 403', async ({ page }) => {
  await signIn(page, 'editor');
  await expect(page).toHaveURL(/\/admin\/website$/);
  await expect(page.locator('.side-link__label')).toHaveText(SIDEBAR.map((l) => new RegExp(`^${l}`)));
  const locked = page.locator('.side-link--locked');
  await expect(locked).toHaveCount(8);
  await expect(locked.first()).toContainText('not available with your role');
  expect(await locked.evaluateAll((els) => els.every((el) => el.tagName === 'SPAN' && !el.closest('a') && el.tabIndex < 0))).toBe(true);

  // Tab goes from the brand to the three open areas, then the website link, the person.
  await page.locator('a.side-brand').focus();
  for (const label of ['Website', 'Settings', 'Admin guide']) {
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus .side-link__label')).toHaveText(label);
  }
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toHaveText('View the website');
  await expect(page.locator('a.side-brand')).toHaveAttribute('href', '/admin/website');
  expect(await seriousViolations(page)).toEqual([]);

  // The Website works: its page list answers.
  await expect(page.locator('main#main h1')).toHaveText('Website');
  const res = await page.goto('/admin/inquiries');
  expect(res.status()).toBe(403);
  await expect(page.locator('main#main')).toContainText('Admins and View only accounts can open this page.');
  await expect(page.getByRole('link', { name: 'Go to Website' })).toHaveAttribute('href', '/admin/website');
  expect(await seriousViolations(page)).toEqual([]);
});
