// Per-check-in indicators (2026-12-03): on the project page each Entry check-in asks
// for the indicators ticked on its row (just checkboxes; all ticked = everything in
// What workers report). The row's list offers only indicators ticked in What workers report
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
    // Just checkboxes, all ticked by default (no All / Only these radios).
    await expect(row.locator('input[type="radio"][name^="ckIndMode-"]')).toHaveCount(0);
    await expect(row.locator('[data-ck-ind-list]')).toBeVisible();
    await expect(row.locator(`#ckInd-1-${a}`)).toBeChecked();
    await expect(row.locator(`#ckInd-1-${b}`)).toBeChecked();
    // Only the indicators ticked in What workers report are offered.
    await expect(row.locator(`#ckInd-1-${a}`)).toBeVisible();
    await expect(row.locator(`#ckInd-1-${b}`)).toBeVisible();
    await expect(row.locator(`#ckInd-1-${c}`)).toBeHidden();
    // Ticking another in What workers report ticks it here too while all are ticked.
    await page.locator(`#ind-${c}`).check();
    await expect(row.locator(`#ckInd-1-${c}`)).toBeVisible();
    await expect(row.locator(`#ckInd-1-${c}`)).toBeChecked();
    await page.locator(`#ind-${c}`).uncheck();
    await expect(row.locator(`#ckInd-1-${c}`)).toBeHidden();
    // A Story asks for no numbers: the choice goes while it is a Story.
    await row.locator('[data-ck-type]').selectOption('story');
    await expect(row.locator('[data-ck-inds-field]')).toBeHidden();
    await row.locator('[data-ck-type]').selectOption('entry');
    await expect(row.locator('[data-ck-inds-field]')).toBeVisible();

    await row.locator(`#ckInd-1-${a}`).uncheck();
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
    await expect(page.locator(`#ckInd-1-${b}`)).toBeChecked();
    await expect(page.locator(`#ckInd-1-${a}`)).not.toBeChecked();
  } finally {
    await admin.close();
  }
});

// "+ Add a new indicator" (2026-12-03): its own Save indicator / Cancel, right under
// the list. Save creates it at once and adds it to the list (and the check-ins'
// boxes), ticked, without reloading; Cancel clears and closes.
test('a new indicator is saved or cancelled right in What workers report', async ({ browser, baseURL }) => {
  test.slow();
  const admin = await staffSession(browser, 'admin', { baseURL });
  const page = admin.page;
  try {
    const today = new Date().toISOString().slice(0, 10);
    const { id } = await createProject(page, { name: `Inline indicator e2e ${Date.now()}`, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Honiara', startDate: today });
    await page.goto(`/admin/projects/${id}`);
    const box = page.locator('[data-new-indicators]');
    const label = `Seedlings ${Date.now()}`;

    // Cancel: nothing is made, the fields are cleared and the box closes.
    await box.locator('summary').click();
    await page.locator('#newIndLabel-1').fill('Never mind');
    await box.getByRole('button', { name: 'Cancel' }).click();
    await expect(box).not.toHaveAttribute('open', '');
    expect((await query(`select count(*)::int as n from metric_definitions md join metric_definition_versions v on v.id = md.published_version_id where v.label = 'Never mind'`))[0].n).toBe(0);

    // Save: added to the list, ticked, with no page load.
    await box.locator('summary').click();
    await expect(page.locator('#newIndLabel-1')).toHaveValue('');
    await page.locator('#newIndLabel-1').fill(label);
    await page.locator('#newIndUnit-1').fill('seedlings');
    const loads = [];
    page.on('load', () => loads.push(1));
    await box.getByRole('button', { name: 'Save indicator' }).click();
    const row = page.locator('[data-ind-row]', { hasText: label });
    await expect(row).toBeVisible();
    await expect(row.locator('[data-ind-check]')).toBeChecked();
    await expect(box).not.toHaveAttribute('open', '');
    expect(loads).toEqual([]);
    const newId = await row.locator('[data-ind-check]').getAttribute('value');
    // The check-in's boxes offer it, ticked (the check-in asks for everything).
    const ck = page.locator('[data-ck-row]').first();
    await expect(ck.locator(`#ckInd-1-${newId}`)).toBeVisible();
    await expect(ck.locator(`#ckInd-1-${newId}`)).toBeChecked();
    expect(await seriousViolations(page), 'axe after adding inline').toEqual([]);

    // The page's Save keeps it on the project.
    await page.locator('.proj-savebar button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname === `/admin/projects/${id}`);
    await expect(page.locator('#form-errors')).toHaveCount(0);
    const on = await query('select 1 from project_indicators where project_id = $1 and metric_definition_id = $2', [id, newId]);
    expect(on.length).toBe(1);
  } finally {
    await admin.close();
  }
});
