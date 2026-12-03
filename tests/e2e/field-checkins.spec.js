// Several check-ins on one project, of different types (Julian, 2026-12-02: "the admin
// can set different types of check-ins that happen at different intervals or maybe a
// one-time check-in ... that should be reflected in the way that the field app
// functions specifically when adding an entry and viewing the to-do list"):
//
//   - To do shows one row per check-in, with its name, its type and when;
//   - the project's "Next:" and the Add entry sheet's "Due now" rows list them, and the
//     two choices Entry and Story stay below (field app 2.2.0: no Photos form);
//   - the Photos row opens the Entry form "for" that check-in; sending it links the
//     post to it, so after the next download its row is gone and the other one stays;
//   - an Entry for a check-in that asks for a photo is refused on the phone without
//     one; the × posts a form without its check-in, and without the number boxes only
//     that check-in asked for, and the post then counts for no check-in (field app
//     2.1.1: noAutoLink);
//   - the × on a form with nothing in it yet is kept by the form's address, so a reload
//     (or the browser closing while the camera is open) still sends the post unlinked;
//     a sync while a form stays open does not change the plan the post is judged by
//     (its planAsOf is the download the form was drawn from);
//   - a draft the 1.0 app left for a Photos check-in becomes an Entry draft that keeps
//     its link, opens from that check-in's To do row and is sent linked to it, never to
//     another one; one that ticked an Entry and a Photos check-in is sent linked only to
//     the one it meets.
//
// The check-ins are written into the database (helpers/field-checkins.js, stored as the
// project page stores each type) on a demo project, for an account of this spec's own
// on its field team, and taken away again afterwards.
//
// Why it matters: To do is how a field worker knows what is owed, and each post must
// count for the right check-in, once. A post linked to the wrong check-in clears the
// wrong To do row and makes the admin's reporting wrong. Each test uses its own field
// account (addAccount) on the field account's second demo project, so its phone holds
// only what the test puts there. Dates come from srca_today() (the server's day in
// Solomon Islands time), and the browser runs in the same zone (playwright.config.js),
// so "Due today" means the same day on both sides.

import { test, expect } from '@playwright/test';
import { cameraPhoto } from './fixtures/camera-photos.mjs';
import { addAccount } from './helpers/accounts.js';
import { signIn, testUser } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { currentScreen, openFieldApp, openForm, openMenuItem, openProject, outboxCounts, readStore, waitForSyncIdle } from './helpers/field.js';
import { addCheckin, removeCheckins } from './helpers/field-checkins.js';
import { addPhoto, fillIndicator, fillRequired, postAndSend } from './helpers/field-post.js';

test.use({ geolocation: { latitude: -9.43, longitude: 159.95, accuracy: 12 }, permissions: ['geolocation'] });

