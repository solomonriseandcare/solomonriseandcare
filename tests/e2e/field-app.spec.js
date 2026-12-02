// The redesigned field app's own behaviour (brief §1.1-§1.8), on a phone (Pixel 7):
//
//   - Projects: search by name or place, the red "!" on a project with an entry sent back;
//   - a project: its Location block, the sent-back entry first with "Why it came back"
//     and Fix; the entry in full;
//   - Fix: the Entry form filled in with the reason on top; sending it replaces the entry
//     (version 2, waiting again) and the "!" goes;
//   - Add entry offers Photos, Entry and Story, in that order (brief §1.4);
//   - Entry: required numbers are checked on the phone with no signal; Photos and Story
//     send what they ask for and nothing else;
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

import { createHash, randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { cameraPhoto } from './fixtures/camera-photos.mjs';
import { addAccount } from './helpers/accounts.js';
import { signIn, testUser } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { openFieldApp, openForm, openMenuItem, openProject, outboxCounts, readStore, currentScreen, waitForSyncIdle } from './helpers/field.js';
import { addPhoto, fillRequired, postAndSend } from './helpers/field-post.js';
import { APP_VERSION } from '../../public/field/version.js';

test.use({ geolocation: { latitude: -9.43, longitude: 159.95, accuracy: 12 }, permissions: ['geolocation', 'clipboard-read', 'clipboard-write'] });

// An Entry sent without a check-in links itself to the project's earliest due one (the
// server's auto-link), and this spec posts on a project of the shared demo field
// account. Unlinking its own entries afterwards gives those check-ins back, so
// offline.spec.js (which needs 10 of them, later in the same run) still finds them.
let workerId = null;
test.afterAll(async () => {
  if (workerId != null) {
    await query('delete from field_report_checkins where report_id in (select id from field_reports where submitted_by = $1)', [workerId]);
  }
  await closeDb();
});

test('the field app: projects, Fix, required numbers offline, Photos, Story, Pijin and Contact us', async ({ page, context }) => {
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
  const row = page.locator(`#screen-projects [data-testid="project-row"][data-project-id="${projectId}"]`);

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

  await test.step('Add entry offers Photos, Entry and Story, in that order (brief §1.4)', async () => {
    await openProject(page, projectId);
    await page.getByTestId('add-entry').click();
    const sheet = page.getByTestId('add-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('.choice')).toHaveText(['Photos', 'Entry', 'Story']);
    await sheet.getByTestId('add-close').click();
    await expect(sheet).toBeHidden();
  });

  await test.step('Entry: required numbers are checked on the phone, offline', async () => {
    await openForm(page, projectId, 'entry');
    await context.setOffline(true);
    const form = currentScreen(page);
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
    await context.setOffline(false);
    await page.getByTestId('sync-now').click();
    await expect.poll(() => outboxCounts(page), { timeout: 60_000 }).toEqual({ reports: 0, photos: 0, consents: 0, help: 0 });
    const [sent] = await query("select entry_type, client_app_version from field_reports where submitted_by = $1 and note = 'Example entry made with no signal (test).'", [worker.id]);
    expect(sent).toEqual({ entry_type: expect.stringMatching(/^(visit|business_metrics)$/), client_app_version: APP_VERSION });
  });

  await test.step('Photos: a date and photos only; Story: who, the text and one photo', async () => {
    await openForm(page, projectId, 'photos');
    await expect(currentScreen(page).getByTestId('indicator')).toHaveCount(0);
    await expect(currentScreen(page).getByTestId('notes')).toHaveCount(0);
    await addPhoto(page, cameraPhoto(401));
    const photos = await postAndSend(page, projectId);
    expect(await query('select entry_type, note from field_reports where id = $1', [photos.id])).toEqual([{ entry_type: 'photos', note: null }]);
    expect(await query('select people_in_photo from media where report_id = $1', [photos.id])).toEqual([{ people_in_photo: 'unknown' }]);

    await openForm(page, projectId, 'story');
    await currentScreen(page).getByTestId('send').click();
    await expect(currentScreen(page).getByTestId('form-problems')).not.toBeEmpty();
    await currentScreen(page).getByTestId('story-who').fill('  Mere  ');
    await currentScreen(page).getByTestId('story-text').fill('Example story told on the phone (test).');
    const story = await postAndSend(page, projectId);
    expect(await query('select entry_type, about_name, note from field_reports where id = $1', [story.id])).toEqual([{ entry_type: 'story', about_name: 'Mere', note: 'Example story told on the phone (test).' }]);
  });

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

  await openForm(page, projectId, 'photos');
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
