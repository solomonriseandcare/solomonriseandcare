// The redesigned field app's own behaviour (brief §1.1-§1.8), on a phone (Pixel 7):
//
//   - Projects: search by name or place, the red "!" on a project with an entry sent back;
//   - a project: its Location block, the sent-back entry first with "Why it came back"
//     and Fix; the entry in full;
//   - Fix: the Entry form filled in with the reason on top; sending it replaces the entry
//     (version 2, waiting again) and the "!" goes;
//   - Add entry offers Entry and Story (field app 2.2.0 dropped the Photos choice; an
//     old #p/<id>/photos address opens the Entry form); Entry: required numbers are
//     checked on the phone with no signal, a photo-only Entry needs none, and a Story
//     sends who, its text and one photo; Your entries' three groups, Send again and
//     Delete (R45);
//   - Settings: Pijin switches every word (and the <html lang>), shows the draft note,
//     survives a reload and is kept with the account; text size and high contrast;
//   - Contact us offline: saved on the phone, sent with the next sync;
//   - final sweep: a Story's Fix takes its old photo off and puts a new one on (FP-4);
//     Send says "Sent." online and "Saved…" offline (R-6); a Menu choice leaves focus on
//     the new screen's title (F2).
//
// The scenario is written straight into the database (an account of this spec's own on
// a demo project, and one of its entries sent back): the admin screens that make these
// states belong to other parts of the redesign. Documented exception to "the database
// is only read" (docs/CONVENTIONS.md, field app test hooks).
//
// Two more tests follow the main one: a phone that has not synced for 30 days forgets
// exact places (R46), and a phone over the day's photo allowance holds its photos back
// while the entry and the download still go (SC-2, BB-2). Each makes its own field
// account with addAccount, so their phones start empty and their rows are easy to find.
// The `test.use` line grants geolocation (a fixed fix near Honiara) and the clipboard.