// Every check-in rule a test adds, removed in afterAll (with any links posts made to
// them) so later specs, offline.spec.js above all, see the demo plan unchanged.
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
    // Field app 2.2.0: a Photos check-in is an Entry one that asks for photos.
    await expect(todoRow(photosId)).toHaveAttribute('data-form', 'entry');
    await expect(todoRow(photosId)).toContainText('Quarterly photos (test)');
    await expect(todoRow(photosId)).toHaveAttribute('href', `#p/${projectId}/entry/c/${photosId}`);
    await expect(todoRow(photosId).getByTestId('todo-when')).toHaveText(/^Due \d{1,2} [A-Z][a-z]{2}/);
  });

  await test.step('the project: "Next:" lists them; Add entry shows them under "Due now", the two choices below', async () => {
    await openProject(page, projectId);
    const next = page.getByTestId('project-next');
    await expect(next.locator(`[data-testid="project-next-row"][data-checkin-id="${entryId}"]`)).toContainText('Monthly update (test)');
    await expect(next.locator(`[data-testid="project-next-row"][data-checkin-id="${photosId}"]`)).toContainText('Quarterly photos (test)');
    await page.getByTestId('add-entry').click();
    const sheet = page.getByTestId('add-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('add-due-title')).toHaveText('Due now');
    await expect(sheet.locator(`[data-testid="add-due-row"][data-checkin-id="${entryId}"]`)).toHaveAttribute('data-form', 'entry');
    await expect(sheet.locator(`[data-testid="add-due-row"][data-checkin-id="${photosId}"]`)).toHaveAttribute('data-form', 'entry');
    await expect(sheet.locator('.choice')).toHaveText(['Entry', 'Story']);
    // A "Due now" row opens its own form, linked.
    await sheet.locator(`[data-testid="add-due-row"][data-checkin-id="${entryId}"]`).click();
    await expect(page.getByTestId('screen-entry')).toBeVisible();
    await expect(currentScreen(page).getByTestId('form-checkin')).toHaveAttribute('data-checkin-id', String(entryId));
  });

  // The × ("not for this check-in") must take away everything the check-in added to the
  // form (its photo rule, its own number box and what was typed in it), and mark the
  // draft noAutoLink so the server does not link it to the check-in anyway.
  await test.step('an Entry for a check-in that asks for a photo is refused on the phone without one; × unlinks it, with its own number', async () => {
    const form = currentScreen(page);
    await expect(form.getByTestId('form-checkin-text')).toHaveText('Monthly update (test) · Due today');
    await expect(form.getByTestId('form-checkin-photos')).toHaveText('Needs a photo');
    // The check-in's own number has a box while the form is linked to it; it is the
    // check-in's own list, so the project's other indicators are hidden (per-check-in
    // indicators, field app 2.2.2).
    const ownBox = form.locator(`[data-testid="indicator"][data-metric-id="${own.id}"]`);
    await expect(ownBox).toHaveAttribute('data-required', '0');
    const projectBoxes = form.locator('[data-testid="indicator"]:not([data-metric-id="' + own.id + '"])');
    for (const box of await projectBoxes.all()) await expect(box).toBeHidden();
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
    // The project's indicators are back, to be filled for a post for no check-in.
    for (const box of await projectBoxes.all()) await expect(box).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`#p/${projectId}/entry/unlinked$`));
    await expect(page.getByTestId('toast')).toHaveText('Not for Monthly update (test) now. Its numbers are off the form.');
    await expect(page.getByTestId('title')).toBeFocused();
    const [draft] = (await readStore(page, 'drafts')).filter((d) => String(d.projectId) === String(projectId) && d.form === 'entry');
    expect(draft.checkinIds).toEqual([]);
    expect(draft.noAutoLink).toBe(true);
    expect(draft.metrics[String(own.id)]).toBeUndefined();
  });

  await test.step('sent after the ×, it counts for no check-in: SRCA links none and To do keeps the row', async () => {
    await fillRequired(page, 3);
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
  await test.step('the photos check-in\'s row opens the Entry form with "Needs a photo", and Send links it', async () => {
    await openMenuItem(page, 'todo');
    await todoRow(photosId).click();
    await expect(page.getByTestId('screen-entry')).toBeVisible();
    const form = currentScreen(page);
    await expect(form.getByTestId('form-checkin')).toHaveAttribute('data-checkin-id', String(photosId));
    await expect(form.getByTestId('form-checkin-text')).toContainText('Quarterly photos (test) · Due ');
    await expect(form.getByTestId('form-checkin-photos')).toHaveText('Needs a photo');
    await fillRequired(page, 2);
    await form.getByTestId('send').click();
    await expect(form.getByTestId('form-problems')).toContainText('Quarterly photos (test) needs a photo.');
    await addPhoto(page, cameraPhoto(501));
    sent = await postAndSend(page, projectId);
    expect(sent.payload.checkinIds).toEqual([photosId]);
    expect(sent.payload.form).toBe('entry');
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

// An upgrade test: a phone still holding a 1.0 draft must not lose it or send it linked
// to the wrong check-in. The 2.1.0 bug this pins down sent such a draft unlinked, and
// the server's auto-link then gave it to the oldest Entry check-in instead.
test('a draft the 1.0 app left for a Photos check-in becomes an Entry draft that keeps its link, and is sent linked to it', async ({ page }) => {
  test.setTimeout(3 * 60_000);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource: net::ERR_/.test(m.text())) pageErrors.push(m.text());
  });

  const worker = addAccount('ckolddraft', { roles: ['field'], displayName: 'Test Old Draft' });
  const projectId = testUser('field').projectIds[1] ?? testUser('field').projectIds[0];
  await query('insert into project_assignments (project_id, user_id) values ($1, $2) on conflict do nothing', [projectId, worker.id]);
  const [{ late, older }] = await query("select (srca_today() - 2)::text as late, (srca_today() - 5)::text as older");
  // "Before photos", a late Photos check-in, and an older Entry one: in 2.1.0 the draft
  // became an Entry draft, was sent without a link and took that Entry check-in instead.
  const before = await addCheckin(projectId, { name: 'Before photos (old app test)', form: 'photos', schedule: 'once', dueDates: [late] });
  const monthly = await addCheckin(projectId, { name: 'Monthly (old app test)', form: 'entry', schedule: 'once', dueDates: [older] });
  // And "Roof photos", a Photos check-in asking for 2, which a second old draft ticked
  // with Monthly, a note typed and no photo taken yet.
  const roof = await addCheckin(projectId, { name: 'Roof photos (old app test)', form: 'photos', schedule: 'once', dueDates: [late], photosRequired: 2 });
  ruleIds.push(before.ruleId, monthly.ruleId, roof.ruleId);
  const beforeId = before.checkinIds[0];
  const monthlyId = monthly.checkinIds[0];
  const roofId = roof.checkinIds[0];

  await signIn(page, 'ckolddraft', { next: '/field/' });
  await openFieldApp(page, { projects: 1 });

  // Puts a draft shaped as the 1.0 app (5bd0a58) saved it and undoes the one-time
  // migration. 2.2.0 turns every 1.0 draft of a project but a Story into its one Entry
  // draft, so the two drafts this test needs are left one after the other.
  // Writes the draft straight into IndexedDB in the 1.0 shape and deletes the
  // 'draftsV2' marker, so the next load runs the one-time draft migration again.
  const putOldDraft = (draft, { fromEntryDraft = false } = {}) =>
    page.evaluate(
      ({ projectId: pid, draft: old, fromEntryDraft: takePhotos }) =>
        new Promise((resolve, reject) => {
          const open = indexedDB.open('srca-field');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const t = db.transaction(['meta', 'drafts'], 'readwrite');
            t.oncomplete = () => {
              db.close();
              resolve();
            };
            t.onerror = () => reject(t.error);
            t.objectStore('meta').get('user').onsuccess = (e) => {
              const uid = e.target.result.id;
              const drafts = t.objectStore('drafts');
              const put = (photos) => {
                drafts.put({
                  key: old.checkinKey ? `${uid}:${pid}:checkin:${old.checkinKey}` : `${uid}:${pid}`,
                  userId: uid,
                  projectId: Number(pid),
                  entryType: 'visit',
                  typeChosen: false,
                  note: old.note,
                  metrics: {},
                  checkinIds: old.checkinIds,
                  visitDate: null,
                  photos,
                  consents: {},
                  storyConsentIds: null,
                  revision: null,
                });
                t.objectStore('meta').delete('draftsV2');
              };
              if (!takePhotos) return put([]);
              drafts.get(`${uid}:${pid}:entry`).onsuccess = (g) => {
                const made = g.target.result;
                drafts.delete(made.key);
                put(made.photos);
              };
            };
          };
        }),
      { projectId, draft, fromEntryDraft },
    );

  await test.step('the 1.0 app left a draft: "Before photos" ticked and a photo, nothing else', async () => {
    // A photo prepared by the app itself (resized, no EXIF, its SHA-256), then moved into
    // the 1.0 draft.
    await openForm(page, projectId, 'entry');
    await addPhoto(page, cameraPhoto(601));
    await page.getByTestId('back').click();
    await putOldDraft({ note: '', checkinIds: [beforeId] }, { fromEntryDraft: true });
  });

  await test.step('the new app opens: it is an Entry draft for "Before photos" with "Needs a photo", opened from its To do row', async () => {
    // 2.1.1 made it a Photos draft (build-session finding 6); 2.2.0 has no Photos form,
    // so it is an Entry draft that keeps its link.
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
    const drafts = (await readStore(page, 'drafts')).filter((d) => String(d.projectId) === String(projectId));
    expect(drafts.map((d) => [d.form, d.checkinIds, d.oldTicks])).toEqual([['entry', [beforeId], true]]);
    await openMenuItem(page, 'todo');
    await page.locator(`#screen-todo [data-testid="todo-row"][data-checkin-id="${beforeId}"]`).click();
    await expect(page.getByTestId('screen-entry')).toBeVisible();
    const form = currentScreen(page);
    await expect(form.getByTestId('form-checkin')).toHaveAttribute('data-checkin-id', String(beforeId));
    await expect(form.getByTestId('form-checkin-photos')).toHaveText('Needs a photo');
    await expect(form.getByTestId('draft-photo')).toHaveCount(1);
  });

  await test.step('sent, it is linked to "Before photos" and to no other check-in', async () => {
    const sent = await postAndSend(page, projectId);
    expect(sent.payload.form).toBe('entry');
    expect(sent.payload.checkinIds).toEqual([beforeId]);
    expect(sent.payload.noAutoLink).toBe(true);
    expect(await query('select checkin_id from field_report_checkins where report_id = $1', [sent.id])).toEqual([{ checkin_id: beforeId }]);
    await openMenuItem(page, 'todo');
    await expect(page.locator(`#screen-todo [data-testid="todo-row"][data-checkin-id="${beforeId}"]`)).toHaveCount(0);
    await expect(page.locator(`#screen-todo [data-testid="todo-row"][data-checkin-id="${monthlyId}"]`)).toBeVisible();
  });

  await test.step('the 1.0 app left another draft: "Roof photos" and Monthly ticked and a note, no photo yet', async () => {
    await putOldDraft({ note: 'Visited, roof photos next time (test).', checkinIds: [roofId, monthlyId], checkinKey: monthlyId });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
    const drafts = (await readStore(page, 'drafts')).filter((d) => String(d.projectId) === String(projectId));
    expect(drafts.map((d) => [d.form, d.checkinIds, d.oldTicks])).toEqual([['entry', [roofId, monthlyId], true]]);
  });

  await test.step('it names Monthly; sent without photos, it counts for Monthly only and "Roof photos" (a Photos tick, read as Entry) stays on To do', async () => {
    await openForm(page, projectId, 'entry');
    const form = currentScreen(page);
    await expect(form.getByTestId('form-checkin')).toHaveAttribute('data-checkin-id', String(monthlyId));
    await expect(form.getByTestId('notes')).toHaveValue('Visited, roof photos next time (test).');
    await fillRequired(page, 3);
    const sent = await postAndSend(page, projectId);
    expect(sent.payload.checkinIds).toEqual([monthlyId]);
    expect(sent.payload.noAutoLink).toBe(true);
    expect(await query('select checkin_id from field_report_checkins where report_id = $1', [sent.id])).toEqual([{ checkin_id: monthlyId }]);
    await openMenuItem(page, 'todo');
    await expect(page.locator(`#screen-todo [data-testid="todo-row"][data-checkin-id="${monthlyId}"]`)).toHaveCount(0);
    await expect(page.locator(`#screen-todo [data-testid="todo-row"][data-checkin-id="${roofId}"]`)).toBeVisible();
  });

  expect(pageErrors).toEqual([]);
});

