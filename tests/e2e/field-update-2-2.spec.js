// The field app production runs (2.2.0, commit 713445b) and the shell this branch ships
// (APP_VERSION, 2.2.1 when written), both ways (house rule 15):
//
//   1. Update, 2.2.0 to the current shell. A phone on 2.2.0 saved an Entry with a photo
//      while SRCA's API was out of reach (it waits in the outbox) and keeps an unsent
//      Entry draft with a photo. The server now has the current shell: "Update ready",
//      the tap reloads into it, one shell cache is left, the queued post is sent and
//      taken (pending review), and the draft opens with its photo.
//   2. Rollback, the current shell to 2.2.0 (the deploy plan's way back: redeploy
//      713445b). A phone on the current shell queued an Entry, keeps a Contact us draft
//      (drafts key '<userId>:help', form 'help': 2.2.0 has no such draft) and signed out
//      with no signal (meta pendingLogout {userId}; 2.2.0 wrote `true`). The server
//      serves 713445b again: "Update ready", the tap reloads into 2.2.0, one shell cache
//      is left, 2.2.0 finishes the pending sign-out (the server session ends), the
//      queued Entry goes once the person signs in again (2.2.0 sends a person's outbox
//      only while they are signed in), and the Contact us draft is left as it was.
//
// "2.2.0" is every /field/ file read from git at 713445b (DEPLOYED_REF; d9a9c60 has the
// same files), each under the server's own headers (its CSP included); "the current
// shell" is what this server serves. The phone reaches the app through a small forward
// proxy that the test switches between the two, as a deploy or a rollback switches the
// server (startShellServer, helpers/field-shell.js): a rollback is offered by the
// browser's own update check, which Playwright's routes never see, so
// field-update.spec.js's ctx.route can't stand in for the server here. A
// persistent profile keeps the worker, its caches, IndexedDB and the cookie between the
// two sessions of each test, like a phone switched off and on. The API is held back
// (holdApi) until the new shell runs, so each post is sent by the shell the test means.
//
// No version is written here: the deployed one is read from 713445b's version.js and
// the new one is APP_VERSION. What keeps an update safe is that they differ, so the new
// worker fills a shell cache of its own while the running shell still reads its own
// (sw.js SHELL_CACHE). Both tests look at the two caches side by side while "Update
// ready" waits: a release that changed public/field/ but kept 2.2.0 would write its
// files into the cache the running shell reads from, and fails there.
//
// A post records the version of the shell that SENT it (sync.js reportBody appVersion,
// kept as field_reports.client_app_version), not the one that made it: test 1's post,
// made by 2.2.0, is sent by the current shell and says APP_VERSION; test 2's, made by
// the current shell, is sent by 2.2.0 and says 2.2.0.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { cameraPhoto } from './fixtures/camera-photos.mjs';
import { addAccount } from './helpers/accounts.js';
import { signIn, testUser } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { currentScreen, openForm, openMenuItem, outboxCounts, readStore, waitForSyncIdle } from './helpers/field.js';
import { addPhoto, fillNotes } from './helpers/field-post.js';
import { cachedText, fieldPolicies, holdApi, launchPhone, metaValue, runningVersion, shellCaches, shellFileAt, shellFilesAt, shellVersionAt, startShellServer, watchErrors } from './helpers/field-shell.js';
import { APP_VERSION } from '../../public/field/version.js';

test.afterAll(closeDb);

// Production's field app. FIELD_DEPLOYED_REF=<commit> runs both tests against another.
// Move it to the deployed commit after each deploy that ships a field app: the update
// test only proves a shell differs from this one, so once 2.2.1 is live a later field
// change that kept 2.2.1 would still pass against 2.2.0.
// Production runs c727501 (field app 2.2.3; its /field/ files are 256b745's) since
// 2026-12-04.
const DEPLOYED_REF = process.env.FIELD_DEPLOYED_REF || 'c727501';
// Read from git in beforeAll, not as the file loads: a commit git can't read (a shallow
// clone, a mistyped FIELD_DEPLOYED_REF) fails this file's tests, not the whole run's
// loading. Both are set before either test starts.
let DEPLOYED = null;
let DEPLOYED_FILES = null;
test.beforeAll(() => {
  DEPLOYED = shellVersionAt(DEPLOYED_REF);
  // The files that make that shell: its sw.js and every /field/ file of its SHELL list.
  DEPLOYED_FILES = shellFilesAt(DEPLOYED_REF);
});
const shellCache = (version) => `srca-field-shell-v${version}`;
const NO_OUTBOX = { reports: 0, photos: 0, consents: 0, help: 0 };