import { createHash, randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { cameraPhoto } from './fixtures/camera-photos.mjs';
import { addAccount } from './helpers/accounts.js';
import { signIn, testUser } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { openFieldApp, openForm, openMenuItem, openProject, outboxCounts, readStore, currentScreen, waitForSyncIdle } from './helpers/field.js';
import { addCheckin, removeCheckins } from './helpers/field-checkins.js';
import { addPhoto, fillRequired, postAndSend } from './helpers/field-post.js';
import { APP_VERSION } from '../../public/field/version.js';

test.use({ geolocation: { latitude: -9.43, longitude: 159.95, accuracy: 12 }, permissions: ['geolocation', 'clipboard-read', 'clipboard-write'] });

// An Entry sent without a check-in links itself to the project's earliest due one (the
// server's auto-link), and this spec posts on a project of the shared demo field
// account. Unlinking its own entries afterwards gives those check-ins back, so
// offline.spec.js (which needs 10 of them, later in the same run) still finds them.
// Note: only the main test's account is unlinked here. The R46 and quota tests also
// post Entries on the same demo project (as 'fieldwipe' and 'fieldquota'), and the
// server may link those to due check-ins as well, which are then not given back.
let workerId = null;
// The check-in the main test adds a month ahead (field app 2.2.4, §162), taken away again.
const ruleIds = [];
test.afterAll(async () => {
  await removeCheckins(ruleIds);
  if (workerId != null) {
    await query('delete from field_report_checkins where report_id in (select id from field_reports where submitted_by = $1)', [workerId]);
  }
  await closeDb();
});

test('the field app: projects, Fix, required numbers offline, a photo-only Entry, Story, Your entries, Pijin and Contact us', async ({ page, context }) => {
  test.setTimeout(5 * 60_000);
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource: net::ERR_/.test(m.text())) pageErrors.push(m.text());
  });

  const worker = addAccount('fieldapp', { roles: ['field'], displayName: 'Test Field App' });
  workerId = worker.id;
  const projectId = testUser('field').projectIds[0];
  const [project] = await query('select name, area_label, exact_lat from projects where id = $1', [projectId]);
  await query('insert into project_assignments (project_id, user_id) values ($1, $2) on conflict do nothing', [projectId, worker.id]);
  const sentBackId = randomUUID();
  const REASON = 'Please add how many people came (test).';
  await query(
    `insert into field_reports (id, project_id, entry_type, submitted_by, device_created_at, visit_date, note, gps_status, status, review_comment, client_app_version)
     values ($1, $2, 'visit', $3, now(), srca_today() - 3, 'Example entry sent back (test).', 'skipped', 'needs_changes', $4, 'test')`,
    [sentBackId, projectId, worker.id, REASON],
  );
  // The sent-back entry holds a number that is not one of the project's indicators (a
  // check-in asked for it, or the admin removed it since): Fix must keep it.
  const [extra] = await query(
    `select md.id from metric_definitions md
      where md.retired_at is null
        and not exists (select 1 from project_indicators pi where pi.project_id = $1 and pi.metric_definition_id = md.id)
      order by md.id limit 1`,
    [projectId],
  );
  if (extra) await query('insert into field_metric_values (report_id, metric_definition_id, value) values ($1, $2, 11)', [sentBackId, extra.id]);

  await signIn(page, 'fieldapp', { next: '/field/' });
  await openFieldApp(page, { projects: 1 });
  let plainId = null;
  const row = page.locator(`#screen-projects [data-testid="project-row"][data-project-id="${projectId}"]`);

  // Search ignores case (the name is typed in capitals) and also matches the place; the
  // count of results is announced for screen readers.
  await test.step('Projects: search by name and by place; the "!" for an entry sent back', async () => {
    await expect(row.getByTestId('project-flag')).toBeVisible();
    const search = page.getByTestId('project-search');
    await search.fill(project.name.slice(0, 5).toUpperCase());
    await expect(row).toBeVisible();
    await expect(page.getByTestId('projects-found'), 'the result count is announced').toHaveText('1 project found');
    if (project.area_label) {
      await search.fill(project.area_label.slice(0, 4));
      await expect(row).toBeVisible();
    }
    await search.fill('zzzz no such project');
    await expect(row).toHaveCount(0);
    await expect(page.getByTestId('projects-none')).toBeVisible();
    await search.fill('');
  });

  await test.step('a project: location, the sent-back entry first with why and Fix, the entry in full', async () => {
    await openProject(page, projectId);
    await expect(page.getByTestId('title')).toHaveText(project.name);
    await expect(page.getByTestId(project.exact_lat == null ? 'map-not-set' : 'project-map')).toBeVisible();
    const first = page.locator('#screen-project [data-testid="entry-card"]').first();
    await expect(first).toHaveAttribute('data-entry-id', sentBackId);
    await expect(first).toHaveAttribute('data-status', 'sentBack');
    await expect(first.getByTestId('entry-why')).toContainText(REASON);
    await first.getByTestId('entry-open').click();
    await expect(page.getByTestId('detail-status')).toHaveAttribute('data-status', 'sentBack');
    await expect(page.getByTestId('detail-why')).toContainText(REASON);
    await expect(page.getByTestId('detail-fix')).toBeVisible();
  });

  // A fix is a revision of the same entry, not a new one: the server keeps its id, raises
  // its version to 2 and puts it back in To review.
  await test.step('Fix: the form filled in with the reason on top; Send replaces the entry', async () => {
    await page.getByTestId('detail-fix').click();
    const form = currentScreen(page);
    await expect(page.getByTestId('title')).toHaveText('Fix');
    await expect(form.getByTestId('form-why')).toContainText(REASON);
    await expect(form.getByTestId('notes')).toHaveValue('Example entry sent back (test).');
    if (extra) await expect(form.locator(`[data-testid="indicator"][data-metric-id="${extra.id}"] [data-testid="indicator-input"]`)).toHaveValue('11');
    await fillRequired(page, 7);
    await form.getByTestId('notes').fill('Example entry, fixed (test).');
    await form.getByTestId('send').click();
    await expect.poll(() => outboxCounts(page), { timeout: 60_000, message: 'the fix is sent' }).toEqual({ reports: 0, photos: 0, consents: 0, help: 0 });
    await expect.poll(async () => (await query('select status, version, note from field_reports where id = $1', [sentBackId]))[0]).toEqual({ status: 'pending_review', version: 2, note: 'Example entry, fixed (test).' });
    if (extra) {
      expect(await query('select value::float8 as value from field_metric_values where report_id = $1 and metric_definition_id = $2', [sentBackId, extra.id]), 'Fix keeps a number that is not a project indicator').toEqual([{ value: 11 }]);
    }
    await openMenuItem(page, 'home');
    await expect(row.getByTestId('project-flag')).toHaveCount(0);
  });

  await test.step('Fix a Story: its blurry photo comes off and a new one goes on (final sweep FP-4, R-6)', async () => {
    const storyId = randomUUID();
    await query(
      `insert into field_reports (id, project_id, entry_type, submitted_by, device_created_at, visit_date, note, gps_status, status, review_comment, client_app_version)
       values ($1, $2, 'story', $3, now(), srca_today() - 10, 'Example story with a blurry photo (test).', 'skipped', 'needs_changes', 'The photo is blurry (test).', 'test')`,
      [storyId, projectId, worker.id],
    );
    const blurry = cameraPhoto(403).buffer;
    const [old] = await query(
      `insert into media (kind, mime_type, width, height, byte_size, sha256, report_id, uploaded_by, review_status, created_at)
       values ('field_photo', 'image/jpeg', 640, 480, $1, $2, $3, $4, 'pending', now() - interval '1 hour') returning id`,
      [blurry.length, createHash('sha256').update(blurry).digest('hex'), storyId, worker.id],
    );
    await query('insert into media_blobs (media_id, data, thumb) values ($1, $2, $2)', [old.id, blurry]);
    await page.getByTestId('sync-now').click();
    await waitForSyncIdle(page);
    await openProject(page, projectId);
    const card = page.locator(`#screen-project [data-testid="entry-card"][data-entry-id="${storyId}"]`);
    await expect(card).toHaveAttribute('data-status', 'sentBack');
    await card.getByTestId('fix').click();
    const form = currentScreen(page);
    await expect(form.getByTestId('existing-photo')).toHaveCount(1);
    await expect(form.getByTestId('add-photo'), 'a Story has one photo: no room for another yet').toHaveCount(0);
    await form.getByTestId('remove-existing-photo').click();
    await expect(form.getByTestId('existing-photo')).toHaveCount(0);
    await expect(form.getByTestId('add-photo')).toBeVisible();
    await page.getByTestId('photo-input-one').setInputFiles(cameraPhoto(404));
    await expect(form.getByTestId('draft-photo')).toHaveCount(1, { timeout: 15_000 });
    // The earlier Fix's toast must be gone, so the one checked below is this Send's.
    await expect(page.getByTestId('toast')).toBeEmpty({ timeout: 10_000 });
    await form.getByTestId('send').click();
    await expect(page.getByTestId('toast'), 'online, Send says the entry arrived').toHaveText('Sent.', { timeout: 15_000 });
    await expect.poll(async () => (await query('select version, status from field_reports where id = $1', [storyId]))[0], { timeout: 60_000, message: 'the fix replaces the story' }).toEqual({ version: 2, status: 'pending_review' });
    await expect
      .poll(async () => query('select id, deleted_at is null as live from media where report_id = $1 order by created_at', [storyId]), { timeout: 60_000, message: 'the old photo is taken off (kept for the record), the new one is on' })
      .toEqual([{ id: old.id, live: false }, { id: expect.any(String), live: true }]);
    await expect.poll(() => outboxCounts(page), { timeout: 60_000 }).toEqual({ reports: 0, photos: 0, consents: 0, help: 0 });
  });

  await test.step('Add entry offers Entry and Story (field app 2.2.0: the Photos choice is gone)', async () => {
    await openProject(page, projectId);
    await page.getByTestId('add-entry').click();
    const sheet = page.getByTestId('add-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('.choice')).toHaveText(['Entry', 'Story']);
    await expect(sheet.getByTestId('choose-photos')).toHaveCount(0);
    await sheet.getByTestId('add-close').click();
    await expect(sheet).toBeHidden();
  });

  // The same rules run on the phone (form-rules.js) as on the server, so a missing number
  // is caught with no signal instead of failing hours later at sync. Since field app
  // 2.2.4 (DECISIONS §162) they hold only an entry for a check-in: the project's screen
  // lists every scheduled one, a month ahead too, and its row opens the form for it.
  await test.step('Entry for a check-in a month ahead, from the project\'s Check-ins: required numbers checked on the phone, offline', async () => {
    const [{ later }] = await query("select (srca_today() + 30)::text as later");
    const monthly = await addCheckin(projectId, { name: 'Next month (test)', form: 'entry', schedule: 'once', dueDates: [later] });
    ruleIds.push(monthly.ruleId);
    const checkinId = monthly.checkinIds[0];
    await openMenuItem(page, 'home');
    // The next download brings it, in the bootstrap's laterCheckins (past the 14 days).
    await expect
      .poll(
        async () => {
          await waitForSyncIdle(page);
          await page.getByTestId('sync-now').click();
          const p = (await readStore(page, 'projects')).find((x) => String(x.id) === String(projectId));
          return (p?.laterCheckins ?? []).some((c) => c.id === checkinId);
        },
        { timeout: 60_000, intervals: [1_000, 2_000], message: 'the phone downloads the check-in a month ahead' },
      )
      .toBe(true);
    await waitForSyncIdle(page);
    await openProject(page, projectId);
    const listed = page.locator(`#screen-project [data-testid="project-next-row"][data-checkin-id="${checkinId}"]`);
    await expect(listed, 'a check-in 30 days ahead is on the project\'s screen').toHaveAttribute('data-kind', 'later');
    await expect(page.locator(`#screen-todo [data-testid="todo-row"][data-checkin-id="${checkinId}"]`), 'and not on To do').toHaveCount(0);
    await listed.click();
    const form = currentScreen(page);
    await expect(form.getByTestId('form-checkin')).toHaveAttribute('data-checkin-id', String(checkinId));
    await context.setOffline(true);
    const required = form.locator('[data-testid="indicator"][data-required="1"]');
    await form.getByTestId('notes').fill('Example entry made with no signal (test).');
    if (await required.count()) {
      await form.getByTestId('send').click();
      await expect(form.getByTestId('form-problems')).not.toBeEmpty();
      expect((await outboxCounts(page)).reports, 'nothing saved while a required number is missing').toBe(0);
      await fillRequired(page, 5);
    }
    await form.getByTestId('send').click();
    await expect.poll(async () => (await outboxCounts(page)).reports).toBe(1);
    await expect(page.getByTestId('toast'), 'offline, Send says it waits on the phone').toHaveText('Saved. It sends when there is signal.');
    await expect(page.locator('#screen-project [data-testid="entry-card"][data-status="onPhone"]')).toHaveCount(1);
    // The phone counts it at once: the row leaves the project's Check-ins.
    await expect(page.locator(`#screen-project [data-testid="project-next-row"][data-checkin-id="${checkinId}"]`)).toHaveCount(0);
    await context.setOffline(false);
    await page.getByTestId('sync-now').click();
    await expect.poll(() => outboxCounts(page), { timeout: 60_000 }).toEqual({ reports: 0, photos: 0, consents: 0, help: 0 });
    const [sent] = await query("select id, entry_type, client_app_version from field_reports where submitted_by = $1 and note = 'Example entry made with no signal (test).'", [worker.id]);
    expect(sent).toMatchObject({ entry_type: expect.stringMatching(/^(visit|business_metrics)$/), client_app_version: APP_VERSION });
    expect(await query('select checkin_id from field_report_checkins where report_id = $1', [sent.id])).toEqual([{ checkin_id: checkinId }]);
  });

  await test.step('an extra entry (Add entry > Entry): every box optional, and a note alone, without a check-in\'s numbers, counts for no check-in', async () => {
    await openForm(page, projectId, 'entry');
    const form = currentScreen(page);
    await expect(form.getByTestId('form-extra')).toHaveText('Extra entry: every box is optional. If it gives everything a due check-in asks for, it counts for that check-in.');
    await expect(form.getByTestId('form-checkin')).toHaveCount(0);
    await expect(form.locator('[data-testid="indicator"][data-required="1"]')).toHaveCount(0);
    await expect(form.locator('[data-testid="indicator"]').first()).toBeVisible();
    await form.getByTestId('notes').fill('Extra visit to drop off supplies (test).');
    const extra = await postAndSend(page, projectId);
    // Not ×'d: the server may link it, but only to a check-in it fully meets (§162).
    expect(extra.payload.noAutoLink).toBeUndefined();
    expect(extra.payload.checkinIds).toEqual([]);
    expect(await query('select count(*)::int as n from field_report_checkins where report_id = $1', [extra.id])).toEqual([{ n: 0 }]);
  });

  await test.step('a photo-only Entry with no note and no number (R43), one photo taken and one chosen (R44)', async () => {
    // A project of the demo account's with no required number, so photos alone are enough.
    const [plain] = await query(
      `select p.id from projects p where p.id = any($1::bigint[])
          and not exists (select 1 from project_indicators pi where pi.project_id = p.id and pi.required)
        order by p.id limit 1`,
      [testUser('field').projectIds],
    );
    plainId = plain.id;
    await query('insert into project_assignments (project_id, user_id) values ($1, $2) on conflict do nothing', [plain.id, worker.id]);
    await openMenuItem(page, 'home');
    await page.getByTestId('sync-now').click();
    await expect(page.locator(`#screen-projects [data-testid="project-row"][data-project-id="${plain.id}"]`)).toBeVisible({ timeout: 60_000 });
    await openForm(page, plain.id, 'entry');
    const form = currentScreen(page);
    // Two tiles with their words: Take photo opens the camera, Choose photos the library.
    await expect(form.getByTestId('add-photo-camera')).toHaveText('Take photo');
    await expect(form.getByTestId('add-photo')).toHaveText('Choose photos');
    await expect(page.locator('#photo-camera')).toHaveAttribute('capture', 'environment');
    await expect(page.locator('#photo-camera')).toHaveAttribute('accept', 'image/*');
    const pick = async (testid, photo, multiple) => {
      const before = await form.getByTestId('draft-photo').count();
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), form.getByTestId(testid).click()]);
      expect(chooser.isMultiple(), `${testid}: several at once`).toBe(multiple);
      await chooser.setFiles(photo);
      await expect(form.getByTestId('draft-photo')).toHaveCount(before + 1, { timeout: 15_000 });
    };
    await pick('add-photo-camera', cameraPhoto(401), false);
    await pick('add-photo', cameraPhoto(406), true);
    await expect(form.getByTestId('notes')).toHaveValue('');
    const photoOnly = await postAndSend(page, plain.id);
    expect(photoOnly.payload.form).toBe('entry');
    expect(await query('select entry_type, note from field_reports where id = $1', [photoOnly.id])).toEqual([{ entry_type: 'visit', note: null }]);
    expect(await query('select count(*)::int as n from field_metric_values where report_id = $1', [photoOnly.id])).toEqual([{ n: 0 }]);
    expect(await query('select people_in_photo from media where report_id = $1', [photoOnly.id])).toEqual([{ people_in_photo: 'unknown' }, { people_in_photo: 'unknown' }]);
    // An empty Entry is refused on the phone with the rule's words.
    await openForm(page, plain.id, 'entry');
    await currentScreen(page).getByTestId('send').click();
    await expect(currentScreen(page).getByTestId('form-problems')).toContainText('Add a number, a note or a photo.');
    // An old Photos address (a link from 2.1) opens the Entry form.
    await page.evaluate((id) => (location.hash = `#p/${id}/photos`), plain.id);
    await expect(page.getByTestId('screen-entry')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`#p/${plain.id}/entry$`));
  });

  await test.step('on a project with required numbers, photos alone are enough too (a photos update, fix round)', async () => {
    const [{ n }] = await query('select count(*)::int as n from project_indicators pi join metric_definitions md on md.id = pi.metric_definition_id where pi.project_id = $1 and pi.required and md.retired_at is null', [projectId]);
    expect(n, 'the first demo project has required numbers').toBeGreaterThan(0);
    await openForm(page, projectId, 'entry');
    const form = currentScreen(page);
    // An extra entry (§162): none of them is marked required there.
    await expect(form.locator('[data-testid="indicator"][data-required="1"]')).toHaveCount(0);
    await addPhoto(page, cameraPhoto(411));
    const sent = await postAndSend(page, projectId);
    expect(sent.payload.metrics).toEqual({});
    expect(await query('select entry_type, note from field_reports where id = $1', [sent.id])).toEqual([{ entry_type: expect.stringMatching(/^(visit|business_metrics)$/), note: null }]);
    expect(await query('select count(*)::int as n from field_metric_values where report_id = $1', [sent.id])).toEqual([{ n: 0 }]);
  });

  await test.step('Story: who, the text and one photo; its screen is titled "Story"', async () => {

    await openForm(page, projectId, 'story');
    await currentScreen(page).getByTestId('send').click();
    await expect(currentScreen(page).getByTestId('form-problems')).not.toBeEmpty();
    await currentScreen(page).getByTestId('story-who').fill('  Mere  ');
    await currentScreen(page).getByTestId('story-text').fill('Example story told on the phone (test).');
    const story = await postAndSend(page, projectId);
    expect(await query('select entry_type, about_name, note from field_reports where id = $1', [story.id])).toEqual([{ entry_type: 'story', about_name: 'Mere', note: 'Example story told on the phone (test).' }]);
    await page.evaluate((id) => (location.hash = `#e/${id}`), story.id);
    await expect(page.getByTestId('screen-detail')).toBeVisible();
    await expect(page.getByTestId('title')).toHaveText('Story');
  });

  // Two refused posts are written straight into the phone's outbox (state 'error'), the
  // way the sync engine leaves a post the server answered 422 or "not assigned". The
  // step checks the worker can see why, send a fresh copy, or delete it after a question.
  await test.step('Your entries: three groups, a rejected entry in Fix\'s "Not used", collapse kept on reload, Send again and Delete (R45)', async () => {
    // A rejected entry on the server, and two posts SRCA refused ("Couldn't send") on the
    // phone: one it can take now, one for a project the worker left.
    const rejectedId = randomUUID();
    await query(
      `insert into field_reports (id, project_id, entry_type, submitted_by, device_created_at, visit_date, note, gps_status, status, client_app_version)
       values ($1, $2, 'visit', $3, now(), srca_today() - 8, 'Example entry not used (test).', 'skipped', 'rejected', 'test')`,
      [rejectedId, projectId, worker.id],
    );
    await page.getByTestId('sync-now').click();
    await expect.poll(() => readStore(page, 'entries').then((list) => list.some((e) => e.id === rejectedId)), { timeout: 60_000, message: 'the rejected entry is on the phone' }).toBe(true);
    const refused = await page.evaluate(
      ({ pid, uid }) =>
        new Promise((resolve, reject) => {
          const open = indexedDB.open('srca-field');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const t = db.transaction('outbox_reports', 'readwrite');
            const day = new Date().toISOString().slice(0, 10);
            const row = (id, note, lastError) => ({
              id, userId: uid, projectId: pid, createdAt: new Date().toISOString(), checkins: [], state: 'error', attempts: 1, lastError, sentAt: null,
              payload: { form: 'entry', entryType: 'visit', visitDate: day, note, checkinIds: [], metrics: {}, gps: { lat: null, lon: null, accuracy: null, status: 'skipped' }, consentIds: [], photoIds: [], planAsOf: null, noAutoLink: true },
            });
            const a = crypto.randomUUID();
            const b = crypto.randomUUID();
            t.objectStore('outbox_reports').put(row(a, 'Example refused entry sent again (test).', 'http_422'));
            t.objectStore('outbox_reports').put(row(b, 'Example refused entry deleted (test).', 'not_assigned'));
            t.oncomplete = () => {
              db.close();
              resolve({ again: a, gone: b });
            };
          };
        }),
      { pid: Number(plainId), uid: worker.id },
    );
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
    await openMenuItem(page, 'mine');
    const groups = page.getByTestId('mine-group');
    await expect(groups).toHaveCount(3);
    await expect(groups.nth(0)).toHaveAttribute('data-group', 'fix');
    await expect(groups.nth(1)).toHaveAttribute('data-group', 'waiting');
    await expect(groups.nth(2)).toHaveAttribute('data-group', 'approved');
    const fix = page.locator('[data-testid="mine-group"][data-group="fix"]');
    await expect(fix).toHaveAttribute('data-count', '2', { timeout: 15_000 });
    await expect(fix.locator(`[data-testid="entry-card"][data-entry-id="${rejectedId}"]`)).toHaveAttribute('data-status', 'notUsed');
    await expect(fix.getByTestId('mine-not-used')).toHaveText('Not used');
    await expect(fix.locator(`[data-entry-id="${refused.gone}"] [data-testid="entry-refused"]`)).toHaveText('This project was removed, or you are no longer on its team.');
    // The Menu's badge counts what needs the worker: the two refused, not the rejected one.
    await page.getByTestId('menu-open').click();
    await expect(page.getByTestId('menu-mine-count')).toHaveText('2');
    await page.keyboard.press('Escape');
    // An empty group is only its bar: no button.
    const approved = page.locator('[data-testid="mine-group"][data-group="approved"]');
    await expect(approved).toHaveAttribute('data-count', '0');
    await expect(approved.getByTestId('mine-group-toggle')).toHaveCount(0);
    await expect(approved).toContainText('None');
    // Collapse in place: the focus stays on the bar; a reload keeps it closed.
    const waitingBar = page.locator('[data-testid="mine-group-toggle"][data-group="waiting"]');
    await expect(waitingBar).toHaveAttribute('aria-expanded', 'true');
    await waitingBar.click();
    await expect(waitingBar).toHaveAttribute('aria-expanded', 'false');
    await expect(waitingBar).toBeFocused();
    await expect(page.locator('#mine-list-waiting')).toBeHidden();
    // The choice is written to IndexedDB without being waited for (screens-menu.js
    // saveOpen): reload only once it is there, or the unload can drop the write.
    await expect.poll(async () => (await metaValue(page, 'mineOpen'))?.waiting, { message: 'meta mineOpen is written' }).toBe(false);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
    await expect(page.getByTestId('screen-mine')).toBeVisible();
    await expect(page.locator('[data-testid="mine-group-toggle"][data-group="waiting"]')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#mine-list-waiting')).toBeHidden();
    await page.locator('[data-testid="mine-group-toggle"][data-group="waiting"]').click();
    // Send again: a fresh copy with a new id goes, and arrives.
    await fix.locator(`[data-entry-id="${refused.again}"] [data-testid="entry-retry"]`).click();
    await expect
      .poll(async () => (await query("select count(*)::int as n from field_reports where submitted_by = $1 and note = 'Example refused entry sent again (test).'", [worker.id]))[0].n, { timeout: 60_000, message: 'the copy arrives' })
      .toBe(1);
    // Delete asks first, then the refused post leaves the phone.
    await fix.locator(`[data-entry-id="${refused.gone}"] [data-testid="entry-delete"]`).click();
    await page.getByTestId('confirm-yes').click();
    await expect.poll(async () => (await readStore(page, 'outbox_reports')).filter((r) => r.state === 'error').length).toBe(0);
    await expect(fix).toHaveAttribute('data-count', '0');
    await expect(fix.locator(`[data-entry-id="${rejectedId}"]`), 'the Not used card stays, so no entry disappears').toBeVisible();
    await openMenuItem(page, 'home');
  });

  // `force: true` because the radio buttons are visually hidden behind their styled
  // labels; the check is still a real click on the input.
  await test.step('Settings: Pijin, kept on the phone and with the account; text size; high contrast', async () => {
    await openMenuItem(page, 'settings');
    await page.getByTestId('lang-pis').check({ force: true });
    await expect(page.locator('html')).toHaveAttribute('lang', 'pis');
    await expect(page.getByTestId('pijin-draft-note')).toBeVisible();
    await expect(page.getByTestId('title')).toHaveText('Seting');
    await openMenuItem(page, 'home');
    await expect(page.getByTestId('title')).toHaveText('Olketa projek');
    await expect(page.getByTestId('project-search')).toHaveAttribute('placeholder', 'Lukaotem');
    await waitForSyncIdle(page);
    await expect.poll(async () => (await query('select field_language from user_preferences where user_id = $1', [worker.id]))[0]?.field_language, { timeout: 30_000, message: 'the language is kept with the account' }).toBe('pis');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1');
    await expect(page.locator('html')).toHaveAttribute('lang', 'pis');
    await expect(page.getByTestId('title')).toHaveText('Olketa projek');
    // The reload's own sync redraws the screen when it ends: let it end first, so it
    // does not redraw Settings under the taps below.
    await waitForSyncIdle(page);

    await openMenuItem(page, 'settings');
    const size = () => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
    await page.getByTestId('text-size-large').check({ force: true });
    expect(await size()).toBeCloseTo(19.2, 1);
    await page.getByTestId('text-size-small').check({ force: true });
    expect(await size()).toBeCloseTo(14.4, 1);
    await page.getByTestId('text-size-normal').check({ force: true });
    expect(await size()).toBeCloseTo(16, 1);
    await page.getByTestId('high-contrast').check();
    await expect(page.locator('html')).toHaveClass(/\bhc\b/);
    await page.getByTestId('high-contrast').uncheck();
    await page.getByTestId('lang-en').check({ force: true });
    await expect(page.getByTestId('title')).toHaveText('Settings');
  });

  // The phone number is checked on the phone with the server's own rule, so a message
  // the server would refuse never waits in the outbox.
  await test.step('Contact us offline: saved on the phone, sent with the next sync', async () => {
    await openMenuItem(page, 'contact');
    await expect(page.getByTestId('contact-name')).toHaveValue('Test Field App');
    await expect(page.getByTestId('contact-email')).toHaveValue(worker.email);
    await context.setOffline(true);
    await page.getByTestId('contact-send').click();
    await expect(currentScreen(page).getByTestId('form-problems')).not.toBeEmpty();
    await page.getByTestId('contact-message').fill('Example help message from the phone (test).');
    await page.getByTestId('contact-phone').fill('call Mere');
    await page.getByTestId('contact-send').click();
    await expect(page.locator('#contact-phone')).toHaveAttribute('aria-invalid', 'true');
    expect((await outboxCounts(page)).help, 'a phone number the server would refuse is caught on the phone').toBe(0);
    await page.getByTestId('contact-phone').fill('+677 7491234');
    await expect(page.getByTestId('contact-add-picture')).toBeVisible();
    await page.getByTestId('photo-input-one').setInputFiles(cameraPhoto(402));
    await expect(page.getByTestId('contact-picture')).toHaveCount(1, { timeout: 15_000 });
    await page.getByTestId('contact-send').click();
    await expect.poll(async () => (await outboxCounts(page)).help).toBe(1);
    expect((await readStore(page, 'outbox_help'))[0].payload.message).toBe('Example help message from the phone (test).');
    await context.setOffline(false);
    await page.getByTestId('sync-now').click();
    await expect.poll(() => outboxCounts(page), { timeout: 60_000 }).toEqual({ reports: 0, photos: 0, consents: 0, help: 0 });
    const [msg] = await query('select h.message, h.phone, m.kind from field_help_messages h left join media m on m.id = h.media_id where h.user_id = $1', [worker.id]);
    expect(msg).toEqual({ message: 'Example help message from the phone (test).', phone: '+677 7491234', kind: 'help_picture' });
  });

  await test.step('a Menu choice leaves focus on the new screen\'s title (final sweep F2)', async () => {
    for (const item of ['todo', 'mine']) {
      await openMenuItem(page, item);
      // The dialog's 'close' event comes a task after the new screen is drawn; give it
      // time, so a focus pulled back to the Menu button would show.
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
      expect(await page.evaluate(() => document.activeElement?.id), `after Menu → ${item}`).toBe('title');
    }
  });

  await test.step('the Menu with the keyboard: Escape closes it and focus returns to Menu', async () => {
    await page.getByTestId('menu-open').click();
    await expect(page.getByTestId('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('menu')).toBeHidden();
    await expect(page.getByTestId('menu-open')).toBeFocused();
  });

  expect(pageErrors).toEqual([]);
});

