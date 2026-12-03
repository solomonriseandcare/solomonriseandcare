// Phase 1 in a real browser (§19 "every page renders", §21.2): every public page has
// the top bar and footer with no serious or critical axe violations, the menus work
// with hover (and its 120 ms / 300 ms delays), click and keyboard on desktop (Donate has
// been a plain menu item since 2026-12-01), and as a focus-trapping panel on phones,
// and the owner's first sign-in goes from the create-admin link through password and
// MFA set-up to the admin shell.
//
// Set-up: the run's shared server and database (demo seed, global-setup.js); no test
// account is used. The file runs in the phone project (Pixel 7), and the desktop blocks
// switch to a 1440 px mouse viewport with test.use. The last block makes a brand-new
// owner account with the real scripts/create-admin.mjs, the way the owner is set up in
// production, and signs it in from the invite link alone.

import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { generateSync } from 'otplib';
// The WCAG 2.2 AA target (§2.8); §22 allows no serious or critical violations.
import { seriousViolations } from './helpers/axe.js';

// §6.3, written out by hand so a page dropped from the router fails here.
const PUBLIC_PAGES = [
  '/',
  '/about',
  '/about/impact',
  '/about/accountability',
  '/our-work/education',
  '/our-work/basic-needs',
  '/our-work/job-creation',
  '/contact',
  '/get-involved',
  '/get-involved/donate',
  '/get-involved/universities',
  '/privacy',
  '/accessibility',
];

/** Fail the test on any script error or console error (CSP violations show up here). */
function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

// Every page: 200, the shared chrome (top bar, h1, footer), no serious axe finding and no
// script or console error. A CSP violation logs a console error, so a stray inline script
// or style fails here too.
test.describe('public pages', () => {
  for (const path of PUBLIC_PAGES) {
    test(`${path} renders with the top bar and footer`, async ({ page }) => {
      const errors = watchErrors(page);
      const res = await page.goto(path);
      expect(res.status()).toBe(200);
      await expect(page.locator('header.site-top')).toBeVisible();
      await expect(page.locator('main#main h1')).toBeVisible();
      await expect(page.locator('footer.site-footer')).toBeVisible();
      expect(await seriousViolations(page)).toEqual([]);
      expect(errors).toEqual([]);
    });
  }

  // The 404 page is CMS text (errors.not_found.*) drawn inside the normal chrome, so a lost
  // visitor still has the menu and footer.
  test('an unknown address gets the editable 404 page inside the chrome', async ({ page }) => {
    const res = await page.goto('/our-work/nope');
    expect(res.status()).toBe(404);
    await expect(page.locator('header.site-top')).toBeVisible();
    await expect(page.locator('[data-cms-key="errors.not_found.title"]')).toBeVisible();
  });
});

