// Picture framing on a phone (Pixel 7; DECISIONS §100 and the verification fixes of
// 2026-12-02): in the Website editor's picture panel, the picture is the framing control
// and is drawn open. A finger that swipes over it must scroll the page, not move the
// point kept in view and save a draft; a tap on it sets the point. (A mouse or a pen
// drags the point: tests/e2e/website-framing.desktop.spec.js.)
//
// The draft the tap makes is thrown away at the end (Undo my changes), so the page is
// "Up to date" again for the specs after this one.
//
// Set-up: the editor test account on the phone project (Pixel 7, touch). Real touch
// input is sent through a Chrome DevTools Protocol session (Input.dispatchTouchEvent),
// because only real touch events let the browser decide between scrolling and tapping
// the way a phone does; Playwright's mouse would always count as a drag.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { closeDb, query } from './helpers/db.js';

test.afterAll(closeDb);

const KEY = 'about.history.photo';

/** Where the page is scrolled: the window and the part's panel (whichever scrolls). */
const scrolled = (page) =>
  page.evaluate(() => {
    const panel = document.querySelector('.web-panel');
    return Math.round(window.scrollY) + (panel ? Math.round(panel.scrollTop) : 0);
  });

/** A finger swiping from (x, y) by dy, as Chromium gets it from a touch screen. */
async function swipe(page, cdp, x, y, dy) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 10; i += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (dy * i) / 10 }] });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

// The CMS block's draft version id: unchanged means no draft was saved.
const draftOf = async () => (await query('select draft_version_id from content_blocks where key = $1', [KEY]))[0]?.draft_version_id ?? null;

// The bug this pins down: the picture filled most of a phone's width, so a worker
// scrolling past it moved the framing point and saved a draft without meaning to.
test('on a phone, a swipe over the picture scrolls the page and frames nothing; a tap sets the point', async ({ page }) => {
  test.setTimeout(90_000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, 'editor');
  await page.goto('/admin/website?page=about');
  const frame = page.frameLocator('iframe[data-editor-frame]');
  await expect(frame.locator('html.cms-editing')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
  await frame.locator(`[data-cms-key="${KEY}"]`).tap();
  const field = page.locator(`[data-editor-panel] [data-field="${KEY}"]`);
  const pad = field.locator('.editor-framing__pad');
  const words = field.locator('.editor-framing__words');
  await expect(pad).toBeVisible();
  const wordsBefore = await words.textContent();
  const draftBefore = await draftOf();

  // A swipe up that starts on the picture: the page scrolls; the framing and the
  // draft stay as they were (the autosave waits 800 ms, so wait past it).
  await pad.scrollIntoViewIfNeeded();
  const box = await pad.boundingBox();
  const viewport = page.viewportSize();
  const startY = Math.min(viewport.height - 10, box.y + box.height * 0.8);
  const cdp = await page.context().newCDPSession(page);
  const before = await scrolled(page);
  await swipe(page, cdp, box.x + box.width * 0.5, startY, -Math.min(200, startY - 10));
  await expect.poll(() => scrolled(page)).toBeGreaterThan(before + 40);
  await page.waitForTimeout(1500);
  await expect(words).toHaveText(wordsBefore);
  await expect(field.locator('.editor-status')).not.toHaveText(/Saved as a draft/);
  await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
  expect(await draftOf()).toBe(draftBefore);

  // A sideways swipe is not a tap either.
  await pad.scrollIntoViewIfNeeded();
  const side = await pad.boundingBox();
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: side.x + side.width * 0.2, y: side.y + side.height * 0.5 }] });
  for (let i = 1; i <= 5; i += 1) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: side.x + side.width * (0.2 + 0.1 * i), y: side.y + side.height * 0.5 }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(1200);
  await expect(words).toHaveText(wordsBefore);
  expect(await draftOf()).toBe(draftBefore);

  // A tap sets the point there, saved as a draft like any framing.
  const tapAt = await pad.boundingBox();
  await page.touchscreen.tap(tapAt.x + tapAt.width * 0.2, tapAt.y + tapAt.height * 0.3);
  await expect(words).toContainText('towards the left, towards the top');
  await expect(pad).toBeFocused();
  await expect(field.locator('.editor-status')).toHaveText('Saved as a draft');
  await expect(page.locator('[data-editor-unpublished]')).toHaveText('1 unpublished change');

  // Throw the draft away again (More → Undo my changes).
  await field.locator('summary.editor-more__summary').tap();
  await field.getByRole('button', { name: 'Undo my changes' }).tap();
  await page.locator('[data-confirm-ok]').tap();
  await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
  expect(errors).toEqual([]);
});
