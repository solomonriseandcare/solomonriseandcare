// Final sweep, dates and time zones (hunt "time", 2026-12-03): the one fix only a browser
// shows. The Website editor's "Earlier versions" list prints when each version was saved
// on the staff clock, like every other admin screen (Activity, Inquiries, Team), not in
// the reading browser's own zone (public/js/admin/editor.js formatWhen, with the zone
// from the page's editor data).
//
// Set-up: the admin test account in a desktop context whose browser clock is Denver's,
// while the seeded staff time zone is Honiara's (18 hours apart, so the two clocks never
// print the same time). The test saves a draft of Home's headline, reads the version list,
// then undoes the draft, so Home is left as seeded for the specs that run after it.

import { test, expect, devices } from '@playwright/test';
import { signIn } from './helpers/auth.js';

const HEADLINE_KEY = 'home.hero.title_word_1';
const STAFF_TZ = 'Pacific/Guadalcanal';

test('the editor’s version list gives save times on the staff clock, not the browser’s', async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ ...devices['Desktop Chrome'], baseURL, timezoneId: 'America/Denver' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const user = await signIn(page, 'admin');
    await page.goto('/admin/website?page=home');
    const frame = page.frameLocator('iframe[data-editor-frame]');
    await expect(frame.locator('html.cms-editing')).toHaveCount(1, { timeout: 15_000 });
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');

    // A draft of the headline, so the list has a version saved just now.
    await frame.locator(`[data-cms-key="${HEADLINE_KEY}"]`).first().click();
    const block = page.locator(`[data-editor-panel] [data-field="${HEADLINE_KEY}"]`);
    const text = block.getByLabel('Text', { exact: true });
    const before = await text.inputValue();
    await text.fill(`${before} again`);
    await expect(block.locator('.editor-status')).toHaveText('Saved as a draft');

    await block.locator('details.editor-more > summary').click();
    await block.getByRole('button', { name: 'Earlier versions' }).click();
    const first = block.locator('.editor-versions__item').first();
    await expect(first.locator('.badge--waiting')).toHaveText('Draft');

    // What the server says about that version, printed on the staff clock as the rest of
    // the admin does (src/admin/format.js dateTimeFormat).
    const { versions } = await page.evaluate(async (key) => (await fetch(`/api/admin/content/blocks/${encodeURIComponent(key)}/versions`, { headers: { Accept: 'application/json' } })).json(), HEADLINE_KEY);
    // Spaces are compared as plain spaces: ICU may put a narrow no-break space before PM.
    const plain = (s) => s.replace(/\s/g, ' ');
    const staffClock = new Intl.DateTimeFormat('en-US', { timeZone: STAFF_TZ, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(versions[0].savedAt));
    const shown = plain(await first.locator('.field__help').innerText());
    expect(shown, 'who saved it, then when on the staff clock').toBe(plain(`${user.displayName}, ${staffClock}`));

    // Put Home back: undo the draft (its version row stays in the history).
    await block.getByRole('button', { name: 'Undo my changes' }).click();
    const confirm = page.locator('#admin-confirm');
    await expect(confirm).toBeVisible();
    await confirm.locator('[data-confirm-ok]').click();
    await expect(block.locator('.editor-status')).toHaveText('Changes undone. This shows the published version again.');
    await expect(text).toHaveValue(before);
    await expect(page.locator('[data-editor-unpublished]')).toHaveText('Up to date');
    expect(errors, 'no script errors in the editor').toEqual([]);
  } finally {
    await context.close();
  }
});
