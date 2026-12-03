// Indicator adjustments in a browser (DECISIONS §158): an admin opens Data → Indicators,
// presses Adjust on a running-total indicator's project row, sees the live preview
// (public/js/admin/adjustments.js) change as they type, sends the adjustment for review,
// approves it from the entry page (an admin may approve their own, R20), and the
// indicator's reading in Data → Indicators drops by the amount.
//
// Set-up: a new Running total indicator made through + New indicator, and one approved
// field entry of 10 on a new live project, both written straight to the tables (the
// field app's part is tested elsewhere). The indicator is used afterwards, so Remove retires it.

import { test, expect } from '@playwright/test';
import { staffSession } from './helpers/admin.js';
import { query, closeDb } from './helpers/db.js';

test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });
test.afterAll(closeDb);

test('Data → Indicators → Adjust: the preview, Send for review, approve, the reading changes', async ({ browser, baseURL }, testInfo) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const label = `Households e2e ${Date.now()}`;
  let made = null;
  try {
    await page.goto('/admin/projects/tags');
    await page.locator('#indicators summary', { hasText: '+ New indicator' }).click();
    const add = page.locator('form[action="/admin/projects/indicators"]');
    await add.getByLabel('Name').fill(label);
    await add.getByLabel('Counted in').fill('households');
    await add.getByLabel('Running total').check();
    await add.getByRole('button', { name: 'Add indicator' }).click();
    await expect(page.locator('.toast__text')).toContainText('Indicator added');
    [made] = await query('select md.id from metric_definitions md join metric_definition_versions v on v.id = md.published_version_id where v.label = $1', [label]);

    // A live project that is not an example (not on the website), with one approved field
    // entry of 10.
    const [project] = await query(
      `insert into projects (slug, name, project_type_id, focus_area_id, province_id, area_label, public_lat, public_lon, status, start_date, is_published, is_example)
       select $1, $2, t.id, coalesce(t.default_focus_area_id, (select min(id) from focus_areas)), (select min(id) from provinces), 'E2E area', -9.43, 159.95, 'active', '2026-01-01', false, false
         from project_types t order by t.id limit 1
       returning id, name`,
      [`adj-e2e-${Date.now()}`, `Adjust e2e project ${Date.now()}`],
    );
    const [worker] = await query("select u.id from users u join user_roles ur on ur.user_id = u.id join roles r on r.id = ur.role_id where r.key = 'field' order by u.id limit 1");
    const [reviewer] = await query('select id from users where email = $1', [admin.user.email]);
    const [entry] = await query(
      `insert into field_reports (project_id, entry_type, submitted_by, device_created_at, visit_date, gps_status, status, reviewed_by, reviewed_at, client_app_version)
       values ($1, 'visit', $2, now(), srca_today() - 3, 'skipped', 'approved', $3, now(), 'e2e') returning id`,
      [project.id, worker.id, reviewer.id],
    );
    await query('insert into field_metric_values (report_id, metric_definition_id, value) values ($1, $2, 10)', [entry.id, made.id]);

    // Data → Indicators: the indicator's project row has Adjust.
    await page.goto(`/admin/data?q=${encodeURIComponent(label)}#indicators`);
    const block = page.locator('li.ind', { has: page.getByRole('heading', { name: label }) });
    await expect(block.locator('.ind__now')).toContainText('10');
    await block.locator('summary').click();
    await block.getByRole('link', { name: `Adjust ${label} for ${project.name}` }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/projects/indicators/${made.id}/adjust\\?project=${project.id}$`));
    await expect(page.getByLabel('Project')).toHaveValue(String(project.id));

    // The live preview follows the amount.
    await page.getByLabel('Take off').check();
    await page.getByLabel('Amount (households)').fill('4');
    const preview = page.locator('#adj-preview');
    await expect(preview).toContainText(`${project.name}: 10 → 6 households. SRCA total: 10 → 6 (after approval).`);
    await page.getByLabel('Amount (households)').fill('12');
    await expect(preview).toContainText(`That would take ${project.name} below 0 (it has 10).`);
    await page.getByLabel('Amount (households)').fill('4');
    await expect(preview).toContainText('10 → 6');
    await page.getByLabel('Reason').fill('Four households were counted twice in the last visits.');
    await page.screenshot({ path: testInfo.outputPath('adjust-form.png'), fullPage: true });
    await page.getByRole('button', { name: 'Send for review' }).click();

    // The entry page: Adjustment, the signed amount, the reason; approve it.
    await expect(page.locator('.toast__text')).toContainText('Adjustment sent for review. It counts once it is approved.');
    const adjustment = page.locator('[data-adjustment]');
    await expect(adjustment).toContainText('−4 households');
    await expect(adjustment).toContainText('Four households were counted twice');
    await page.screenshot({ path: testInfo.outputPath('adjust-entry.png'), fullPage: true });
    await page.locator('#decide').getByRole('button', { name: 'Approve' }).click();
    await expect(page.locator('.toast__text')).toBeVisible();
    const [row] = await query("select status from field_reports where entry_type = 'adjustment' and project_id = $1 order by received_at desc limit 1", [project.id]);
    expect(row.status).toBe('approved');

    // The reading in Data → Indicators is now 6.
    await page.goto(`/admin/data?q=${encodeURIComponent(label)}#indicators`);
    await expect(page.locator('li.ind', { has: page.getByRole('heading', { name: label }) }).locator('.ind__now')).toContainText('6');
  } finally {
    if (made) {
      const { csrfToken } = await (await page.request.get('/api/auth/session')).json();
      await page.request.post(`/admin/projects/indicators/${made.id}/remove`, { form: { _csrf: csrfToken }, headers: { Origin: baseURL }, maxRedirects: 0 });
    }
    await admin.close();
  }
});
