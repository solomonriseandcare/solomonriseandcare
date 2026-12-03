// A project's exact spot from the admin's project page to a field worker's phone (brief
// §1.3, §1.9, §2.3.2): the Location section's picker (partials/admin/location-picker,
// public/js/admin/location-picker.js) refuses a spot outside the Solomon Islands, saves
// the typed one with the address, and the database derives the website's rough point
// (two decimals); a view-only account sees the same section read-only; the project's
// field worker sees the address, the six-decimal coordinates and Directions to the spot.
//
// The e2e server has no MAP_TILES_URL, so the picker shows the island map and the
// coordinates are typed (the map's own click, arrows and zoom with tiles are
// satmap.spec.js). The project is this spec's own, built through the admin, and so are
// the field and viewer accounts: nothing the other specs count on moves.
//
// Why it matters (§2.7, privacy): the exact spot of a project is often a family's home
// or a school. Only staff and the project's own field team may see it; the public site
// gets a point rounded to two decimals (about 1 km), computed by the database itself so
// no code path can publish the exact one by mistake.

import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { addAccount } from './helpers/accounts.js';
import { signIn } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { addToFieldTeam, createProject, staffSession } from './helpers/admin.js';
import { openFieldApp, openProject, currentScreen } from './helpers/field.js';

test.afterAll(closeDb);

// Six decimals, as the phone's GPS or the picker gives them; the rounded public point
// is -9.43, 159.96.
const SPOT = { lat: '-9.431234', lon: '159.955678' };
const ADDRESS = 'Behind the example market, blue gate (test address)';

test('the exact spot: typed on the project page, rough on the website, exact on the phone; read-only for a viewer', async ({ page, browser, baseURL }) => {
  test.setTimeout(3 * 60_000);
  const pageErrors = [];
  const watch = (p) => {
    p.on('pageerror', (e) => pageErrors.push(e.message));
    p.on('console', (m) => {
      // The refused Save below answers 422 with the form again, as designed.
      if (m.type() === 'error' && !/status of 422/.test(m.text())) pageErrors.push(m.text());
    });
  };
  const tag = randomBytes(3).toString('hex');
  const worker = addAccount(`locfield${tag}`, { roles: ['field'], displayName: 'Test Location Worker' });
  addAccount(`locviewer${tag}`, { roles: ['viewer'], displayName: 'Test Location Viewer' });
  const [{ today }] = await query('select srca_today()::text as today');

  const admin = await staffSession(browser, 'admin', { baseURL });
  watch(admin.page);
  try {
    const { id } = await createProject(admin.page, {
      name: `Example location ${tag} (location picker test)`,
      typeName: 'School / education',
      provinceName: 'Guadalcanal',
      areaLabel: 'Example area (test data)',
      startDate: today,
    });
    await addToFieldTeam(admin.page, id, worker);
    const section = admin.page.locator('#location');
    const save = admin.page.locator('.proj-savebar button[type="submit"]');

    // A spot in London is refused by the server (422) with the message tied to the field,
    // and nothing is stored: a mistyped sign or swapped coordinates must not send a field
    // worker to the wrong country.
    await test.step('a spot outside the Solomon Islands is refused, with the reason at the field', async () => {
      await admin.page.goto(`/admin/projects/${id}#location`);
      await expect(section.locator('[data-location-picker][data-readonly="false"]')).toBeVisible();
      await section.locator('#exactLat').fill('51.5');
      await section.locator('#exactLon').fill('-0.12');
      await save.click();
      await admin.page.waitForLoadState();
      await expect(section.locator('#exactLat')).toHaveAttribute('aria-invalid', 'true');
      await expect(section.locator('#exactLat-error')).toContainText('inside the Solomon Islands');
      const [row] = await query('select exact_lat from projects where id = $1', [id]);
      expect(row.exact_lat).toBeNull();
    });

    await test.step('the typed spot and the address are saved; the website gets two decimals', async () => {
      await admin.page.goto(`/admin/projects/${id}#location`);
      await section.locator('#exactLat').fill(SPOT.lat);
      await section.locator('#exactLon').fill(SPOT.lon);
      await section.locator('#address').fill(ADDRESS);
      await save.click();
      await admin.page.waitForURL((url) => url.pathname === `/admin/projects/${id}`);
      await admin.page.waitForLoadState();
      await expect(admin.page.locator('#form-errors')).toHaveCount(0);
      const [row] = await query('select exact_lat::text, exact_lon::text, address, public_lat::text, public_lon::text from projects where id = $1', [id]);
      expect(row).toEqual({ exact_lat: SPOT.lat, exact_lon: SPOT.lon, address: ADDRESS, public_lat: '-9.43', public_lon: '159.96' });
      await expect(section.locator('#exactLat')).toHaveValue(SPOT.lat);
      await expect(section.locator('#address')).toHaveValue(ADDRESS);
      await expect(section.locator('#loc-public')).toHaveText('The website shows only a rough point: -9.43, 159.96.');
    });

    // A View only account may read the exact place (it is staff), but every box is
    // readonly and the picker is drawn in its read-only mode.
    await test.step('a view-only account sees the spot and the address, read-only', async () => {
      const viewer = await browser.newContext({ baseURL });
      const vp = await viewer.newPage();
      watch(vp);
      await signIn(vp, `locviewer${tag}`);
      await vp.goto(`/admin/projects/${id}#location`);
      const vs = vp.locator('#location');
      await expect(vs.locator('[data-location-picker]')).toHaveAttribute('data-readonly', 'true');
      for (const f of ['#exactLat', '#exactLon', '#address']) await expect(vs.locator(f)).toHaveAttribute('readonly', '');
      await expect(vs.locator('#exactLat')).toHaveValue(SPOT.lat);
      await expect(vs.locator('#address')).toHaveValue(ADDRESS);
      await viewer.close();
    });

    // On the phone the worker gets the address, the exact coordinates and a Directions link
    // that carries them (opened in the phone's own maps app).
    await test.step('the project’s field worker sees the address, the coordinates and Directions to the spot', async () => {
      watch(page);
      await signIn(page, `locfield${tag}`, { next: '/field/' });
      await openFieldApp(page, { projects: 1 });
      await openProject(page, id);
      const loc = currentScreen(page).getByTestId('project-location');
      await expect(loc.getByTestId('map-address')).toContainText(ADDRESS);
      await expect(loc.getByTestId('map-coords')).toContainText(`${SPOT.lat}, ${SPOT.lon}`);
      await expect(loc.getByTestId('map-directions')).toHaveAttribute('href', new RegExp(`${SPOT.lat.replace('.', '\\.')}%2C${SPOT.lon.replace('.', '\\.')}`));
      await expect(loc.getByTestId('project-map')).toBeVisible();
    });
  } finally {
    await admin.close();
  }
  expect(pageErrors).toEqual([]);
});
