// The client's acceptance test (§21.2 "Offline airplane-mode test", 10 entries):
//
//   1. Sign in, then go offline (context.setOffline(true)).
//   2. Make 10 entries with photos, each opened from To do for a due check-in (brief
//      §1.5), from camera JPEGs that carry EXIF GPS; the required numbers filled.
//   3. Reload while offline: the app opens, with the 10 posts "Saved on phone".
//   4. Go online over CDP throttling: 2000 ms latency, 50,000 bytes/s each way.
//   5. Cut the network once in the middle of a photo upload, then restore it: half of
//      the third photo's body reaches the app, then every connection drops
//      (helpers/cut-proxy.js; the browser itself can't break a request off halfway).
//   6. Assert: exactly 10 posts and the right number of photos on the server, none lost
//      or duplicated; no EXIF in the stored JPEGs; the outbox is empty; the check-ins
//      left To do and show as submitted on the server. One of the ten is a Photos post
//      as 2.1.0 queued it (R43): it arrives once, as a Photos entry with its photo.
//
// The server side is read straight from the database: the admin review screen that
// would show the same thing arrives in phase 3. The app is driven only the way a
// person would (taps, the camera input, reload); everything is waited for by app state
// (IndexedDB counts, data-* attributes, request events), never by sleeping.
//
// It runs once per database: its 10 posts use up 10 of the demo seed's due check-ins,
// so a second attempt against the same run would find too few. Hence no retries here
// (and no --repeat-each); a failure is worth reading, not repeating.
//
// Set-up: the phone project (Pixel 7), the `field` test account (assigned to the demo
// seed's example projects by create-users.mjs), a fixed Geolocation fix, and a browser
// context whose every request goes through helpers/cut-proxy.js (the `test` fixture
// below). Nothing is written to the database behind the app; one record in the phone's
// own IndexedDB is rewritten to look like an older app version's (R43, below).
// When it fails: a timeout in the last steps usually means the sync engine stopped
// retrying after the cut (public/field sync code); a count mismatch on the server means
// a post or photo was lost or sent twice, which is exactly what this test exists to
// catch; "too few check-ins" means another spec used the field account's due check-ins.

import { createHash } from 'node:crypto';
import { test as base, expect } from '@playwright/test';
import { signIn } from './helpers/auth.js';
import { startCutProxy } from './helpers/cut-proxy.js';
import { query, closeDb } from './helpers/db.js';
import { openFieldApp, openMenuItem, outboxCounts, readStore, slowNetwork, waitForSyncIdle, currentScreen, openProject, SLOW_3G } from './helpers/field.js';
import { addPhoto, fillRequired } from './helpers/field-post.js';
import { hasExif, jpegSize } from './helpers/jpeg.js';
import { cameraPhoto, CAMERA_SIZE, EXIF_GPS } from './fixtures/camera-photos.mjs';
import { APP_VERSION } from '../../public/field/version.js';
import { formOf } from '../../public/field/todo.js';

const POSTS = 10;
// Where the test phone says it is (Geolocation API). The camera files' EXIF says
// somewhere else (EXIF_GPS), so a stored position copied from EXIF would show.
const PHONE_AT = { latitude: -9.43, longitude: 159.95, accuracy: 12 };
const MAX_PX = 1600; // §10.4 step 1 (field_photo_max_px default)
// The photo upload to interrupt: not the first, so the test can also show that the
// photos already sent are not sent again (§10.7 rule 5.3).
const CUT_AT = 3;

const PHOTO_PATH = /^\/api\/field\/photos\/[0-9a-f-]{36}$/;
// How the test recognises the two kinds of upload in the network log: a photo is a PUT
// to /api/field/photos/<uuid> (the phone chooses the id, so a retry is the same
// address and the server can ignore a duplicate), a report is a POST of its JSON.
const isPhotoPut = (r) => r.method() === 'PUT' && PHOTO_PATH.test(new URL(r.url()).pathname);
const isReportPost = (r) => r.method() === 'POST' && new URL(r.url()).pathname === '/api/field/reports';
const photoIdOf = (r) => new URL(r.url()).pathname.split('/').pop();

