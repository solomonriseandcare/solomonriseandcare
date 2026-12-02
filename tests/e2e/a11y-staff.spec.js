// axe, target size and focus on a phone (Pixel 7): the staff admin as some staff use
// it on a phone, and the field app (§10) in every state a field worker meets (§16 "the
// main admin and field screens", §21.2 "Accessibility", §22). The desktop admin is in
// a11y-staff.desktop.spec.js; the checks are the same (helpers/axe.js):
//   - axe (WCAG 2.0/2.1/2.2 A and AA rules): no serious or critical violations; the
//     moderate and minor ones are attached to the test as axe-minor.json;
//   - target size: at least 24×24 px in the admin (WCAG 2.5.8, with its exceptions),
//     and at least 48×48 px in the field app and on the sign-in pages field staff use
//     (§10.12), where only a box's label counts with it (a tap on either works);
//   - focus: Tab through the screen; every stop shows a ring (2.4.7) and none is
//     covered by the sticky header, the Post bar or a sheet (2.4.11). In the admin, on
//     the top bar areas and the open Menu (the desktop walk tabs through the rest).
//
// Field app states: the sign-in page with an error and "Have an invite?", /mfa, the
// "this account can't use the field app" gate, Home, Projects with a search, a
// project, the form for each kind of update, the Write sheet, the "Something else"
// picker, the photo consent sheet for an adult and for a child (guardian), the sheet
// refusing a person with nothing ticked, Saved on phone with the offline banner, Home
// with the queue badge, the sign-out warning, the "Sign in to send" banner and the
// "Update ready" bar.
//
// The field app runs as an account of this spec's own on one example project, so the
// demo field account's projects and outbox stay exactly as offline.spec.js expects.

import { test, expect } from '@playwright/test';
import { cameraPhoto } from './fixtures/camera-photos.mjs';
import { addAccount } from './helpers/accounts.js';
import { addToFieldTeam, staffSession } from './helpers/admin.js';
import { scanLog, smallTargets, tabThrough, walkAdmin } from './helpers/axe.js';
import { signIn, testUser } from './helpers/auth.js';
import { closeDb } from './helpers/db.js';
import { openFieldApp, openNewUpdate } from './helpers/field.js';

test.afterAll(closeDb);

/**
 * Every check on the screen as it is now; problems come back as lines.
 * @param {import('@playwright/test').Page} page
 * @param {ReturnType<typeof scanLog>} log
 * @param {string} label
 * @param {{min?: number, focus?: boolean}} [opts] min 48: the field app's rule (only a
 *   box's label counts with it); 24: WCAG 2.5.8 with its exceptions
 */
async function checkScreen(page, log, label, { min = 24, focus = true } = {}) {
  // Scanned as the screen opens: axe counts a control the sticky header half covers
  // mid-scroll as too small, which is a scroll position, not the control.
  await page.evaluate(() => window.scrollTo(0, 0));
  const problems = await log.scan(page, label);
  const field = min >= 48;
  for (const t of await smallTargets(page, { min, spacing: !field, inline: !field })) problems.push(`${label}: target smaller than ${min}×${min} px: ${t}`);
  if (focus) {
    const walk = await tabThrough(page);
    for (const n of walk.noIndicator) problems.push(`${label}: no visible focus indicator on ${n}`);
    for (const n of walk.hidden) problems.push(`${label}: focused element hidden: ${n}`);
    for (const n of walk.unreached) problems.push(`${label}: never reached with Tab: ${n}`);
  }
  return problems;
}