// On a phone the menu is a panel behind the Menu button. It must behave like a modal:
// focus stays inside it and Escape gives focus back to the button that opened it.
test.describe('menus on a phone (§6.1)', () => {
  // The first Escape closes the open Get involved sub-menu, the second closes the panel.
  test('Menu opens the panel; Escape closes it and returns focus to Menu', async ({ page }) => {
    await page.goto('/contact');
    const open = page.locator('button[data-nav-open]');
    await expect(page.locator('#site-nav')).toBeHidden();
    await open.tap();
    await expect(page.locator('#site-nav')).toBeVisible();
    await expect(open).toHaveAttribute('aria-expanded', 'true');
    await page.locator('[aria-controls="site-menu-get-involved"]').tap();
    await expect(page.locator('#site-menu-get-involved a[href="/get-involved/universities"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.locator('#site-nav')).toBeHidden();
    await expect(open).toBeFocused();
  });

  test('Tab and Shift+Tab stay inside the open panel', async ({ page }) => {
    await page.goto('/contact');
    await page.locator('button[data-nav-open]').tap();
    await expect(page.locator('#site-nav')).toBeVisible();
    const insidePanel = () => page.evaluate(() => document.getElementById('site-nav').contains(document.activeElement));
    // More presses than the panel has stops, so both ends wrap at least once.
    for (const key of ['Tab', 'Shift+Tab']) {
      for (let i = 0; i < 20; i += 1) {
        await page.keyboard.press(key);
        expect(await insidePanel(), `${key} #${i + 1} left the panel`).toBe(true);
      }
    }
  });
});

// Desktop menus open three ways (hover, click on the chevron, keyboard focus) and each
// way has its own closing rule. These tests pin down each rule so a change to the nav
// script cannot quietly break one of them.
test.describe('menus on a desktop (§6.1)', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });

  test('dropdowns work with the keyboard', async ({ page }) => {
    await page.goto('/about');
    const gi = page.locator('[aria-controls="site-menu-get-involved"]');
    await gi.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#site-menu-get-involved')).toBeVisible();
    await expect(gi).toHaveAttribute('aria-expanded', 'true');
    // Donate is a plain item in the menu (no flyout since 2026-12-01).
    await expect(page.locator('[aria-controls="site-menu-donate"]')).toHaveCount(0);

    // Escape closes the menu and hands focus back to its button.
    await page.keyboard.press('Escape');
    await expect(page.locator('#site-menu-get-involved')).toBeHidden();
    await expect(gi).toBeFocused();
  });

  test('hovering opens a menu and leaving closes it', async ({ page }) => {
    await page.goto('/about');
    await page.locator('[data-nav-item]').first().hover();
    await expect(page.locator('#site-menu-about')).toBeVisible();
    await page.mouse.move(700, 700);
    await expect(page.locator('#site-menu-about')).toBeHidden();
  });

  // The delays stop a menu flashing open as the pointer crosses the bar, and give a shaky
  // hand time to reach the panel. The upper bounds are loose because a busy test machine
  // can only make timers late, never early.
  test('hover opens after about 120 ms and closes about 300 ms after leaving', async ({ page }) => {
    await page.goto('/about');
    // Timed inside the page from the pointer events themselves, so the gap between
    // Playwright and the browser can't make the test flaky.
    await page.evaluate(() => {
      const item = document.getElementById('site-menu-about').closest('[data-nav-item]');
      const log = [];
      window.__navTiming = log;
      item.addEventListener('pointerenter', () => log.push(['enter', performance.now()]));
      item.addEventListener('pointerleave', () => log.push(['leave', performance.now()]));
      new MutationObserver(() => log.push([item.classList.contains('is-open') ? 'open' : 'closed', performance.now()])).observe(item, {
        attributes: true,
        attributeFilter: ['class'],
      });
    });
    const at = async (name) => (await page.evaluate(() => window.__navTiming)).find(([n]) => n === name)?.[1];

    await page.locator('li:has(> #site-menu-about) > .site-nav__row > a').hover();
    await expect.poll(() => at('open')).toBeDefined();
    const openDelay = (await at('open')) - (await at('enter'));
    expect(openDelay).toBeGreaterThanOrEqual(110);
    expect(openDelay).toBeLessThan(300);

    await page.mouse.move(200, 600);
    await expect.poll(() => at('closed')).toBeDefined();
    const closeDelay = (await at('closed')) - (await at('leave'));
    expect(closeDelay).toBeGreaterThanOrEqual(290);
    expect(closeDelay).toBeLessThan(600);
  });

  test('the chevrons open the menus with the mouse', async ({ page }) => {
    await page.goto('/about');
    const gi = page.locator('[aria-controls="site-menu-get-involved"]');
    await gi.click();
    await expect(page.locator('#site-menu-get-involved a[href="/get-involved/universities"]')).toBeVisible();
    await expect(gi).toHaveAttribute('aria-expanded', 'true');

    // A clicked menu stays put when the pointer wanders off (only hover menus close).
    await page.mouse.move(200, 600);
    await page.waitForTimeout(500);
    await expect(page.locator('#site-menu-get-involved')).toBeVisible();

    // A click anywhere else on the page closes it.
    await page.locator('main#main h1').click();
    await expect(page.locator('#site-menu-get-involved')).toBeHidden();
    await expect(gi).toHaveAttribute('aria-expanded', 'false');
  });

  // The first Tab after the logo lands on About, and its menu opens so keyboard users can
  // see and reach the sub-pages.
  test('keyboard focus on a parent link opens its menu', async ({ page }) => {
    await page.goto('/about');
    await page.locator('.site-top__logo').focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('#site-menu-about')).toBeVisible();
    await expect(page.locator('[aria-controls="site-menu-about"]')).toHaveAttribute('aria-expanded', 'true');
  });

  // Mouse and keyboard used together: a menu must not close under a focused link just
  // because the pointer moved away (WCAG 2.4.7, focus must stay visible).
  test('a hover menu holding keyboard focus stays open when the pointer leaves', async ({ page }) => {
    await page.goto('/about');
    await page.locator('li:has(> #site-menu-about) > .site-nav__row > a').hover();
    await expect(page.locator('#site-menu-about')).toBeVisible();
    await page.locator('.site-top__logo').focus();
    const impact = page.locator('#site-menu-about a[href="/about/impact"]');
    for (let i = 0; i < 5; i += 1) {
      await page.keyboard.press('Tab');
      if (await impact.evaluate((el) => el === document.activeElement)) break;
    }
    await expect(impact).toBeFocused();
    await page.mouse.move(200, 600);
    await page.waitForTimeout(500);
    await expect(page.locator('#site-menu-about')).toBeVisible();
    await expect(impact).toBeFocused();
  });
});

