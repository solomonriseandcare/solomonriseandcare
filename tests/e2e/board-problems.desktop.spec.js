// University board → Open problems in a real browser (FINAL_POLISH_PROMPT R28, R29):
//
//   - the old Applications address (/admin/board, with ?app= and ?problem=) lands on
//     Open problems, the application's page or the problem's page; the sidebar opens
//     Open problems; a problem's page lists its applications, and an application's
//     back link returns there;
//   - a new problem offers no Archived status; Edit opens the problem's form;
//   - Select more with the keyboard alone (tests/e2e/helpers/select-more.js): Archive
//     two closed problems from the list (Archive skips drafts, as the row does), then
//     Unarchive them from the Archived view (back as closed, as they were), with axe
//     and the 24 px target check on ?select=1 at phone and desktop widths.
//
// The problems it changes are its own, made Closed through the New problem form (no
// dates, so no other spec lists them as open); the seeded example problems (which the
// university spec applies to) are only read, and the run's own problems end archived,
// so no other spec sees their pages on the website.
//
// Set-up: the admin test account; RUN tags this run's problem titles. Archive is a
// reversible status ('archived'), not a delete, which is why the test can unarchive
// and check the problems come back exactly as they were (closed).

import { test, expect } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { signIn } from './helpers/auth.js';
import { seriousViolations } from './helpers/axe.js';
import { query, closeDb } from './helpers/db.js';
import { selectMoreKeyboard, selectMoreDone, selectMoreAxe, tabTo } from './helpers/select-more.js';

test.afterAll(closeDb);

const RUN = randomBytes(3).toString('hex');

/** + New problem, saved Closed (Select more's Archive takes closed problems); returns its id. */
async function newClosed(page, title) {
  await page.goto('/admin/board/problems/new');
  await page.locator('#problem-title').fill(title);
  await page.locator('#problem-summary').fill('A short summary for the board spec.');
  await page.locator('#problem-details').fill('Details for the board spec.');
  await page.locator('#problem-pillar').selectOption({ index: 1 });
  await expect(page.locator('#problem-status-draft')).toBeChecked();
  await page.locator('#problem-status-closed').check();
  await Promise.all([page.waitForURL(/\/admin\/board\/problems\/\d+/), page.getByRole('button', { name: 'Save as a draft' }).click()]);
  return Number(/\/problems\/(\d+)/.exec(page.url())[1]);
}

// Old bookmarks and email links still work: /admin/board with ?problem= or ?app=
// redirects to the new pages, so a link in an old notification email is never a dead
// end. Skipped when the seed has no application to follow.
test('the board opens on Open problems; each problem lists its applications; old addresses land on the new pages', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin/board');
  await expect(page).toHaveURL(/\/admin\/board\/problems$/);
  await expect(page.locator('main#main h1')).toHaveText('University board');
  await expect(page.locator('#admin-sidebar [data-admin-area="board"]')).toHaveAttribute('href', '/admin/board/problems');
  await expect(page.locator('#admin-sidebar [data-admin-area="board"] .side-badge')).toHaveCount(0);
  await expect(page.locator('[data-board-totals]')).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);

  const [app] = await query('select a.id, a.problem_id, a.team_name from applications a order by a.id limit 1');
  test.skip(!app, 'the seed has applications');
  await page.goto(`/admin/board?problem=${app.problem_id}`);
  await expect(page).toHaveURL(new RegExp(`/admin/board/problems/${app.problem_id}#applications$`));
  const row = page.locator(`#applications tr[data-application-id="${app.id}"]`);
  await expect(row).toContainText(app.team_name);
  expect(await seriousViolations(page)).toEqual([]);
  await Promise.all([page.waitForURL(new RegExp(`/admin/board/applications/${app.id}$`)), row.getByRole('link', { name: app.team_name }).click()]);
  await Promise.all([page.waitForURL(new RegExp(`/admin/board/problems/${app.problem_id}#applications$`)), page.locator('.page-header__back').click()]);

  await page.goto(`/admin/board?app=${app.id}`);
  await expect(page).toHaveURL(new RegExp(`/admin/board/applications/${app.id}$`));
});

