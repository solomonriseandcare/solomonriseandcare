// The check-in rule editor's live preview (§9.6) on a new rule: the form opens with an
// empty name, and public/js/admin/checkins.js previews it at once. The preview API
// answers a half-filled rule with 200 and what it is missing (routes/api/admin/
// checkins.js), so opening the form logs no console error, and the preview says
// "Give this check-in a name." until a name is typed. Both editors are checked: a
// project's plan and a project type's template. Read only: nothing is saved.

import { test, expect } from '@playwright/test';
import { staffSession } from './helpers/admin.js';
import { query, closeDb } from './helpers/db.js';

test.afterAll(closeDb);

const PREVIEW = '/api/admin/checkin-rules/preview';

test('a new check-in form previews without a console error, and asks for a name until one is typed', async ({ browser, baseURL }) => {
  const [project] = await query("select id from projects where status = 'active' order by id limit 1");
  const [type] = await query("select id from project_types where name = 'School / education'");
  const admin = await staffSession(browser, 'admin', { baseURL });
  const page = admin.page;
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  const answers = [];
  page.on('response', (r) => {
    if (new URL(r.url()).pathname === PREVIEW) answers.push(r.status());
  });
  try {
    for (const [what, path] of [
      ['a project’s plan', `/admin/projects/${project.id}/plan/rules/new`],
      ['a template', `/admin/projects/templates/${type.id}/rules/new`],
    ]) {
      await test.step(what, async () => {
        const before = answers.length;
        const first = page.waitForResponse((r) => new URL(r.url()).pathname === PREVIEW);
        await page.goto(path);
        const res = await first;
        expect(res.status(), 'the preview of an empty new rule is not an error').toBe(200);
        expect(await res.json()).toMatchObject({ valid: false, message: 'Give this check-in a name.' });
        const sentence = page.locator('[data-preview="sentence"]');
        await expect(sentence).toHaveText('Give this check-in a name.');
        await expect(page.locator('[data-preview="fieldStaffText"]')).toHaveText('');

        await page.getByLabel('Name of this check-in').fill('Monthly visit');
        await expect(page.locator('[data-preview="fieldStaffText"]')).toContainText('Monthly visit');
        await expect(sentence).not.toHaveText('Give this check-in a name.');
        // Clearing it again goes back to the hint, still without an error.
        await page.getByLabel('Name of this check-in').fill('');
        await expect(sentence).toHaveText('Give this check-in a name.');
        expect(answers.slice(before).every((s) => s === 200), `preview answers: ${answers.slice(before)}`).toBe(true);
      });
    }
  } finally {
    await admin.close();
  }
  expect(problems, 'no console errors').toEqual([]);
});
