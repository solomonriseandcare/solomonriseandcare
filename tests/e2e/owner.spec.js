// The owner flow (§8.3, §8.5, §19 phase 4 check, §21.2): in Website → Edit pages, an
// admin changes Home's headline and hero image, publishes, sees both on the public
// page, then brings back the previous version from "See earlier versions" and sees the
// old content again. Everything goes through the real screens a non-technical owner
// uses: clicking the outlined text in the framed page, typing in the side panel,
// uploading a picture, the publish summary, and the versions list.
//
// The public side is read in a separate visitor context (no staff cookie), because a
// signed-in reader could be shown drafts; what a visitor sees is the point.

import { test, expect } from '@playwright/test';
import { staffSession } from './helpers/admin.js';

const HEADLINE_KEY = 'home.hero.title_word_1';
// The picture at the top of Home: the first CMS image inside the hero (the editor's
// edit mode draws an empty image block as a marked placeholder, so it can be chosen
// even before it holds a picture).
const HERO_IMAGE = '#hero [data-cms-key][data-cms-type="image"], #hero img[data-cms-key]';
const PUBLIC_HERO_IMAGE = '#hero img[data-cms-key]';
const NEW_HEADLINE = 'Rising';
const NEW_ALT = 'Test picture: a calm lagoon at first light';

test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false });

/** What a visitor sees at the top of Home right now. */
async function visitorHome(browser, baseURL) {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto('/');
  const headline = (await page.locator('#w1').innerText()).trim();
  const img = page.locator(PUBLIC_HERO_IMAGE).first();
  const image = (await img.count()) ? { src: await img.getAttribute('src'), alt: await img.getAttribute('alt') } : null;
  await context.close();
  return { headline, image };
}

/** The editor's framed page, once the overlay has attached (clicks then choose, not follow). */
async function editorFrame(page) {
  const frame = page.frameLocator('iframe[data-editor-frame]');
  await expect(frame.locator('html.cms-editing')).toHaveCount(1, { timeout: 15_000 });
  return frame;
}

/** Click something on the framed page and wait for its controls in the side panel. */
async function choose(page, frame, selector, label) {
  await frame.locator(selector).first().click();
  const panel = page.locator('[data-editor-panel]');
  await expect(panel.locator('.editor-block__title')).toHaveText(label);
  return panel;
}

/** "Publish changes" → the summary → "Publish now"; returns the summary line. */
async function publishPage(page) {
  await page.locator('[data-editor-publish]').click();
  const dialog = page.locator('[data-publish-dialog]');
  await expect(dialog).toBeVisible();
  const summary = (await dialog.locator('.publish-summary__line').innerText()).trim();
  await expect(dialog.locator('[data-publish-confirm]')).toBeEnabled();
  await dialog.locator('[data-publish-confirm]').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.toast--success').filter({ hasText: /^Published/ }).last()).toBeVisible();
  return summary;
}

/**
 * "See earlier versions" for the block in the panel, then Restore the version that was
 * on the website before the newest one, and confirm. Returns that version's number.
 */
async function restorePrevious(page, panel, ownerName) {
  await panel.getByRole('button', { name: 'See earlier versions' }).click();
  const rows = panel.locator('.editor-versions__item');
  await expect(rows.first()).toBeVisible();
  // Newest first: the live one ("On the website"), then the one it replaced.
  await expect(rows.first().locator('.badge--ok')).toHaveText('On the website');
  // §8.3: each version says who saved it and when.
  await expect(rows.first().locator('.field__help')).toContainText(ownerName);
  const previous = rows.nth(1);
  const versionNo = Number(/Version (\d+)/.exec(await previous.locator('strong').innerText())[1]);
  await previous.getByRole('button', { name: 'Restore' }).click();
  const confirm = page.locator('#admin-confirm');
  await expect(confirm).toBeVisible();
  await confirm.locator('[data-confirm-ok]').click();
  await expect(panel.locator('.editor-status')).toHaveText(`Version ${versionNo} copied into your draft.`);
  return versionNo;
}

test('the owner changes the Home headline and hero image, publishes, then restores the previous version', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const before = await visitorHome(browser, baseURL);
  expect(before.headline, 'Home has a headline to change').not.toBe('');
  expect(before.headline).not.toBe(NEW_HEADLINE);

  const admin = await staffSession(browser, 'admin', { baseURL });
  try {
    await ownerFlow(browser, baseURL, admin, before);
  } finally {
    await admin.close();
  }
});

