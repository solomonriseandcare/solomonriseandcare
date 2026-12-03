// Per-check-in indicators (2026-12-03): on the project page each Entry check-in asks
// for all the indicators in What workers report, or only the ones ticked on its row
// ("Only these"). The row's list offers only indicators ticked in What workers report
// (project-page.js syncCheckinIndicators), a Story hides the choice, and Save stores the
// check-in's own list (project_checkin_rule_metrics). The phone side (the form for that
// check-in shows only those boxes, and the × brings the rest back) is in
// field-checkins.spec.js.

import { test, expect } from '@playwright/test';
import { createProject, staffSession } from './helpers/admin.js';
import { seriousViolations } from './helpers/axe.js';
import { query, closeDb } from './helpers/db.js';

test.afterAll(closeDb);

test('an Entry check-in asks for only the indicators ticked on its row', async ({ browser, baseURL }) => {
  test.slow();
  const admin = await staffSession(browser, 'admin', { baseURL });
  const page = admin.page;
  try {
    const today = new Date().toISOString().slice(0, 10);
    const { id } = await createProject(page, { name: `Check-in indicators e2e ${Date.now()}`, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Honiara', startDate: today });
    await page.goto(`/admin/projects/${id}`);
    const boxes = page.locator('[data-ind-check]');
    const [a, b, c] = await boxes.evaluateAll((els) => els.slice(0, 3).map((el) => el.value));
    await page.locator(`#ind-${a}`).check();
    await page.locator(`#ind-${b}`).check();

    const row = page.locator('[data-ck-row]').first();
    // All is the default, and the list stays closed.
    await expect(row.locator('#ckIndAll-1')).toBeChecked();
    await expect(row.locator('[data-ck-ind-list]')).toBeHidden();
    await row.locator('#ckIndPick-1').check();
    await expect(row.locator('[data-ck-ind-list]')).toBeVisible();
    // Only the indicators ticked in What workers report are offered.
    await expect(row.locator(`#ckInd-1-${a}`)).toBeVisible();
    await expect(row.locator(`#ckInd-1-${b}`)).toBeVisible();
    await expect(row.locator(`#ckInd-1-${c}`)).toBeHidden();
    await page.locator(`#ind-${c}`).check();
    await expect(row.locator(`#ckInd-1-${c}`)).toBeVisible();
    await page.locator(`#ind-${c}`).uncheck();
    await expect(row.locator(`#ckInd-1-${c}`)).toBeHidden();
    // A Story asks for no numbers: the choice goes while it is a Story.
    await row.locator('[data-ck-type]').selectOption('story');
    await expect(row.locator('[data-ck-inds-field]')).toBeHidden();
    await row.locator('[data-ck-type]').selectOption('entry');
    await expect(row.locator('[data-ck-inds-field]')).toBeVisible();

    await row.locator(`#ckInd-1-${b}`).check();
    expect(await seriousViolations(page), 'axe on the page with the choice open').toEqual([]);
    await page.locator('.proj-savebar button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname === `/admin/projects/${id}`);
    await expect(page.locator('#form-errors')).toHaveCount(0);
    const rules = await query(
      `select r.id, array(select m.metric_definition_id::text from project_checkin_rule_metrics m where m.rule_id = r.id) as ids
         from project_checkin_rules r where r.project_id = $1 and r.is_active`,
      [id],
    );
    expect(rules.map((r) => r.ids)).toEqual([[b]]);
    // Shown back as saved.
    await expect(page.locator('#ckIndPick-1')).toBeChecked();
    await expect(page.locator(`#ckInd-1-${b}`)).toBeChecked();
    await expect(page.locator(`#ckInd-1-${a}`)).not.toBeChecked();
  } finally {
    await admin.close();
  }
});