// A brand-new problem cannot be created archived (only an existing one can be archived),
// so the new form offers three statuses and the edit form four.
test('a new problem has no Archived choice; Edit opens the form; Select more archives and unarchives with the keyboard', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, 'admin');
  await page.goto('/admin/board/problems/new');
  await expect(page.locator('input[name="status"]')).toHaveCount(3);
  await expect(page.locator('#problem-status-archived')).toHaveCount(0);

  const titles = [`Board spec ${RUN} first`, `Board spec ${RUN} second`];
  const ids = [];
  for (const t of titles) ids.push(await newClosed(page, t));
  // The edit form keeps Archived.
  await expect(page.locator('#problem-status-archived')).toHaveCount(1);

  // Edit, from the list's row.
  await page.goto('/admin/board/problems');
  const editLink = page.locator(`tr[data-problem-id="${ids[0]}"] [data-problem-edit]`);
  await expect(editLink).toHaveAccessibleName(`Edit: ${titles[0]}`);
  await Promise.all([page.waitForURL(new RegExp(`/admin/board/problems/${ids[0]}#details$`)), editLink.click()]);
  await expect(page.locator('#problem-title')).toHaveValue(titles[0]);

  // Select more on the list, keyboard only: tick this run's two problems, Archive, confirm.
  // (The helper ticks the first boxes in order; the seeded open problems come first and
  // must stay open, so the two boxes are reached by their labels here.)
  await page.goto('/admin/board/problems');
  await page.locator('body').focus();
  await tabTo(page, 'button[data-select-toggle]');
  await page.keyboard.press('Space');
  await expect(page.locator('form[data-bulk-bar]')).toBeVisible();
  for (const t of titles) {
    await tabTo(page, `input[data-select-item]:not(:checked)[value="${ids[titles.indexOf(t)]}"]`);
    await page.keyboard.press('Space');
  }
  await expect(page.locator('form[data-bulk-bar] [data-bulk-count]')).toHaveText('2 selected');
  await tabTo(page, 'form[data-bulk-bar] button[data-bulk-action][value="archive"]');
  await page.keyboard.press('Enter');
  await expect(page.locator('#admin-confirm')).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('[data-confirm-ok]')).toBeFocused();
  await Promise.all([page.waitForEvent('load'), page.keyboard.press('Enter')]);
  await expect(page.locator('[data-toast], .toast').first()).toContainText('2 archived.');
  const statuses = async () => (await query('select status from open_problems where id = any($1) order by id', [ids])).map((r) => r.status);
  expect(await statuses()).toEqual(['archived', 'archived']);
  await expect(page.locator(`tr[data-problem-id="${ids[0]}"]`)).toHaveCount(0);

  // The Archived view: only archived problems (this run's two, in a fresh database).
  const archivedCount = (await query("select count(*)::int as n from open_problems where status = 'archived'"))[0].n;
  await expect(page.locator('[data-problems-view="archived"]')).toHaveText(`Archived (${archivedCount})`);
  expect(await selectMoreAxe(page, '/admin/board/problems?show=archived')).toEqual([]);
  expect(await selectMoreAxe(page, '/admin/board/problems')).toEqual([]);

  // The shared keyboard helper ticks the first boxes it reaches, which is only safe when
  // this run's two problems are the only archived ones (a fresh database). On a kept
  // database (E2E_KEEP_DB) the step is skipped rather than unarchiving someone else's.
  if (archivedCount === 2) {
    // The shared keyboard helper: Space on the toggle, two boxes, Enter on Unarchive.
    const done = await selectMoreKeyboard(page, { path: '/admin/board/problems?show=archived', action: 'unarchive', ticks: 2 });
    expect(done.focusHidden).toEqual([]);
    expect(done.ids.map(Number).sort((a, b) => a - b)).toEqual([...ids].sort((a, b) => a - b));
    await expect(page.locator('[data-toast], .toast').first()).toContainText('2 unarchived.');
    expect(await statuses()).toEqual(['closed', 'closed']);
    await expect(page).toHaveURL(/\/admin\/board\/problems\?show=archived$/);
  }

  // Done gives focus back to the toggle.
  await page.goto('/admin/board/problems?select=1');
  await page.locator(`input[data-select-item][value="${ids[0]}"]`).check();
  await selectMoreDone(page);

  // Leave this run's problems archived (off the website), through their rows' buttons.
  for (const id of ids) {
    const status = (await query('select status from open_problems where id = $1', [id]))[0].status;
    if (status !== 'closed') continue;
    await page.goto('/admin/board/problems');
    await page.locator(`tr[data-problem-id="${id}"] button`, { hasText: 'Archive' }).click();
    await expect(page.locator('#admin-confirm')).toBeVisible();
    await Promise.all([page.waitForEvent('load'), page.locator('[data-confirm-ok]').click()]);
  }
  expect(await statuses()).toEqual(['archived', 'archived']);
});