// Two edge cases of the ×: with nothing typed there is no draft to remember it, so the
// form's address (#p/<id>/entry/unlinked) carries it across a reload (Android may kill
// the browser while the camera is open); and planAsOf, the download the form was drawn
// from, is sent with the post so the server judges it by the plan the worker saw.
test('the × on a form with nothing in it yet survives a reload, and a sync while the form is open keeps its plan', async ({ page }) => {
  test.setTimeout(3 * 60_000);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource: net::ERR_/.test(m.text())) pageErrors.push(m.text());
  });

  const worker = addAccount('ckunlink', { roles: ['field'], displayName: 'Test Unlink' });
  const projectId = testUser('field').projectIds[1] ?? testUser('field').projectIds[0];
  await query('insert into project_assignments (project_id, user_id) values ($1, $2) on conflict do nothing', [projectId, worker.id]);
  const [{ today, soon }] = await query("select srca_today()::text as today, (srca_today() + 2)::text as soon");
  const quarterly = await addCheckin(projectId, { name: 'Quarterly photos (unlink test)', form: 'photos', schedule: 'once', dueDates: [today] });
  ruleIds.push(quarterly.ruleId);
  const quarterlyId = quarterly.checkinIds[0];
  // The time of the phone's last download, read from the meta store; it changes only
  // when the server sent a new plan.
  const lastSyncAt = () =>
    page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const open = indexedDB.open('srca-field');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const req = db.transaction('meta', 'readonly').objectStore('meta').get('lastSyncAt');
            req.onerror = () => reject(req.error);
            req.onsuccess = () => {
              db.close();
              resolve(req.result ?? null);
            };
          };
        }),
    );

  await signIn(page, 'ckunlink', { next: '/field/' });
  await openFieldApp(page, { projects: 1 });

  await test.step('the × before anything is in the form: no draft is kept, the address remembers it', async () => {
    await openMenuItem(page, 'todo');
    await page.locator(`#screen-todo [data-testid="todo-row"][data-checkin-id="${quarterlyId}"]`).click();
    await expect(page.getByTestId('screen-entry')).toBeVisible();
    const form = currentScreen(page);
    await expect(form.getByTestId('form-checkin')).toHaveAttribute('data-checkin-id', String(quarterlyId));
    await form.getByTestId('form-unlink').click();
    await expect(form.getByTestId('form-checkin')).toHaveCount(0);
    await expect(page.getByTestId('toast')).toHaveText('Not for Quarterly photos (unlink test) now.');
    await expect(page).toHaveURL(new RegExp(`#p/${projectId}/entry/unlinked$`));
    expect((await readStore(page, 'drafts')).filter((d) => String(d.projectId) === String(projectId)), 'nothing to keep yet').toEqual([]);
  });

  let shown;
  await test.step('a reload (as when the browser closes for the camera) opens the same form, still not for the check-in', async () => {
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
    await expect(page.getByTestId('screen-entry')).toBeVisible();
    await expect(currentScreen(page).getByTestId('form-checkin')).toHaveCount(0);
    await waitForSyncIdle(page);
    shown = await lastSyncAt();
    expect(shown).toBeTruthy();
  });

  await test.step('a sync while the form is open brings a newer plan; the form stays as it was drawn', async () => {
    // Something new in the plan, so the download is a new one (not "nothing changed").
    const extra = await addCheckin(projectId, { name: 'Monthly update (unlink test)', form: 'entry', schedule: 'once', dueDates: [soon] });
    ruleIds.push(extra.ruleId);
    await page.getByTestId('sync-now').click();
    await waitForSyncIdle(page);
    await expect.poll(lastSyncAt, { message: 'the phone downloaded the newer plan' }).not.toBe(shown);
    await expect(page.getByTestId('screen-entry')).toBeVisible();
  });

  await test.step('sent, the post counts for no check-in and is judged by the plan its form showed', async () => {
    await addPhoto(page, cameraPhoto(701));
    const sent = await postAndSend(page, projectId);
    expect(sent.payload.form).toBe('entry');
    expect(sent.payload.checkinIds).toEqual([]);
    expect(sent.payload.noAutoLink).toBe(true);
    expect(sent.payload.planAsOf).toBe(shown);
    expect(await query('select checkin_id from field_report_checkins where report_id = $1', [sent.id])).toEqual([]);
    await openMenuItem(page, 'todo');
    await expect(page.locator(`#screen-todo [data-testid="todo-row"][data-checkin-id="${quarterlyId}"]`)).toBeVisible();
  });

  expect(pageErrors).toEqual([]);
});
