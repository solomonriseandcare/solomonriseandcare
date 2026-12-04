// Photos in the admin (DECISIONS §163, Julian 2026-12-04), in a real browser:
//
//   1. Website editor, Home's top picture: choose a picture, then "Undo this unpublished
//      change" puts back what is live (no picture); upload one and Publish; "Remove
//      picture" takes it out of the draft, Undo brings it back, and Remove then Publish
//      leaves Home with no picture.
//   3. Accessibility: axe (serious and critical) and 24 px targets on the new parts of
//      Photos and files, a photo's page, the blocked delete page and the picture panel.
//   2. Data → Photos and files: the picture loads as a thumbnail (the CSP allows it and
//      /media serves it to staff), and its link opens it full size. Deleting a picture
//      that the live website shows: the confirmation page names the place, links to the
//      editor and has no Delete button. Once the picture is taken out and published,
//      Delete works and the list marks it Removed.
//
// Set-up: the admin test account in a 1280 x 800 desktop context. Home's top picture
// (home.hero.image) starts empty in the e2e database and is left empty at the end, so
// other specs see Home as before. The public side is read by a visitor in a context of
// its own. Why it matters: a picture put in by mistake was stuck until Publish, and
// deleting a picture in use failed with no way to take it out.

import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { staffSession } from './helpers/admin.js';
import { closeDb, query } from './helpers/db.js';
import { seriousViolations, smallTargets } from './helpers/axe.js';

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });
test.afterAll(closeDb);

const KEY = 'home.hero.image';

async function editorFrame(page) {
  const frame = page.frameLocator('iframe[data-editor-frame]');
  await expect(frame.locator('html.cms-editing')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator('[data-editor-unpublished]')).not.toHaveText('Checking…');
  return frame;
}

/** The src of Home's top picture as a visitor gets it, or null when there is none. */
async function visitorHero(browser, baseURL) {
  const context = await browser.newContext({ baseURL });
  try {
    const page = await context.newPage();
    await page.goto('/');
    const img = page.locator(`img[data-cms-key="${KEY}"]`);
    return (await img.count()) ? img.getAttribute('src') : null;
  } finally {
    await context.close();
  }
}

async function publish(page) {
  await page.locator('[data-editor-publish]').click();
  const dialog = page.locator('[data-publish-dialog]');
  await expect(dialog).toBeVisible();
  await dialog.locator('[data-publish-confirm]').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
}

// Open the top picture in the side panel from the page in the frame.
async function openHero(page) {
  const frame = await editorFrame(page);
  await frame.locator(`[data-cms-key="${KEY}"]`).first().click();
  const field = page.locator('[data-editor-panel]').locator(`[data-field="${KEY}"]`);
  await expect(field).toBeVisible();
  return { frame, field };
}

