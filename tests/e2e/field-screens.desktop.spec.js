// The redesigned field app at desktop size (brief §5.3 "axe and contrast checks on every
// new screen at phone and desktop sizes"; the phone-size walk is a11y-staff.spec.js,
// the contrast of every drawn screen is tests/api/contrast.test.js). Staff open
// /field/ on a laptop too, to check what a worker sees. On every screen, sheet and
// dialog of the app, with the same rules as the phone walk (helpers/axe.js):
//   - axe (WCAG 2.0/2.1/2.2 A and AA rules): no serious or critical violations;
//   - target size: at least 48×48 px (the field app's own rule, §10.12; only a box's
//     label counts with it);
//   - focus: Tab through the screen; every stop shows a ring and none is covered by
//     the sticky top bar or the Add entry button (2.4.7, 2.4.11).
// Then again in Pijin, high contrast and large text.
//
// The app runs as an account of this spec's own on one project of the demo field
// account. That project gets an exact spot for the run (so the Location block and the
// full-screen map are checked with a point) chosen inside the same 0.01° cell as its
// public point, so the website's rounded point never moves; afterAll removes it.
//
// Screens that need data the demo seed may not have (a photo, a map, an entry) are
// checked only when they are there, so the walk never fails for missing seed data;
// every screen the app always has (forms, sheet, Menu screens) is checked every time.
// All problems are collected and asserted once at the end, so one run lists them all.

import { test, expect } from '@playwright/test';
import { addAccount } from './helpers/accounts.js';
import { scanLog, smallTargets, tabThrough } from './helpers/axe.js';
import { signIn, testUser } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { openFieldApp, openForm, openMenuItem, openProject, currentScreen } from './helpers/field.js';

// The project and its public point before the test changed it; afterAll puts the point
// back and clears the exact spot and address again.
let pointProject = null;
test.afterAll(async () => {
  if (pointProject) {
    await query('update projects set exact_lat = null, exact_lon = null, address = null, public_lat = $2, public_lon = $3 where id = $1', [
      pointProject.id,
      pointProject.public_lat,
      pointProject.public_lon,
    ]);
  }
  await closeDb();
});

/** axe, 48 px targets and a Tab walk on the screen as it is now; problems as lines. */
async function checkScreen(page, log, label) {
  await page.evaluate(() => window.scrollTo(0, 0));
  const problems = await log.scan(page, label);
  for (const t of await smallTargets(page, { min: 48, spacing: false, inline: false })) problems.push(`${label}: target smaller than 48×48 px: ${t}`);
  const walk = await tabThrough(page);
  for (const n of walk.noIndicator) problems.push(`${label}: no visible focus indicator on ${n}`);
  for (const n of walk.hidden) problems.push(`${label}: focused element hidden: ${n}`);
  for (const n of walk.unreached) problems.push(`${label}: never reached with Tab: ${n}`);
  return problems;
}

