// Select more in a real browser (FINAL_POLISH_PROMPT D1, R3), for every list that uses
// it: Messages, Contacts, All projects, Recently deleted, Open problems. Each lane calls
// these from its own area spec once its list is wired (markup:
// src/views/partials/admin/select-bar.ejs; script: public/js/admin/select-more.js).
//
//   import { selectMoreKeyboard, selectMoreAxe } from './helpers/select-more.js';
//
//   // Keyboard only: Tab to Select more, Space on it, Tab to two boxes and Space on
//   // each, Tab to the action and Enter (answering the confirm dialog with the
//   // keyboard when there is one), then the list comes back with the status line.
//   const done = await selectMoreKeyboard(page, { path: '/admin/inquiries', action: 'archive', ticks: 2 });
//   await expect(page.locator('[data-toast]')).toContainText('2 archived.');
//
//   // axe on ?select=1 (boxes, "Select all on this page" and the bar showing) at the
//   // phone and desktop widths, and every target at least 24 px.
//   expect(await selectMoreAxe(page, '/admin/inquiries')).toEqual([]);
//
// Neither helper signs in: start from a signed-in page (helpers/admin.js staffSession).

import { expect } from '@playwright/test';
import { seriousViolations, smallTargets, focusStop } from './axe.js';

/**
 * Press Tab until the focused element matches `selector` (at most `max` presses).
 * @param {import('@playwright/test').Page} page
 * @param {string} selector
 * @param {{max?: number, key?: string}} [opts]
 * @returns {Promise<number>} the presses it took
 */
export async function tabTo(page, selector, { max = 250, key = 'Tab' } = {}) {
  for (let i = 0; i <= max; i += 1) {
    if (await page.evaluate((sel) => Boolean(document.activeElement?.matches?.(sel)), selector)) return i;
    await page.keyboard.press(key);
  }
  throw new Error(`Tab never reached ${selector} in ${max} presses`);
}

/** The bar's live "N selected" words. */
const countWords = (page) => page.locator('form[data-bulk-bar] [data-bulk-count]');

/**
 * Select more with the keyboard alone, on the list at `path`.
 * @param {import('@playwright/test').Page} page
 * @param {{path: string, action?: string, to?: string, ticks?: number, dialog?: 'confirm'|'cancel'}} opts
 *   action  the bar button's value to press with Enter (none: stop after ticking)
 *   to      Messages' Move: the option to choose first (new | replied | spam)
 *   ticks   how many boxes to tick with Space (default 2)
 *   dialog  when the action asks first (shell.js's confirm dialog): answer it
 * @returns {Promise<{ids: string[], focusHidden: string[]}>} the ticked ids, and any box
 *   or action that Tab reached while it was covered by the sticky bar (WCAG 2.4.11)
 */
export async function selectMoreKeyboard(page, { path, action, to, ticks = 2, dialog = 'confirm' }) {
  const res = await page.goto(path);
  expect(res?.status(), `${path} opens`).toBe(200);
  const focusHidden = [];
  const note = async () => {
    const stop = await focusStop(page);
    if (stop && (stop.covered >= 5 || stop.offscreen)) focusHidden.push(stop.name);
  };

  // Off: the toggle is a button, not pressed; the boxes and the bar are hidden.
  const toggle = page.locator('button[data-select-toggle]');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('form[data-bulk-bar]')).toBeHidden();
  // Start the Tab walk from the top of the page, as a keyboard user arriving would.
  await page.locator('body').focus();
  await tabTo(page, 'button[data-select-toggle]');
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle).toHaveText(/Done/);
  await expect(page.locator('form[data-bulk-bar]')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('select'), 'the address keeps the state').toBe('1');

  // The actions say why they wait until something is ticked.
  const first = page.locator('form[data-bulk-bar] [data-bulk-action]').first();
  await expect(first).toHaveAttribute('aria-disabled', 'true');

  const ids = [];
  for (let n = 1; n <= ticks; n += 1) {
    await tabTo(page, 'input[data-select-item]:not(:checked)');
    await note();
    ids.push(await page.evaluate(() => document.activeElement.value));
    await page.keyboard.press('Space');
    await expect(countWords(page)).toHaveText(`${n} selected`);
  }
  await expect(first).not.toHaveAttribute('aria-disabled', 'true');
  expect(await page.locator('input[data-select-item]:checked').count()).toBe(ticks);
  expect(await page.locator('.is-ticked').count(), 'ticked rows are marked').toBe(ticks);

  if (!action) return { ids, focusHidden };

  if (to) {
    await tabTo(page, 'form[data-bulk-bar] select[name="to"]');
    await page.locator('form[data-bulk-bar] select[name="to"]').selectOption(to);
  }
  const button = `form[data-bulk-bar] button[data-bulk-action][value="${action}"]`;
  await tabTo(page, button);
  await note();
  const asks = await page.locator(button).getAttribute('data-confirm');
  if (asks) {
    // The question carries the count ("Archive 2 messages? …").
    expect(asks).toContain(String(ticks));
    await page.keyboard.press('Enter');
    const confirm = page.locator('#admin-confirm');
    await expect(confirm).toBeVisible();
    await expect(page.locator('[data-confirm-cancel]')).toBeFocused();
    if (dialog === 'cancel') {
      await page.keyboard.press('Escape');
      await expect(confirm).toBeHidden();
      return { ids, focusHidden };
    }
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('[data-confirm-ok]')).toBeFocused();
    await Promise.all([page.waitForEvent('load'), page.keyboard.press('Enter')]);
  } else {
    await Promise.all([page.waitForEvent('load'), page.keyboard.press('Enter')]);
  }
  return { ids, focusHidden };
}

/**
 * Turning selection off with Done gives focus back to the toggle and unticks everything.
 * @param {import('@playwright/test').Page} page  on a list with selection on
 */
export async function selectMoreDone(page) {
  await tabTo(page, 'form[data-bulk-bar] [data-select-done]');
  await page.keyboard.press('Enter');
  await expect(page.locator('button[data-select-toggle]')).toBeFocused();
  await expect(page.locator('button[data-select-toggle]')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('form[data-bulk-bar]')).toBeHidden();
  expect(await page.locator('input[data-select-item]:checked').count()).toBe(0);
}

/**
 * axe (serious and critical) and target size on `<path>?select=1`, with a box ticked so
 * the bar's actions are live, at a phone width and a desktop width. [] when clean.
 * @param {import('@playwright/test').Page} page
 * @param {string} path  the list's address (its own query allowed)
 * @returns {Promise<string[]>}
 */
export async function selectMoreAxe(page, path) {
  const url = new URL(path, 'http://admin.invalid');
  url.searchParams.set('select', '1');
  const target = `${url.pathname}${url.search}`;
  const problems = [];
  const before = page.viewportSize();
  for (const [label, size] of [
    ['phone', { width: 390, height: 844 }],
    ['desktop', { width: 1280, height: 800 }],
  ]) {
    await page.setViewportSize(size);
    const res = await page.goto(target);
    expect(res?.status(), `${target} opens`).toBe(200);
    await expect(page.locator('form[data-bulk-bar]')).toBeVisible();
    const box = page.locator('input[data-select-item]').first();
    if (await box.count()) await box.check();
    problems.push(...(await seriousViolations(page)).map((l) => `${label}: ${l}`));
    for (const t of await smallTargets(page, { min: 24 })) problems.push(`${label}: target smaller than 24×24 px: ${t}`);
  }
  if (before) await page.setViewportSize(before);
  return problems;
}
