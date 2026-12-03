// Team, University board, Activity history and Settings in a real browser (brief §2.6-
// §2.8, §2.11), on a phone ("Pixel 7"): no serious axe findings on each screen with its
// panel open, no page wider than the screen, People and Field app help open in the detail
// dialog (final polish R24, R25, D3: by click and by Enter, focus to the heading and back
// to the row, Escape, a click outside and Back close it, the outcome said inside it),
// Display applies at once, and without JavaScript the tabs, panels and Save buttons
// still work.
//
// Set-up: the run's shared server and database. Most tests sign in as the admin test
// account through /login and /mfa; the Display test uses the editor so its text-size and
// contrast choices land on a different person. The demo seed's field app help message
// (HELP_ID) is the one message every help test opens. Tests that change shared state
// (Pin, Display) put it back before they end, because later specs read the same rows.
// One test writes an audit_log row directly (see its own comment).

import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { seriousViolations, settle } from './helpers/axe.js';
import { query } from './helpers/db.js';

const HELP_ID = 'f4e10000-0000-4000-8000-000000000001'; // db/seed-demo.sql

// WCAG 1.4.10 (reflow): at 412 px no screen may need sideways scrolling.
async function expectNoSidewaysScroll(page) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  expect(scroll, 'page wider than the screen').toBeLessThanOrEqual(width);
}

// One screen: it opens (200), has finished its animations, has no serious or critical
// axe finding and fits the phone's width.
async function check(page, url) {
  const res = await page.goto(url);
  expect(res.status(), url).toBe(200);
  await settle(page);
  expect(await seriousViolations(page), url).toEqual([]);
  await expectNoSidewaysScroll(page);
}

// The rows to open (an application, an activity entry, a person) are read from the
// database so the check covers a screen with its detail panel open, not only the list.
test('every screen of the four areas passes axe and fits a phone', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin/team');
  await expect(page.locator('#admin-sidebar')).toHaveCount(1);
  const [app] = await query('select id from applications order by id limit 1');
  const [entry] = await query("select id from audit_log where action <> 'auth.login_success' order by id desc limit 1");
  const [person] = await query("select id from users where status = 'active' order by id limit 1");
  for (const url of [
    `/admin/team?person=${person.id}`,
    `/admin/team/help?message=${HELP_ID}`,
    app ? `/admin/board/applications/${app.id}` : '/admin/board/problems',
    '/admin/board/problems',
    `/admin/activity${entry ? `?entry=${entry.id}` : ''}`,
    '/admin/settings',
    '/admin/settings/notifications',
    '/admin/settings/display',
    '/admin/settings/organization',
    '/admin/settings/account/password',
  ]) {
    await check(page, url);
  }
});

// A refused invite comes back with the message next to the field it is about, and the
// field is marked aria-invalid so a screen reader announces it (WCAG 3.3.1).
test('the invite card shows its errors beside the fields', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin/team');
  await page.locator('#invite-email').fill('not an email');
  await page.getByRole('button', { name: 'Send invite' }).click();
  await expect(page.locator('#invite-email-error')).toHaveText('Enter a full email address, like name@example.org.');
  await expect(page.locator('#invite-email')).toHaveAttribute('aria-invalid', 'true');
  expect(await seriousViolations(page)).toEqual([]);
});