test('every screen of the field app at desktop size, in English, Pijin, high contrast and large text', async ({ page, context }, testInfo) => {
  test.setTimeout(5 * 60_000);
  const log = scanLog(testInfo);
  const problems = [];
  const check = async (label) => problems.push(...(await checkScreen(page, log, label)));
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  const worker = addAccount('fielddesk', { roles: ['field'], displayName: 'Test Field Desk' });
  const projectId = testUser('field').projectIds[0];
  const [p] = await query('select id, public_lat::float8 as public_lat, public_lon::float8 as public_lon, exact_lat from projects where id = $1', [projectId]);
  if (p.exact_lat == null && p.public_lat != null && p.public_lon != null) {
    pointProject = p;
    // Inside the public point's 0.01° cell: round(exact, 2) is the public point again.
    const lat = (p.public_lat - 0.001234).toFixed(6);
    const lon = (p.public_lon + 0.001234).toFixed(6);
    await query("update projects set exact_lat = $2, exact_lon = $3, address = 'Example address for the desktop check (test)' where id = $1", [projectId, lat, lon]);
  }
  await query('insert into project_assignments (project_id, user_id) values ($1, $2) on conflict do nothing', [projectId, worker.id]);
  // Granted here rather than with test.use, because this file runs in the desktop project
  // (no phone defaults).
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: -9.43, longitude: 159.95 });

  await signIn(page, 'fielddesk', { next: '/field/' });
  await openFieldApp(page, { projects: 1 });
  await check('Projects');

  await openProject(page, projectId);
  await check('a project: photos, location, entries');
  const photo = page.locator('#screen-project .gallery__btn').first();
  if (await photo.count()) {
    await photo.click();
    await expect(page.getByTestId('photo-viewer')).toBeVisible();
    await check('the photo viewer');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('photo-viewer')).toBeHidden();
  }
  const mapLink = page.locator('#screen-project [data-testid="project-map"] a');
  if (await mapLink.count()) {
    await mapLink.click();
    await expect(page.getByTestId('screen-map')).toBeVisible();
    await check('the full-screen map');
    await page.getByTestId('back').click();
    await expect(page.getByTestId('screen-project')).toBeVisible();
  }
  const firstEntry = page.locator('#screen-project [data-testid="entry-open"]').first();
  if (await firstEntry.count()) {
    await firstEntry.click();
    await expect(page.getByTestId('screen-detail')).toBeVisible();
    await check('one entry in full');
    await page.getByTestId('back').click();
  }
  await page.getByTestId('add-entry').click();
  await expect(page.getByTestId('add-sheet')).toBeVisible();
  await check('the Add entry sheet');
  await page.keyboard.press('Escape');

  await openForm(page, projectId, 'entry');
  await check('the Entry form');
  await currentScreen(page).getByTestId('send').click();
  await expect(currentScreen(page).getByTestId('form-problems')).not.toBeEmpty();
  await check('the Entry form, refused with what is missing');
  // Field app 2.2.0: no Photos form; an old Photos address opens the Entry form.
  await page.evaluate((id) => (location.hash = `#p/${id}/photos`), projectId);
  await expect(page.getByTestId('screen-entry')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`#p/${projectId}/entry$`));
  await check('an old Photos address, opening the Entry form');
  await openForm(page, projectId, 'story');
  await check('the Story form');

  await page.getByTestId('menu-open').click();
  await expect(page.getByTestId('menu')).toBeVisible();
  await check('the Menu');
  await page.keyboard.press('Escape');
  for (const item of ['todo', 'mine', 'settings', 'contact']) {
    await openMenuItem(page, item);
    await check(`Menu → ${item}`);
  }

  // The same screens again with the three display settings that change layout most:
  // Pijin (longer words), high contrast (other colours) and large text (bigger boxes).
  await openMenuItem(page, 'settings');
  await page.getByTestId('lang-pis').check({ force: true });
  await expect(page.locator('html')).toHaveAttribute('lang', 'pis');
  await page.getByTestId('high-contrast').check();
  await page.getByTestId('text-size-large').check({ force: true });
  await expect(page.locator('html')).toHaveClass(/\bhc\b/);
  await check('Settings in Pijin, high contrast, large text');
  await openMenuItem(page, 'home');
  await check('Projects in Pijin, high contrast, large text');
  await openProject(page, projectId);
  await check('a project in Pijin, high contrast, large text');
  await openForm(page, projectId, 'entry');
  await check('the Entry form in Pijin, high contrast, large text');
  // Back to the defaults, so the account's preferences are as they started.
  await openMenuItem(page, 'settings');
  await page.getByTestId('lang-en').check({ force: true });
  await page.getByTestId('high-contrast').uncheck();
  await page.getByTestId('text-size-normal').check({ force: true });

  await log.report();
  expect(problems).toEqual([]);
  expect(pageErrors).toEqual([]);
});