test('a picture can be taken out or its unpublished change undone; a picture in use names where; Data shows the pictures', async ({ browser, baseURL }) => {
  test.setTimeout(150_000);
  expect(await visitorHero(browser, baseURL)).toBeNull();
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto('/admin/website?page=home');
    let { frame, field } = await openHero(page);
    const status = field.locator('.editor-status');
    const undo = field.getByRole('button', { name: 'Undo this unpublished change' });
    const remove = field.getByRole('button', { name: 'Remove picture' });
    // Nothing here yet and nothing to undo.
    await expect(field).toContainText('Nothing is shown here yet');
    await expect(undo).toBeHidden();
    await expect(remove).toHaveCount(0);

    // Choose a picture by mistake, then undo it: back to no picture, nothing published.
    await field.locator('.editor-recent__pick').first().click();
    await expect(status).toHaveText('Picture changed. Saved as a draft');
    // The empty place in the page shows the chosen picture inside it.
    await expect(frame.locator(`[data-cms-key="${KEY}"] img.cms-image-preview`)).toHaveAttribute('src', /^\/media\/[0-9a-f-]{36}\?size=full$/);
    await expect(undo).toBeVisible();
    await undo.click();
    const confirm = page.locator('[data-confirm-ok]');
    await expect(confirm).toHaveText('Undo my changes');
    await confirm.click();
    await expect(status).toHaveText('Changes undone. This shows the published version again.');
    await expect(field).toContainText('Nothing is shown here yet');
    await expect(frame.locator(`[data-cms-key="${KEY}"]`).first()).toHaveText('No image yet');
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');

    // Upload a new picture and publish it: Home shows it. (A new upload, so nothing
    // else on the site uses it and it can be deleted at the end.)
    await field.locator('input[type="file"]').setInputFiles(fileURLToPath(new URL('../fixtures/photo-clean.jpg', import.meta.url)));
    await expect(status).toHaveText('Picture changed. Saved as a draft', { timeout: 15_000 });
    await field.getByLabel('Describe the picture').fill('A water tank beside a school');
    await expect(status).toHaveText('Saved as a draft');
    await publish(page);
    const liveSrc = await visitorHero(browser, baseURL);
    expect(liveSrc).toMatch(/^\/media\/[0-9a-f-]{36}\?size=full$/);
    const mediaId = liveSrc.slice('/media/'.length, liveSrc.indexOf('?'));

    // Data: the picture in use can't be deleted, and the page says where it is used.
    await page.goto(`/admin/data/media/${mediaId}/delete`);
    await expect(page.getByRole('heading', { name: 'It can’t be deleted yet' })).toBeVisible();
    const place = page.locator('[data-delete-blockers] a');
    await expect(place).toContainText('Website, Home page');
    await expect(place).toContainText('(on the website now)');
    await expect(page.getByRole('button', { name: 'Delete' })).toHaveCount(0);
    // Its link opens the editor on Home.
    await place.click();
    await expect(page).toHaveURL(/\/admin\/website\?page=home$/);

    // Remove picture: gone from the draft; Undo brings it back.
    ({ frame, field } = await openHero(page));
    await field.getByRole('button', { name: 'Remove picture' }).click();
    await expect(field.locator('.editor-status')).toHaveText('Picture removed. Saved as a draft');
    await expect(field).toContainText('Nothing is shown here yet');
    // The page in the middle shows the place empty at once (the part stays clickable).
    const heroImg = frame.locator(`img[data-cms-key="${KEY}"]`);
    await expect(heroImg).toHaveClass(/cms-image-removed/);
    await expect(heroImg).not.toHaveAttribute('src');
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('1 unpublished change');
    expect(await visitorHero(browser, baseURL)).toBe(liveSrc);
    await field.getByRole('button', { name: 'Undo this unpublished change' }).click();
    await page.locator('[data-confirm-ok]').click();
    await expect(field.locator('.editor-status')).toHaveText('Changes undone. This shows the published version again.');
    await expect(heroImg).toHaveAttribute('src', liveSrc);
    await expect(heroImg).not.toHaveClass(/cms-image-removed/);
    await expect(field.getByRole('button', { name: 'Remove picture' })).toBeVisible();

    // The keyboard reaches Remove picture; Remove, then Publish: Home has no picture.
    await field.getByRole('button', { name: 'Remove picture' }).focus();
    await page.keyboard.press('Enter');
    await expect(field.locator('.editor-status')).toHaveText('Picture removed. Saved as a draft');
    await publish(page);
    expect(await visitorHero(browser, baseURL)).toBeNull();

    // Data → Photos and files: the picture shows as a thumbnail that really loads, and
    // its link opens it full size in a new tab.
    await page.goto(`/admin/data/media?q=${mediaId}`);
    const thumb = page.locator(`img.data-thumb__img[src="/media/${mediaId}?size=thumb"]`);
    await expect(thumb).toBeVisible();
    await expect.poll(() => thumb.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
    const [full] = await Promise.all([page.context().waitForEvent('page'), page.locator(`a.data-thumb__link[href="/media/${mediaId}?size=full"]`).click()]);
    await full.waitForLoadState();
    expect(full.url()).toContain(`/media/${mediaId}?size=full`);
    await full.close();

    // Now nothing uses it: Delete works, and the list marks it Removed.
    await page.goto(`/admin/data/media/${mediaId}`);
    await expect(page.locator('.data-thumb--large img')).toBeVisible();
    await page.getByRole('link', { name: 'Delete' }).click();
    await page.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('Removed from the library and the website.')).toBeVisible();
    const [row] = await query('select deleted_at from media where id = $1', [mediaId]);
    expect(row.deleted_at).not.toBeNull();
    await page.goto(`/admin/data/media?q=${mediaId}`);
    await expect(page.locator('.data-thumb__removed')).toHaveText('Removed');
    expect(errors).toEqual([]);
  } finally {
    await admin.close();
  }
});