test.describe('the staff admin on a phone', () => {
  test('every screen an admin reaches by links, and the open Menu', async ({ page }, testInfo) => {
    test.setTimeout(5 * 60_000);
    const log = scanLog(testInfo);
    const problems = [];
    await signIn(page, 'admin');
    // Tab walks on the top bar areas, where the phone layout differs (the Menu); the
    // screens under them are the same templates the desktop walk tabs through.
    await page.goto('/admin');
    const areas = await page.locator('[data-admin-area]').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
    const visited = await walkAdmin(page, async (path, status) => {
      if (status !== 200) problems.push(`${path}: answered ${status}`);
      problems.push(...(await checkScreen(page, log, path, { focus: areas.includes(path) })));
    });
    testInfo.annotations.push({ type: 'admin screens', description: `${visited.length}: ${visited.join(' ')}` });

    // The Website screen with a part open (brief §2.4, §5.3 "every new screen at phone
    // and desktop sizes"): on a phone the panel sits under the page.
    await page.goto('/admin/website?page=about');
    const frame = page.frameLocator('iframe[data-editor-frame]');
    await expect(frame.locator('html.cms-editing')).toHaveCount(1, { timeout: 15_000 });
    await frame.locator('[data-cms-key="about.mission.body"]').tap();
    await expect(page.locator('[data-editor-panel] [data-field="about.mission.body"]')).toBeVisible();
    problems.push(...(await checkScreen(page, log, 'Website on a phone, a part open')));
    await page.goto('/admin/website?page=projects');
    await expect(page.locator('[data-projects-form]')).toBeVisible();
    problems.push(...(await checkScreen(page, log, 'Website on a phone, Projects on the website')));

    await page.goto('/admin');
    const menu = page.locator('.admin-topbar__menu');
    await menu.tap();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#admin-nav [data-admin-area]').first()).toBeVisible();
    problems.push(...(await checkScreen(page, log, 'the open admin Menu')));

    await log.report();
    expect(problems).toEqual([]);
  });
});

