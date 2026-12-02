// Another person on the same phone (§10.10 "Signing out", §15 threat model "lost or
// shared field phones"):
//
//   1. Field worker A (an account made for this test) signs in on the phone, goes
//      offline and saves 3 posts, which wait in the outbox.
//   2. A signs out while still offline. The app warns first and names the count: "3
//      posts haven’t been sent. If you sign out, they stay on this phone and send next
//      time you sign in." A confirms; the cached projects and history are cleared, the
//      outbox is kept, and the server session is ended when the app next opens with
//      signal (pendingLogout, public/field/sync.js): here, when Sign in is tapped.
//   3. `field2` signs in on the same browser (same IndexedDB, same service worker) and
//      syncs. They never see A's posts (badge, Home, the project's posts) and the phone
//      never sends them: no post reaches the server while field2 is signed in, and A's
//      three stay in the outbox under A's id.
//   4. field2 signs out (nothing waiting, so no warning), A signs back in, and A's three
//      posts are sent, as A's, exactly once.
//
// Phone-sized (Pixel 7). Both people are on the project's field team, so field2 sees
// the very project A posted to. The database is only read.

import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { signIn, testUser } from './helpers/auth.js';
import { addAccount } from './helpers/accounts.js';
import { addToFieldTeam, createProject, staffSession } from './helpers/admin.js';
import { query, closeDb } from './helpers/db.js';
import { openFieldApp, openNewUpdate, outboxCounts, readStore, waitForSyncIdle } from './helpers/field.js';

// Only geolocation is granted, so Chromium refuses Background Sync: the service worker
// never sends anything by itself, and every send in this test is the page's own.
test.use({ geolocation: { latitude: -9.43, longitude: 159.95, accuracy: 12 }, permissions: ['geolocation'] });
test.afterAll(closeDb);

const POSTS = 3;
const REPORTS = '/api/field/reports';

/**
 * One value of the app's `meta` store (IndexedDB `srca-field`), or undefined.
 * @param {import('@playwright/test').Page} page
 * @param {string} key
 */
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

