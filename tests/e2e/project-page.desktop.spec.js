// Admin → Projects → a project's page (brief 2.3), in a real browser: + New project
// saves through the page; the section list jumps on click (focus lands on the section's
// heading) and follows the scroll (aria-current="location"); "+ Add team member" moves a
// person onto the team and Save keeps them; a goal saves; the Check-ins section changes
// its first check-in (the friendly name follows), adds an Entry with Photos needed (R21:
// no Photos type) and removes it again;
// All projects shows the goal bar; and the screens pass axe and the target size check at
// desktop width.
//
// Set-up: the admin test account in its own desktop context; each test makes its own
// example project through + New project (helpers/admin.js), so no other spec's data
// moves. The second test writes one check-in rule and its date directly, to reach a
// state ("a one-time check-in kept on its own day") that only a rejected entry after a
// start move can produce through the screens.

import { test, expect } from '@playwright/test';
import { addCheckinRow, addToFieldTeam, createProject, setSchedule, staffSession } from './helpers/admin.js';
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
    // The exact spot is stored as typed; the database itself rounds the public point to two
    // decimals (§2.7), which is what the website may show.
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

    // Check-ins: the first one every 2 weeks (its friendly name follows), an Entry
    // asking for 2 photos added beside it (R21), then removed again; the first stays.
    // A check-in left with its default name gets a friendly name from how often it comes
    // ("Update every 2 weeks"), and the name follows when the schedule changes.
    const { ruleId } = await setSchedule(page, id, { every: 'two_weeks' });
    const [rule] = await query('select schedule, interval_count, name from project_checkin_rules where id = $1', [ruleId]);
    expect(rule).toEqual({ schedule: 'weekly', interval_count: 2, name: 'Update every 2 weeks' });
    await expect(page.locator('#ckType-1 option')).toHaveText(['Entry', 'Story']);
    const { ruleId: photosId } = await addCheckinRow(page, id, { type: 'entry', photos: 2, every: 'three_months' });
    const [photos] = await query('select name, entry_type, schedule, photos_required, is_active from project_checkin_rules where id = $1', [photosId]);
    expect(photos).toEqual({ name: 'Update every 3 months', entry_type: 'visit', schedule: 'quarterly', photos_required: 2, is_active: true });
    await expect(page.locator('#ckPhotos-2')).toHaveValue('2');
    // Photos needed belongs to an Entry: a Story hides it.
    await page.locator('#ckType-2').selectOption('story');
    await expect(page.locator('#ckPhotos-2')).toBeHidden();
    await page.locator('#ckType-2').selectOption('entry');
    await expect(page.locator('#ckPhotos-2')).toBeVisible();
    await expect(page.locator('[data-ck-row]')).toHaveCount(2);
    await expect(page.locator('#ckStart-1')).toHaveValue(today);
    await page.locator('#ckEvery-2').selectOption('once');
    await expect(page.locator('label[for="ckStart-2"]')).toHaveText('On');
    // Removing a check-in ends it from now on (is_active false) but keeps its past dates,
    // so entries already sent for them still count; the toast says so.
    await page.locator('#ckRemove-2').check();
    await expect(page.locator('[data-ck-row]').nth(1)).toHaveClass(/is-removed/);
    await page.locator('.proj-savebar button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname === `/admin/projects/${id}`);
    await expect(page.locator('.toast__text').first()).toContainText('“Update every 3 months” was removed; its past check-ins are kept.');
    await expect(page.locator('[data-ck-row]')).toHaveCount(1);
    expect((await query('select id from project_checkin_rules where project_id = $1 and is_active order by id', [id])).map((r) => Number(r.id))).toEqual([ruleId]);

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

// Moving the project's start in the browser carries along the check-ins on the old
// start (project-page.js), but not a one-time check-in kept on its own day before the
// start (data-ck-keep: field staff sent it before the start moved past its day, and
// its entry was rejected since, so its check-in is open again there). The Save keeps it
// on that day (services/checkins.js followProjectStart).
test('moving the start carries its check-ins along, but not one kept on its own day before the start', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const page = admin.page;
  const day = (n) => new Date(Date.now() + n * 86400e3).toISOString().slice(0, 10);
  try {
    const start = day(-40);
    const { id } = await createProject(page, { name: `Kept day e2e ${Date.now()}`, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Honiara', startDate: start, published: false });
    // As a start move leaves it: its rule counts from the old start, its day is before the new one.
    const [kept] = await query(
      `insert into project_checkin_rules (project_id, name, entry_type, schedule, first_due_offset_days, start_date, sort_order)
       values ($1, 'Opening', 'visit', 'once', 10, $2, 2) returning id`,
      [id, day(-60)],
    );
    const [open] = await query('insert into checkins (rule_id, due_date) values ($1, $2) returning id', [kept.id, day(-50)]);
    await page.goto(`/admin/projects/${id}`);
    await expect(page.locator('#ckStart-1')).toHaveValue(start);
    await expect(page.locator('#ckStart-2')).toHaveValue(day(-50));
    await expect(page.locator('#ckStart-2')).toHaveAttribute('data-ck-keep', '');

    await page.locator('#proj-start').fill(day(-35));
    await page.locator('#proj-start').dispatchEvent('change');
    await expect(page.locator('#ckStart-1')).toHaveValue(day(-35));
    await expect(page.locator('#ckStart-2')).toHaveValue(day(-50));
    await page.locator('.proj-savebar button[type="submit"]').click();
    await page.waitForURL((url) => url.pathname === `/admin/projects/${id}`);
    await expect(page.locator('#form-errors')).toHaveCount(0);
    await expect(page.locator('#ckStart-2')).toHaveValue(day(-50));

    const [rule] = await query('select start_date::text, first_due_offset_days from project_checkin_rules where id = $1', [kept.id]);
    expect(rule).toEqual({ start_date: day(-60), first_due_offset_days: 10 });
    expect((await query('select due_date::text from checkins where id = $1', [open.id]))[0].due_date).toBe(day(-50));
  } finally {
    await admin.close();
  }
});
