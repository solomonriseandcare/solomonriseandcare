// Regression test from the overnight sweep of Team (area "team-activity", finding 3):
// the reply draft autosave in Field app help reads the server's answer. When the server
// keeps nothing because this admin has replied since the page was drawn (another tab),
// it answers 200 {saved: false, replied: true}; the status line must not say "Draft
// saved." then. The answer is stubbed with page.route, so nothing is stored and the
// demo message is left as it was for the other specs.

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';

const HELP_ID = 'f4e10000-0000-4000-8000-000000000001'; // db/seed-demo.sql

test('a draft the server refused because this admin replied since is not called saved', async ({ page }) => {
  await signIn(page, 'admin');
  let answered = 0;
  await page.route(`**/admin/team/help/${HELP_ID}/draft`, (route) => {
    answered += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ saved: false, deleted: false, replied: true }) });
  });
  await page.goto(`/admin/team/help?message=${HELP_ID}`);
  const dialog = page.locator('dialog#help-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  const reply = dialog.locator('#help-reply');
  const start = await reply.inputValue();
  const status = dialog.locator('[data-draft-status]');

  await reply.fill('A follow-up typed in a tab drawn before the reply was sent');
  await expect.poll(() => answered).toBeGreaterThan(0);
  await expect(status).toHaveText('You have replied since this page was opened, so this text was not kept as a draft. Reload the page to continue.');
  await expect(status).not.toHaveText('Draft saved.');

  // Put the box back as it was, so nothing is saved as the page goes away.
  await reply.fill(start);
});
