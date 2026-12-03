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
// Field app states (the 2026-12 redesign, field app 2.2.0): the sign-in page with an
// error, "Have an invite?", /mfa and /mfa/recovery; the "this account can't use the
// field app" gate; the Menu and each of its screens (To do, Your entries, Settings,
// Contact us); a form opened from a To do row; Projects with a search; a project; the
// Add entry sheet; the Entry form (empty, refused, with a photo) and the Story form;
// the same in Pijin and in high contrast with large text; Saved on phone with the
// offline banner; the sign-out warning; the "You are signed out" gate after the
// server ended the session; and the "Update ready" bar. (The phone asks nothing about
// people in a photo any more, brief §1.4, so the old consent sheets are gone.)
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
import { openFieldApp, openForm, openMenuItem, openProject, currentScreen } from './helpers/field.js';
import { addPhoto, fillRequired } from './helpers/field-post.js';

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

// Some staff check the admin on a phone, where the sidebar becomes a Menu drawer.
// walkAdmin (helpers/axe.js) follows the admin's own links from the Dashboard, so every
// screen reachable by links is scanned without listing them here.
test.describe('the staff admin on a phone', () => {
  test('every screen an admin reaches by links, and the open Menu', async ({ page }, testInfo) => {
    test.setTimeout(5 * 60_000);
    const log = scanLog(testInfo);
    const problems = [];
    await signIn(page, 'admin');
    // Tab walks on the sidebar areas, where the phone layout differs (the Menu); the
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
    const menu = page.locator('.admin-bar__menu');
    await menu.tap();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#admin-sidebar [data-admin-area]').first()).toBeVisible();
    expect(await page.locator('main#main').evaluate((el) => el.inert)).toBe(true);
    problems.push(...(await checkScreen(page, log, 'the open admin Menu')));

    await log.report();
    expect(problems).toEqual([]);
  });
});

