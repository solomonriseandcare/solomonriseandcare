// A session the server ended (security review: "Field phones keep showing exact
// points, addresses and the tile key after the server ends the session"). The field
// app keeps each assigned project's exact point and address, and the map tile address
// with its key, in IndexedDB. When SRCA itself answers that the session is over
// (Team → Deactivate, Sign out all devices, a reset, the session limits), the phone
// drops them and shows the "signed out" gate; the outboxes stay, so nothing made on
// the phone is lost (public/field/sync.js forgetEndedSession). With no signal nothing
// is dropped: work offline carries on as §10.10 asks.
//
//   1. Deactivate: a worker syncs, goes into airplane mode and saves a post. An admin
//      deactivates the account. Reloading and "Sync now" with no signal keep the
//      projects, the exact point and the post. Back in signal, the next sync drops the
//      projects, entries, bootstrap and thumbnail cache and shows the gate; the post
//      stays in the outbox.
//   2. Sign out all devices while the app is closed: opening it with signal shows the
//      gate straight away, with the projects already gone.
//
// Phone-sized (Pixel 7). Each test uses an account of its own on a project of its own.
// Each project is made through the admin's real project page with an exact point, so
// the test can see that point arrive on the phone and then leave it.
//
// The rule in short: only an answer from SRCA itself ("your session has ended", 401)
// wipes the phone; a missing network never does, because a worker in the field must be
// able to keep working offline. What the worker made stays in the outbox for whoever
// signs in next on that account.

import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { addAccount } from './helpers/accounts.js';
import { addToFieldTeam, createProject, staffSession } from './helpers/admin.js';
import { query, closeDb } from './helpers/db.js';
import { openFieldApp, openForm, outboxCounts, readStore, waitForSyncIdle, currentScreen } from './helpers/field.js';

// Only geolocation is granted, so Chromium refuses Background Sync: every run in this
// test is the page's own.
test.use({ geolocation: { latitude: -9.43, longitude: 159.95, accuracy: 12 }, permissions: ['geolocation'] });
test.afterAll(closeDb);

const EXACT = { lat: '-9.4319', lon: '159.9556' };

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

// The Cache Storage the app keeps project thumbnails in; it must be emptied too.
const thumbCacheExists = (page) => page.evaluate(() => caches.has('srca-field-thumbs'));

/** An account of the test's own on a project of its own with an exact point. */
async function workerOnProject(browser, baseURL, key) {
  const tag = randomBytes(3).toString('hex');
  const [{ today }] = await query('select srca_today()::text as today');
  const worker = addAccount(key, { roles: ['field'], displayName: `Test Field Worker ${tag}` });
  const name = `Example ended session ${tag} (test)`;
  const admin = await staffSession(browser, 'admin', { baseURL });
  let project;
  try {
    project = await createProject(admin.page, { name, typeName: 'School / education', provinceName: 'Guadalcanal', areaLabel: 'Example area (test data)', startDate: today, exactLat: EXACT.lat, exactLon: EXACT.lon });
    await addToFieldTeam(admin.page, project.id, worker);
  } finally {
    await admin.close();
  }
  return { worker, project, name };
}

/** Team → the person → one of the account actions, confirmed, as an admin. */
async function teamAction(browser, baseURL, userId, action, button) {
  const admin = await staffSession(browser, 'admin', { baseURL });
  try {
    await admin.page.goto(`/admin/team/${userId}/${action}`);
    await admin.page.getByRole('button', { name: button, exact: true }).click();
    await admin.page.waitForURL((url) => url.pathname === '/admin/team');
    await expect(admin.page.locator('.toast--error')).toHaveCount(0);
  } finally {
    await admin.close();
  }
}

/** What the phone still holds of the account (the outbox aside). */
async function cached(page) {
  return {
    projects: (await readStore(page, 'projects')).length,
    entries: (await readStore(page, 'entries')).length,
    history: (await readStore(page, 'history')).length,
    bootstrap: (await metaValue(page, 'bootstrap')) !== undefined,
    user: (await metaValue(page, 'user')) !== undefined,
  };
}

// Script errors fail the test. The 401 the ended session answers is expected, as are
// network errors while offline.
function watchProblems(page) {
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => {
    // The sync engine's requests fail while offline; Chromium logs those as network
    // errors (docs/CONVENTIONS.md). Anything else is a fault.
    if (m.type() === 'error' && !/Failed to load resource: (net::ERR_|the server responded with a status of 401)/.test(m.text())) problems.push(m.text());
  });
  return problems;
}