// A test that changes shared demo data sets restorePlace; afterEach undoes it even when
// the test fails half-way, so later specs see the seed as it was.
let restorePlace = null;
test.afterEach(async () => {
  if (restorePlace) await restorePlace();
  restorePlace = null;
});

// R46 (privacy on a lost phone): after 30 days without a sync the app wipes exact project
// places, addresses and the GPS of its sent posts from IndexedDB, keeping only the
// status. Time passing is simulated by writing an old lastSyncedAt into the meta store.
// The next sync brings the places back with a full (not ETag-cached) download.
test('a phone that has not synced for 30 days forgets exact places and where its posts were sent from (R46)', async ({ page, context }) => {
  test.setTimeout(3 * 60_000);
  const w = addAccount('fieldwipe', { roles: ['field'], displayName: 'Test Field Wipe' });
  // The demo project gets an exact point for this test, and loses it again after.
  const projectId = testUser('field').projectIds[0];
  const [before] = await query('select exact_lat, exact_lon, public_lat, public_lon from projects where id = $1', [projectId]);
  const [project] = await query('update projects set exact_lat = -9.4312, exact_lon = 159.9421 where id = $1 returning id, exact_lat', [projectId]);
  restorePlace = () =>
    query('update projects set exact_lat = $2, exact_lon = $3, public_lat = $4, public_lon = $5 where id = $1', [projectId, before.exact_lat, before.exact_lon, before.public_lat, before.public_lon]);
  await query('insert into project_assignments (project_id, user_id) values ($1, $2) on conflict do nothing', [project.id, w.id]);
  await signIn(page, 'fieldwipe', { next: '/field/' });
  await openFieldApp(page, { projects: 1 });
  const cached = async () => (await readStore(page, 'projects')).find((p) => String(p.id) === String(project.id));
  expect((await cached()).exactLat).toBeCloseTo(Number(project.exact_lat), 5);

  // A post sent from the project, with the phone's position: history keeps only its status.
  await openForm(page, project.id, 'entry');
  await addPhoto(page, cameraPhoto(412));
  const sent = await postAndSend(page, project.id);
  expect(sent.payload.gps).toEqual({ status: 'captured' });
  expect(await query('select gps_lat from field_reports where id = $1', [sent.id])).toEqual([{ gps_lat: expect.anything() }]);
  // As a 2.1.x phone left it: the position in the history record too.
  await page.evaluate(
    (id) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('srca-field');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const t = db.transaction('history', 'readwrite');
          const store = t.objectStore('history');
          store.get(id).onsuccess = (e) => {
            const h = e.target.result;
            store.put({ ...h, payload: { ...h.payload, gps: { status: 'captured', lat: -9.43217, lon: 159.95123, accuracy: 8 } } });
          };
          t.oncomplete = () => {
            db.close();
            resolve();
          };
          t.onerror = () => reject(t.error);
        };
      }),
    sent.id,
  );
  await waitForSyncIdle(page);

  // 31 days without a sync, then opened with no signal.
  await context.setOffline(true);
  const old = Date.now() - 31 * 24 * 60 * 60 * 1000;
  await metaValue(page, 'lastSyncedAt', old);
  await metaValue(page, 'lastSyncAt', new Date(old).toISOString());
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
  await openMenuItem(page, 'home');
  await expect(page.getByTestId('places-note')).toBeVisible();
  expect(await cached()).toMatchObject({ exactLat: null, exactLon: null, address: null });
  const history = await readStore(page, 'history');
  expect(history.map((h) => h.payload?.gps)).toEqual([{ status: 'captured' }]);
  expect(JSON.stringify(history)).not.toContain('159.95123');
  expect(await metaValue(page, 'bootstrapEtag'), 'the next download is a full one').toBeUndefined();

  // The next sync brings the places back, and the note goes.
  await context.setOffline(false);
  await page.getByTestId('sync-now').click();
  await waitForSyncIdle(page);
  await expect.poll(async () => (await cached())?.exactLat, { timeout: 30_000 }).toBeCloseTo(Number(project.exact_lat), 5);
  await expect(page.getByTestId('places-note')).toBeHidden();
});

