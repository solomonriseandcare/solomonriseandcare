// Phase 1 in a real browser (§19 "every page renders", §21.2): every public page has
// the top bar and footer with no serious or critical axe violations, the menus work
// with hover (and its 120 ms / 300 ms delays), click and keyboard on desktop, including
// the Donate flyout, and as a focus-trapping panel on phones, and the owner's first
// sign-in goes from the create-admin link through password and MFA set-up to the admin
// shell.

import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { execFileSync } from 'node:child_process';
import { generateSync } from 'otplib';

// §6.3, written out by hand so a page dropped from the router fails here.
const PUBLIC_PAGES = [
  '/',
  '/about',
  '/about/impact',
  '/about/accountability',
  '/our-work/education',
  '/our-work/basic-needs',
  '/our-work/job-creation',
  '/our-businesses',
  '/contact',
  '/get-involved',
  '/get-involved/donate',
  '/get-involved/donate/individuals',
  '/get-involved/donate/businesses',
  '/get-involved/donate/nonprofits',
  '/get-involved/universities',
  '/get-involved/nonprofits',
  '/get-involved/project-board',
  '/privacy',
  '/accessibility',
];

// The WCAG 2.2 AA target (§2.8); §22 allows no serious or critical violations.
async function seriousViolations(page) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  return result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

/** Fail the test on any script error or console error (CSP violations show up here). */
function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return errors;
}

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

  test('an unknown address gets the editable 404 page inside the chrome', async ({ page }) => {
    const res = await page.goto('/our-work/nope');
    expect(res.status()).toBe(404);
    await expect(page.locator('header.site-top')).toBeVisible();
    await expect(page.locator('[data-cms-key="errors.not_found.title"]')).toBeVisible();
  });
});

test.describe('menus on a phone (§6.1)', () => {
  test('Menu opens the panel; Escape closes it and returns focus to Menu', async ({ page }) => {
    await page.goto('/contact');
    const open = page.locator('button[data-nav-open]');
    await expect(page.locator('#site-nav')).toBeHidden();
    await open.tap();
    await expect(page.locator('#site-nav')).toBeVisible();
    await expect(open).toHaveAttribute('aria-expanded', 'true');
    await page.locator('[aria-controls="site-menu-get-involved"]').tap();
    await page.locator('[aria-controls="site-menu-donate"]').tap();
    await expect(page.locator('#site-menu-donate a[href="/get-involved/donate/nonprofits"]')).toBeVisible();
    await page.keyboard.press('Escape');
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

test.describe('menus on a desktop (§6.1)', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });

  test('dropdowns and the Donate flyout work with the keyboard', async ({ page }) => {
    await page.goto('/about');
    const gi = page.locator('[aria-controls="site-menu-get-involved"]');
    await gi.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#site-menu-get-involved')).toBeVisible();
    await expect(gi).toHaveAttribute('aria-expanded', 'true');

    const donate = page.locator('[aria-controls="site-menu-donate"]');
    await donate.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#site-menu-donate')).toBeVisible();

    // Escape closes the innermost menu first and hands focus back to its button.
    await page.keyboard.press('Escape');
    await expect(page.locator('#site-menu-donate')).toBeHidden();
    await expect(donate).toBeFocused();
    await expect(page.locator('#site-menu-get-involved')).toBeVisible();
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

  test('the chevrons open the menus and the Donate flyout with the mouse', async ({ page }) => {
    await page.goto('/about');
    const gi = page.locator('[aria-controls="site-menu-get-involved"]');
    await gi.click();
    await expect(page.locator('#site-menu-get-involved')).toBeVisible();
    await expect(gi).toHaveAttribute('aria-expanded', 'true');

    const donate = page.locator('[aria-controls="site-menu-donate"]');
    await donate.click();
    await expect(page.locator('#site-menu-donate a[href="/get-involved/donate/businesses"]')).toBeVisible();
    await expect(donate).toHaveAttribute('aria-expanded', 'true');

    // A clicked menu stays put when the pointer wanders off (only hover menus close).
    await page.mouse.move(200, 600);
    await page.waitForTimeout(500);
    await expect(page.locator('#site-menu-donate')).toBeVisible();

    await donate.click();
    await expect(page.locator('#site-menu-donate')).toBeHidden();
    await expect(page.locator('#site-menu-get-involved')).toBeVisible();

    // A click anywhere else on the page closes it.
    await page.locator('main#main h1').click();
    await expect(page.locator('#site-menu-get-involved')).toBeHidden();
    await expect(gi).toHaveAttribute('aria-expanded', 'false');
  });

  test('hovering Donate opens its flyout, which stays open while the pointer is in it', async ({ page }) => {
    await page.goto('/about');
    await page.locator('li:has(> #site-menu-get-involved) > .site-nav__row > a').hover();
    await expect(page.locator('#site-menu-get-involved')).toBeVisible();
    await page.locator('li:has(> #site-menu-donate) > .site-nav__row > a').hover();
    await expect(page.locator('#site-menu-donate')).toBeVisible();
    await page.locator('#site-menu-donate a[href="/get-involved/donate/nonprofits"]').hover();
    await page.waitForTimeout(500);
    await expect(page.locator('#site-menu-donate')).toBeVisible();
    await expect(page.locator('#site-menu-get-involved')).toBeVisible();
  });

  test('keyboard focus on a parent link opens its menu', async ({ page }) => {
    await page.goto('/about');
    await page.locator('.site-nav__list--start a.site-nav__link[href="/"]').focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('#site-menu-about')).toBeVisible();
    await expect(page.locator('[aria-controls="site-menu-about"]')).toHaveAttribute('aria-expanded', 'true');
  });

  test('a hover menu holding keyboard focus stays open when the pointer leaves', async ({ page }) => {
    await page.goto('/about');
    await page.locator('li:has(> #site-menu-about) > .site-nav__row > a').hover();
    await expect(page.locator('#site-menu-about')).toBeVisible();
    await page.locator('.site-nav__list--start a.site-nav__link[href="/"]').focus();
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

    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.locator('header.admin-topbar')).toBeVisible();
    await expect(page.locator('main#main h1')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    // The skip link is the first Tab stop and its ring shows on the dark top bar it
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

    // Every area in the sidebar opens inside the shell (later phases replace the
    // "arrives later" screens; the address and permission are already final).
    const areas = await page.locator('[data-admin-area]').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
    expect(areas.length).toBe(14);
    for (const href of areas) {
      const res = await page.goto(href);
      expect(res.status(), href).toBe(200);
      await expect(page.locator('main#main h1')).toBeVisible();
    }
    expect(errors).toEqual([]);
  });
});
