// Admin → Projects → a project's page (brief 2.3), in a real browser: + New project
// saves through the page; the section list jumps on click (focus lands on the section's
// heading) and follows the scroll (aria-current="location"); "+ Add team member" moves a
// person onto the team and Save keeps them; the check-in line and a goal save in the
// same Save; All projects shows the goal bar; and the screens pass axe and the target
// size check at desktop width.

import { test, expect } from '@playwright/test';
import { addToFieldTeam, createProject, setSchedule, staffSession } from './helpers/admin.js';
import { testUser } from './helpers/auth.js';
import { seriousViolations, smallTargets, lines } from './helpers/axe.js';
import { query, closeDb } from './helpers/db.js';

test.afterAll(closeDb);

test('set up a project on its page, then find it in All projects', async ({ browser, baseURL }) => {
  test.slow();
  const admin = await staffSession(browser, 'admin', { baseURL });
  const page = admin.page;
  try {
    const name = `Wash stations e2e ${Date.now()}`;
    const today = new Date().toISOString().slice(0, 10);
    const { id } = await createProject(page, { name, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Honiara', startDate: today, exactLat: '-9.431234', exactLon: '159.955678' });
    const [row] = await query('select exact_lat, public_lat, public_lon from projects where id = $1', [id]);
    expect(row.exact_lat).toBe('-9.431234');
    expect([row.public_lat, row.public_lon]).toEqual(['-9.43', '159.96']);

    // The section list: a click jumps and focuses the heading; scrolling moves the mark.
    await page.goto(`/admin/projects/${id}`);
    await page.locator('a.proj-toc__link[href="#website"]').click();
    await expect(page.locator('#website-h')).toBeFocused();
    await expect(page.locator('a.proj-toc__link[href="#website"]')).toHaveAttribute('aria-current', 'location');
    await page.evaluate(() => document.getElementById('team').scrollIntoView({ block: 'start' }));
    await expect(page.locator('a.proj-toc__link[href="#team"]')).toHaveAttribute('aria-current', 'location');

    // Field team, then one Save with an indicator, a goal and the check-in line.
    const worker = testUser('field2');
    await addToFieldTeam(page, id, worker);
    await expect(page.locator(`[data-team-list] li[data-member="${worker.id}"] [data-team-move]`)).toHaveText(/Remove/);

    const ind = page.locator('[data-ind-check]').first();
    await ind.check();
    await expect(page.locator(`#req-${await ind.getAttribute('value')}`)).toBeEnabled();
    await page.locator('input[name="progressMode"][value="goal"]').check();
    await expect(page.locator('[data-goal-fields]')).toBeVisible();
    await page.locator('#proj-goal-metric').selectOption(await ind.getAttribute('value'));
    await page.locator('#proj-goal-target').fill('150');
    await page.locator('.proj-savebar button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname === `/admin/projects/${id}`);
    await expect(page.locator('#proj-goal-bar-label')).toContainText('0 of 150');

    const { ruleId } = await setSchedule(page, id, { every: 'two_weeks' });
    const [rule] = await query('select schedule, interval_count, name from project_checkin_rules where id = $1', [ruleId]);
    expect(rule).toEqual({ schedule: 'weekly', interval_count: 2, name: 'Update every 2 weeks' });

    await page.goto(`/admin/projects?q=${encodeURIComponent(name)}`);
    const tr = page.locator(`tr[data-row-link="/admin/projects/${id}"]`);
    await expect(tr).toContainText('0 / 150');
    await expect(tr.locator('progress.progress')).toHaveCount(1);
    await tr.locator('td[data-label="Tags"]').click();
    await page.waitForURL((url) => url.pathname === `/admin/projects/${id}`);

    for (const path of ['/admin/projects', `/admin/projects/${id}`, '/admin/projects/new']) {
      await page.goto(path);
      expect(lines(await seriousViolations(page)), `${path}: axe`).toEqual([]);
      expect(await smallTargets(page, { within: 'main' }), `${path}: target size`).toEqual([]);
    }
  } finally {
    await admin.close();
  }
});