test('a second person signing in on the same phone never sees or sends the first person’s queued posts, which send once the first person is back', async ({ page, context, browser, baseURL }) => {
  test.setTimeout(4 * 60_000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    // The sync engine's own requests fail while the phone is offline; Chromium logs
    // those as network errors (docs/CONVENTIONS.md). Anything else is a fault.
    if (m.type() === 'error' && !/Failed to load resource: net::ERR_/.test(m.text())) problems.push(m.text());
  });
  // Every post the phone sends, and who was signed in on the phone when it went.
  let signedIn = null;
  const sent = [];
  context.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === REPORTS) sent.push({ id: r.postDataJSON()?.id, while: signedIn, fromWorker: r.serviceWorker() !== null });
  });

  const tag = randomBytes(3).toString('hex');
  const projectName = `Example shared phone ${tag} (test)`;
  // In A's notes only (not in the project's name), to look for on field2's screens.
  const mark = `note-of-A-${tag}`;
  const [{ today }] = await query('select srca_today()::text as today');
  const workerA = addAccount('fielda', { roles: ['field'], displayName: 'Test Field Worker A' });
  const field2 = testUser('field2');

  let project;
  await test.step('the admin adds a project with both people on its field team', async () => {
    const admin = await staffSession(browser, 'admin', { baseURL });
    try {
      project = await createProject(admin.page, { name: projectName, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Example area (test data)', startDate: today });
      await addToFieldTeam(admin.page, project.id, workerA);
      await addToFieldTeam(admin.page, project.id, field2);
    } finally {
      await admin.close();
    }
  });
  const projectRow = page.locator(`#screen-home [data-testid="home-project"][data-project-id="${project.id}"]`);
  const reportsBy = async (userId) => (await query('select count(*)::int as n from field_reports where project_id = $1 and submitted_by = $2', [project.id, userId]))[0].n;

  await test.step('A signs in, goes offline and saves 3 posts on the phone', async () => {
    await signIn(page, 'fielda', { next: '/field/' });
    signedIn = 'A';
    await openFieldApp(page);
    await waitForSyncIdle(page);
    await context.setOffline(true);
    await expect(page.getByTestId('sync-banner')).toHaveAttribute('data-state', 'offline');
    await projectRow.click();
    const screen = page.locator('#screen-project');
    await expect(screen.getByTestId('project-title')).toHaveText(projectName);
    await openNewUpdate(page);
    for (let i = 1; i <= POSTS; i += 1) {
      await screen.getByTestId('write').click();
      await page.getByTestId('write-text').fill(`Example post ${i} saved with no signal (${mark}).`);
      await page.getByTestId('write-save').click();
      await expect(page.locator('#write-sheet')).toBeHidden();
      await screen.getByTestId('post').click();
      await expect.poll(async () => (await outboxCounts(page)).reports, { message: `post ${i} saved on the phone` }).toBe(i);
    }
    await expect(page.getByTestId('sync-badge')).toHaveAttribute('data-count', String(POSTS));
    await expect(screen.locator('[data-testid="post-item"][data-status="saved"]')).toHaveCount(POSTS);
  });
  const queued = await readStore(page, 'outbox_reports');
  expect(queued.map((r) => String(r.userId))).toEqual(Array(POSTS).fill(String(workerA.id)));
  const queuedIds = queued.map((r) => r.id).sort();

  await test.step('A signs out while offline: the warning names the count, and the posts stay on the phone', async () => {
    // Sign out sits on Home.
    await page.getByTestId('tab-home').click();
    await page.getByTestId('sign-out').click();
    const dialog = page.locator('#confirm');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('data-testid', 'signout-confirm');
    await expect(page.locator('#confirm-message')).toHaveText(`${POSTS} posts haven’t been sent. If you sign out, they stay on this phone and send next time you sign in.`);
    await page.getByTestId('confirm-yes').click();
    await expect(page.getByTestId('screen-gate')).toBeVisible();
    await expect(page.getByTestId('gate-message')).toContainText('signed out');
    signedIn = null;
    expect(await readStore(page, 'projects'), 'the cached projects are cleared').toEqual([]);
    expect(await readStore(page, 'history'), 'and the history').toEqual([]);
    expect((await readStore(page, 'outbox_reports')).map((r) => r.id).sort(), 'the outbox is kept').toEqual(queuedIds);
    expect(await metaValue(page, 'pendingLogout'), 'the server session is ended once there is signal').toBe(true);
  });

  await test.step('back in signal, Sign in first ends A’s server session, without sending anything', async () => {
    await context.setOffline(false);
    // A's session cookie still works, so /login hands the phone straight back to the
    // app, which ends that session first (pendingLogout, before anything is sent) and
    // then shows the sign-in form.
    await page.getByTestId('gate-sign-in').click();
    await expect(page.locator('#login-email')).toBeVisible({ timeout: 20_000 });
    expect(new URL(page.url()).pathname).toBe('/login');
    expect(await metaValue(page, 'pendingLogout'), 'the pending sign-out finished').toBeUndefined();
    const session = await page.request.get('/api/auth/session');
    expect((await session.json()).user, 'nobody is signed in').toBeNull();
    expect(sent, 'nothing was sent').toEqual([]);
    expect(await reportsBy(workerA.id)).toBe(0);
  });

  await test.step('field2 signs in on the same phone: they never see or send A’s posts', async () => {
    await signIn(page, 'field2', { next: '/field/' });
    signedIn = 'field2';
    await openFieldApp(page);
    await waitForSyncIdle(page);
    // A full sync ran as field2 (it pulled field2's projects), and sent nothing of A's.
    await expect.poll(() => metaValue(page, 'lastSyncedAt'), { message: 'field2’s first sync finishes' }).toBeGreaterThan(0);
    await expect(projectRow).toBeVisible();
    await expect(page.getByTestId('sync-badge')).toBeHidden();
    await expect(page.getByTestId('sync-badge')).toHaveAttribute('data-count', '0');
    await expect(page.locator('#screen-home')).not.toContainText(mark);
    await projectRow.click();
    const screen = page.locator('#screen-project');
    await expect(screen.getByTestId('project-title')).toHaveText(projectName);
    await expect(screen.getByTestId('post-item'), 'none of A’s posts on the project').toHaveCount(0);
    await expect(screen).not.toContainText(mark);
    // Sync now, as field2: still nothing of A's goes.
    await page.getByTestId('sync-now').click();
    await waitForSyncIdle(page);
    expect(sent, 'no post was sent while field2 was signed in').toEqual([]);
    expect(await reportsBy(workerA.id)).toBe(0);
    expect(await reportsBy(field2.id)).toBe(0);
    expect((await readStore(page, 'outbox_reports')).map((r) => r.id).sort(), 'A’s posts wait, untouched').toEqual(queuedIds);
    expect((await readStore(page, 'outbox_reports')).every((r) => r.state === 'saved')).toBe(true);
  });

  await test.step('field2 signs out with nothing waiting: no warning', async () => {
    await page.getByTestId('tab-home').click();
    await page.getByTestId('sign-out').click();
    // Straight to the sign-in page: a warning would have stopped here and waited.
    await page.waitForURL((url) => url.pathname === '/login');
    signedIn = null;
  });

  await test.step('A signs back in and A’s posts are sent, as A’s, exactly once', async () => {
    await signIn(page, 'fielda', { next: '/field/' });
    signedIn = 'A';
    await openFieldApp(page);
    await expect.poll(async () => ({ ...(await outboxCounts(page)), server: await reportsBy(workerA.id) }), { message: 'A’s queue is sent', timeout: 60_000 }).toEqual({ reports: 0, photos: 0, consents: 0, server: POSTS });
    const stored = await query('select id::text, submitted_by, note from field_reports where project_id = $1 order by device_created_at', [project.id]);
    expect(stored.map((r) => r.id).sort()).toEqual(queuedIds);
    expect(stored.every((r) => r.submitted_by === workerA.id)).toBe(true);
    expect(stored.every((r) => r.note.includes(mark))).toBe(true);
    expect(sent.every((s) => s.while === 'A'), `every post went while A was signed in: ${JSON.stringify(sent)}`).toBe(true);
    expect(new Set(sent.map((s) => s.id)).size).toBe(POSTS);
    await expect(page.getByTestId('sync-badge')).toBeHidden();
  });

  expect(problems, 'no script errors').toEqual([]);
});
