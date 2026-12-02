// Several check-ins on one project, of different types (Julian, 2026-12-02: "the admin
// can set different types of check-ins that happen at different intervals or maybe a
// one-time check-in ... that should be reflected in the way that the field app
// functions specifically when adding an entry and viewing the to-do list"):
//
//   - To do shows one row per check-in, with its name, its type and when;
//   - the project's "Next:" and the Add entry sheet's "Due now" rows list them, and the
//     three choices Photos, Entry and Story stay below;
//   - the Photos row opens the Photos form "for" that check-in; sending it links the
//     post to it, so after the next download its row is gone and the other one stays;
//   - an Entry for a check-in that asks for a photo is refused on the phone without
//     one; the × posts a form without its check-in, and without the number boxes only
//     that check-in asked for, and the post then counts for no check-in (field app
//     2.1.1: noAutoLink).
//
// The check-ins are written into the database (helpers/field-checkins.js, stored as the
// project page stores each type) on a demo project, for an account of this spec's own
// on its field team, and taken away again afterwards.

import { test, expect } from '@playwright/test';
import { cameraPhoto } from './fixtures/camera-photos.mjs';
import { addAccount } from './helpers/accounts.js';
import { signIn, testUser } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { currentScreen, openFieldApp, openMenuItem, openProject, outboxCounts, readStore, waitForSyncIdle } from './helpers/field.js';
import { addCheckin, removeCheckins } from './helpers/field-checkins.js';
import { addPhoto, fillIndicator, fillRequired, postAndSend } from './helpers/field-post.js';

test.use({ geolocation: { latitude: -9.43, longitude: 159.95, accuracy: 12 }, permissions: ['geolocation'] });

const ruleIds = [];
test.afterAll(async () => {
  await removeCheckins(ruleIds);
  await closeDb();
});