/** A field account of this spec's own on one demo project with no required number. */
async function fieldWorker(key) {
  const account = addAccount(key, { roles: ['field'], displayName: `Test ${key}` });
  const [project] = await query(
    `select p.id from projects p where p.id = any($1::bigint[])
        and not exists (select 1 from project_indicators pi where pi.project_id = p.id and pi.required)
      order by p.id limit 1`,
    [testUser('field').projectIds],
  );
  await query('insert into project_assignments (project_id, user_id) values ($1, $2) on conflict do nothing', [project.id, account.id]);
  return { account, projectId: project.id };
}

/**
 * A new phone opens the field app: the page installs its worker (it needs no session),
 * sends the browser to sign in, and the worker answers the redirect back to /field/
 * from its shell. Waits until the account's project is on the phone and no sync runs.
 */
async function firstOpen(page, key, projectId) {
  await page.goto('/field/');
  await page.waitForURL((url) => url.pathname === '/login');
  await expect
    .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/field/'))?.active?.state ?? null), { timeout: 30_000, message: 'the worker is active' })
    .toBe('activated');
  await signIn(page, key, { next: '/field/' });
  await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
  await expect(page.locator('html')).toHaveAttribute('data-sw-ready', '1', { timeout: 30_000 });
  await expect(page.locator(`#screen-projects [data-testid="project-row"][data-project-id="${projectId}"]`)).toBeVisible({ timeout: 30_000 });
  await waitForSyncIdle(page);
}

/** Entry form: a note and one photo, then Send. Returns the outbox row's id. */
async function queueEntry(page, projectId, note, photo) {
  const before = new Set((await readStore(page, 'outbox_reports')).map((r) => r.id));
  await openForm(page, projectId, 'entry');
  await fillNotes(page, note);
  await addPhoto(page, photo);
  await currentScreen(page).getByTestId('send').click();
  let id = null;
  await expect
    .poll(
      async () => {
        const rows = (await readStore(page, 'outbox_reports')).filter((r) => !before.has(r.id));
        id = rows[0]?.id ?? null;
        return rows.map((r) => [r.payload.form, r.payload.note, r.payload.photoIds.length]);
      },
      { message: 'the Entry waits in the outbox' },
    )
    .toEqual([['entry', note, 1]]);
  return id;
}

/** Ask the browser to look for a new worker now (a phone does on its own when the app opens). */
const checkForUpdate = (page) => page.evaluate(() => navigator.serviceWorker.getRegistration('/field/').then((r) => r.update()));

