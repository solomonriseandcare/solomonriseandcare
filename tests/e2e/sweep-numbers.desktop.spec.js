// "numbers" sweep (2026-12-02), the part only a browser shows: the Website editor's
// panel for one of the three impact figures (public/js/admin/editor.js showKeyFigure).
// When the figure's indicator has been removed in Tags & indicators (retired, because
// entries use it), the panel's "This figure shows" still names that indicator, as a
// disabled choice, instead of showing the first indicator as if it were the figure's.
// The indicator is brought back at the end, so later specs see the seed as it was.

import { test, expect } from '@playwright/test';
import { staffSession } from './helpers/admin.js';
import { query, closeDb } from './helpers/db.js';

test.use({ viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false });
test.afterAll(closeDb);

test('a figure whose indicator was retired still shows it in the editor’s figure panel', async ({ browser, baseURL }) => {
  const admin = await staffSession(browser, 'admin', { baseURL });
  const { page } = admin;
  const post = async (url, csrf) => page.request.post(url, { form: { _csrf: csrf }, headers: { Origin: baseURL }, maxRedirects: 0 });
  let restore = null;
  try {
    const { csrfToken } = await (await page.request.get('/api/auth/session')).json();
    const figures = await (await page.request.get('/admin/website/key-figures', { headers: { Accept: 'application/json' } })).json();
    const water = figures.slots.find((s) => s.id === 'water');
    const [indicator] = await query('select id from metric_definitions where key = $1', [water.metric]);
    const [use] = await query('select count(*)::int as n from field_metric_values where metric_definition_id = $1', [indicator.id]);
    test.skip(use.n === 0, 'the seed’s indicator is unused, so Remove would delete it for good');

    // Tags & indicators → Remove on an indicator in use retires it.
    expect((await post(`/admin/projects/indicators/${indicator.id}/remove`, csrfToken)).status()).toBe(303);
    restore = () => post(`/admin/projects/indicators/${indicator.id}/restore`, csrfToken);
    expect((await query('select retired_at from metric_definitions where id = $1', [indicator.id]))[0].retired_at).not.toBeNull();

    await page.goto('/admin/website?page=home');
    const frame = page.frameLocator('iframe[data-editor-frame]');
    await expect(frame.locator('html.cms-editing')).toHaveCount(1, { timeout: 15_000 });
    await frame.locator('[data-cms-source="key_figure:water"]').first().dispatchEvent('click');
    const panel = page.locator('[data-editor-panel]');
    const select = panel.getByLabel('This figure shows');
    await expect(select).toBeVisible();
    const chosen = await select.evaluate((s) => ({ value: s.value, text: s.selectedOptions[0]?.textContent ?? '', disabled: s.selectedOptions[0]?.disabled ?? false }));
    expect(chosen.value).toBe(water.metric);
    expect(chosen.text).toContain('(No longer on the website)');
    expect(chosen.disabled).toBe(true);
  } finally {
    if (restore) expect((await restore()).status()).toBe(303);
    await admin.close();
  }
});
