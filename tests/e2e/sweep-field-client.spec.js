// Field app fixes from the overnight sweep (area "field-client") that only a browser
// shows, on a phone (Pixel 7). Each test fails on the code before its fix:
//
//   - Send waits while photos are still being prepared, and neither Send nor Delete
//     draft lets a photo that finishes afterwards write the draft back
//     (screens-forms.js send, saveDraft's `gone`);
//   - a photo worker that fails to load does not leave "Getting the photo ready…" up for
//     good: the page canvas takes over (photo.js inWorker);
//   - the Menu keeps its focus when a sync or online/offline redraws it (WCAG 2.4.3,
//     screens-menu.js drawMenu);
//   - a sign-out made offline only ends the session of the person who signed out, not
//     the next person's (sync.js finishPendingLogout);
//   - cached data with no cached user is cleared when someone signs in (sync.js
//     adoptUser);
//   - the Contact us message and picture survive a reload (screens-menu.js, drafts
//     store).
//
// The photo tests serve a changed photo-worker.js (slow, or failing to load) through
// context.route, with service workers blocked so the shell is not answered from the
// service worker's cache. Accounts are this spec's own; one sign-in lapse is stood in
// for by deleting that account's session rows (documented exception to "the database
// is only read", docs/CONVENTIONS.md, field app test hooks).

import { test, expect } from '@playwright/test';
import { cameraPhoto } from './fixtures/camera-photos.mjs';
import { addAccount } from './helpers/accounts.js';
import { signIn, testUser } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { openFieldApp, openForm, openMenuItem, outboxCounts, readStore, signOutFromMenu, waitForSyncIdle } from './helpers/field.js';

test.use({ geolocation: { latitude: -9.43, longitude: 159.95, accuracy: 12 }, permissions: ['geolocation'] });
test.afterAll(closeDb);

/** One value of the app's `meta` store, or undefined. */
function metaValue(page, key) {
  return page.evaluate(
    (k) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('srca-field');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const req = db.transaction('meta', 'readonly').objectStore('meta').get(k);
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            db.close();
            resolve(req.result);
          };
        };
      }),
    key,
  );
}

/** A field account of this spec's own, on the demo field account's first project. */
async function fieldAccount(key) {
  const account = addAccount(key, { roles: ['field'], displayName: `Test Sweep ${key}` });
  const projectId = testUser('field').projectIds[0];
  await query('insert into project_assignments (project_id, user_id) values ($1, $2) on conflict do nothing', [projectId, account.id]);
  return { account, projectId };
}

/** The app is drawn and its projects are on the phone (no service worker needed). */
async function fieldReady(page) {
  await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
  await expect(page.locator('#screen-projects [data-testid="project-row"]').first()).toBeVisible({ timeout: 30_000 });
}

/** Serve /field/photo-worker.js with `extra` added after the real file. */
async function changeWorker(context, extra) {
  await context.route('**/field/photo-worker.js*', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: `${await res.text()}\n${extra}\n` });
  });
}

