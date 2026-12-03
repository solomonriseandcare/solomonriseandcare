// Regression checks from the overnight sweep of the public site's scripts, in a real
// browser (only a browser runs public/js/site/share.js):
//   - Copy link when the browser refuses the clipboard write (a WebView or a browser
//     setting that denies it): the link box that the script hid comes back, with the link
//     in focus and selected, so the visitor can still copy it by hand and a screen reader
//     announces the labelled field ("Link to share").

import { test, expect } from '@playwright/test';

test('Copy link: when the clipboard write is refused, the link box comes back, focused and selected', async ({ page }) => {
  // A clipboard that exists (so the script offers Copy link) but refuses every write.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError')) },
    });
  });
  await page.goto('/about');
  const share = page.locator('footer [data-share]');
  const copy = share.locator('button[data-share-copy]');
  const input = share.locator('#share-link');
  await copy.scrollIntoViewIfNeeded();
  await expect(copy).toBeVisible();
  // Hidden while Copy link is on offer...
  await expect(input).toBeHidden();
  await copy.click();
  // ...and back once the copy fails: visible, focused, the whole link selected.
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  const link = await input.inputValue();
  expect(link).toMatch(/^https?:\/\//);
  const selected = await input.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd));
  expect(selected).toBe(link);
  // Nothing claims the link was copied.
  await expect(share.locator('[data-share-status]')).not.toHaveText('Link copied');
});
