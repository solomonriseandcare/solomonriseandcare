// "Removed / lost" in Rise OnTheGo (DECISIONS §160, field app 2.2.3), on a Pixel 7:
//
//   - an indicator that allows removals has a "Removed / lost" switch under its number
//     box, off by default; no other indicator has one;
//   - with the switch on, the form reads the number back with a minus sign and
//     "(removed)", the post is sent as a minus number and arrives that way, and the
//     entry's card shows "−2 … (removed)";
//   - a sent-back entry holding a minus number opens in Fix with the switch on and the
//     number without its sign, and the Fix is sent as a minus number again.
//
// The indicator is written into the database for this spec (allows_removals on an
// added-up indicator of its own) and put on the field account's first demo project; a
// field account of this spec's own (addAccount) is on that project's team. afterAll
// takes the indicator off the project and retires it, so later specs see the demo plan
// unchanged.
//
// Why it matters: a minus number shrinks a public total. It must only be possible where
// the admin allowed it, and the worker must always see that the number is a removal.

import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { addAccount } from './helpers/accounts.js';
import { signIn, testUser } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { currentScreen, openFieldApp, openForm, openProject, outboxCounts } from './helpers/field.js';
import { fillIndicator, fillRequired, postAndSend } from './helpers/field-post.js';

test.use({ geolocation: { latitude: -9.43, longitude: 159.95, accuracy: 12 }, permissions: ['geolocation'] });

const KEY = `e2e_wash_stations_${process.pid}`;
let metricId = null;
let projectId = null;
let workerId = null;
// The new Entry links itself to the project's earliest due check-in (the server's
// auto-link); unlinking this account's entries gives it back, so offline.spec.js (which
// needs 10 of them, later in the same run) still finds them (as field-app.spec.js does).
test.afterAll(async () => {
  if (workerId != null) {
    await query('delete from field_report_checkins where report_id in (select id from field_reports where submitted_by = $1)', [workerId]);
  }
  if (metricId) {
    await query('delete from project_indicators where metric_definition_id = $1', [metricId]);
    await query('update metric_definitions set retired_at = now() where id = $1', [metricId]);
  }
  await closeDb();
});

test('a number marked "Removed / lost" is sent as a minus number, shown as removed, and Fix keeps it', async ({ page }) => {
  test.setTimeout(3 * 60_000);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource: net::ERR_/.test(m.text())) pageErrors.push(m.text());
  });

  const worker = addAccount('rmfield', { roles: ['field'], displayName: 'Test Removals' });
  workerId = worker.id;
  projectId = testUser('field').projectIds[0];
  await query('insert into project_assignments (project_id, user_id) values ($1, $2) on conflict do nothing', [projectId, worker.id]);
  [{ id: metricId }] = await query(
    `insert into metric_definitions (key, unit, value_type, aggregation, period, allows_removals)
     values ($1, 'stations', 'integer', 'sum', 'all_time', true) returning id`,
    [KEY],
  );
  await query(
    `insert into project_indicators (project_id, metric_definition_id, required, sort_order)
     values ($1, $2, false, 999)`,
    [projectId, metricId],
  );
  // A sent-back entry of the worker's that holds a removal of 3.
  const sentBackId = randomUUID();
  await query(
    `insert into field_reports (id, project_id, entry_type, submitted_by, device_created_at, visit_date, note, gps_status, status, review_comment, client_app_version)
     values ($1, $2, 'visit', $3, now(), srca_today() - 2, 'Example removal sent back (test).', 'skipped', 'needs_changes', 'Please check the count (test).', 'test')`,
    [sentBackId, projectId, worker.id],
  );
  await query('insert into field_metric_values (report_id, metric_definition_id, value) values ($1, $2, -3)', [sentBackId, metricId]);

  await signIn(page, 'rmfield', { next: '/field/' });
  await openFieldApp(page, { projects: 1 });

  const box = (form) => form.locator(`[data-testid="indicator"][data-metric-id="${metricId}"]`);

  await test.step('the Entry form: only the indicator that allows removals has the switch, off by default', async () => {
    await openForm(page, projectId, 'entry');
    const form = currentScreen(page);
    await expect(form.getByTestId('indicator-removed')).toHaveCount(1);
    const toggle = box(form).getByTestId('indicator-removed');
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toHaveAttribute('role', 'switch');
    await expect(toggle).toHaveAccessibleName(/^Removed \/ lost: /);
    await expect(box(form).getByTestId('indicator-removed-line')).toBeHidden();
  });

  let sentId = null;
  await test.step('switch on: the form reads "−2 … (removed)", and the post arrives as −2', async () => {
    const form = currentScreen(page);
    await fillRequired(page, 4);
    await fillIndicator(page, metricId, 2);
    await box(form).getByTestId('indicator-removed').check();
    await expect(box(form)).toHaveAttribute('data-removed', '1');
    await expect(box(form).getByTestId('indicator-input')).toHaveValue('2');
    await expect(box(form).getByTestId('indicator-removed-line')).toHaveText(`−2 ${KEY} (removed)`);
    const sent = await postAndSend(page, projectId);
    sentId = sent.id;
    expect(sent.payload.metrics[String(metricId)]).toBe(-2);
    await expect
      .poll(async () => (await query('select value::float as v from field_metric_values where report_id = $1 and metric_definition_id = $2', [sentId, metricId]))[0]?.v)
      .toBe(-2);
  });

  await test.step('the entry card shows the number as removed', async () => {
    await openProject(page, projectId);
    const card = page.locator(`#screen-project [data-testid="entry-card"][data-entry-id="${sentId}"]`);
    await expect(card.getByTestId('entry-number').filter({ hasText: KEY })).toHaveText(`−2 ${KEY} (removed)`);
  });

  await test.step('Fix of a sent-back removal opens with the switch on and is sent as a minus number again', async () => {
    await page.goto(`/field/#e/${sentBackId}/fix`);
    const form = currentScreen(page);
    await expect(page.getByTestId('title')).toHaveText('Fix');
    await expect(box(form).getByTestId('indicator-removed')).toBeChecked();
    await expect(box(form).getByTestId('indicator-input')).toHaveValue('3');
    await expect(box(form).getByTestId('indicator-removed-line')).toHaveText(`−3 ${KEY} (removed)`);
    await fillRequired(page, 4);
    await fillIndicator(page, metricId, 5);
    await form.getByTestId('send').click();
    await expect.poll(() => outboxCounts(page), { timeout: 60_000, message: 'the fix is sent' }).toEqual({ reports: 0, photos: 0, consents: 0, help: 0 });
    await expect
      .poll(async () => (await query('select r.version, v.value::float as v from field_reports r join field_metric_values v on v.report_id = r.id and v.metric_definition_id = $2 where r.id = $1', [sentBackId, metricId]))[0])
      .toEqual({ version: 2, v: -5 });
  });

  expect(pageErrors).toEqual([]);
});