test('the new picture parts pass axe and the 24 px target rule', async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  try {
    // A photo the demo data shows on a business page, so its delete page is blocked.
    const [used] = await query(
      `select v.photo_media_id as id from business_profiles bp join business_profile_versions v on v.id = bp.published_version_id
        where v.photo_media_id is not null limit 1`,
    );
    const problems = [];
    for (const path of ['/admin/data/media', `/admin/data/media/${used.id}`, `/admin/data/media/${used.id}/delete`, '/admin/data/media_consents']) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      if (path.endsWith('/delete')) await expect(page.locator('[data-delete-blockers] a')).toContainText('Business page');
      problems.push(...(await seriousViolations(page)).map((l) => `${path}: ${l}`));
      problems.push(...(await smallTargets(page, { within: 'main' })).map((t) => `${path}: target smaller than 24×24 px: ${t}`));
    }
    // The picture panel with Remove picture and Undo showing.
    await page.goto('/admin/website?page=home');
    const { field } = await openHero(page);
    await field.locator('.editor-recent__pick').first().click();
    await expect(field.getByRole('button', { name: 'Undo this unpublished change' })).toBeVisible();
    problems.push(...(await seriousViolations(page)).map((l) => `editor: ${l}`));
    problems.push(...(await smallTargets(page, { within: '[data-editor-panel]' })).map((t) => `editor: target smaller than 24×24 px: ${t}`));
    expect(problems).toEqual([]);
    // Leave Home as it was for the specs after this one.
    await field.getByRole('button', { name: 'Undo this unpublished change' }).click();
    await page.locator('[data-confirm-ok]').click();
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
  } finally {
    await admin.close();
  }
});

// A founder with no photo (a new one added without a picture, or one whose picture was
// removed): the card's words take the whole card, not the photo's narrow column.
test('a founder card with no photo uses the whole card for its words', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const LIST = 'about.founders.items';
  let itemId = null;
  try {
    await page.goto('/admin/website?page=about');
    const added = await api(page, 'POST', `/api/admin/content-lists/${LIST}/items`, { values: { name: 'Test Founder', role: 'Co-founder', bio: '<p>A founder with no photo yet.</p>' } });
    expect(added.status()).toBe(201);
    itemId = (await added.json()).item.id;
    expect((await api(page, 'POST', '/api/admin/content/publish', { lists: [LIST] })).status()).toBe(200);

    const visitor = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } });
    try {
      const v = await visitor.newPage();
      await v.goto('/about');
      const card = v.locator('li.founder', { hasText: 'Test Founder' });
      await expect(card).toBeVisible();
      await expect(card.locator('.founder__photo')).toHaveCount(0);
      const [cardBox, bodyBox, otherBody] = await Promise.all([
        card.boundingBox(),
        card.locator('.founder__body').boundingBox(),
        v.locator('li.founder').first().locator('.founder__body').boundingBox(),
      ]);
      // The words start at the card's padding (20 px) and run nearly its full width,
      // wider than beside a photo.
      expect(bodyBox.x - cardBox.x).toBeLessThan(30);
      expect(bodyBox.width).toBeGreaterThan(cardBox.width - 60);
      expect(bodyBox.width).toBeGreaterThan(otherBody.width);
      await card.screenshot({ path: test.info().outputPath('founder-no-photo.png') });
    } finally {
      await visitor.close();
    }
  } finally {
    // Leave About as it was for the specs after this one.
    if (itemId) {
      await api(page, 'DELETE', `/api/admin/content-lists/${LIST}/items/${itemId}`);
      await api(page, 'POST', '/api/admin/content/publish', { lists: [LIST] });
    }
    await admin.close();
  }
});

/** A content API call as the signed-in admin, with the page's CSRF token. */
async function api(page, method, url, data) {
  const csrf = await page.locator('meta[name="csrf-token"]').getAttribute('content');
  return page.request.fetch(url, { method, headers: { 'X-CSRF-Token': csrf }, data });
}
