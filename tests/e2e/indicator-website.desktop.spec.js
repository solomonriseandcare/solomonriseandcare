// DECISIONS §164: on the project page an indicator switched Off website stays off when it
// is unticked in What workers report (project_indicator_website_off) and comes back Off
// when it is ticked again. The row no longer warns that unticking republishes it. The
// public side and the no-JavaScript form are in tests/api/project-indicator-website.test.js.

import { test, expect } from '@playwright/test';
import { createProject, staffSession } from './helpers/admin.js';
import { seriousViolations } from './helpers/axe.js';
import { query, closeDb } from './helpers/db.js';

test.afterAll(closeDb);

test('unticking an indicator that is Off website keeps it off; ticking it again brings it back Off', async ({ browser, baseURL }) => {
  test.slow();
  const admin = await staffSession(browser, 'admin', { baseURL });
  const page = admin.page;
  const save = async () => {
    await page.locator('.proj-savebar button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname === `/admin/projects/${id}`);
    await expect(page.locator('#form-errors')).toHaveCount(0);
  };
  const today = new Date().toISOString().slice(0, 10);
  const { id } = await createProject(page, { name: `Website choice e2e ${Date.now()}`, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Honiara', startDate: today });
  try {
    await page.goto(`/admin/projects/${id}`);
    const [a, b] = await page.locator('[data-ind-check]').evaluateAll((els) => els.slice(0, 2).map((el) => el.value));
    await page.locator(`#ind-${a}`).check();
    await page.locator(`#ind-${b}`).check();
    await page.locator(`#web-${b}`).uncheck();
    await save();
    const rowsOf = async () => ({
      ticked: (await query('select metric_definition_id::text as m, on_website from project_indicators where project_id = $1 order by 1', [id])).map((r) => `${r.m}:${r.on_website}`),
      keptOff: (await query('select metric_definition_id::text as m from project_indicator_website_off where project_id = $1 order by 1', [id])).map((r) => r.m),
    });
    expect(await rowsOf()).toEqual({ ticked: [`${a}:true`, `${b}:false`].sort(), keptOff: [] });

    // Unticked: no warning any more, and the switch stays off after the Save.
    await page.locator(`#ind-${b}`).uncheck();
    await expect(page.locator('[data-ind-web-warn]')).toHaveCount(0);
    await expect(page.locator(`#web-${b}`)).not.toBeChecked();
    await save();
    expect(await rowsOf()).toEqual({ ticked: [`${a}:true`], keptOff: [b] });
    await expect(page.locator(`#ind-${b}`)).not.toBeChecked();
    await expect(page.locator(`#web-${b}`)).not.toBeChecked();
    expect(await seriousViolations(page), 'axe on the page').toEqual([]);

    // Ticked again: back Off.
    await page.locator(`#ind-${b}`).check();
    await expect(page.locator(`#web-${b}`)).not.toBeChecked();
    await save();
    expect(await rowsOf()).toEqual({ ticked: [`${a}:true`, `${b}:false`].sort(), keptOff: [] });

    // An unticked indicator switched on again is shown again: nothing kept.
    await page.locator(`#ind-${b}`).uncheck();
    await page.locator(`#web-${b}`).check();
    await save();
    expect(await rowsOf()).toEqual({ ticked: [`${a}:true`], keptOff: [] });
  } finally {
    await admin.close();
  }
});