/** `promise`, or a clear failure after `ms`. */
function within(ms, promise, what) {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${what}: not within ${ms / 1000} s`)), ms)));
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * Ten due or overdue Entry and Photos check-ins (each opens its own form from To do;
 * Julian, 2026-12-02), taken in turn from each project so the posts are spread over the
 * projects rather than all landing on one, oldest first within a project: To do offers
 * each check-in's oldest open date, so the next date of one shows once the earlier one
 * is covered. Stories are left out: a Story holds one photo.
 */
function pickCheckins(projects) {
  const queues = [...projects]
    .sort((a, b) => a.id - b.id)
    .map((p) =>
      (p.checkins ?? [])
        .filter((c) => (c.state === 'due' || c.state === 'overdue') && formOf(c) !== 'story')
        .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.id - b.id))
        .map((c) => ({ ...c, form: formOf(c), projectId: p.id, projectName: p.name })),
    );
  const picked = [];
  while (picked.length < POSTS && queues.some((q) => q.length)) {
    for (const q of queues) if (q.length && picked.length < POSTS) picked.push(q.shift());
  }
  return picked;
}

// The whole test, sign-in included, goes through the cutting proxy: the service worker,
// IndexedDB and the session all belong to the page's origin, which the proxy leaves
// unchanged (the browser still asks for http://localhost:<port>).
// `cutProxy` starts the proxy for this test and closes it afterwards; `proxy` is
// Playwright's own context option, set to that proxy's address.
const test = base.extend({
  cutProxy: async ({ baseURL }, use) => {
    const proxy = await startCutProxy(baseURL);
    await use(proxy);
    await proxy.close();
  },
  proxy: async ({ cutProxy }, use) => use({ server: cutProxy.url }),
});

test.describe.configure({ retries: 0 });

// Only geolocation is granted, and Chromium then refuses every other permission,
// Background Sync included: the service worker never runs a sync of its own here. That
// is deliberate. CDP throttling can only be put on the page's connection, so a worker
// sync would send outside the slow network §21.2 asks for; the page's own triggers
// (open, `online`, timers) are the ones under test.
test.use({ geolocation: PHONE_AT, permissions: ['geolocation'] });
test.afterAll(closeDb);

test('ten posts made in airplane mode arrive exactly once over a slow connection that drops mid-photo', async ({ page, context, baseURL, cutProxy }) => {
  test.setTimeout(10 * 60_000);

  // Script errors fail the test. Network errors are expected while the connection is
  // cut (Chromium logs them for the sync engine's own requests, see CONVENTIONS.md).
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource: net::ERR_/.test(m.text())) pageErrors.push(m.text());
  });

  const field = await signIn(page, 'field', { next: '/field/' });
  await openFieldApp(page, { projects: field.projectIds.length });

  // What the phone was told is due, straight from its bootstrap copy.
  const checkins = pickCheckins(await readStore(page, 'projects'));
  if (checkins.length < POSTS) {
    // The phone is only told what is still to do, so the ones already reported on are
    // counted on the server.
    const [{ n: waiting }] = await query("select count(*)::int as n from v_checkins where project_id = any($1::bigint[]) and state = 'submitted'", [field.projectIds]);
    expect(
      checkins.length,
      `the field account needs ${POSTS} due or overdue check-ins (not stories) and has ${checkins.length}, with ${waiting} already reported on and waiting for review. ` +
        'A fresh demo seed has enough, but each attempt of this test uses 10, so it runs once per database: an earlier attempt or another spec in this run used them up.',
    ).toBe(POSTS);
  }

  await context.setOffline(true);
  await expect(page.getByTestId('sync-banner')).toHaveAttribute('data-state', 'offline');

  let photoSeq = 0;
  await test.step('make 10 entries with photos offline, each opened from To do for a due check-in', async () => {
    for (const [i, c] of checkins.entries()) {
      // To do lists one row per check-in, its oldest open date; an entry still on the
      // phone already covers the earlier ones (todo.js localCoverage).
      await openMenuItem(page, 'todo');
      const row = page.locator(`#screen-todo [data-testid="todo-row"][data-checkin-id="${c.id}"]`);
      await expect(row).toHaveAttribute('href', `#p/${c.projectId}/${c.form}/c/${c.id}`);
      await row.click();

      // The check-in's own form: Entry (numbers, a note, photos) or Photos (photos only).
      const screen = currentScreen(page);
      await expect(page.getByTestId(`screen-${c.form}`)).toBeVisible();
      await expect(screen.getByTestId('form-for')).toContainText(c.projectName);
      if (c.form === 'entry') await fillRequired(page, 10 + i);

      // One photo per entry, two on the first, or as many as the check-in needs (the
      // phone asks for them before it saves, offline).
      await expect(screen.getByTestId('form-checkin')).toHaveAttribute('data-checkin-id', String(c.id));
      for (let k = 0; k < Math.max(i === 0 ? 2 : 1, Number(c.photosRequired) || 0); k += 1) {
        photoSeq += 1;
        await addPhoto(page, cameraPhoto(photoSeq));
      }
      if (c.form === 'entry') await screen.getByTestId('notes').fill(`Example entry ${i + 1} of the offline test, written with no signal.`);

      await screen.getByTestId('send').click();
      await expect.poll(async () => (await outboxCounts(page)).reports, { message: `entry ${i + 1} saved on the phone` }).toBe(i + 1);
      // Send goes back to where the form was opened from: To do.
      await expect(page.getByTestId('screen-todo')).toBeVisible();
      await expect(page.locator(`#screen-todo [data-testid="todo-row"][href$="/c/${c.id}"]`)).toHaveCount(0);
    }
  });

  // The phone's own record of what it must deliver: the yardstick for "nothing lost".
  const phoneReports = await readStore(page, 'outbox_reports');
  const phonePhotos = await readStore(page, 'outbox_photos');
  expect(phoneReports).toHaveLength(POSTS);
  expect(phonePhotos).toHaveLength(photoSeq);
  expect(await readStore(page, 'outbox_consents')).toHaveLength(0);
  const checkinOf = new Map(phoneReports.map((r) => [r.id, r.payload.checkinIds.map(Number)]));
  // Each post came from its check-in's own form.
  const formOfCheckin = new Map(checkins.map((c) => [Number(c.id), c.form]));
  for (const r of phoneReports) expect(r.payload.form).toBe(formOfCheckin.get(r.payload.checkinIds.map(Number)[0]));
  for (const c of checkins) expect([...checkinOf.values()].filter((ids) => ids.includes(Number(c.id))), `check-in ${c.id} ticked by one post`).toHaveLength(1);

  // One of the ten as a 2.1.0 phone left it in its outbox before updating (R43): a
  // Photos post (form and type 'photos', no note, no number) with its photo and its
  // check-in. 2.2.0 sends it unchanged, and SRCA takes it as before.
  // The rewrite below happens in the phone's IndexedDB only, the way a phone updated
  // from 2.1.0 would still hold an unsent Photos post. The server must accept that old
  // shape unchanged.
  const legacy = phoneReports[phoneReports.length - 1];
  await page.evaluate(
    (id) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('srca-field');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const t = db.transaction('outbox_reports', 'readwrite');
          const store = t.objectStore('outbox_reports');
          store.get(id).onsuccess = (e) => {
            const r = e.target.result;
            const { visitDate, checkinIds, gps, consentIds, photoIds, planAsOf } = r.payload;
            store.put({ ...r, payload: { form: 'photos', entryType: 'photos', visitDate, note: '', aboutName: null, checkinIds, metrics: {}, gps, consentIds, photoIds, planAsOf } });
          };
          t.oncomplete = () => {
            db.close();
            resolve();
          };
          t.onerror = () => reject(t.error);
        };
      }),
    legacy.id,
  );
  const legacyPhotos = phonePhotos.filter((ph) => ph.reportId === legacy.id).map((ph) => ph.id).sort();
  expect(legacyPhotos.length, 'the 2.1.0 Photos post holds a photo').toBeGreaterThan(0);

  await test.step('reload while offline: the app opens with 10 entries saved on the phone', async () => {
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-field-ready', '1');
    await expect(page.getByTestId('sync-badge')).toHaveAttribute('data-count', String(POSTS));
    // After a reload under emulation navigator.onLine may read true, so the banner can
    // say "retrying" instead of "offline"; both keep everything on the phone.
    await expect(page.getByTestId('sync-banner')).toHaveAttribute('data-state', /^(offline|retrying)$/);

    const perProject = new Map();
    for (const c of checkins) perProject.set(c.projectId, (perProject.get(c.projectId) ?? 0) + 1);
    let shown = 0;
    for (const [projectId, count] of perProject) {
      await openProject(page, projectId);
      await expect(page.locator('#screen-project [data-testid="entry-card"][data-status="onPhone"]')).toHaveCount(count);
      shown += count;
    }
    expect(shown).toBe(POSTS);

    expect((await readStore(page, 'outbox_reports')).map((r) => r.state)).toEqual(Array(POSTS).fill('saved'));
    expect((await readStore(page, 'outbox_photos')).map((p) => p.state)).toEqual(Array(photoSeq).fill('waiting'));
  });

  // The server's clock at the moment the phone goes online: rows received after it are
  // this test's, whatever earlier specs stored.
  const [{ now: onlineAt }] = await query('select now()');
  const net = await slowNetwork(context, page);

  // Every field API request from now on, with when it started and how it ended. Each
  // is checked to come from the page (the throttled connection), not the worker.
  const calls = [];
  const callOf = (r) => calls.find((c) => c.request === r);
  context.on('request', (r) => {
    if (!new URL(r.url()).pathname.startsWith('/api/field/')) return;
    calls.push({
      request: r,
      kind: isPhotoPut(r) ? 'photo' : isReportPost(r) ? 'report' : 'other',
      id: isPhotoPut(r) ? photoIdOf(r) : isReportPost(r) ? r.postDataJSON()?.id : null,
      fromWorker: r.serviceWorker() !== null,
      startedAt: Date.now(),
      outcome: 'pending',
    });
  });
  context.on('requestfailed', (r) => {
    const c = callOf(r);
    if (c) Object.assign(c, { outcome: `failed: ${r.failure()?.errorText}`, endedAt: Date.now() });
  });
  context.on('requestfinished', async (r) => {
    const c = callOf(r);
    if (c) Object.assign(c, { outcome: (await r.response())?.status() ?? 'no response', endedAt: Date.now() });
  });

  // The cut: half of the CUT_AT-th photo upload's body reaches the app, then every
  // connection drops and stays down (helpers/cut-proxy.js), and the phone then notices
  // it is offline. The photo part comes first in the upload's form, so half the body
  // ends inside the photo's own bytes. Every other request passes through untouched.
  const cut = cutProxy.cutOnce({ match: (req, url) => req.method === 'PUT' && PHOTO_PATH.test(url.pathname), nth: CUT_AT, fraction: 0.5 });

  let cutId;
  await test.step('go online over a throttled connection and cut it once mid-photo', async () => {
    await net.takeOver();
    // The app's own `online` trigger starts the sync (§10.7 rule 1).
    await net.online();

    // Ten reports and two photos at 2 s+ each come first (§10.7 rule 5).
    const dropped = await within(4 * 60_000, cut, `photo upload ${CUT_AT} cut partway`);
    await net.offline();
    cutId = dropped.path.split('/').pop();

    // The app really had part of the photo, not all of it, when the line went dead.
    const cutPhoto = phonePhotos.find((p) => p.id === cutId);
    expect(cutPhoto, 'the cut upload is one of the phone\'s photos').toBeTruthy();
    expect(dropped.sent, 'bytes of the cut upload that reached the app').toBeGreaterThan(0);
    expect(dropped.sent, 'cut before the end of the photo itself').toBeLessThan(cutPhoto.bytes);

    // Only the photo in flight starts over (§10.7 rule 5.3): it is back to waiting,
    // the ones sent before it stay sent, and the half the server got was thrown away.
    await expect.poll(async () => (await readStore(page, 'outbox_photos')).find((p) => p.id === cutId)?.state).toBe('waiting');
    const sentBefore = calls.filter((c) => c.kind === 'photo' && c.id !== cutId).map((c) => c.id);
    expect(sentBefore).toHaveLength(CUT_AT - 1);
    const stored = await readStore(page, 'outbox_photos');
    for (const id of sentBefore) expect(stored.find((p) => p.id === id)?.state, `photo ${id} sent before the cut`).toBe('sent');
    expect(await query('select count(*)::int as n from media where id = $1', [cutId])).toEqual([{ n: 0 }]);
    // Straight to the app, not through the dead line: half an upload must not hurt it.
    expect((await fetch(`${baseURL}/api/health`)).ok, 'the app still answers after the half upload').toBe(true);
    await expect(page.getByTestId('sync-banner')).toHaveAttribute('data-state', /^(offline|retrying)$/);

    await waitForSyncIdle(page);
    cutProxy.restore();
    await net.online();
  });

  await test.step('everything arrives: the outbox empties', async () => {
    await expect
      .poll(() => outboxCounts(page), { timeout: 6 * 60_000, intervals: [2_000], message: 'the phone sends every post, photo and consent' })
      .toEqual({ reports: 0, photos: 0, consents: 0, help: 0 });
  });

  await test.step('the phone: entries sent and waiting for review, their check-ins gone from To do', async () => {
    const history = await readStore(page, 'history');
    expect(history.map((h) => h.id).sort()).toEqual(phoneReports.map((r) => r.id).sort());
    expect(new Set(history.map((h) => h.serverStatus))).toEqual(new Set(['pending_review']));
    await expect(page.getByTestId('sync-badge')).toHaveAttribute('data-count', '0');

    await openMenuItem(page, 'todo');
    for (const c of checkins) await expect(page.locator(`#screen-todo [data-testid="todo-row"][href$="/c/${c.id}"]`)).toHaveCount(0);
    for (const c of checkins) {
      await openProject(page, c.projectId);
      await expect(page.locator('#screen-project [data-testid="entry-card"][data-status="waiting"]').first()).toBeVisible();
    }
  });

  // The order rule (§10.7 rule 5) is that reports go before photos: a report is small, so
  // over a weak signal the staff learn about every visit first, and each photo then has
  // a report to attach to on the server.
  await test.step('the network log: throttled, reports first, each photo once plus the one cut', async () => {
    expect(calls.filter((c) => c.fromWorker), 'requests sent by the service worker').toEqual([]);
    // Everything went over the slow connection, the first request included.
    const finished = calls.filter((c) => typeof c.outcome === 'number');
    // (An unthrottled local request takes a few ms; the margin is for the timestamps,
    // taken in the test process, on a busy machine.)
    expect(Math.min(...finished.map((c) => c.endedAt - c.startedAt)), 'fastest field API request (ms)').toBeGreaterThanOrEqual(SLOW_3G.latency * 0.9);

    // §10.7 rule 5: every report went before the first photo, each exactly once.
    const firstPhoto = calls.findIndex((c) => c.kind === 'photo');
    const reports = calls.filter((c) => c.kind === 'report');
    expect(reports.map((c) => c.id).sort()).toEqual(phoneReports.map((r) => r.id).sort());
    expect(reports.map((c) => c.outcome)).toEqual(Array(POSTS).fill(201));
    expect(calls.slice(0, firstPhoto).filter((c) => c.kind === 'report')).toHaveLength(POSTS);

    const tries = new Map();
    for (const c of calls.filter((x) => x.kind === 'photo')) tries.set(c.id, [...(tries.get(c.id) ?? []), c.outcome]);
    for (const p of phonePhotos) {
      if (p.id === cutId) expect(tries.get(p.id), 'the cut photo: one dropped try, then one that arrived').toEqual([expect.stringMatching(/^failed: net::ERR_/), 201]);
      else expect(tries.get(p.id), `photo ${p.id} uploaded exactly once`).toEqual([201]);
    }
    expect([...tries.values()].flat()).toHaveLength(photoSeq + 1);
  });

  await net.detach();

  await test.step('the server: exactly 10 posts and their photos, nothing lost or duplicated, no EXIF', async () => {
    const reports = await query('select id, project_id, status, version, gps_status, gps_lat, gps_lon, client_app_version from field_reports where submitted_by = $1 and received_at >= $2', [field.id, onlineAt]);
    expect(reports.map((r) => r.id).sort()).toEqual(phoneReports.map((r) => r.id).sort());
    // Only meaningful while the camera files' EXIF names somewhere else.
    expect(Math.abs(EXIF_GPS.lat - PHONE_AT.latitude)).toBeGreaterThan(0.1);
    for (const r of reports) {
      expect(r.status).toBe('pending_review');
      expect(r.version).toBe(1);
      expect(r.client_app_version).toBe(APP_VERSION);
      // The position comes from the Geolocation API, never from the photos' EXIF (§10.4).
      expect(r.gps_status).toBe('captured');
      expect(Number(r.gps_lat)).toBeCloseTo(PHONE_AT.latitude, 4);
      expect(Number(r.gps_lon)).toBeCloseTo(PHONE_AT.longitude, 4);
    }

    const links = await query('select report_id, checkin_id from field_report_checkins where report_id = any($1::uuid[])', [reports.map((r) => r.id)]);
    expect(links).toHaveLength(POSTS);
    for (const l of links) expect(checkinOf.get(l.report_id)).toEqual([l.checkin_id]);

    const media = await query(
      `select m.id, m.report_id, m.kind, m.sha256, m.width, m.height, m.byte_size, m.people_in_photo, m.review_status,
              b.data, b.thumb
         from media m join media_blobs b on b.media_id = m.id
        where m.report_id = any($1::uuid[])`,
      [reports.map((r) => r.id)],
    );
    expect(media.map((m) => m.id).sort()).toEqual(phonePhotos.map((p) => p.id).sort());
    expect(await query('select count(*)::int as n from media where uploaded_by = $1 and created_at >= $2', [field.id, onlineAt])).toEqual([{ n: photoSeq }]);

    // The camera files really did carry EXIF GPS, so "none stored" means it was removed.
    expect(hasExif(cameraPhoto(1).buffer)).toBe(true);
    for (const m of media) {
      const phone = phonePhotos.find((p) => p.id === m.id);
      expect(m.report_id).toBe(phone.reportId);
      expect(m.kind).toBe('field_photo');
      expect(m.review_status).toBe('pending');
      // No questions about the photos on the phone (brief §1.4): staff decide at review.
      expect(m.people_in_photo).toBe('unknown');
      expect(m.sha256).toBe(phone.sha256);
      expect(createHash('sha256').update(m.data).digest('hex')).toBe(m.sha256);
      expect(m.byte_size).toBe(m.data.length);
      expect(hasExif(m.data), `stored photo ${m.id} has no EXIF`).toBe(false);
      expect(m.thumb, `thumbnail of ${m.id} stored`).toBeTruthy();
      expect(hasExif(m.thumb), `stored thumbnail ${m.id} has no EXIF`).toBe(false);
      const size = jpegSize(m.data);
      expect({ width: m.width, height: m.height }).toEqual(size);
      expect(Math.max(size.width, size.height), 'shrunk to the 1600 px long edge').toBe(Math.min(MAX_PX, Math.max(CAMERA_SIZE.width, CAMERA_SIZE.height)));
    }
    // The 2.1.0 Photos post: once, as a Photos entry, with its photo and its check-in.
    expect(await query('select entry_type, note from field_reports where id = $1', [legacy.id])).toEqual([{ entry_type: 'photos', note: null }]);
    expect(media.filter((m) => m.report_id === legacy.id).map((m) => m.id).sort()).toEqual(legacyPhotos);
    expect(await query('select count(*)::int as n from field_metric_values where report_id = $1', [legacy.id])).toEqual([{ n: 0 }]);
    // Waiting on the server too: posted, not yet reviewed (§5.3 "submitted").
    const states = await query('select id, state from v_checkins where id = any($1::bigint[])', [checkins.map((c) => c.id)]);
    expect(states.map((s) => s.state)).toEqual(Array(POSTS).fill('submitted'));
  });

  expect(pageErrors).toEqual([]);
});
