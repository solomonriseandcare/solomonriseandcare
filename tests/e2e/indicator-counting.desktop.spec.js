// A new indicator says how it counts (DECISIONS §157, Julian 2026-12-03): the part only a
// browser shows. Tags & indicators' + New indicator has "How it counts" (Running total /
// Active right now), the indicator's page has "Over what time", and on a project page
// "+ Add a new indicator" → "Add another" copies the How it counts choice into the new
// row, renumbered and back on the default (public/js/admin/project-page.js). The
// indicator made here is unused, so Remove deletes it at the end.

import { test, expect } from '@playwright/test';
import { staffSession } from './helpers/admin.js';
import { query, closeDb } from './helpers/db.js';

test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });
test.afterAll(closeDb);

test('+ New indicator: Active right now makes a latest indicator; its page shows Over what time; project rows copy the choice', async ({ browser, baseURL }, testInfo) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const label = `Stations working e2e ${Date.now()}`;
  let made = null;
  try {
    await page.goto('/admin/projects/tags');
    await page.locator('#indicators summary', { hasText: '+ New indicator' }).click();
    const add = page.locator('form[action="/admin/projects/indicators"]');
    await expect(add.getByRole('group', { name: 'How it counts' })).toBeVisible();
    await expect(add.getByLabel('Running total')).toBeChecked();
    await add.getByLabel('Name').fill(label);
    await add.getByLabel('Counted in').fill('stations');
    await add.getByLabel('Active right now').check();
    await page.screenshot({ path: testInfo.outputPath('new-indicator.png'), fullPage: false });
    await add.getByRole('button', { name: 'Add indicator' }).click();
    await expect(page.locator('.toast__text')).toContainText('Indicator added');

    [made] = await query(
      `select md.id, md.aggregation, md.period from metric_definitions md
       join metric_definition_versions v on v.id = md.published_version_id where v.label = $1`,
      [label],
    );
    expect(made.aggregation).toBe('latest');
    expect(made.period).toBe('all_time');

    await page.goto(`/admin/projects/indicators/${made.id}`);
    await expect(page.getByRole('group', { name: 'Over what time' })).toBeVisible();
    await expect(page.getByLabel('All time')).toBeChecked();
    await expect(page.getByLabel('Use the latest entry')).toBeChecked();
    await page.screenshot({ path: testInfo.outputPath('indicator-page.png'), fullPage: true });

    const [project] = await query('select id from projects where deleted_at is null order by id limit 1');
    await page.goto(`/admin/projects/${project.id}#indicators`);
    await page.locator('#proj-new-ind summary').click();
    await expect(page.locator('#newIndCount-1')).toBeVisible();
    await page.locator('#newIndCount-1').selectOption('active_now');
    await expect(page.locator('label[for="newIndCount-1"]')).toHaveText('How it counts');
    // One at a time, with its own Save indicator / Cancel (2026-12-03).
    await expect(page.locator('[data-add-ind-row]')).toBeHidden();
    await expect(page.locator('#proj-new-ind').getByRole('button', { name: 'Save indicator' })).toBeVisible();
    await expect(page.locator('#proj-new-ind').getByRole('button', { name: 'Cancel' })).toBeVisible();
    await page.locator('#proj-new-ind').screenshot({ path: testInfo.outputPath('project-new-indicator.png') });
  } finally {
    if (made) {
      const { csrfToken } = await (await page.request.get('/api/auth/session')).json();
      const res = await page.request.post(`/admin/projects/indicators/${made.id}/remove`, { form: { _csrf: csrfToken }, headers: { Origin: baseURL }, maxRedirects: 0 });
      expect(res.status()).toBe(303);
    }
    await admin.close();
  }
});