test('2.2.0 to the current shell: Update ready, its queued Entry is sent and its Entry draft keeps its photo', async ({ baseURL }) => {
  test.setTimeout(4 * 60_000);
  const { account, projectId } = await fieldWorker('fieldupd22');
  const QUEUED = 'Saved by 2.2.0 with no signal (test).';
  const DRAFT = 'Not sent yet: a draft from 2.2.0 (test).';
  const profile = mkdtempSync(path.join(tmpdir(), 'srca-field-update-22-'));
  const server = await startShellServer(baseURL);
  const launch = () => launchPhone(profile, baseURL, { proxy: { server: server.url } });
  const errors = [];
  let ctx = null;
  let queuedId = null;
  try {
    await test.step(`${DEPLOYED} (${DEPLOYED_REF}): sign in; an Entry with a photo waits in the outbox, an Entry draft with a photo on the phone`, async () => {
      server.serve(DEPLOYED_REF);
      ctx = await launch();
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      watchErrors(page, errors);
      await firstOpen(page, 'fieldupd22', projectId);
      // The page, the worker and the whole shell are 713445b's own files, not this
      // branch's with an old version.js, and the page kept the server's CSP and
      // Permissions-Policy, so 2.2.0 runs under them as on a phone.
      for (const f of DEPLOYED_FILES) expect(server.served, f).toContain(f);
      expect(await runningVersion(page)).toBe(DEPLOYED);
      expect(await shellCaches(page)).toEqual([shellCache(DEPLOYED)]);
      const policies = await fieldPolicies(baseURL);
      expect(policies[0], "the server's CSP").toContain("script-src 'self'");
      expect(await fieldPolicies(baseURL, page, shellCache(DEPLOYED)), "2.2.0's page has the server's headers").toEqual(policies);

      // No signal to SRCA from here on in this session: the post stays on the phone.
      await holdApi(ctx);
      queuedId = await queueEntry(page, projectId, QUEUED, cameraPhoto(741));
      expect(await outboxCounts(page)).toEqual({ ...NO_OUTBOX, reports: 1, photos: 1 });

      // A second Entry, left unsent: the project's Entry draft, written as it is typed.
      await openForm(page, projectId, 'entry');
      await fillNotes(page, DRAFT);
      await addPhoto(page, cameraPhoto(742));
      await page.getByTestId('back').click();
      await expect
        .poll(async () => (await readStore(page, 'drafts')).filter((d) => String(d.projectId) === String(projectId)).map((d) => [d.form, d.note, d.photos.length]))
        .toEqual([['entry', DRAFT, 1]]);
      await ctx.close();
      ctx = null;
    });

    await test.step(`the server has ${APP_VERSION}: "Update ready", the tap reloads into it, the post is sent, the draft opens`, async () => {
      server.serve(null);
      ctx = await launch();
      // Still no signal to SRCA: the old shell must not send the post, its worker's
      // Background Sync included, so the post is sent by the current shell.
      const release = await holdApi(ctx);
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      watchErrors(page, errors);
      await page.goto('/field/');
      await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
      expect(await runningVersion(page)).toBe(DEPLOYED);
      expect(await outboxCounts(page), 'the post still waits').toEqual({ ...NO_OUTBOX, reports: 1, photos: 1 });

      await checkForUpdate(page);
      await expect(page.getByTestId('update-ready')).toBeVisible({ timeout: 30_000 });
      // While "Update ready" waits, the new worker's files sit in a cache of their own,
      // and the cache the running 2.2.0 shell reads still holds 2.2.0's files.
      expect(await shellCaches(page), 'the new shell is a new version, with a cache of its own beside the running one').toEqual([shellCache(DEPLOYED), shellCache(APP_VERSION)].sort());
      for (const f of ['/field/sync.js', '/field/app.js']) expect(await cachedText(page, shellCache(DEPLOYED), f), `${f} in the running shell's cache`).toBe(shellFileAt(DEPLOYED_REF, f).toString());

      await waitForSyncIdle(page);
      await Promise.all([page.waitForEvent('load'), page.getByTestId('update-ready').click()]);
      await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
      expect(await runningVersion(page)).toBe(APP_VERSION);
      await expect.poll(() => shellCaches(page), { message: 'one shell cache left' }).toEqual([shellCache(APP_VERSION)]);

      // Signal again; Sync now sends what 2.2.0 queued.
      release();
      await waitForSyncIdle(page);
      await page.getByTestId('sync-now').click();
      await expect.poll(() => outboxCounts(page), { timeout: 60_000, message: 'the 2.2.0 post and its photo are sent' }).toEqual(NO_OUTBOX);
      expect(await query('select status, note, client_app_version, submitted_by from field_reports where id = $1', [queuedId])).toEqual([{ status: 'pending_review', note: QUEUED, client_app_version: APP_VERSION, submitted_by: account.id }]);
      expect(await query("select count(*)::int as n from media where report_id = $1 and kind = 'field_photo'", [queuedId])).toEqual([{ n: 1 }]);

      // The draft 2.2.0 kept opens in the current Entry form, note and photo with it.
      await openForm(page, projectId, 'entry');
      await expect(currentScreen(page).getByTestId('notes')).toHaveValue(DRAFT);
      await expect(page.locator('#screen-entry [data-testid="draft-photo"]')).toHaveCount(1);
      await ctx.close();
      ctx = null;
    });
  } finally {
    // A step that failed on a page error says which, beside its own message.
    if (errors.length) await test.info().attach('page errors', { body: errors.join('\n'), contentType: 'text/plain' });
    await ctx?.close().catch(() => {});
    await server.close();
    // Give the demo account's check-in back (offline.spec.js counts them).
    if (queuedId) await query('delete from field_report_checkins where report_id = $1', [queuedId]);
    rmSync(profile, { recursive: true, force: true });
  }
  expect(errors).toEqual([]);
});

