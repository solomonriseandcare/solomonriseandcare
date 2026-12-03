// The public top bar's menus (§6.1, §21.2 "the dropdown menus work with hover, click
// and keyboard"), checked against the spec's own words. Donate has had no flyout since
// the team's request of 2026-12-01: it is a plain item in Get involved's menu.
//   - parent labels are real links; a separate chevron button with aria-expanded and
//     aria-controls opens each menu for keyboard and touch users;
//   - on pointer devices hover opens after 120 ms and closes 300 ms after the pointer
//     leaves, and a menu stays open while it is hovered (WCAG 1.4.13: dismissible,
//     hoverable, persistent);
//   - Escape closes a menu and returns focus to its trigger;
//   - at 760 px and below, "Menu" opens a full-height panel with the same structure as
//     expandable groups, and focus is trapped while it is open (Pixel 7).
// Timings are measured inside the page from the pointer events and class changes
// themselves, so the gap between the test runner and the browser can't skew them.
//
// Set-up: no account and no database access; every test starts on /contact (a page
// with no menu of its own open). The file runs in the phone project; the desktop block
// switches to a 1440 px mouse-and-keyboard viewport with test.use. foundation.spec.js
// has a shorter smoke test of the same menus; this file is the full specification.

import { test, expect } from '@playwright/test';

// §6.1: structure and addresses are fixed in code; only labels are editable.
const MENUS = {
  // No Reports and documents item: the documents are a section of Accountability, and
  // /about/reports answers 301 there (Julian, 2026-12-03; DECISIONS §152).
  about: { id: 'site-menu-about', href: '/about', children: ['/about', '/about/impact', '/about/accountability', '/contact'] },
  getInvolved: {
    id: 'site-menu-get-involved',
    href: '/get-involved',
    children: ['/get-involved', '/get-involved/universities'],
  },
};

// Locators for one menu: its list, its chevron button, and its parent label link.
const menu = (page, m) => page.locator(`#${m.id}`);
const toggle = (page, m) => page.locator(`button[aria-controls="${m.id}"]`);
const parentLink = (page, m) => page.locator(`li:has(> #${m.id}) > .site-nav__row > a`);
/** The menu's own links. */
const ownLinks = (page, m) => page.locator(`#${m.id} > li > a, #${m.id} > li > .site-nav__row > a`);