test('deactivated: airplane mode keeps everything; the next sync with signal drops the projects and shows the gate, the post stays', async ({ page, context, browser, baseURL }) => {
  test.setTimeout(4 * 60_000);
  const problems = watchProblems(page);
  const { worker, project, name } = await workerOnProject(browser, baseURL, 'fieldgone');

  await test.step('the worker syncs: the project with its exact point is on the phone', async () => {
    await signIn(page, 'fieldgone', { next: '/field/' });
    await openFieldApp(page);
    await waitForSyncIdle(page);
    const projects = await readStore(page, 'projects');
    const mine = projects.find((p) => String(p.id) === String(project.id));
    expect(mine, 'the assigned project was downloaded').toBeTruthy();
    expect(mine.exactLat).toBeCloseTo(Number(EXACT.lat), 4);
    expect(await metaValue(page, 'bootstrap')).toBeTruthy();
  });

  await test.step('airplane mode: a post is saved on the phone', async () => {
    await context.setOffline(true);
    await expect(page.getByTestId('sync-banner')).toHaveAttribute('data-state', 'offline');
    await openForm(page, project.id, 'entry');
    await currentScreen(page).getByTestId('notes').fill('Example post saved with no signal before the account was deactivated.');
    await currentScreen(page).getByTestId('send').click();
    await expect.poll(async () => (await outboxCounts(page)).reports, { message: 'the post is saved on the phone' }).toBe(1);
  });

  await test.step('an admin deactivates the account', async () => {
    await teamAction(browser, baseURL, worker.id, 'disable', 'Deactivate');
    expect((await query('select status from users where id = $1', [worker.id]))[0].status).toBe('disabled');
  });

  await test.step('still with no signal: reloading and Sync now keep the projects, the exact point and the post', async () => {
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1');
    await expect(page.getByTestId('screen-gate')).toBeHidden();
    // The reload opens where the worker was: the project, drawn from the phone.
    await expect(page.getByTestId('screen-project')).toBeVisible();
    await expect(page.getByTestId('title')).toHaveText(name);
    await page.getByTestId('sync-now').click();
    await waitForSyncIdle(page);
    await expect(page.getByTestId('screen-gate')).toBeHidden();
    expect(await cached(page)).toMatchObject({ projects: 1, bootstrap: true, user: true });
    expect((await readStore(page, 'projects'))[0].exactLat).toBeCloseTo(Number(EXACT.lat), 4);
    expect((await outboxCounts(page)).reports).toBe(1);
  });

  await test.step('back in signal: the sync hears the session ended, drops what the account was shown and shows the gate', async () => {
    await context.setOffline(false);
    await expect(page.getByTestId('screen-gate')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('gate-message')).toContainText('signed out');
    await expect(page.getByTestId('gate-sign-in')).toBeVisible();
    await expect.poll(() => cached(page), { message: 'the projects, entries, history, bootstrap and cached user are gone' }).toEqual({ projects: 0, entries: 0, history: 0, bootstrap: false, user: false });
    expect(await thumbCacheExists(page), 'the thumbnail cache is emptied').toBe(false);
    expect(await metaValue(page, 'authState')).toBe('signed_out');
    // Taken down, not only hidden.
    await expect(page.locator('#main')).not.toContainText(name);
    // The post made with no signal stays, under the worker's id, for the next sign-in.
    const outbox = await readStore(page, 'outbox_reports');
    expect(outbox.map((r) => String(r.userId))).toEqual([String(worker.id)]);
    expect((await query('select count(*)::int as n from field_reports where submitted_by = $1', [worker.id]))[0].n).toBe(0);
  });

  expect(problems, 'no script errors').toEqual([]);
});

// The app is not running when the admin acts, so the wipe must happen on the next open,
// before any project is drawn; the gate is shown at /field/ itself, not by a redirect
// to /login, so the outbox stays readable by the app.
test('Sign out all devices while the app is closed: opening it with signal shows the gate with the projects already gone', async ({ page, browser, baseURL }) => {
  test.setTimeout(3 * 60_000);
  const problems = watchProblems(page);
  const { worker, project } = await workerOnProject(browser, baseURL, 'fieldended');

  await signIn(page, 'fieldended', { next: '/field/' });
  await openFieldApp(page);
  await waitForSyncIdle(page);
  expect((await readStore(page, 'projects')).map((p) => String(p.id))).toContain(String(project.id));

  // The app is closed (a page of the same origin outside the field app's scope keeps
  // IndexedDB readable for the assertions).
  await page.goto('/robots.txt');
  await teamAction(browser, baseURL, worker.id, 'sign-out', 'Sign out all devices');

  await page.goto('/field/');
  await expect(page.getByTestId('screen-gate')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('gate-message')).toContainText('signed out');
  expect(new URL(page.url()).pathname, 'the gate, not a redirect').toBe('/field/');
  expect(await cached(page)).toEqual({ projects: 0, entries: 0, history: 0, bootstrap: false, user: false });
  expect(await thumbCacheExists(page)).toBe(false);
  await expect(page.locator(`[data-project-id="${project.id}"]`)).toHaveCount(0);

  expect(problems, 'no script errors').toEqual([]);
});