test.describe('the field app (§10)', () => {
  test('the sign-in pages field staff use, at 48 px', async ({ page }, testInfo) => {
    const log = scanLog(testInfo);
    const problems = [];
    const user = testUser('field');
    const field = { min: 48 };

    await page.goto('/login?next=%2Ffield%2F');
    await page.locator('#login-email').fill(user.email);
    await page.locator('#login-password').fill('not the password');
    await page.locator('form[action="/login"] button[type="submit"]').click();
    await expect(page.locator('#form-error')).toBeVisible();
    problems.push(...(await checkScreen(page, log, 'sign-in with an error', field)));

    await page.getByRole('link', { name: 'Have an invite?' }).click();
    await page.waitForURL((url) => url.pathname === '/invite');
    problems.push(...(await checkScreen(page, log, 'Have an invite?', field)));

    await page.goto('/login');
    await page.locator('#login-email').fill(user.email);
    await page.locator('#login-password').fill(user.password);
    await page.locator('form[action="/login"] button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname === '/mfa');
    problems.push(...(await checkScreen(page, log, '/mfa', field)));
    await page.goto('/mfa/recovery');
    problems.push(...(await checkScreen(page, log, '/mfa/recovery', field)));

    await log.report();
    expect(problems).toEqual([]);
  });

  test('a staff account the field app is not for gets the gate', async ({ page }, testInfo) => {
    const log = scanLog(testInfo);
    await signIn(page, 'editor');
    await page.goto('/field/');
    await expect(page.getByTestId('screen-gate')).toBeVisible({ timeout: 30_000 });
    const problems = await checkScreen(page, log, 'the field app gate', { min: 48 });
    await log.report();
    expect(problems).toEqual([]);
  });

  test('every screen, sheet and banner of a post, online and offline', async ({ page, context, browser, baseURL }, testInfo) => {
    test.setTimeout(4 * 60_000);
    const log = scanLog(testInfo);
    const problems = [];
    const field = { min: 48 };
    const check = async (label, opts = {}) => problems.push(...(await checkScreen(page, log, label, { ...field, ...opts })));

    const worker = addAccount('a11yfield', { roles: ['field'], displayName: 'Test Field Checker' });
    const projectId = testUser('field').projectIds[0];
    const admin = await staffSession(browser, 'admin', { baseURL });
    try {
      await addToFieldTeam(admin.page, projectId, worker);
    } finally {
      await admin.close();
    }
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: -9.43, longitude: 159.95 });

    await signIn(page, 'a11yfield', { next: '/field/' });
    await openFieldApp(page, { projects: 1 });
    await check('Home');

    await page.getByTestId('tab-projects').click();
    await expect(page.getByTestId('screen-projects')).toBeVisible();
    await page.getByTestId('project-search').fill('a');
    await check('Projects with a search');

    await page.goto(`/field/#project/${projectId}`);
    const screen = page.locator('#screen-project');
    await expect(screen.getByTestId('project-title')).toBeVisible();
    await check('a project, its tasks');
    // "Add another update": the editor not tied to one check-in.
    await openNewUpdate(page);
    await check('a project, a new update');
    for (const type of ['visit', 'people_served', 'business_metrics', 'story']) {
      await screen.getByTestId(`type-${type}`).check();
      await expect(screen.getByTestId(`type-${type}`)).toBeChecked();
      await check(`the form for a ${type.replace('_', ' ')} update`);
    }
    await screen.getByTestId('type-visit').check();

    await screen.getByTestId('write').click();
    await expect(page.getByTestId('write-sheet')).toBeVisible();
    await check('the Write sheet');
    await page.getByTestId('write-text').fill('A visit to check the field app.');
    await page.getByTestId('write-save').click();
    await expect(page.getByTestId('write-sheet')).toBeHidden();

    await page.getByTestId('tab-home').click();
    await page.getByTestId('something-else').click();
    await expect(page.getByTestId('picker-sheet')).toBeVisible();
    await check('the Something else picker');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('picker-sheet')).toBeHidden();

    // A photo with a person in it: the consent sheet for an adult, then a child (the
    // parent or guardian answers), then Save refused with nothing ticked.
    await page.goto(`/field/#project/${projectId}/update`);
    await expect(screen.getByTestId('post')).toBeVisible();
    await page.getByTestId('camera-input').setInputFiles(cameraPhoto(1));
    const sheet = page.locator('#consent-sheet');
    await expect(sheet).toBeVisible({ timeout: 15_000 });
    await check('the photo consent sheet, first question');
    await sheet.getByTestId('consent-yes').click();
    await expect(sheet.getByTestId('consent-name')).toBeVisible();
    await check('the photo consent sheet, an adult');
    await sheet.getByTestId('consent-child').check();
    await expect(sheet.getByTestId('consent-child')).toBeChecked();
    await check('the photo consent sheet, a child with their guardian');
    await sheet.getByTestId('consent-save').click();
    await expect(sheet.locator('.field__error').first()).toBeVisible();
    await check('the photo consent sheet, refused with nothing ticked');
    await sheet.getByTestId('consent-adult').check();
    await sheet.getByTestId('consent-name').fill('Example consent subject');
    await sheet.getByTestId('consent-allowsPhoto').check();
    await sheet.getByTestId('consent-told').check();
    await sheet.getByTestId('consent-save').click();
    await expect(sheet).toBeHidden();

    // Offline: Post keeps it on the phone.
    await context.setOffline(true);
    await expect(page.getByTestId('sync-banner')).toHaveAttribute('data-state', 'offline');
    await check('a project with a photo, offline');
    await screen.getByTestId('post').click();
    await expect(screen.locator('[data-testid="post-item"][data-status="saved"]').first()).toBeVisible();
    await check('Saved on phone, with the offline banner');

    await page.getByTestId('tab-home').click();
    await expect(page.getByTestId('sync-badge')).toBeVisible();
    await check('Home with the queue badge, offline');

    await page.getByTestId('sign-out').click();
    await expect(page.getByTestId('signout-confirm')).toBeVisible();
    await check('the sign-out warning');
    await page.getByTestId('confirm-no').click();
    await expect(page.getByTestId('signout-confirm')).toBeHidden();

    // Back online but no longer signed in on the server: the post waits, and the banner
    // links to the sign-in page.
    await context.clearCookies();
    await context.setOffline(false);
    await page.getByTestId('sync-now').click();
    await expect(page.getByTestId('sync-banner')).toHaveAttribute('data-state', 'signed-out', { timeout: 15_000 });
    await check('the "Sign in to send" banner');

    // "Update ready" appears when a new version of the app is waiting (§10.11). A test
    // can't install a second version (the server has one), so the bar is shown as the
    // app shows it, by un-hiding it; what is checked is its markup and style.
    await page.evaluate(() => {
      document.getElementById('update').hidden = false;
    });
    await expect(page.getByTestId('update-ready')).toBeVisible();
    await check('the Update ready bar');

    await log.report();
    expect(problems).toEqual([]);
  });
});