/** One value of the app's IndexedDB `meta` store; `set` writes it (to stand in for time passing). */
function metaValue(page, key, set) {
  return page.evaluate(
    ([k, v, write]) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('srca-field');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const t = db.transaction('meta', write ? 'readwrite' : 'readonly');
          const req = write ? t.objectStore('meta').put(v, k) : t.objectStore('meta').get(k);
          req.onerror = () => reject(req.error);
          t.oncomplete = () => {
            db.close();
            resolve(write ? undefined : req.result);
          };
        };
      }),
    [key, set ?? null, set !== undefined],
  );
}

// The server caps each account's photo uploads per day (src/services/field-quota.js). A
// photo over the cap must wait on the phone ('upload_quota', held for an hour) without
// blocking the entry or the rest of the sync, and without the "can't reach SRCA" banner.
// The day's usage is faked with one 500 MB media row, deleted again before the photo goes.
test('over the day\'s photo allowance the photo waits on the phone while the entry and the download still go (final sweep SC-2, BB-2)', async ({ page }) => {
  test.setTimeout(3 * 60_000);
  const busy = addAccount('fieldquota', { roles: ['field'], displayName: 'Test Field Quota' });
  const projectId = testUser('field').projectIds[0];
  await query('insert into project_assignments (project_id, user_id) values ($1, $2) on conflict do nothing', [projectId, busy.id]);
  // A day's worth of photos already stored by this account (the server's 500 MB cap).
  const [day] = await query(
    `insert into media (kind, mime_type, width, height, byte_size, sha256, uploaded_by, review_status)
     values ('field_photo', 'image/jpeg', 1, 1, 524288000, $1, $2, 'pending') returning id`,
    ['d'.repeat(64), busy.id],
  );
  await signIn(page, 'fieldquota', { next: '/field/' });
  await openFieldApp(page, { projects: 1 });
  await waitForSyncIdle(page);
  const syncedBefore = await metaValue(page, 'lastSyncedAt');

  await openForm(page, projectId, 'entry');
  await fillRequired(page, 3);
  await addPhoto(page, cameraPhoto(405));
  await currentScreen(page).getByTestId('send').click();
  await expect
    .poll(async () => (await query('select count(*)::int as n from field_reports where submitted_by = $1', [busy.id]))[0].n, { timeout: 60_000, message: 'the entry itself arrives' })
    .toBe(1);
  await expect.poll(() => metaValue(page, 'photoHoldUntil'), { timeout: 30_000, message: 'the phone holds photos back for the hour' }).toBeGreaterThan(Date.now());
  await waitForSyncIdle(page);
  const [photo] = await readStore(page, 'outbox_photos');
  expect(photo, 'the photo waits on the phone, not refused').toMatchObject({ state: 'waiting', lastError: 'upload_quota' });
  expect(await metaValue(page, 'lastSyncedAt'), 'the rest of the run (the download) finished').toBeGreaterThan(syncedBefore ?? 0);
  await expect(page.getByTestId('sync-banner'), 'no "can\'t reach SRCA"').not.toHaveAttribute('data-state', 'retrying');

  // Sync now while held sends nothing; once the hour has passed (and the day's uploads
  // are older), the photo goes.
  await page.getByTestId('sync-now').click();
  await waitForSyncIdle(page);
  expect((await outboxCounts(page)).photos).toBe(1);
  await query('delete from media where id = $1', [day.id]);
  await metaValue(page, 'photoHoldUntil', 0);
  await page.getByTestId('sync-now').click();
  await expect.poll(() => outboxCounts(page), { timeout: 60_000, message: 'the held photo is sent' }).toEqual({ reports: 0, photos: 0, consents: 0, help: 0 });
  expect((await query("select count(*)::int as n from media m join field_reports r on r.id = m.report_id where r.submitted_by = $1 and m.kind = 'field_photo'", [busy.id]))[0].n).toBe(1);
});

