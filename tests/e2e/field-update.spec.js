// The current field app (APP_VERSION) reaching a phone that runs 2.1.0 (R47, D11; house
// rule 15): the phone holds a Photos post queued by 2.1.0 (no signal when it was made)
// and a Photos draft. The server now has the current shell: the phone shows "Update
// ready", the tap reloads into it (one shell cache left), the queued Photos post is sent
// unchanged and accepted as before (linked as an Entry: 2.2.0 removed the Photos form),
// and the draft opens in the Entry form, photo kept.
//
// "A 2.1.0 shell": in the first browser session every /field/ file (the page, sw.js,
// sync.js, idb.js, version.js and the rest) is the one 2.1.0 shipped, read from git at
// 904271c (OLD_REF), so the worker installed, its import graph and the page are really
// 2.1.0's. The second session gets what the server has (the current shell): the update
// check sees a new sw.js graph and version.js, exactly as a phone sees a deploy. A
// persistent profile keeps the service worker, IndexedDB and the session cookie between
// the two sessions. FIELD_OLD_REF=<commit> runs the same test from another old shell.
// The test compares with APP_VERSION rather than naming a release, so it keeps testing
// "2.1.0 to whatever ships" without an edit each release; it only insists that the
// current shell is a new version (a phone keeps its shell unless the version changes).
//
// Why it matters: phones in the field update whenever they next reach signal, often
// with work queued from the old version. An update that dropped or rejected that work
// would lose real visits. The test needs the git history (it reads OLD_REF with
// `git show`), so a shallow clone that lacks 904271c serves the current files instead
// and the "served" check below fails with a clear message.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, expect, chromium, devices } from '@playwright/test';
import { cameraPhoto } from './fixtures/camera-photos.mjs';
import { addAccount } from './helpers/accounts.js';
import { signIn, testUser } from './helpers/auth.js';
import { query, closeDb } from './helpers/db.js';
import { openForm, outboxCounts, readStore } from './helpers/field.js';
import { addPhoto } from './helpers/field-post.js';
import { APP_VERSION } from '../../public/field/version.js';

test.afterAll(closeDb);