/** Record pointer events and open/close changes on a menu's item, timed in the page. */
// Returns a reader: at('open') gives the times the item gained is-open, and so on.
async function watchTiming(page, m) {
  await page.evaluate((id) => {
    const item = document.getElementById(id).closest('[data-nav-item]');
    const log = [];
    (window.__navLog ??= {})[id] = log;
    item.addEventListener('pointerenter', () => log.push(['enter', performance.now()]));
    item.addEventListener('pointerleave', () => log.push(['leave', performance.now()]));
    new MutationObserver(() => log.push([item.classList.contains('is-open') ? 'open' : 'closed', performance.now()])).observe(item, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }, m.id);
  return async (name) => (await page.evaluate((id) => window.__navLog[id], m.id)).filter(([n]) => n === name).map(([, t]) => t);
}

test.describe('desktop menus (§6.1)', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });

  test.beforeEach(async ({ page }) => {
    await page.goto('/contact');
    // nav.js marks the page once it has taken over from the no-JavaScript fallbacks.
    await expect(page.locator('html.js')).toHaveCount(1);
  });

  // The menu's structure is fixed in code (only labels are CMS words), so the exact list
  // of addresses is asserted here; a page added to or dropped from a menu fails this test.
  test('parent labels are real links and every item points where §6.1 says', async ({ page }) => {
    for (const m of Object.values(MENUS)) {
      await expect(parentLink(page, m)).toHaveAttribute('href', m.href);
      await expect(toggle(page, m)).toHaveAttribute('aria-expanded', 'false');
      expect(await ownLinks(page, m).evaluateAll((as) => as.map((a) => a.getAttribute('href')))).toEqual(m.children);
    }
    // Donate has no menu of its own.
    await expect(page.locator('#site-menu-donate')).toHaveCount(0);
    // No Home item in the menu: the logo is the way home.
    await expect(page.locator('.site-nav__list--start')).toHaveCount(0);
    await expect(page.locator('.site-top__logo')).toHaveAttribute('href', '/');
    // Staff sign in left the top bar for the footer's last link (final polish R37),
    // with at least the footer links' 32 px target (2.5.8 asks 24).
    await expect(page.locator('header.site-top a[href="/login"]')).toHaveCount(0);
    const signIn = page.locator('footer .site-footer__links > li:last-child > a');
    await expect(signIn).toHaveAttribute('href', '/login');
    await expect(signIn).toHaveText('Staff sign in');
    const box = await signIn.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(32);
    // No Reports tab in the footer either (DECISIONS §152); Accountability is there.
    expect(await page.locator('footer .site-footer__links a').evaluateAll((as) => as.map((a) => a.getAttribute('href')))).toEqual([
      '/about',
      '/about/impact',
      '/about/accountability',
      '/privacy',
      '/accessibility',
      '/login',
    ]);
    await expect(page.locator('a[href^="/about/reports"]')).toHaveCount(0);
    // Clicking a parent label navigates; it doesn't just open the menu.
    await parentLink(page, MENUS.about).click();
    await expect(page).toHaveURL(/\/about$/);
  });

  for (const key of ['about', 'getInvolved']) {
    test(`${key === 'about' ? 'About' : 'Get involved'}: hover opens after 120 ms, stays while hovered, closes 300 ms after leaving`, async ({ page }) => {
      const m = MENUS[key];
      const at = await watchTiming(page, m);
      await parentLink(page, m).hover();
      await expect.poll(async () => (await at('open')).length).toBe(1);
      const [enter] = await at('enter');
      const [opened] = await at('open');
      expect(opened - enter, 'opens no sooner than 120 ms').toBeGreaterThanOrEqual(110);
      expect(opened - enter, 'and not much later').toBeLessThan(400);
      await expect(menu(page, m)).toBeVisible();

      // Hoverable (1.4.13): moving onto the menu itself keeps it open past the delay.
      await ownLinks(page, m).last().hover();
      await page.waitForTimeout(600);
      await expect(menu(page, m)).toBeVisible();
      expect(await at('closed')).toEqual([]);

      await page.mouse.move(700, 800);
      await expect.poll(async () => (await at('closed')).length).toBe(1);
      const leaves = await at('leave');
      const [closed] = await at('closed');
      const delay = closed - leaves[leaves.length - 1];
      expect(delay, 'closes no sooner than 300 ms after the pointer leaves').toBeGreaterThanOrEqual(290);
      expect(delay).toBeLessThan(700);
      await expect(menu(page, m)).toBeHidden();
    });
  }

  // The opening delay exists so a pointer crossing the bar on its way down the page does
  // not flash menus open over the content.
  test('a quick pass over a parent never opens its menu (the 120 ms delay)', async ({ page }) => {
    const at = await watchTiming(page, MENUS.about);
    const box = await parentLink(page, MENUS.about).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.move(700, 800);
    await page.waitForTimeout(400);
    expect(await at('open')).toEqual([]);
    await expect(menu(page, MENUS.about)).toBeHidden();
  });

  // WCAG 1.4.13 "dismissible": content that appears on hover must close with Escape
  // without the pointer moving, and without stealing focus from where the user was.
  test('Escape dismisses a hover menu without moving focus (1.4.13)', async ({ page }) => {
    await page.locator('main h1').click();
    await parentLink(page, MENUS.about).hover();
    await expect(menu(page, MENUS.about)).toBeVisible();
    const before = await page.evaluate(() => document.activeElement?.tagName);
    await page.keyboard.press('Escape');
    await expect(menu(page, MENUS.about)).toBeHidden();
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(before);
  });

  test('clicking a chevron opens and closes its menu; another chevron, or a click elsewhere, closes it', async ({ page }) => {
    const about = toggle(page, MENUS.about);
    const gi = toggle(page, MENUS.getInvolved);
    await expect(about).toHaveAttribute('aria-controls', MENUS.about.id);

    await about.click();
    await expect(menu(page, MENUS.about)).toBeVisible();
    await expect(about).toHaveAttribute('aria-expanded', 'true');
    // A clicked menu is not a hover menu: the pointer wandering off leaves it open.
    await page.mouse.move(700, 800);
    await page.waitForTimeout(500);
    await expect(menu(page, MENUS.about)).toBeVisible();

    await gi.click();
    await expect(menu(page, MENUS.getInvolved)).toBeVisible();
    await expect(menu(page, MENUS.about)).toBeHidden();
    await expect(about).toHaveAttribute('aria-expanded', 'false');

    await gi.click();
    await expect(menu(page, MENUS.getInvolved)).toBeHidden();
    await expect(gi).toHaveAttribute('aria-expanded', 'false');

    await about.click();
    await expect(menu(page, MENUS.about)).toBeVisible();
    await page.locator('main h1').click();
    await expect(menu(page, MENUS.about)).toBeHidden();
  });

  // The full keyboard path in one test, because each step starts where the last left focus.
  test('keyboard: Tab onto a parent opens its menu, Tab walks into it, Enter and Space work the chevrons, Escape returns focus', async ({ page }) => {
    // From the logo, Tab reaches About's label, which opens About ("on hover or focus").
    await page.locator('.site-top__logo').focus();
    await page.keyboard.press('Tab');
    await expect(parentLink(page, MENUS.about)).toBeFocused();
    await expect(menu(page, MENUS.about)).toBeVisible();
    await expect(toggle(page, MENUS.about)).toHaveAttribute('aria-expanded', 'true');

    // Then its chevron, then the menu's links in order.
    await page.keyboard.press('Tab');
    await expect(toggle(page, MENUS.about)).toBeFocused();
    for (const href of MENUS.about.children) {
      await page.keyboard.press('Tab');
      await expect(page.locator(`#${MENUS.about.id} a[href="${href}"]`)).toBeFocused();
    }
    // Escape from inside the menu closes it and puts focus on its trigger.
    await page.keyboard.press('Escape');
    await expect(menu(page, MENUS.about)).toBeHidden();
    await expect(toggle(page, MENUS.about)).toBeFocused();

    // Enter and Space on the chevron each toggle it.
    await page.keyboard.press('Enter');
    await expect(menu(page, MENUS.about)).toBeVisible();
    await page.keyboard.press('Space');
    await expect(menu(page, MENUS.about)).toBeHidden();
    await expect(toggle(page, MENUS.about)).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Space');
    await expect(menu(page, MENUS.about)).toBeVisible();

    // Tab past the menu's last link closes it (focus has left).
    for (let i = 0; i <= MENUS.about.children.length; i += 1) await page.keyboard.press('Tab');
    await expect(parentLink(page, MENUS.getInvolved)).toBeFocused();
    await expect(menu(page, MENUS.about)).toBeHidden();
    await expect(menu(page, MENUS.getInvolved)).toBeVisible();
  });
});

