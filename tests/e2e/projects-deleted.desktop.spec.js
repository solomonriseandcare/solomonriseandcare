// Final polish R17-R19 in a real browser: All projects' Select more with the keyboard
// (two projects on the website: the fresh-code confirmation page; every Delete but a
// draft's asks for it, so the bar has no dialog of its own), Recently deleted (Restore
// one, Delete one for good through its page), and a draft saved from + New project,
// listed in Drafts and added. axe and the 24 px target
// check on the lists with selection on, at phone and desktop width.
//
// Set-up: the admin test account in its own desktop context; the projects are made
// through the real + New project page (helpers/admin.js createProject, flagged as
// example data so they never reach public totals). A tag with the time keeps each run's
// projects apart, and the list is searched by it (?q=) so only they are ticked.

import { test, expect } from '@playwright/test';
import { createProject, staffSession } from './helpers/admin.js';
import { selectMoreAxe, selectMoreKeyboard } from './helpers/select-more.js';
import { seriousViolations, smallTargets, lines } from './helpers/axe.js';
import { query, closeDb } from './helpers/db.js';

test.afterAll(closeDb);

// Deleting a project is soft: it moves to Recently deleted, comes off the website and
// remembers that it was published (deleted_was_published), so Restore puts it back
// on the website as it was. "Delete for good" removes the row and needs its own
// confirmation page.
test('Select more → Delete, then Restore and Delete for good in Recently deleted', async ({ browser, baseURL }) => {
  test.slow();
  const admin = await staffSession(browser, 'admin', { baseURL });
  const page = admin.page;
  try {
    const tag = `Deleted e2e ${Date.now()}`;
    const today = new Date().toISOString().slice(0, 10);
    const a = await createProject(page, { name: `${tag} A`, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Honiara', startDate: today });
    const b = await createProject(page, { name: `${tag} B`, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Honiara', startDate: today });
    const list = `/admin/projects?q=${encodeURIComponent(tag)}`;

    // Keyboard only: two projects on the website need the confirmation page (D1, R17).
    const { focusHidden } = await selectMoreKeyboard(page, { path: list, action: 'delete', ticks: 2 });
    expect(focusHidden, 'nothing Tab reached was under the sticky bar').toEqual([]);
    await expect(page).toHaveURL(/\/admin\/projects\/bulk\/confirm\?action=delete/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Delete 2 projects?');
    await expect(page.locator('.bulk-confirm__list li')).toHaveText([`${tag} A`, `${tag} B`]);
    await expect(page.getByRole('link', { name: 'Cancel' })).toBeFocused();
    await Promise.all([page.waitForURL((u) => u.pathname === '/admin/projects'), page.getByRole('button', { name: 'Delete 2 projects' }).click()]);
    await expect(page.locator('.toast__text').first()).toHaveText('2 deleted.');
    const rows = await query('select id, deleted_at, is_published, deleted_was_published from projects where id = any($1::bigint[]) order by id', [[a.id, b.id]]);
    expect(rows.every((r) => r.deleted_at && r.is_published === false && r.deleted_was_published === true)).toBe(true);

    // Recently deleted: Restore A (back on the website), Delete B for good.
    await page.goto('/admin/projects/deleted');
    await expect(page.getByRole('link', { name: 'Recently deleted' })).toHaveAttribute('aria-current', 'page');
    const rowA = page.locator('tr', { hasText: `${tag} A` });
    await expect(rowA).toContainText('Deleted for good on');
    await Promise.all([page.waitForURL((u) => u.pathname === '/admin/projects/deleted'), rowA.getByRole('button', { name: /^Restore/ }).click()]);
    await expect(page.locator('.toast__text').first()).toContainText('1 restored.');
    expect((await query('select deleted_at, is_published from projects where id = $1', [a.id]))[0]).toEqual({ deleted_at: null, is_published: true });

    await page.locator('tr', { hasText: `${tag} B` }).getByRole('link', { name: /^Delete for good/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Delete 1 project for good?');
    await Promise.all([page.waitForURL((u) => u.pathname === '/admin/projects/deleted'), page.getByRole('button', { name: 'Delete 1 project for good' }).click()]);
    await expect(page.locator('.toast__text').first()).toHaveText('1 deleted for good.');
    expect(await query('select id from projects where id = $1', [b.id])).toEqual([]);

    // axe and targets with selection on, phone and desktop.
    expect(await selectMoreAxe(page, list)).toEqual([]);
    for (const path of ['/admin/projects/deleted', '/admin/projects/drafts']) {
      await page.goto(path);
      expect(lines(await seriousViolations(page)), `${path}: axe`).toEqual([]);
      expect(await smallTargets(page, { within: 'main' }), `${path}: target size`).toEqual([]);
    }
  } finally {
    await admin.close();
  }
});

// A draft can be saved before the form is complete; it cannot be published while it is
// a draft (the Published switch is disabled), it is listed under Drafts, and Add
// project turns it into a normal project that leaves the Drafts list.
test('Save as draft, find it in Drafts, then Add project', async ({ browser, baseURL }) => {
  test.slow();
  const admin = await staffSession(browser, 'admin', { baseURL });
  const page = admin.page;
  try {
    const name = `Draft e2e ${Date.now()}`;
    await page.goto('/admin/projects/new');
    await page.locator('#proj-name').fill(name);
    await page.locator('#proj-type').selectOption({ label: 'School / education' });
    await page.locator('#proj-province').selectOption({ label: 'Guadalcanal' });
    await page.locator('#proj-area').fill('Honiara');
    await Promise.all([page.waitForURL((u) => /^\/admin\/projects\/\d+$/.test(u.pathname)), page.getByRole('button', { name: 'Save as draft' }).click()]);
    await expect(page.locator('.toast__text').first()).toContainText('Saved as a draft.');
    await expect(page.locator('.proj-head-badges')).toContainText('Draft');
    await expect(page.locator('#proj-published')).toBeDisabled();
    const id = Number(new URL(page.url()).pathname.split('/').pop());

    await page.goto('/admin/projects/drafts');
    await page.locator(`a[href="/admin/projects/${id}"]`, { hasText: 'Continue' }).click();
    await page.waitForURL((u) => u.pathname === `/admin/projects/${id}`);
    await Promise.all([page.waitForURL((u) => u.pathname === `/admin/projects/${id}`), page.getByRole('button', { name: 'Add project' }).click()]);
    await expect(page.locator('.toast__text').first()).toContainText('Project added.');
    expect((await query('select is_draft from projects where id = $1', [id]))[0].is_draft).toBe(false);
    await page.goto('/admin/projects/drafts');
    await expect(page.locator('main')).not.toContainText(name);
  } finally {
    await admin.close();
  }
});