const OLD_REF = process.env.FIELD_OLD_REF || '904271c';
const OLD_VERSION = '2.1.0';
// Content types for the files served from git, by file extension.
const TYPES = { js: 'text/javascript', css: 'text/css', json: 'application/json', html: 'text/html; charset=utf-8', webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2' };

/** One file of the field app as OLD_REF shipped it, or null when it had none. */
function oldFile(pathname) {
  const rel = pathname === '/field/' ? 'index.html' : pathname.slice('/field/'.length);
  if (!rel || rel.includes('..')) return null;
  try {
    return execFileSync('git', ['show', `${OLD_REF}:public/field/${rel}`], { maxBuffer: 16 * 1024 * 1024 });
  } catch {
    return null;
  }
}

/** Serve every /field/ file from OLD_REF in this browser context (the 2.1.0 shell). */
// Files the old commit did not have fall through to the real server (route.fallback).
// `served` records which paths were answered from git, so the test can prove the page
// and worker really were 2.1.0's.
async function serveOldShell(ctx) {
  const served = new Set();
  await ctx.route(
    (url) => url.pathname.startsWith('/field/'),
    (route) => {
      const { pathname } = new URL(route.request().url());
      const body = oldFile(pathname);
      if (!body) return route.fallback();
      served.add(pathname);
      const ext = pathname === '/field/' ? 'html' : pathname.split('.').pop();
      return route.fulfill({ status: 200, body, headers: { 'Content-Type': TYPES[ext] ?? 'application/octet-stream', 'Cache-Control': 'no-store' } });
    },
  );
  return served;
}

test('a 2.1.0 phone: Update ready, then its queued Photos post is sent and its Photos draft opens as an Entry', async ({ baseURL }) => {
  test.setTimeout(4 * 60_000);
  // An update needs a new version: the shell cache is named after it (sw.js).
  expect(APP_VERSION, 'the current shell is a newer version than the old one').not.toBe(OLD_VERSION);
  const worker = addAccount('fieldupdate', { roles: ['field'], displayName: 'Test Field Update' });
  // A project of the demo account's with no required number: a Photos post fits it.
  const [project] = await query(
    `select p.id from projects p where p.id = any($1::bigint[])
        and not exists (select 1 from project_indicators pi where pi.project_id = p.id and pi.required)
      order by p.id limit 1`,
    [testUser('field').projectIds],
  );
  await query('insert into project_assignments (project_id, user_id) values ($1, $2) on conflict do nothing', [project.id, worker.id]);

  // A persistent Chromium profile in a temp folder: closing and relaunching the context
  // keeps the service worker, its caches, IndexedDB and the cookie, like a phone that was
  // switched off and on. It is deleted in `finally`.
  const profile = mkdtempSync(path.join(tmpdir(), 'srca-field-update-'));
  const { defaultBrowserType: _type, ...pixel } = devices['Pixel 7'];
  const launch = () => chromium.launchPersistentContext(profile, { ...pixel, baseURL, timezoneId: 'Pacific/Guadalcanal' });
  const errors = [];
  const watch = (page) => {
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text()) && errors.push(m.text()));
  };
  let queuedId;
  try {
    await test.step('2.1.0: sign in; a Photos post waits in the outbox and a Photos draft on the phone', async () => {
      const ctx = await launch();
      const served = await serveOldShell(ctx);
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      watch(page);
      // The 2.1.0 page installs its worker first (the page needs no session; it then sends
      // the browser to sign in). Sign-in ends in a redirect to /field/, which a route
      // can't answer, so the 2.1.0 worker answers it from its shell, as on a phone.
      await page.goto('/field/');
      await page.waitForURL((url) => url.pathname === '/login');
      await expect
        .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration('/field/'))?.active?.state ?? null), { timeout: 30_000, message: '2.1.0\'s worker is active' })
        .toBe('activated');
      await signIn(page, 'fieldupdate', { next: '/field/' });
      await expect(page.locator('html')).toHaveAttribute('data-sw-ready', '1', { timeout: 30_000 });
      await expect(page.locator(`#screen-projects [data-testid="project-row"][data-project-id="${project.id}"]`)).toBeVisible({ timeout: 30_000 });
      expect(await page.evaluate(() => caches.keys())).toContain(`srca-field-shell-v${OLD_VERSION}`);
      // The worker and the page are 2.1.0's own files, not the current ones with an old version.js.
      for (const f of ['/field/', '/field/sw.js', '/field/sync.js', '/field/idb.js', '/field/version.js', '/field/app.js']) expect(served, f).toContain(f);
      expect(await page.evaluate(() => import('/field/version.js').then((m) => m.APP_VERSION))).toBe(OLD_VERSION);
      expect(await page.evaluate(() => fetch('/field/sw.js').then((r) => r.text()))).not.toContain('/field/places.js');
      // Two photos prepared by the app itself (resized, no EXIF, fingerprinted).
      await openForm(page, project.id, 'entry');
      await addPhoto(page, cameraPhoto(701));
      await addPhoto(page, cameraPhoto(702));
      await page.getByTestId('back').click();
      await ctx.setOffline(true);
      // As 2.1.0 left them: one photo sent with the Photos form while offline (an
      // outbox post `form: 'photos'`), one in a Photos draft; no draftsV3 yet.
      queuedId = await page.evaluate(
        (pid) =>
          new Promise((resolve, reject) => {
            const open = indexedDB.open('srca-field');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const db = open.result;
              const t = db.transaction(['meta', 'drafts', 'outbox_reports', 'outbox_photos'], 'readwrite');
              const id = crypto.randomUUID();
              t.oncomplete = () => {
                db.close();
                resolve(id);
              };
              t.onerror = () => reject(t.error);
              t.objectStore('meta').delete('draftsV3');
              t.objectStore('meta').get('user').onsuccess = (e) => {
                const uid = e.target.result.id;
                const drafts = t.objectStore('drafts');
                drafts.get(`${uid}:${pid}:entry`).onsuccess = (g) => {
                  const made = g.target.result;
                  const [first, second] = made.photos;
                  drafts.delete(made.key);
                  drafts.put({ ...made, key: `${uid}:${pid}:photos`, form: 'photos', photos: [second], note: '', metrics: {} });
                  const day = new Date().toISOString().slice(0, 10);
                  t.objectStore('outbox_reports').put({
                    id, userId: uid, projectId: Number(pid), createdAt: new Date().toISOString(), checkins: [], state: 'saved', attempts: 0, lastError: null, sentAt: null,
                    payload: { form: 'photos', entryType: 'photos', visitDate: day, note: '', aboutName: null, checkinIds: [], metrics: {}, gps: { lat: null, lon: null, accuracy: null, status: 'skipped' }, consentIds: [], photoIds: [first.id], planAsOf: null },
                  });
                  t.objectStore('outbox_photos').put({
                    id: first.id, reportId: id, userId: uid, blob: first.blob, thumb: first.thumb, bytes: first.bytes, width: first.width, height: first.height,
                    sha256: first.sha256, peopleInPhoto: 'unknown', keepInternal: false, consentIds: [], takenAt: first.takenAt, state: 'waiting', attempts: 0,
                  });
                };
              };
            };
          }),
        project.id,
      );
      await ctx.close();
    });

    await test.step('the server has the current shell: "Update ready", and the tap reloads into it', async () => {
      const ctx = await launch();
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      watch(page);
      // Hold the old shell's own sync back, so the post is sent by the current shell.
      await page.route('**/api/field/**', (route) => route.abort());
      await page.goto('/field/');
      await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
      expect(await page.evaluate(() => import('/field/version.js').then((m) => m.APP_VERSION))).toBe(OLD_VERSION);
      expect((await outboxCounts(page)).reports).toBe(1);
      // Ask the browser to check for a new worker now (a phone does this on its own when the
      // app opens); the new sw.js makes the app show "Update ready".
      await page.evaluate(() => navigator.serviceWorker.getRegistration('/field/').then((r) => r.update()));
      await expect(page.getByTestId('update-ready')).toBeVisible({ timeout: 30_000 });
      await page.unroute('**/api/field/**');
      await Promise.all([page.waitForEvent('load'), page.getByTestId('update-ready').click()]);
      await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1', { timeout: 30_000 });
      expect(await page.evaluate(() => import('/field/version.js').then((m) => m.APP_VERSION))).toBe(APP_VERSION);
      await expect.poll(() => page.evaluate(() => caches.keys().then((k) => k.filter((n) => n.startsWith('srca-field-shell-'))))).toEqual([`srca-field-shell-v${APP_VERSION}`]);

      // The queued Photos post goes, unchanged, and SRCA takes it as before.
      await expect.poll(() => outboxCounts(page), { timeout: 60_000, message: 'the 2.1.0 post and its photo are sent' }).toEqual({ reports: 0, photos: 0, consents: 0, help: 0 });
      expect(await query('select entry_type, status, note from field_reports where id = $1', [queuedId])).toEqual([{ entry_type: 'photos', status: 'pending_review', note: null }]);
      expect(await query("select count(*)::int as n from media where report_id = $1 and kind = 'field_photo'", [queuedId])).toEqual([{ n: 1 }]);
      // Linked, if to anything, as an Entry (no Photos check-in type any more).
      const links = await query('select r.entry_type from field_report_checkins frc join checkins c on c.id = frc.checkin_id join project_checkin_rules r on r.id = c.rule_id where frc.report_id = $1', [queuedId]);
      for (const l of links) expect(l.entry_type).not.toBe('story');

      // The Photos draft is the project's Entry draft now, its photo kept.
      const drafts = (await readStore(page, 'drafts')).filter((d) => String(d.projectId) === String(project.id));
      expect(drafts.map((d) => [d.form, d.photos.length])).toEqual([['entry', 1]]);
      // An old Photos address opens the Entry form with it.
      await page.evaluate((id) => (location.hash = `#p/${id}/photos`), project.id);
      await expect(page.getByTestId('screen-entry')).toBeVisible();
      await expect(page.locator('#screen-entry [data-testid="draft-photo"]')).toHaveCount(1);
      await expect(page).toHaveURL(new RegExp(`#p/${project.id}/entry$`));
      await ctx.close();
    });
  } finally {
    // Give the demo account's check-in back (offline.spec.js counts them).
    if (queuedId) await query('delete from field_report_checkins where report_id = $1', [queuedId]);
    rmSync(profile, { recursive: true, force: true });
  }
  expect(errors).toEqual([]);
});