// FP-4 on the phone: a Fix shows the photos staff already approved without their ×, and
// counts them. The server never takes an approved photo off (services/sync.js
// dropPhotosLeftOut), but until 2026-12-04 the phone dropped the list (entries.js
// mergeEntries), so the worker could "remove" an approved Story photo, add another, and
// the Story ended up with two.
test('Fix keeps the photos staff approved: no ×, and a Story with one has no room for another (FP-4)', async ({ page }) => {
  test.setTimeout(2 * 60_000);
  const w = addAccount('fieldlock', { roles: ['field'], displayName: 'Test Field Lock' });
  const projectId = testUser('field').projectIds[0];
  await query('insert into project_assignments (project_id, user_id) values ($1, $2) on conflict do nothing', [projectId, w.id]);
  const storyId = randomUUID();
  await query(
    `insert into field_reports (id, project_id, entry_type, submitted_by, device_created_at, visit_date, note, gps_status, status, review_comment, client_app_version)
     values ($1, $2, 'story', $3, now(), srca_today() - 5, 'Example story with an approved photo (test).', 'skipped', 'needs_changes', 'Please add her first name (test).', 'test')`,
    [storyId, projectId, w.id],
  );
  const bytes = cameraPhoto(421).buffer;
  const [photo] = await query(
    `insert into media (kind, mime_type, width, height, byte_size, sha256, report_id, uploaded_by, review_status, created_at)
     values ('field_photo', 'image/jpeg', 640, 480, $1, $2, $3, $4, 'approved', now() - interval '1 hour') returning id`,
    [bytes.length, createHash('sha256').update(bytes).digest('hex'), storyId, w.id],
  );
  await query('insert into media_blobs (media_id, data, thumb) values ($1, $2, $2)', [photo.id, bytes]);

  await signIn(page, 'fieldlock', { next: '/field/' });
  await openFieldApp(page, { projects: 1 });
  await openProject(page, projectId);
  const card = page.locator(`#screen-project [data-testid="entry-card"][data-entry-id="${storyId}"]`);
  await expect(card).toHaveAttribute('data-status', 'sentBack');
  await card.getByTestId('fix').click();
  const form = currentScreen(page);
  await expect(form.getByTestId('existing-photo')).toHaveCount(1);
  await expect(form.getByTestId('remove-existing-photo'), 'an approved photo has no ×').toHaveCount(0);
  await expect(form.getByTestId('add-photo'), 'the Story\'s one photo is taken').toHaveCount(0);
  await form.getByTestId('story-who').fill('Mere');
  await form.getByTestId('send').click();
  await expect.poll(async () => (await query('select version, status from field_reports where id = $1', [storyId]))[0], { timeout: 60_000 }).toEqual({ version: 2, status: 'pending_review' });
  expect(await query('select id from media where report_id = $1 and deleted_at is null', [storyId])).toEqual([{ id: photo.id }]);
});