// Progressive enhancement: with scripts off the chevron buttons would do nothing, so the
// CSS hides them and the parent links still lead to their pages.
test.describe('menus without JavaScript (§6.1)', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, javaScriptEnabled: false });

  test('the chevron buttons, which need the script, are hidden', async ({ page }) => {
    await page.goto('/about');
    const toggles = page.locator('[data-nav-toggle]');
    expect(await toggles.count()).toBeGreaterThan(0);
    const visibility = await toggles.evaluateAll((els) => els.map((el) => getComputedStyle(el).visibility));
    expect(new Set(visibility)).toEqual(new Set(['hidden']));
  });
});

// The owner's first sign-in from nothing: create-admin.mjs prints an invite link, the
// invite page asks for a name and a password, /mfa shows a QR code and the secret, the
// code is accepted, ten recovery codes are shown once, and the admin shell opens. Then
// every sidebar area and every tab in their headers must open with a 200, so a broken
// admin screen fails here even if no other spec visits it.
test.describe('the owner signs in for the first time (§9.11, §15)', () => {
  test('create-admin link → name and password → MFA set-up → admin home', async ({ page, baseURL }) => {
    const errors = watchErrors(page);
    const email = `owner-${Date.now()}@example.org`;
    const out = execFileSync(process.execPath, ['scripts/create-admin.mjs', '--email', email], {
      env: { ...process.env, DB_NAME: process.env.E2E_DB_NAME, PUBLIC_BASE_URL: baseURL },
    }).toString();
    const link = /(http\S+\/invite\/\S+)/.exec(out)?.[1];
    expect(link, 'create-admin prints an invite link').toBeTruthy();

    await page.goto(link);
    expect(await seriousViolations(page)).toEqual([]);
    await page.locator('input[name="displayName"]').fill('Owner Person');
    await page.locator('input[name="password"]').fill('a quiet lagoon at first light');
    await page.locator('input[name="passwordConfirm"]').fill('a quiet lagoon at first light');
    await page.locator('form button[type="submit"]').click();

    await expect(page).toHaveURL(/\/mfa/);
    await expect(page.locator('img.auth__qr')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
    const secret = (await page.locator('#mfa-secret').textContent()).replace(/\s+/g, '');
    await page.locator('#mfa-code').fill(generateSync({ secret }));
    await page.locator('form button[type="submit"]').click();

    await expect(page.locator('#recovery-codes li')).toHaveCount(10);
    await page.locator('[data-cms-key="auth.recovery_codes.continue"]').click();

    // The admin redesign (brief §2.2): /admin is the Dashboard, beside the sidebar.
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.locator('.admin-sidebar, .admin-bar').first()).toBeVisible();
    await expect(page.locator('main#main h1')).toHaveText('Dashboard');
    expect(await seriousViolations(page)).toEqual([]);

    // The skip link is the first Tab stop and its ring shows on the dark sidebar it
    // appears over (§6.4: lagoon ring on dark backgrounds; an ink ring there is ~1.2:1).
    await page.keyboard.press('Tab');
    const skip = page.locator('a.skip-link');
    await expect(skip).toBeFocused();
    const ring = await skip.evaluate((el) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--lagoon)';
      document.body.append(probe);
      const lagoon = getComputedStyle(probe).color;
      probe.remove();
      const cs = getComputedStyle(el);
      return { top: el.getBoundingClientRect().top, style: cs.outlineStyle, color: cs.outlineColor, lagoon };
    });
    expect(ring.top).toBeGreaterThanOrEqual(0);
    expect(ring.style).toBe('solid');
    expect(ring.color).toBe(ring.lagoon);

    // The eleven sidebar areas (brief §2.1) each open inside the shell, and so does
    // every tab their page headers offer (the map editor is a full-window page).
    const areas = await page.locator('[data-admin-area]').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
    expect(areas.length).toBe(11);
    const menuLinks = new Set();
    for (const href of areas) {
      const res = await page.goto(href);
      expect(res.status(), href).toBe(200);
      await expect(page.locator('main#main h1')).toBeVisible();
      for (const m of await page.locator('[data-admin-tabs] a').evaluateAll((links) => links.map((a) => a.getAttribute('href')))) menuLinks.add(m);
    }
    for (const href of menuLinks) {
      const res = await page.goto(href);
      expect(res.status(), href).toBe(200);
      if (!href.startsWith('/admin/map')) await expect(page.locator('main#main h1')).toBeVisible();
    }
    expect(errors).toEqual([]);
  });
});
