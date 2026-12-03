// Regression from the overnight sweep of the public views (2026-12-02): on Home's map,
// an example project's small dot says "Example" in its name tooltip (§2.3, D7,
// DECISIONS §122), as an example stop's card does; a real project's dot keeps its name
// alone. The API test (tests/api/sweep-public-views.test.js) checks the data in
// #project-dots; only a browser runs tour.js, which writes the tooltips.
//
// With "Show example projects on the website" on and example data off (production's
// settings), the test adds an example and a real project, each with a public location
// and no pin (so neither is a tour stop), then puts the settings back and removes them.

import { test, expect } from '@playwright/test';
import { query, closeDb } from './helpers/db.js';

const EXAMPLE = { slug: 'e2e-sweep-example-dot', name: 'E2E sweep example dot', at: [-9.28, 159.72] };
const REAL = { slug: 'e2e-sweep-real-dot', name: 'E2E sweep real dot', at: [-9.47, 160.02] };

test.describe('Home’s project dots badge an example project', () => {
  let saved = [];

  async function addProject({ slug, name, at: [lat, lon] }, isExample) {
    await query(
      `insert into projects (slug, name, project_type_id, focus_area_id, province_id, area_label, public_lat, public_lon, status, start_date, is_published, is_example)
       select $1, $2, pt.id, fa.id, pr.id, 'Honiara', $3, $4, 'active', current_date - 100, true, $5
         from project_types pt, focus_areas fa, provinces pr
        where pt.name = 'Water well or tank' and fa.key = 'water' and pr.name = 'Honiara (capital territory)'`,
      [slug, name, lat, lon, isExample],
    );
  }

  test.beforeAll(async () => {
    saved = await query(`select key, value from settings where key in ('show_example_data', 'show_example_projects')`);
    await addProject(EXAMPLE, true);
    await addProject(REAL, false);
    await query(`update settings set value = 'false'::jsonb where key = 'show_example_data'`);
    await query(`insert into settings (key, value) values ('show_example_projects', 'true'::jsonb)
                 on conflict (key) do update set value = excluded.value`);
  });

  test.afterAll(async () => {
    for (const { key, value } of saved) await query(`update settings set value = $2::jsonb where key = $1`, [key, JSON.stringify(value)]);
    await query(`delete from projects where slug = any($1::text[])`, [[EXAMPLE.slug, REAL.slug]]);
    await closeDb();
  });

  test('the example dot’s tooltip carries the Example badge; the real one does not', async ({ page }) => {
    await page.goto('/');
    const strings = JSON.parse(await page.locator('#tour-strings').textContent());
    const badge = strings['global.example_badge'];
    expect(badge, 'global.example_badge reaches the script').toBeTruthy();
    const tips = page.locator('#dots .dot .tip');
    // tour.js writes the dots once it has run.
    await expect(tips.filter({ hasText: EXAMPLE.name })).toHaveCount(1);
    await expect(tips.filter({ hasText: EXAMPLE.name })).toHaveText(`${EXAMPLE.name} (${badge})`);
    await expect(tips.filter({ hasText: REAL.name })).toHaveText(REAL.name);
  });
});