test.describe('photos still being prepared', () => {
  test.use({ serviceWorkers: 'block' });

  test('Send waits for them, and a photo that finishes after Send or Delete draft never writes the draft back', async ({ page, context }) => {
    test.setTimeout(3 * 60_000);
    // Each photo answers 1.5 s late, as on a slow phone.
    await changeWorker(
      context,
      `if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
        const real = self.onmessage;
        self.onmessage = (e) => setTimeout(() => real(e), 1500);
      }`,
    );
    const { account, projectId } = await fieldAccount('sweepphotos');
    await signIn(page, 'sweepphotos', { next: '/field/' });
    await fieldReady(page);
    await context.setOffline(true);
    const busy = page.locator('#main #photo-busy');
    const ownDrafts = async () => (await readStore(page, 'drafts')).filter((d) => d.userId === account.id);

    await test.step('Send while photos are being prepared: nothing is sent; Send after: one post with all three', async () => {
      await openForm(page, projectId, 'entry');
      await page.getByTestId('photo-input').setInputFiles([cameraPhoto(701), cameraPhoto(702), cameraPhoto(703)]);
      await expect(page.locator('#main [data-testid="draft-photo"]')).toHaveCount(1, { timeout: 20_000 });
      await expect(busy).toBeVisible();
      await page.locator('#main').getByTestId('send').click();
      await expect(page.locator('#toast')).toHaveText('Getting the photo ready…');
      await expect(busy).toBeHidden({ timeout: 30_000 });
      expect((await outboxCounts(page)).reports, 'Send waited for the photos').toBe(0);
      const [draft] = await ownDrafts();
      expect(draft.photos).toHaveLength(3);

      await page.locator('#main').getByTestId('send').click();
      await expect.poll(async () => (await outboxCounts(page)).reports).toBe(1);
      const [report] = await readStore(page, 'outbox_reports');
      const photos = await readStore(page, 'outbox_photos');
      expect(report.payload.photoIds.sort()).toEqual(draft.photos.map((p) => p.id).sort());
      expect(photos.map((p) => p.id).sort()).toEqual(draft.photos.map((p) => p.id).sort());
      expect(photos.every((p) => p.reportId === report.id)).toBe(true);
      expect(await ownDrafts(), 'the draft is gone with the post').toEqual([]);
    });

    await test.step('Delete draft while photos are being prepared: the draft stays deleted', async () => {
      // Delete draft shows on a form opened with a kept draft.
      await openForm(page, projectId, 'entry');
      await page.locator('#main').getByTestId('notes').fill('A draft to delete (test).');
      await expect.poll(async () => (await ownDrafts()).length).toBe(1);
      await openForm(page, projectId, 'entry');
      await expect(page.locator('#main').getByTestId('delete-draft')).toBeVisible();
      await page.getByTestId('photo-input').setInputFiles([cameraPhoto(711), cameraPhoto(712), cameraPhoto(713)]);
      await expect(page.locator('#main [data-testid="draft-photo"]')).toHaveCount(1, { timeout: 20_000 });
      await page.locator('#main').getByTestId('delete-draft').click();
      await page.locator('#confirm-yes').click();
      await expect(busy).toBeHidden({ timeout: 30_000 });
      // The last photo's write (if any) has had time to land.
      await page.waitForTimeout(500);
      expect(await ownDrafts(), 'no draft came back').toEqual([]);
      expect((await outboxCounts(page)).photos, 'only the first post’s photos wait').toBe(3);
    });
  });

  test('a photo worker that fails to load: the page prepares the photo instead', async ({ page, context }) => {
    test.setTimeout(2 * 60_000);
    // Throws only in the worker; the page's own import of processImage still works.
    await context.route('**/field/photo-worker.js*', async (route) => {
      const res = await route.fetch();
      const failing = `if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) throw new Error('test: the photo worker fails to load');\n`;
      await route.fulfill({ response: res, body: failing + (await res.text()) });
    });
    const { projectId } = await fieldAccount('sweepworker');
    await signIn(page, 'sweepworker', { next: '/field/' });
    await fieldReady(page);
    await context.setOffline(true);
    await openForm(page, projectId, 'entry');
    await page.getByTestId('photo-input').setInputFiles([cameraPhoto(721), cameraPhoto(722)]);
    await expect(page.locator('#main [data-testid="draft-photo"]'), 'both photos are prepared by the page').toHaveCount(2, { timeout: 30_000 });
    await expect(page.locator('#main #photo-busy')).toBeHidden();
    await expect(page.locator('#main #add-photo')).toBeEnabled();
  });
});

test('the Menu keeps its focus when a sync or going offline redraws it (WCAG 2.4.3)', async ({ page, context }) => {
  test.setTimeout(2 * 60_000);
  await fieldAccount('sweepmenu');
  await signIn(page, 'sweepmenu', { next: '/field/' });
  await openFieldApp(page, { projects: 1 });
  await waitForSyncIdle(page);
  await page.getByTestId('menu-open').click();
  const menu = page.getByTestId('menu');
  await expect(menu).toBeVisible();
  const todo = menu.getByTestId('menu-todo');
  await todo.focus();
  await context.setOffline(true);
  await expect(page.getByTestId('sync-banner')).toHaveAttribute('data-state', 'offline');
  await expect(menu.getByTestId('menu-todo'), 'still on To do after going offline').toBeFocused();
  await context.setOffline(false);
  // Back online: a sync runs (sync-start and sync-end each redraw the Menu).
  await expect(page.getByTestId('sync-banner')).not.toHaveAttribute('data-state', 'offline');
  await waitForSyncIdle(page);
  await menu.getByTestId('menu-settings').focus();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await waitForSyncIdle(page);
  await expect(menu.getByTestId('menu-settings'), 'still on Settings after a sync').toBeFocused();
  await expect(menu).toBeVisible();
});

