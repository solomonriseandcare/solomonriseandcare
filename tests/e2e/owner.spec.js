// The owner flow (§8.3, §8.5, §19 phase 4 check, §21.2; brief §2.4): in Website → Home,
// an admin clicks the headline (one part: it opens alone in the panel; amendment I1),
// then the picture, changes both, publishes from the
// toolbar, sees both on the public page, then brings back the previous version from
// the field's "More → Earlier versions" and sees the old content again. Everything
// goes through the real screen a non-technical owner uses.
//
// The public side is read in a separate visitor context (no staff cookie), because a
// signed-in reader could be shown drafts; what a visitor sees is the point.
//
// Set-up: the admin test account in its own desktop context (staffSession) and a fresh
// signed-out context for every visitor read. The new picture is tests/fixtures/
// photo-clean.jpg. The test ends by restoring and publishing the earlier versions, so
// Home is back as seeded for the specs that run after it.

import { test, expect } from '@playwright/test';
import { staffSession } from './helpers/admin.js';

// The first word of Home's headline (the hero's words are separate CMS keys; #w1 is
// where the public page prints this one).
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

/** Click something on the framed page and wait for that one part in the side panel. */
// Each check pins down the "one part at a time" rule (amendment I1): the panel shows
// exactly one field, and says which section it is part of.
async function choose(page, frame, selector) {
  const target = frame.locator(selector).first();
  const key = await target.getAttribute('data-cms-key');
  await target.click();
  const panel = page.locator('[data-editor-panel]');
  await expect(panel.locator(`[data-field="${key}"]`)).toHaveCount(1);
  await expect(panel.locator('[data-field]')).toHaveCount(1);
  await expect(panel.locator('.web-panel__where')).toContainText('Top of page');
  return panel;
}

const field = (panel, key) => panel.locator(`[data-field="${key}"]`);

/** Publish in the toolbar → the summary → "Publish now"; returns the summary line. */
async function publishPage(page) {
  await page.locator('[data-editor-publish]').click();
  const dialog = page.locator('[data-publish-dialog]');
  await expect(dialog).toBeVisible();
  const summary = (await dialog.locator('.publish-summary__line').innerText()).trim();
  await expect(dialog.locator('[data-publish-confirm]')).toBeEnabled();
  await dialog.locator('[data-publish-confirm]').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.toast--success').filter({ hasText: /^Published/ }).last()).toBeVisible();
  await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
  return summary;
}

/**
 * More → Earlier versions for one field, then Restore the version that was on the
 * website before the newest one, and confirm. Returns that version's number.
 */
// Restore copies the old version into a new draft (it does not rewrite history), so the
// version list keeps every step and the restored words still need Publish.
async function restorePrevious(page, block, ownerName) {
  await block.locator('details.editor-more > summary').click();
  await block.getByRole('button', { name: 'Earlier versions' }).click();
  const rows = block.locator('.editor-versions__item');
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
  await expect(block.locator('.editor-status')).toHaveText(`Version ${versionNo} copied into your draft.`);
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

  // --- Website → Home ------------------------------------------------------------------
  await page.goto('/admin/website?page=home');
  await expect(page.locator('nav[aria-label="Website pages"] a[aria-current="page"]')).toHaveText('Home');
  let frame = await editorFrame(page);
  await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');

  // The headline: click it on the page; its part opens; type; the page follows (§8.3).
  let panel = await choose(page, frame, `[data-cms-key="${HEADLINE_KEY}"]`);
  const text = field(panel, HEADLINE_KEY).getByLabel('Text', { exact: true });
  await expect(text).toHaveValue(before.headline);
  await text.fill(NEW_HEADLINE);
  await expect(field(panel, HEADLINE_KEY).locator('.editor-status')).toHaveText('Saved as a draft');
  await expect(frame.locator(`[data-cms-key="${HEADLINE_KEY}"]`)).toContainText(NEW_HEADLINE); // live preview
  await expect(page.locator('[data-editor-unpublished]')).toHaveText('1 unpublished change');

  // The hero picture: Upload a picture, with its description (brief §2.4).
  const hero = frame.locator(HERO_IMAGE);
  const hasHeroImage = (await hero.count()) > 0;
  // A soft check: if a seed change ever removes the hero image, the headline half of the
  // flow still runs and the report still shows the missing picture as a failure.
  expect.soft(hasHeroImage, 'Home’s hero has an editable image (§21.2 "change the Home headline and hero image")').toBe(true);
  let imageKey = null;
  if (hasHeroImage) {
    imageKey = await hero.first().getAttribute('data-cms-key');
    panel = await choose(page, frame, HERO_IMAGE);
    const block = field(panel, imageKey);
    // A picture the owner describes is not decorative: its description is read out.
    const decorative = block.getByLabel('This picture is decorative');
    if (await decorative.isChecked()) await decorative.uncheck();
    await block.getByLabel('Describe the picture').fill(NEW_ALT);
    await block.locator('input[type="file"]').setInputFiles('tests/fixtures/photo-clean.jpg');
    await expect(block.locator('.editor-status')).toHaveText(/Picture changed\. Saved as a draft|Saved as a draft/, { timeout: 30_000 });
    // The new picture is drawn as its framing control ("What stays in view"), ready to frame.
    await expect(block.locator('.editor-framing__img')).toHaveAttribute('src', /^\/media\/[0-9a-f-]{8,}/);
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

  // --- More → Earlier versions → Restore the previous one, then publish --------------
  await page.reload();
  frame = await editorFrame(page);
  panel = await choose(page, frame, `[data-cms-key="${HEADLINE_KEY}"]`);
  await restorePrevious(page, field(panel, HEADLINE_KEY), user.displayName);
  await expect(field(panel, HEADLINE_KEY).getByLabel('Text', { exact: true })).toHaveValue(before.headline);
  if (hasHeroImage) {
    panel = await choose(page, frame, HERO_IMAGE);
    await restorePrevious(page, field(panel, imageKey), user.displayName);
  }
  // Restoring makes a draft; the site changes only when it is published (§8.5).
  expect((await visitorHome(browser, baseURL)).headline).toBe(NEW_HEADLINE);
  await publishPage(page);

  const restored = await visitorHome(browser, baseURL);
  expect(restored.headline, 'the old headline is back').toBe(before.headline);
  if (hasHeroImage) expect(restored.image, 'the old picture is back').toEqual(before.image);

  expect(errors, 'no script errors in the editor').toEqual([]);
}