test.describe('the field app (§10)', () => {
  // The sign-in pages are the field worker's first screens, so they get the field app's
  // 48 px rule. A wrong password is typed on purpose to see the page with its error.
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

  // An editor has no field role: /field/ shows a gate that explains this instead of an
  // empty app.
  test('a staff account the field app is not for gets the gate', async ({ page }, testInfo) => {
    const log = scanLog(testInfo);
    await signIn(page, 'editor');
    await page.goto('/field/');
    await expect(page.getByTestId('screen-gate')).toBeVisible({ timeout: 30_000 });
    const problems = await checkScreen(page, log, 'the field app gate', { min: 48 });
    await log.report();
    expect(problems).toEqual([]);
  });

  // One field account of this spec's own (a11yfield), put on the first demo project
  // through the real Field team control. The walk ends by clearing the browser's cookies,
  // so the server answers "not signed in": its one offline entry stays in the outbox and
  // is never sent, and no demo check-in is used up.
  test('every screen, sheet and banner of the field app, online and offline, in English, Pijin and high contrast', async ({ page, context, browser, baseURL }, testInfo) => {
    test.setTimeout(5 * 60_000);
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
    await check('Projects');
    await page.getByTestId('project-search').fill('a');
    await check('Projects with a search');
    await page.getByTestId('project-search').fill('');

    await openProject(page, projectId);
    await check('a project: photos, location, entries');
    await page.getByTestId('add-entry').click();
    await expect(page.getByTestId('add-sheet')).toBeVisible();
    await check('the Add entry sheet');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('add-sheet')).toBeHidden();

    const firstEntry = page.locator('#screen-project [data-testid="entry-open"]').first();
    if (await firstEntry.count()) {
      await firstEntry.click();
      await expect(page.getByTestId('screen-detail')).toBeVisible();
      await check('one entry in full');
    }

    await openForm(page, projectId, 'entry');
    await check('the Entry form');
    await currentScreen(page).getByTestId('send').click();
    await expect(currentScreen(page).getByTestId('form-problems')).not.toBeEmpty();
    await check('the Entry form, refused with what is missing');
    await addPhoto(page, cameraPhoto(1));
    await check('the Entry form with a photo');

    // Field app 2.2.0 has no Photos form (R43): an Entry with only photos replaces it, and
    // the Entry form is checked above.
    await openForm(page, projectId, 'story');
    await check('the Story form');

    await page.getByTestId('menu-open').click();
    await expect(page.getByTestId('menu')).toBeVisible();
    await check('the Menu');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('menu')).toBeHidden();
    await expect(page.getByTestId('menu-open')).toBeFocused();

    for (const item of ['todo', 'mine', 'settings', 'contact']) {
      await openMenuItem(page, item);
      await check(`Menu → ${item}`);
    }

    // A form opened from a To do row names its check-in, with the × that unlinks it.
    await openMenuItem(page, 'todo');
    await page.locator('#screen-todo [data-testid="todo-row"][data-checkin-id]').first().click();
    await expect(currentScreen(page).getByTestId('form-checkin')).toBeVisible();
    await check('a form for a check-in, opened from To do');

    // Pijin (brief §1.8): every word switches, and the draft note shows.
    await openMenuItem(page, 'settings');
    await page.getByTestId('lang-pis').check({ force: true });
    await expect(page.locator('html')).toHaveAttribute('lang', 'pis');
    await expect(page.getByTestId('pijin-draft-note')).toBeVisible();
    await check('Settings in Pijin');
    await openMenuItem(page, 'home');
    await expect(page.getByTestId('title')).toHaveText('Olketa projek');
    await check('Projects in Pijin');
    await openForm(page, projectId, 'entry');
    await check('the Entry form in Pijin');
    await openMenuItem(page, 'settings');
    await page.getByTestId('lang-en').check({ force: true });
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    // High contrast and large text (brief §1.6).
    await page.getByTestId('high-contrast').check();
    await page.getByTestId('text-size-large').check({ force: true });
    await expect(page.locator('html')).toHaveClass(/\bhc\b/);
    await expect(page.locator('html')).toHaveClass(/\bfs-l\b/);
    await check('Settings in high contrast, large text');
    await openProject(page, projectId);
    await check('a project in high contrast, large text');
    await openForm(page, projectId, 'entry');
    await check('the Entry form in high contrast, large text');
    await openMenuItem(page, 'todo');
    await check('To do in high contrast, large text');
    await page.locator('#screen-todo [data-testid="todo-row"][data-checkin-id]').first().click();
    await expect(currentScreen(page).getByTestId('form-checkin')).toBeVisible();
    await check('a form for a check-in in high contrast, large text');
    await openProject(page, projectId);
    await page.getByTestId('add-entry').click();
    await expect(page.getByTestId('add-sheet')).toBeVisible();
    await check('the Add entry sheet in high contrast, large text');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('add-sheet')).toBeHidden();
    await openMenuItem(page, 'settings');
    await page.getByTestId('high-contrast').uncheck();
    await page.getByTestId('text-size-normal').check({ force: true });

    // Offline: Send keeps it on the phone.
    await context.setOffline(true);
    await expect(page.getByTestId('sync-banner')).toHaveAttribute('data-state', 'offline');
    await openForm(page, projectId, 'entry');
    await addPhoto(page, cameraPhoto(2));
    await fillRequired(page, 1);
    await check('the Entry form with a photo, offline');
    await currentScreen(page).getByTestId('send').click();
    await expect(page.locator('#screen-project [data-testid="entry-card"][data-status="onPhone"]').first()).toBeVisible();
    await check('a project with an entry on the phone, offline');
    await expect(page.getByTestId('sync-badge')).toBeVisible();

    await page.getByTestId('menu-open').click();
    await page.getByTestId('menu').getByTestId('sign-out').click();
    await expect(page.getByTestId('signout-confirm')).toBeVisible();
    await check('the sign-out warning');
    await page.getByTestId('confirm-no').click();
    await expect(page.getByTestId('signout-confirm')).toBeHidden();

    // Back online but no longer signed in on the server: the projects leave the phone
    // (public/field/sync.js forgetEndedSession), the entry waits in the outbox, and the
    // gate links to the sign-in page.
    await context.clearCookies();
    await context.setOffline(false);
    await page.getByTestId('sync-now').click();
    await expect(page.getByTestId('screen-gate')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('gate-message')).toContainText('signed out');
    await check('the "You are signed out" gate');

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