test('the current shell back to 2.2.0: Update ready, the pending sign-out ends the session, the queued Entry goes after signing in, the Contact us draft is left alone', async ({ baseURL }) => {
  test.setTimeout(4 * 60_000);
  const { account, projectId } = await fieldWorker('fieldroll22');
  const QUEUED = `Saved by ${APP_VERSION} with no signal (test).`;
  const HELP = 'Please call me about the water tank (test).';
  const helpKey = `${account.id}:help`;
  const profile = mkdtempSync(path.join(tmpdir(), 'srca-field-rollback-22-'));
  const server = await startShellServer(baseURL);
  const launch = () => launchPhone(profile, baseURL, { proxy: { server: server.url } });
  const errors = [];
  let ctx = null;
  let queuedId = null;
  let helpDraft = null;
  try {
    await test.step(`${APP_VERSION}: an Entry waits in the outbox, a Contact us draft is kept, and a sign-out with no signal waits`, async () => {
      server.serve(null);
      ctx = await launch();
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      watchErrors(page, errors);
      await firstOpen(page, 'fieldroll22', projectId);
      expect(await runningVersion(page)).toBe(APP_VERSION);
      expect(await shellCaches(page)).toEqual([shellCache(APP_VERSION)]);

      await holdApi(ctx);
      queuedId = await queueEntry(page, projectId, QUEUED, cameraPhoto(751));

      // Contact us: a message typed and not sent; leaving the screen writes the draft.
      await openMenuItem(page, 'contact');
      await page.getByTestId('contact-message').fill(HELP);
      await openMenuItem(page, 'home');
      await expect
        .poll(async () => (await readStore(page, 'drafts')).filter((d) => d.form === 'help').map((d) => [d.key, d.userId, d.message, d.photos.length]))
        .toEqual([[helpKey, account.id, HELP, 0]]);
      helpDraft = (await readStore(page, 'drafts')).find((d) => d.key === helpKey);

      // Menu > Sign out with the Entry still waiting, and no signal: the server session
      // can't be ended now, so meta pendingLogout names who signed out.
      await page.getByTestId('menu-open').click();
      await page.getByTestId('menu').getByTestId('sign-out').click();
      await expect(page.getByTestId('signout-confirm')).toBeVisible();
      await page.getByTestId('confirm-yes').click();
      await expect(page.getByTestId('screen-gate')).toBeVisible();
      expect(await metaValue(page, 'pendingLogout')).toEqual({ userId: account.id });
      expect(await outboxCounts(page), 'the outbox stays on the phone').toEqual({ ...NO_OUTBOX, reports: 1, photos: 1 });
      const [open] = await query("select count(*)::int as n from session where (sess::jsonb ->> 'userId')::int = $1", [account.id]);
      expect(open.n, 'the server session is still open').toBeGreaterThan(0);
      await ctx.close();
      ctx = null;
    });

    await test.step(`the server goes back to ${DEPLOYED_REF}: "Update ready", and the tap reloads into ${DEPLOYED}`, async () => {
      server.serve(DEPLOYED_REF);
      ctx = await launch();
      // No signal to SRCA until 2.2.0 runs: the current shell must not finish the sign-out.
      const release = await holdApi(ctx);
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      watchErrors(page, errors);
      await page.goto('/field/');
      await expect(page.getByTestId('screen-gate')).toBeVisible({ timeout: 30_000 });
      expect(await runningVersion(page)).toBe(APP_VERSION);
      expect(await metaValue(page, 'pendingLogout'), 'the sign-out still waits').toEqual({ userId: account.id });

      // 713445b's sw.js differs from the current one byte for byte: a new worker.
      await checkForUpdate(page);
      await expect(page.getByTestId('update-ready')).toBeVisible({ timeout: 30_000 });
      expect(await shellCaches(page), 'the waiting 2.2.0 worker has a cache of its own beside the running one').toEqual([shellCache(APP_VERSION), shellCache(DEPLOYED)].sort());
      expect(await cachedText(page, shellCache(APP_VERSION), '/field/version.js'), "the running shell's cache is untouched").toContain(`APP_VERSION = '${APP_VERSION}'`);
      for (const f of DEPLOYED_FILES) expect(server.served, `${f} came from ${DEPLOYED_REF}`).toContain(f);
      expect(await fieldPolicies(baseURL, page, shellCache(DEPLOYED)), "2.2.0's page has the server's headers").toEqual(await fieldPolicies(baseURL));

      await waitForSyncIdle(page);
      await Promise.all([page.waitForEvent('load'), page.getByTestId('update-ready').click()]);
      // 2.2.0, still with no signal: its gate says the person signed out. It opens
      // IndexedDB at version 2 (idb.js DB_VERSION); a shell that had raised it would
      // leave 2.2.0 with a VersionError and no screen at all, and this wait fails.
      await expect(page.getByTestId('screen-gate')).toBeVisible({ timeout: 30_000 });
      expect(await runningVersion(page)).toBe(DEPLOYED);
      await expect.poll(() => shellCaches(page), { message: 'one shell cache left' }).toEqual([shellCache(DEPLOYED)]);
      expect(await metaValue(page, 'pendingLogout')).toEqual({ userId: account.id });

      // The phone's session cookie, sent from here (no browser route holds it back): it
      // still opens the field API, so the 401 below is about the session, not the call.
      const cookie = (await ctx.cookies(baseURL)).map((c) => `${c.name}=${c.value}`).join('; ');
      const withOldCookie = async () => {
        const res = await fetch(new URL('/api/field/bootstrap', baseURL), { headers: { cookie, 'X-SRCA-Client': 'field' } });
        await res.arrayBuffer();
        return res.status;
      };
      expect(await withOldCookie(), 'the phone\'s cookie opens the field API before the sign-out is finished').toBe(200);

      // Signal again, and the app is opened: 2.2.0 ends the server session first.
      release();
      await page.reload({ waitUntil: 'commit' });
      await page.waitForURL((url) => url.pathname === '/login', { timeout: 30_000 });
      await expect.poll(() => metaValue(page, 'pendingLogout'), { message: '2.2.0 finished the pending sign-out' }).toBeUndefined();
      expect(await query("select count(*)::int as n from session where (sess::jsonb ->> 'userId')::int = $1", [account.id]), 'the server session ended').toEqual([{ n: 0 }]);
      // /logout also cleared the browser's cookie, so the old one is replayed from here.
      expect(await withOldCookie(), 'the old cookie no longer opens the field API').toBe(401);
      expect(await outboxCounts(page), 'the Entry stays on the phone, waiting for its owner').toEqual({ ...NO_OUTBOX, reports: 1, photos: 1 });

      // The same person signs in again: 2.2.0 sends the Entry the current shell queued.
      await signIn(page, 'fieldroll22', { next: '/field/' });
      await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
      expect(await runningVersion(page)).toBe(DEPLOYED);
      await expect.poll(() => outboxCounts(page), { timeout: 60_000, message: `2.2.0 sends the ${APP_VERSION} post and its photo` }).toEqual(NO_OUTBOX);
      expect(await query('select status, note, client_app_version, submitted_by from field_reports where id = $1', [queuedId])).toEqual([{ status: 'pending_review', note: QUEUED, client_app_version: DEPLOYED, submitted_by: account.id }]);
      expect(await query("select count(*)::int as n from media where report_id = $1 and kind = 'field_photo'", [queuedId])).toEqual([{ n: 1 }]);

      // 2.2.0 has no Contact us draft: its form opens empty and the draft stays as it was.
      // 2.2.1 and later (production runs a3e1cad, 2.2.2) keep one: its form opens with the message.
      expect((await readStore(page, 'drafts')).filter((d) => d.form === 'help')).toEqual([helpDraft]);
      await openMenuItem(page, 'contact');
      await expect(page.getByTestId('contact-message')).toHaveValue(DEPLOYED === '2.2.0' ? '' : helpDraft.message);
      await openMenuItem(page, 'home');
      expect((await readStore(page, 'drafts')).filter((d) => d.form === 'help'), 'the draft is untouched').toEqual([helpDraft]);
      await ctx.close();
      ctx = null;
    });
  } finally {
    // A step that failed on a page error says which, beside its own message.
    if (errors.length) await test.info().attach('page errors', { body: errors.join('\n'), contentType: 'text/plain' });
    await ctx?.close().catch(() => {});
    await server.close();
    if (queuedId) await query('delete from field_report_checkins where report_id = $1', [queuedId]);
    rmSync(profile, { recursive: true, force: true });
  }
  expect(errors).toEqual([]);
});