/** The owner's steps, in order; the caller closes the staff browser whatever happens. */
async function ownerFlow(browser, baseURL, admin, before) {
  const { page, user } = admin;
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  // --- Website → Edit pages → Home ---------------------------------------------------
  await page.goto('/admin/website/edit?page=Home');
  await expect(page.locator('#editor-page')).toHaveValue('Home');
  let frame = await editorFrame(page);

  // The headline: click it on the page, type in the panel, wait for the autosave (§8.3).
  let panel = await choose(page, frame, `[data-cms-key="${HEADLINE_KEY}"]`, 'Big headline, first word');
  const text = panel.getByLabel('Text', { exact: true });
  await expect(text).toHaveValue(before.headline);
  await text.fill(NEW_HEADLINE);
  await expect(panel.locator('.editor-status')).toHaveText('Draft saved');
  await expect(frame.locator(`[data-cms-key="${HEADLINE_KEY}"]`)).toContainText(NEW_HEADLINE); // live preview

  // The hero image: a new picture with its description (§8.3 "Upload new").
  const hero = frame.locator(HERO_IMAGE);
  const hasHeroImage = (await hero.count()) > 0;
  expect.soft(hasHeroImage, 'Home’s hero has an editable image (§21.2 "change the Home headline and hero image")').toBe(true);
  if (hasHeroImage) {
    const label = await hero.first().evaluate((el) => el.getAttribute('data-cms-label') ?? '');
    panel = page.locator('[data-editor-panel]');
    await hero.first().click();
    await expect(panel.locator('.editor-block__title')).toHaveText(label || /./);
    // A picture the owner describes is not decorative: its description is read out.
    const decorative = panel.getByLabel('This image is decorative');
    if (await decorative.isChecked()) await decorative.uncheck();
    await panel.getByLabel('Describe this image for people who can’t see it').fill(NEW_ALT);
    await panel.locator('input[type="file"]').setInputFiles('tests/fixtures/photo-clean.jpg');
    await expect(panel.locator('.editor-status')).toHaveText(/Image changed\. Draft saved|Draft saved/, { timeout: 30_000 });
    await expect(panel.locator('.editor-image__thumb')).toHaveAttribute('src', /^\/media\/[0-9a-f-]{8,}/);
  }

  // Drafts are not public (§8.5): a visitor still sees the old headline.
  expect((await visitorHome(browser, baseURL)).headline).toBe(before.headline);

  // --- Publish, with the summary first ----------------------------------------------
  const summary = await publishPage(page);
  expect(summary).toBe(`${hasHeroImage ? 2 : 1} ${hasHeroImage ? 'changes' : 'change'} on Home`);

  const published = await visitorHome(browser, baseURL);
  expect(published.headline, 'the new headline is on the public page').toBe(NEW_HEADLINE);
  if (hasHeroImage) {
    expect(published.image?.src, 'the new picture is on the public page').toMatch(/^\/media\/[0-9a-f-]{8,}(\?|$)/);
    expect(published.image?.alt).toBe(NEW_ALT);
    expect(published.image?.src).not.toBe(before.image?.src ?? null);
  }

  // --- See earlier versions → Restore the previous one, then publish -----------------
  await page.reload();
  frame = await editorFrame(page);
  panel = await choose(page, frame, `[data-cms-key="${HEADLINE_KEY}"]`, 'Big headline, first word');
  await restorePrevious(page, panel, user.displayName);
  await expect(panel.getByLabel('Text', { exact: true })).toHaveValue(before.headline);
  if (hasHeroImage) {
    await frame.locator(HERO_IMAGE).first().click();
    panel = page.locator('[data-editor-panel]');
    await expect(panel.getByRole('button', { name: 'See earlier versions' })).toBeVisible();
    await restorePrevious(page, panel, user.displayName);
  }
  // Restoring makes a draft; the site changes only when it is published (§8.5).
  expect((await visitorHome(browser, baseURL)).headline).toBe(NEW_HEADLINE);
  await publishPage(page);

  const restored = await visitorHome(browser, baseURL);
  expect(restored.headline, 'the old headline is back').toBe(before.headline);
  if (hasHeroImage) expect(restored.image, 'the old picture is back').toEqual(before.image);

  expect(errors, 'no script errors in the editor').toEqual([]);
}
