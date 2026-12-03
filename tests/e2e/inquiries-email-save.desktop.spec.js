// The Save glitch on an automatic email (FINAL_POLISH_PROMPT R9), as a regression test.
// Reproduced first on a throwaway database (NOTES/lanes/inbox.md): Save did save, but
// the "Saved." line was drawn at the top of a long page while the browser jumped to the
// editor at the bottom, so the screen flashed and looked unchanged; Enter in Subject
// pressed the first submit button, Preview, which saved nothing and redrew the page at
// the top with the editor out of sight. The fix gives the editor its own screen, makes
// Save the first (default) button and puts the status line beside it.
//
// Both tests ran red on the unfixed lane branch and green after (NOTES/lanes/inbox.md).
// Desktop, as staff use it; the database is only read, to check what is in use.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';

test.afterAll(closeDb);

const TEMPLATE = 'inquiry_auto_reply';
const SUBJECT = `emails.${TEMPLATE}.subject`;

/** The subject the next email will use (what getTemplateText reads: the published version). */
// Read from the database rather than the page, because the bug was a page that looked
// saved (or unsaved) whatever the server had stored.
async function subjectInUse() {
  const [row] = await query(
    `select v.text_value from content_blocks b join content_versions v on v.id = b.published_version_id where b.key = $1`,
    [SUBJECT],
  );
  return row?.text_value ?? null;
}

// Open the email's own editing screen from the list and check the Subject box is in view
// without scrolling (the original bug hid the editor below the fold).
async function openEditor(page) {
  await page.goto('/admin/inquiries/emails');
  const navigated = page.waitForEvent('framenavigated', { predicate: (f) => f === page.mainFrame() });
  await page.locator(`a[href^="/admin/inquiries/emails/${TEMPLATE}"]`).first().click();
  await navigated;
  await page.waitForLoadState();
  await expect(page.locator(`input[name="${SUBJECT}"]`)).toBeInViewport();
}

test.describe('saving an automatic email’s words (R9)', () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, 'admin');
  });

  test('Save: "Saved" shows where the person is looking, and the new words are in use', async ({ page }) => {
    await openEditor(page);
    const words = `Thank you for writing to SRCA ${Date.now()}`;
    await page.locator(`input[name="${SUBJECT}"]`).fill(words);
    const navigated = page.waitForEvent('framenavigated', { predicate: (f) => f === page.mainFrame() });
    await page.locator('form[data-email-form]').getByRole('button', { name: 'Save', exact: true }).click();
    await navigated;
    await page.waitForLoadState();
    await expect(page.getByText('Saved. The next emails use these words.').first()).toBeInViewport();
    expect(await subjectInUse()).toBe(words);
    await expect(page.locator(`input[name="${SUBJECT}"]`)).toHaveValue(words);
  });

  // Enter in a text box presses the form's first submit button. Before the fix that was
  // Preview, which saved nothing; now Save comes first in the form.
  test('Enter in Subject saves (Save is the default button) and says so in view', async ({ page }) => {
    await openEditor(page);
    const words = `Thanks from SRCA ${Date.now()}`;
    const subject = page.locator(`input[name="${SUBJECT}"]`);
    await subject.fill(words);
    const navigated = page.waitForEvent('framenavigated', { predicate: (f) => f === page.mainFrame() });
    await subject.press('Enter');
    await navigated;
    await page.waitForLoadState();
    expect(await subjectInUse(), 'Enter saved the words').toBe(words);
    await expect(page.getByText('Saved. The next emails use these words.').first()).toBeInViewport();
  });
});