test('a sign-out made offline ends only the session of the person who signed out', async ({ page, context }) => {
  test.setTimeout(3 * 60_000);
  const a = addAccount('sweepout', { roles: ['field'], displayName: 'Test Sweep Sign-out' });
  await signIn(page, 'sweepout', { next: '/field/' });
  await openFieldApp(page, { projects: 0 });
  await waitForSyncIdle(page);
  await context.setOffline(true);
  await expect(page.getByTestId('sync-banner')).toHaveAttribute('data-state', 'offline');
  await signOutFromMenu(page);
  await expect(page.getByTestId('screen-gate')).toBeVisible();
  const flag = await metaValue(page, 'pendingLogout');
  expect(flag, 'a sign-out is pending').toBeTruthy();
  await page.close();

  // A's server session lapses on its own before any run finished the sign-out (the idle
  // limit, Sign out all devices, a reset).
  await query("delete from session where (sess::jsonb ->> 'userId')::int = $1", [a.id]);
  await context.setOffline(false);

  const next = await context.newPage();
  const b = await signIn(next, 'field2', { next: '/field/' });
  await expect(next.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
  await expect.poll(() => metaValue(next, 'pendingLogout'), { timeout: 20_000, message: 'the pending sign-out is finished' }).toBeUndefined();
  await waitForSyncIdle(next);
  const session = await (await next.request.get('/api/auth/session')).json();
  expect(session.user?.id, 'field2 is still signed in').toBe(b.id);
  expect(new URL(next.url()).pathname).toBe('/field/');
  await expect(next.getByTestId('screen-gate')).toBeHidden();
  expect(flag, 'the flag named who signed out').toEqual({ userId: a.id });
});

test('cached projects with no cached user are cleared when someone signs in', async ({ page, context }) => {
  test.setTimeout(2 * 60_000);
  const { account } = await fieldAccount('sweepadopt');
  await signIn(page, 'sweepadopt', { next: '/field/' });
  await openFieldApp(page, { projects: 1 });
  await waitForSyncIdle(page);
  await context.setOffline(true);
  // What a download still running during a sign-out leaves behind once clearCachedData
  // has run: the previous person's projects and map settings, with no user.
  const left = await page.evaluate(async (userId) => {
    const req = (r) => new Promise((resolve, reject) => ((r.onsuccess = () => resolve(r.result)), (r.onerror = () => reject(r.error))));
    const db = await req(indexedDB.open('srca-field'));
    const t = db.transaction(['meta', 'projects'], 'readwrite');
    t.objectStore('meta').delete('user');
    t.objectStore('meta').put({ mapTiles: 'https://tiles.example/{z}/{x}/{y}?key=stale' }, 'bootstrap');
    t.objectStore('projects').put({ id: 999999, name: 'Stale project (test)', exactLat: -9.4, exactLon: 159.9 });
    await new Promise((resolve) => (t.oncomplete = resolve));
    db.close();
    const sync = await import('/field/sync.js');
    await sync.adoptUser({ id: userId, displayName: 'Test Sweep sweepadopt', roles: ['field'] });
    return true;
  }, account.id);
  expect(left).toBe(true);
  expect(await readStore(page, 'projects'), 'no stale project stays').toEqual([]);
  expect(await metaValue(page, 'bootstrap'), 'nor the stale map settings').toBeUndefined();
  expect((await metaValue(page, 'user'))?.id).toBe(account.id);
});

test('Contact us: the message and the picture survive a reload, and go with Send', async ({ page, context }) => {
  test.setTimeout(2 * 60_000);
  const account = addAccount('sweepcontact', { roles: ['field'], displayName: 'Test Sweep Contact' });
  await signIn(page, 'sweepcontact', { next: '/field/' });
  await openFieldApp(page, { projects: 0 });
  await waitForSyncIdle(page);
  await context.setOffline(true);
  const TEXT = 'A long message to the office, typed before taking a picture (test).';
  const helpDrafts = async () => (await readStore(page, 'drafts')).filter((d) => d.form === 'help');

  await openMenuItem(page, 'contact');
  await page.getByTestId('contact-message').fill(TEXT);
  await page.getByTestId('photo-input-one').setInputFiles(cameraPhoto(731));
  await expect(page.getByTestId('contact-picture')).toHaveCount(1, { timeout: 20_000 });
  await expect.poll(async () => (await helpDrafts()).map((d) => [d.userId, d.message, d.photos.length])).toEqual([[account.id, TEXT, 1]]);

  // The browser was killed while the camera was open: the app opens again on Contact us.
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
  await expect(page.getByTestId('screen-contact')).toBeVisible();
  await expect(page.getByTestId('contact-message')).toHaveValue(TEXT);
  await expect(page.getByTestId('contact-picture')).toHaveCount(1);

  await page.getByTestId('contact-send').click();
  await expect.poll(async () => (await readStore(page, 'outbox_help')).map((x) => [x.payload.message, Boolean(x.picture)])).toEqual([[TEXT, true]]);
  expect(await helpDrafts(), 'the draft goes with Send').toEqual([]);
  await openMenuItem(page, 'contact');
  await expect(page.getByTestId('contact-message')).toHaveValue('');
});