// Final polish R25 (Clint and Jaemin: "it should also just have a popup that shows that
// person. When clicked outside of the box it should go back to the page"): the person
// opens in the centred detail dialog.
test('a person opens in the dialog from the keyboard; focus lands on the name; Escape closes and focus goes back to the row', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin/team');
  const link = page.locator('a[data-dialog-link="person-dialog"]').first();
  await link.focus();
  await page.keyboard.press('Enter');
  const dialog = page.locator('dialog#person-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  await expect(dialog.locator('h2#person-title')).toBeFocused();
  await expect(page).toHaveURL(/\?person=\d+$/);
  await expect(link).toHaveAttribute('aria-current', 'true');
  expect(await seriousViolations(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveAttribute('open', '');
  await expect(link).toBeFocused();
  await expect(page).toHaveURL(/\/admin\/team$/);
});

// The dialog script listens to address changes. A same-page #fragment (the skip link, an
// in-page anchor) must not make it reload the list, and Back must close an open dialog
// without a reload either. `window.__stillHere` disappears if the page reloads.
test('a jump within the page (the skip link) does not reload a list page; Back closes the person', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin/team');
  await page.evaluate(() => {
    window.__stillHere = true;
  });
  await page.evaluate(() => {
    location.hash = '#invite';
  });
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.__stillHere === true), 'a fragment change must not reload').toBe(true);
  await page.locator('a[data-dialog-link="person-dialog"]').first().click();
  await expect(page.locator('dialog#person-dialog')).toHaveAttribute('open', '');
  await expect(page).toHaveURL(/\?person=\d+$/);
  await page.goBack();
  await expect(page.locator('dialog#person-dialog')).not.toHaveAttribute('open', '');
  await expect(page).toHaveURL(/\/admin\/team(#invite)?$/);
  expect(await page.evaluate(() => window.__stillHere === true), 'Back closed the dialog without a reload').toBe(true);
});

// At laptop width the dialog leaves room around it, so a click on the backdrop is
// possible and must close it.
test.describe('on a laptop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('a click outside the person closes it; its actions come back to it', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/team');
    const link = page.locator('a[data-dialog-link="person-dialog"]').nth(1);
    await link.click();
    const dialog = page.locator('dialog#person-dialog');
    await expect(dialog).toHaveAttribute('open', '');
    await page.mouse.click(20, 780);
    await expect(dialog).not.toHaveAttribute('open', '');
    await expect(link).toBeFocused();
  });
});

// Final polish R24 (Clint and Jaemin: "you should be able to click anywhere on that
// message box to open and review. When opening a message, it should just pop up with a
// box covering you screen for that message").
test('a field app help message opens full screen from anywhere on its row and by Enter; Escape and Back close it; focus returns', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin/team/help');
  const row = page.locator(`li[data-help-id="${HELP_ID}"]`);
  const link = row.locator('a.team-help-row__link');
  // A click on the excerpt (not the name) opens it: the link covers the row.
  const box = await row.locator('.team-help-row__meta').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const dialog = page.locator('dialog#help-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  await expect(dialog.locator('h2#message-title')).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`\\?message=${HELP_ID}$`));
  const size = await dialog.evaluate((d) => ({ w: d.getBoundingClientRect().width, h: d.getBoundingClientRect().height, vw: innerWidth, vh: innerHeight }));
  expect(size.w).toBeGreaterThanOrEqual(size.vw - 32);
  expect(size.h).toBeGreaterThanOrEqual(size.vh - 32);
  expect(await seriousViolations(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveAttribute('open', '');
  await expect(link).toBeFocused();

  await link.focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveAttribute('open', '');
  await page.goBack();
  await expect(dialog).not.toHaveAttribute('open', '');
  await expect(page).toHaveURL(/\/admin\/team\/help$/);
});

// Two things about the help dialog: an action (Pin) answers inside the dialog instead of
// closing it, and a reply typed in the box is autosaved as a draft that survives a
// reload and is deleted once the box is emptied (field_help_reply_drafts).
test('Pin comes back to the message with the outcome said inside the dialog; a typed reply is kept as a draft', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto(`/admin/team/help?message=${HELP_ID}`);
  const dialog = page.locator('dialog#help-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  const pin = dialog.getByRole('button', { name: /^(Pin|Unpin)$/ });
  const was = (await pin.textContent()).trim();
  await pin.click();
  await expect(dialog).toHaveAttribute('open', '');
  await expect(dialog.locator('[data-dialog-status]')).toContainText(was === 'Pin' ? 'Pinned' : 'Unpinned');
  // Put it back for the other specs.
  await dialog.getByRole('button', { name: was === 'Pin' ? 'Unpin' : 'Pin' }).click();
  await expect(dialog).toHaveAttribute('open', '');

  const reply = dialog.locator('#help-reply');
  // The autosave's outcome ("Draft saved." or "could not be saved") is a status message
  // a screen reader hears (WCAG 4.1.3), in the DOM even while empty.
  const draftStatus = dialog.locator('[data-draft-status]');
  await expect(draftStatus).toHaveAttribute('role', 'status');
  await expect(draftStatus).toHaveAttribute('aria-live', 'polite');
  await reply.fill('A reply typed in the end-to-end run');
  await expect(draftStatus).toHaveText('Draft saved.');
  await expect(dialog.getByRole('status').filter({ hasText: 'Draft saved.' })).toHaveCount(1);
  await page.reload();
  await expect(page.locator('dialog#help-dialog #help-reply')).toHaveValue('A reply typed in the end-to-end run');
  // Empty the box: the draft goes.
  await page.locator('dialog#help-dialog #help-reply').fill('');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await query('select count(*)::int as n from field_help_reply_drafts where message_id = $1', [HELP_ID]))[0].n).toBe(0);
});