// At 760 px and below the bar collapses to the logo and Menu. The panel is a modal: it
// covers the page, traps focus, makes the page inert and gives focus back to Menu.
test.describe('the phone Menu panel (§6.1, Pixel 7)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/contact');
    await expect(page.locator('html.js')).toHaveCount(1);
  });

  test('the bar shows the logo and Menu; Menu opens a full-height panel of expandable groups', async ({ page }) => {
    const open = page.locator('button[data-nav-open]');
    const nav = page.locator('#site-nav');
    await expect(page.locator('a.site-top__logo')).toBeVisible();
    await expect(open).toBeVisible();
    await expect(open).toHaveAttribute('aria-controls', 'site-nav');
    await expect(nav).toBeHidden();

    await open.tap();
    await expect(nav).toBeVisible();
    await expect(open).toHaveAttribute('aria-expanded', 'true');
    const viewport = page.viewportSize();
    const box = await nav.boundingBox();
    expect(box.y).toBeLessThanOrEqual(1);
    expect(box.height, 'full height').toBeGreaterThanOrEqual(viewport.height - 1);

    // Same structure as the desktop menus: parent link plus a toggle per group,
    // collapsed until its toggle is used.
    for (const m of [MENUS.about, MENUS.getInvolved]) {
      await expect(parentLink(page, m)).toBeVisible();
      await expect(parentLink(page, m)).toHaveAttribute('href', m.href);
      await expect(menu(page, m)).toBeHidden();
    }
    await toggle(page, MENUS.about).tap();
    await expect(menu(page, MENUS.about)).toBeVisible();
    await expect(toggle(page, MENUS.about)).toHaveAttribute('aria-expanded', 'true');
    await toggle(page, MENUS.getInvolved).tap();
    for (const href of MENUS.getInvolved.children) await expect(page.locator(`#${MENUS.getInvolved.id} a[href="${href}"]`)).toBeVisible();

    // Following a link inside the panel goes there.
    await page.locator(`#${MENUS.getInvolved.id} a[href="/get-involved/universities"]`).tap();
    await expect(page).toHaveURL(/\/get-involved\/universities$/);
    await expect(page.locator('#site-nav')).toBeHidden();
  });

  test('focus is trapped in the open panel, the page behind is inert, and Escape returns focus to Menu', async ({ page }) => {
    const open = page.locator('button[data-nav-open]');
    await open.tap();
    await expect(page.locator('#site-nav')).toBeVisible();
    const focusedInPanel = () => page.evaluate(() => document.getElementById('site-nav').contains(document.activeElement));
    expect(await focusedInPanel(), 'focus moves into the panel').toBe(true);
    // Expanded groups add stops; the trap must still hold.
    await toggle(page, MENUS.getInvolved).tap();
    for (const key of ['Tab', 'Shift+Tab']) {
      for (let i = 0; i < 25; i += 1) {
        await page.keyboard.press(key);
        expect(await focusedInPanel(), `${key} #${i + 1} stayed in the panel`).toBe(true);
      }
    }
    expect(await page.locator('main#main').evaluate((el) => el.closest('[inert]') !== null), 'the page behind is inert').toBe(true);

    // Escape inside an open group closes the group first, then the panel.
    await page.locator(`#${MENUS.getInvolved.id} a[href="/get-involved/universities"]`).focus();
    await page.keyboard.press('Escape');
    await expect(menu(page, MENUS.getInvolved)).toBeHidden();
    await expect(toggle(page, MENUS.getInvolved)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#site-nav')).toBeHidden();
    await expect(open).toBeFocused();
    await expect(open).toHaveAttribute('aria-expanded', 'false');
    expect(await page.locator('main#main').evaluate((el) => el.closest('[inert]') === null), 'the page is usable again').toBe(true);
  });

  test('the close button closes the panel and returns focus to Menu', async ({ page }) => {
    const open = page.locator('button[data-nav-open]');
    await open.tap();
    await page.locator('button[data-nav-close]').tap();
    await expect(page.locator('#site-nav')).toBeHidden();
    await expect(open).toBeFocused();
  });
});