test('two check-ins of different types: two To do rows, "Due now", and the Photos one sent from its own form', async ({ page }) => {
  test.setTimeout(3 * 60_000);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource: net::ERR_/.test(m.text())) pageErrors.push(m.text());
  });

  const worker = addAccount('ckfield', { roles: ['field'], displayName: 'Test Check-ins' });
  const projectId = testUser('field').projectIds[1] ?? testUser('field').projectIds[0];
  await query('insert into project_assignments (project_id, user_id) values ($1, $2) on conflict do nothing', [projectId, worker.id]);
  const [{ today, soon }] = await query("select srca_today()::text as today, (srca_today() + 3)::text as soon");
  // A number that is not one of the project's indicators.
  const [own] = await query(
    'select id from metric_definitions where retired_at is null and id not in (select metric_definition_id from project_indicators where project_id = $1) order by id limit 1',
    [projectId],
  );
  // An Entry check-in from an older plan, which also asks for a photo, a note and that
  // number of its own, due today; and a one-time Photos check-in in three days.
  const monthly = await addCheckin(projectId, { name: 'Monthly update (test)', form: 'entry', schedule: 'monthly', dueDates: [today], photosRequired: 1, reportRequired: true, metricIds: [own.id] });
  const photos = await addCheckin(projectId, { name: 'Quarterly photos (test)', form: 'photos', schedule: 'once', dueDates: [soon] });
  ruleIds.push(monthly.ruleId, photos.ruleId);
  const entryId = monthly.checkinIds[0];
  const photosId = photos.checkinIds[0];

  await signIn(page, 'ckfield', { next: '/field/' });
  await openFieldApp(page, { projects: 1 });
  const todoRow = (id) => page.locator(`#screen-todo [data-testid="todo-row"][data-checkin-id="${id}"]`);

  await test.step('To do: one row per check-in, with its name, its type and when', async () => {
    await openMenuItem(page, 'todo');
    await expect(todoRow(entryId)).toHaveAttribute('data-form', 'entry');
    await expect(todoRow(entryId)).toContainText('Monthly update (test)');
    await expect(todoRow(entryId).getByTestId('todo-when')).toHaveText('Due today');
    await expect(todoRow(photosId)).toHaveAttribute('data-form', 'photos');
    await expect(todoRow(photosId)).toContainText('Quarterly photos (test)');
    await expect(todoRow(photosId)).toHaveAttribute('href', `#p/${projectId}/photos/c/${photosId}`);
    await expect(todoRow(photosId).getByTestId('todo-when')).toHaveText(/^Due \d{1,2} [A-Z][a-z]{2}/);
  });

  await test.step('the project: "Next:" lists them; Add entry shows them under "Due now", the three choices below', async () => {
    await openProject(page, projectId);
    const next = page.getByTestId('project-next');
    await expect(next.locator(`[data-testid="project-next-row"][data-checkin-id="${entryId}"]`)).toContainText('Monthly update (test)');
    await expect(next.locator(`[data-testid="project-next-row"][data-checkin-id="${photosId}"]`)).toContainText('Quarterly photos (test)');
    await page.getByTestId('add-entry').click();
    const sheet = page.getByTestId('add-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('add-due-title')).toHaveText('Due now');
    await expect(sheet.locator(`[data-testid="add-due-row"][data-checkin-id="${entryId}"]`)).toHaveAttribute('data-form', 'entry');
    await expect(sheet.locator(`[data-testid="add-due-row"][data-checkin-id="${photosId}"]`)).toHaveAttribute('data-form', 'photos');
    await expect(sheet.locator('.choice')).toHaveText(['Photos', 'Entry', 'Story']);
    // A "Due now" row opens its own form, linked.
    await sheet.locator(`[data-testid="add-due-row"][data-checkin-id="${entryId}"]`).click();
    await expect(page.getByTestId('screen-entry')).toBeVisible();
    await expect(currentScreen(page).getByTestId('form-checkin')).toHaveAttribute('data-checkin-id', String(entryId));
  });

  await test.step('an Entry for a check-in that asks for a photo is refused on the phone without one; × unlinks it, with its own number', async () => {
    const form = currentScreen(page);
    await expect(form.getByTestId('form-checkin-text')).toHaveText('Monthly update (test) · Due today');
    await expect(form.getByTestId('form-checkin-photos')).toHaveText('Needs a photo');
    // The check-in's own number has a box while the form is linked to it.
    const ownBox = form.locator(`[data-testid="indicator"][data-metric-id="${own.id}"]`);
    await expect(ownBox).toHaveAttribute('data-required', '0');
    await fillIndicator(page, own.id, 7);
    await fillRequired(page, 3);
    await form.getByTestId('notes').fill('Example entry for a check-in that needs a photo (test).');
    await form.getByTestId('send').click();
    await expect(form.getByTestId('form-problems')).toContainText('Monthly update (test) needs a photo.');
    expect((await outboxCounts(page)).reports, 'nothing saved while the photo is missing').toBe(0);
    // × takes the check-in off: the address forgets it too, the photo is no longer asked
    // for, and the number box only it asked for goes with what was typed in it.
    await form.getByTestId('form-unlink').click();
    await expect(form.getByTestId('form-checkin')).toHaveCount(0);
    await expect(ownBox).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`#p/${projectId}/entry$`));
    await expect(page.getByTestId('toast')).toHaveText('Not for Monthly update (test) now. Its numbers are off the form.');
    await expect(page.getByTestId('title')).toBeFocused();
    const [draft] = (await readStore(page, 'drafts')).filter((d) => String(d.projectId) === String(projectId) && d.form === 'entry');
    expect(draft.checkinIds).toEqual([]);
    expect(draft.noAutoLink).toBe(true);
    expect(draft.metrics[String(own.id)]).toBeUndefined();
  });

  await test.step('sent after the ×, it counts for no check-in: SRCA links none and To do keeps the row', async () => {
    const declined = await postAndSend(page, projectId);
    expect(declined.payload.checkinIds).toEqual([]);
    expect(declined.payload.noAutoLink).toBe(true);
    expect(Object.keys(declined.payload.metrics)).not.toContain(String(own.id));
    expect(await query('select checkin_id from field_report_checkins where report_id = $1', [declined.id])).toEqual([]);
    expect(await query('select metric_definition_id from field_metric_values where report_id = $1 and metric_definition_id = $2', [declined.id, own.id])).toEqual([]);
    await openMenuItem(page, 'todo');
    await expect(todoRow(entryId)).toBeVisible();
  });

  let sent;
  await test.step('the Photos row opens the Photos form for that check-in, and Send links it', async () => {
    await openMenuItem(page, 'todo');
    await todoRow(photosId).click();
    await expect(page.getByTestId('screen-photos')).toBeVisible();
    const form = currentScreen(page);
    await expect(form.getByTestId('form-checkin')).toHaveAttribute('data-checkin-id', String(photosId));
    await expect(form.getByTestId('form-checkin-text')).toContainText('Quarterly photos (test) · Due ');
    await form.getByTestId('send').click();
    await expect(form.getByTestId('form-problems')).not.toBeEmpty();
    await addPhoto(page, cameraPhoto(501));
    sent = await postAndSend(page, projectId);
    expect(sent.payload.checkinIds).toEqual([photosId]);
    expect(sent.payload.form).toBe('photos');
    // Back on To do, the row went as soon as the post was saved (todo.js localCoverage).
    await expect(page.getByTestId('screen-todo')).toBeVisible();
    await expect(todoRow(photosId)).toHaveCount(0);
    await expect(todoRow(entryId)).toBeVisible();
  });

  await test.step('the server linked it; after the next download the Photos row stays gone and the Entry one stays', async () => {
    expect(await query('select checkin_id from field_report_checkins where report_id = $1', [sent.id])).toEqual([{ checkin_id: photosId }]);
    await waitForSyncIdle(page);
    await page.getByTestId('sync-now').click();
    await waitForSyncIdle(page);
    await expect
      .poll(async () => {
        const p = (await readStore(page, 'projects')).find((x) => String(x.id) === String(projectId));
        return (p?.checkins ?? []).map((c) => c.id).filter((id) => [entryId, photosId].includes(id));
      }, { message: 'the downloaded project lists the Entry check-in only' })
      .toEqual([entryId]);
    await openMenuItem(page, 'todo');
    await expect(todoRow(photosId)).toHaveCount(0);
    await expect(todoRow(entryId)).toBeVisible();
    await openProject(page, projectId);
    await page.getByTestId('add-entry').click();
    await expect(page.locator(`#add-sheet [data-testid="add-due-row"][data-checkin-id="${photosId}"]`)).toHaveCount(0);
    await expect(page.locator(`#add-sheet [data-testid="add-due-row"][data-checkin-id="${entryId}"]`)).toBeVisible();
    await page.getByTestId('add-close').click();
  });

  expect(pageErrors).toEqual([]);
});