// Opening a message marks it read. Mark as unread must close it, so that the act of
// looking does not mark it read again straight away.
test('Mark as unread goes back to the list, where the message stays unread', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto(`/admin/team/help?message=${HELP_ID}`);
  await page.locator('dialog#help-dialog').getByRole('button', { name: 'Mark as unread' }).click();
  await expect(page).toHaveURL(/\/admin\/team\/help$/);
  await expect(page.locator(`li[data-help-id="${HELP_ID}"]`)).toHaveClass(/is-unread/);
  await expect(page.locator(`li[data-help-id="${HELP_ID}"] .badge--dark`)).toHaveText('Unread');
  await expect(page.locator('dialog#help-dialog')).not.toHaveAttribute('open', '');
});

// Text size and high contrast change the page without a reload and are saved to the
// account, so the next page load (or another device) uses them.
test('Display applies at once and is remembered', async ({ page }) => {
  await signIn(page, 'editor');
  await page.goto('/admin/settings/display');
  await page.locator('label[for="text-size-large"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-text-size', 'large');
  await page.getByRole('switch', { name: 'High contrast' }).check();
  await expect(page.locator('html')).toHaveClass(/\bhc\b/);
  await expect(page.locator('[data-toast-region]').first()).toContainText('Saved');
  await page.reload();
  await expect(page.locator('#text-size-large')).toBeChecked();
  await expect(page.getByRole('switch', { name: 'High contrast' })).toBeChecked();
  // Back to the defaults for the other specs.
  await page.locator('label[for="text-size-normal"]').click();
  await page.getByRole('switch', { name: 'High contrast' }).uncheck();
  await expect(page.locator('html')).toHaveAttribute('data-text-size', 'normal');
});

// Every admin screen must work with scripts off (§9): tabs are links, the detail panel
// is drawn by the server from ?message=, and Save is an ordinary form POST.
test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('tabs, panels and Save buttons work', async ({ page }) => {
    await signIn(page, 'admin');
    await page.goto('/admin/team');
    await page.getByRole('link', { name: /Field app help/ }).click();
    await expect(page).toHaveURL(/\/admin\/team\/help$/);
    await page.locator(`a[href*="message=${HELP_ID}"]`).click();
    await expect(page.locator('[data-panel] #message-title')).toBeVisible();
    await page.goto('/admin/settings/notifications');
    await page.getByRole('switch', { name: 'University board applications' }).check();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page).toHaveURL(/\/admin\/settings\/notifications$/);
    await expect(page.getByRole('switch', { name: 'University board applications' })).toBeChecked();
  });
});

test('Activity: “Approved their own entry” lists an admin’s decision on their own entry with its badge, and passes axe (R54)', async ({ page }) => {
  // The one row this spec writes behind the app: the projects lane writes after.ownEntry
  // when an admin approves an entry they sent themselves, which needs a field entry by an
  // admin; the screen is what is checked here (the wording and filter in
  // tests/api/auth-final-polish.test.js).
  const [admin] = await query("select u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where r.key = 'admin' and u.status = 'active' order by u.id limit 1");
  const [row] = await query(
    `insert into audit_log (action, entity_type, entity_id, actor_user_id, after)
     values ('report.approve', 'field_report', $1, $2, $3) returning id`,
    [`e2e-own-${Date.now()}`, admin.id, JSON.stringify({ status: 'approved', ownEntry: true })],
  );
  await signIn(page, 'admin');
  await page.goto('/admin/activity');
  await page.locator('details.act-more > summary').click();
  const what = page.locator('#filter-what');
  await expect(what.locator('optgroup[label="Checks"] option[value="flag:own-entry"]')).toHaveText('Approved their own entry');
  await what.selectOption('flag:own-entry');
  await page.getByRole('button', { name: 'Show activity' }).click();
  await expect(page).toHaveURL(/\/admin\/activity\?(.+&)?what=flag%3Aown-entry/);
  await expect(page.locator('[data-activity-summary]')).toContainText('Approved their own entry');
  const item = page.locator(`li[data-activity-id="${row.id}"]`);
  await expect(item).toContainText('approved an entry they sent themselves');
  await expect(item.locator('.badge')).toHaveText('Their own entry');
  for (const text of await page.locator('li[data-activity-id]').allInnerTexts()) expect(text).toContain('Their own entry');
  await settle(page);
  expect(await seriousViolations(page)).toEqual([]);
  await expectNoSidewaysScroll(page);
});
